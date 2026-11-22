import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type ComponentProps, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { Button, DropdownMenu, IconButton, Notice, Popover, TextArea } from "@sukit/core";
import { Activity, ArrowUp, ChevronDown, FileSearch, FileText, ImagePlus, ScrollText, Slash, Square, Terminal, TextCursorInput } from "lucide-react";
import { AssistantHistoryList } from "./AssistantHistoryList";
import { AssistantKnowledgePanel } from "./AssistantKnowledgePanel";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { AssistantShell, type AssistantShellSubview } from "./AssistantShell";
import { AssistantWelcome, type AssistantWelcomeSuggestion } from "./AssistantWelcome";
import { SuTermTooltip } from "./SuTermTooltip";
import {
  assistantDefaultImagePrompt, assistantLocalFileLimitBytes, assistantMaxImageCount,
  assistantMaxSingleImageBytes, assistantMaxTotalImageBytes, assistantMessages, assistantQuestion,
  assistantQuestionLimit, assistantRichDocumentLimitBytes, assistantSummary, assistantSummaryLimit,
  attachmentDisplayLabel, detectAssistantImageMimeType, extractLeadingSlashQuery, extractLocalTextFileExcerpt,
  filterSlashTemplates, formatAssistantSessionInfo, formatCitationAuditSummary, formatImageAttachmentLabel, formatImageByteSize,
  formatKnowledgeRagPromptBlock, formatMixedAttachmentLabel, formatUserMemoryPromptBlock, isBinaryOfficeOrPdfFileName, isImageFileName,
  isLoopbackHttpEndpoint, knowledgeMatchSourceLabel, mcpWireToolDisplayName, prepareAssistantImageAttachment, sameAssistantTarget,
  type AssistantAttachment, type AssistantAttachmentKind, type AssistantImageAttachment,
  type AssistantKnowledgeCitation, type AssistantMode, type AssistantRequestMessage,
  type AssistantSessionInfo, type AssistantTerminalTarget, type AssistantToolCall, type AssistantTurn,
  type SlashTemplateOption,
} from "./ai-assistant";
import {
  getAssistantHistorySession, recordAssistantHistoryTurn, useAssistantHistoryStatus,
  type AssistantHistorySessionDetail, type AssistantToolAuditEntry,
} from "./assistant-history";
import {
  extractAssistantDocumentAttachment, searchAssistantKnowledge, useAssistantKnowledge,
} from "./assistant-knowledge";
import { useAssistantMemory, type AssistantMemorySnapshot } from "./assistant-memory";
import {
  buildSubagentPrompt, formatMultiAgentAuditSummary, isToolAllowedForSubagent, maxSubagentRounds,
  parseDispatchSubagentsInput, parseRetrySubagentInput, restoreSubagentBoard, subagentRoleLabels,
  summarizeSubagentBoardResult, toStoredSubagentBoard,
  type AssistantAgentRole, type SubagentBoardState, type SubagentTaskItem, type SubagentTaskStatus,
} from "./assistant-multi-agent";
import {
  activateAssistantProfile, assistantErrorText, assistantProxyLabels, refreshAssistantProfiles, useAssistantProfiles,
  type AssistantActivation, type AssistantProfile,
} from "./assistant-profile";
import { encodeAssistantToolJson, type DiagnosticExecResult } from "./assistant-tools";
import "./ai-assistant.css";

export interface PendingAssistantAttachment {
  id: string;
  attachment: AssistantAttachment & { kind: AssistantAttachmentKind };
}

export interface AssistantToolDetails {
  summaryLabel: string;
  command?: string;
  stdout?: string;
  stderr?: string;
  previewText?: string;
}

export interface AssistantImmediateToolResult {
  kind?: "immediate";
  resultJson: string;
  summary: string;
  tone?: "neutral" | "success" | "warning";
  confirmConnect?: { hostId: string; hostName: string };
  details?: AssistantToolDetails;
}

export interface AssistantDiagnosticApprovalPlan {
  kind: "approve_ssh_diagnostic";
  hostId: string;
  hostName: string;
  group: string;
  command: string;
  reason?: string;
  timeoutSec: number;
  draftTarget?: AssistantTerminalTarget;
  execute(signal: AbortSignal): Promise<DiagnosticExecResult>;
}

export interface AssistantTerminalReadApprovalPlan {
  kind: "approve_terminal_read";
  targetLabel: string;
  lineCount: number;
  reason?: string;
  previewText: string;
  sourceNote?: string;
}

export interface AssistantSftpReadApprovalPlan {
  kind: "approve_sftp_read";
  hostName: string;
  path: string;
  reason?: string;
  readFile(): Promise<{ text: string; sourceNote?: string }>;
}

export interface AssistantMcpToolApprovalPlan {
  kind: "approve_mcp_tool";
  serverId: string;
  serverName: string;
  toolName: string;
  wireName: string;
  description?: string;
  argumentsPreview: string;
  execute(signal: AbortSignal): Promise<{ isError: boolean; output: string; truncated: boolean }>;
}

export type AssistantToolExecution =
  | AssistantImmediateToolResult
  | AssistantDiagnosticApprovalPlan
  | AssistantTerminalReadApprovalPlan
  | AssistantSftpReadApprovalPlan
  | AssistantMcpToolApprovalPlan;

interface Props {
  visible: boolean;
  onClose(): void;
  onOpenSettings(): void;
  captureTerminal(kind: "selection" | "tail"): AssistantAttachment;
  terminalTarget: AssistantTerminalTarget | null;
  sessionInfo: AssistantSessionInfo | null;
  validateTerminalTarget(target: AssistantTerminalTarget): void;
  onDraftCommand(text: string, target: AssistantTerminalTarget): void;
  onSaveCommand?: (text: string, sourceButton?: HTMLButtonElement | null) => void;
  onRunTool?: (
    call: AssistantToolCall,
    options: { attachedTerminal: boolean },
  ) => Promise<AssistantToolExecution> | AssistantToolExecution;
  onConfirmConnectHost?: (hostId: string) => { ok: boolean; summary: string };
  resolveHostName?: (hostId: string) => string | undefined;
  enabledMcpToolCount?: number;
  pendingAttachment?: PendingAssistantAttachment | null;
  onConsumePendingAttachment?: (id: string) => void;
}

type AttachmentPreview = AssistantAttachment & { kind: AssistantAttachmentKind };
type AttachmentSource = { kind: AssistantAttachmentKind; target: AssistantTerminalTarget | null; label: string };
type AttachmentMeta = { kind: AssistantAttachmentKind; label: string };
type TurnOutcome = "complete" | "stopped" | "failed";
type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "toolCallDelta"; index: number; id?: string; name: string }
  | { type: "toolCalls"; calls: AssistantToolCall[] }
  | { type: "done"; truncated?: boolean };

type ApprovalDecision = "approve" | "allow_session" | "draft" | "reject";

type ToolActionApproval =
  | {
      type: "ssh_diagnostic";
      state: "pending" | "running";
      hostId: string;
      hostName: string;
      group: string;
      command: string;
      reason?: string;
      timeoutSec: number;
      draftTarget?: AssistantTerminalTarget;
    }
  | {
      type: "terminal_read";
      targetLabel: string;
      lineCount: number;
      reason?: string;
      previewText: string;
      sourceNote?: string;
    }
  | {
      type: "sftp_read";
      state: "pending" | "running";
      hostName: string;
      path: string;
      reason?: string;
    }
  | {
      type: "mcp_tool";
      state: "pending" | "running";
      serverName: string;
      toolName: string;
      description?: string;
      argumentsPreview: string;
    };

interface StreamingToolSlot {
  index: number;
  id?: string;
  name: string;
}

interface ToolActionBadge {
  id: string;
  summary: string;
  tone: "neutral" | "success" | "warning" | "running";
  agentLabel?: string;
  confirmConnect?: { hostId: string; hostName: string };
  confirmedSummary?: string;
  details?: AssistantToolDetails;
  approval?: ToolActionApproval;
}

interface SentImagePreview {
  id: string;
  name: string;
  byteLength: number;
  dataUrl: string;
}

interface DisplayTurn extends AssistantTurn {
  id: string;
  source: AttachmentSource | null;
  attachmentMeta?: AttachmentMeta | null;
  images?: SentImagePreview[];
  streamingTools?: StreamingToolSlot[];
  toolActions?: ToolActionBadge[];
  subagentBoard?: SubagentBoardState;
}

interface ActiveRequest {
  turn: DisplayTurn;
  currentRequestId: string;
  activeRequestIds: Set<string>;
  abortCallbacks: Set<() => void>;
}

const attachmentLabel: Record<AssistantAttachmentKind, string> = {
  selection: "终端选区",
  tail: "终端摘录",
  "local-file": "本地文件",
  "sftp-file": "SFTP 文件",
  image: "图片附件",
};
const imageFileAccept = "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp";
const localFileAccept = ".pdf,.docx,.xlsx,.csv,.tsv,.txt,.log,.conf,.cfg,.ini,.yaml,.yml,.json,.toml,.md,.markdown,.env,.sh,.bash,.zsh,.fish,.ps1,.py,.rs,.ts,.tsx,.js,.css,.xml,.sql,.service,.png,.jpg,.jpeg,.webp";
const transcriptTurnLimit = 100;
const maxToolRounds = 6;
const modePreferenceKey = "suterm.ai.mode.v1";
const connectionDetailsLabel = "AI 连接详情";
const profileChangedMessage = "助手配置已变更，请重新读取后再试。";
const activationChangedMessage = "当前助手配置已切换，请重新选择后再试。";

function readInitialAssistantMode(): AssistantMode {
  try {
    const stored = localStorage.getItem(modePreferenceKey);
    if (stored === "ask" || stored === "multi") return stored;
    return "agent";
  } catch {
    return "agent";
  }
}

function streamingToolLabel(name: string): string {
  if (name === "dispatch_subagents") return "正在准备多智能体任务拆分与并行派发…";
  if (name === "retry_subagent_task") return "正在准备子智能体失败恢复重试…";
  if (name === "list_ssh_hosts") return "正在准备工具：检索 SSH 主机…";
  if (name === "get_workbench_status") return "正在准备工具：读取工作台状态…";
  if (name === "search_saved_commands") return "正在准备工具：检索常用指令库…";
  if (name === "search_knowledge_base") return "正在准备工具：检索本地知识库…";
  if (name === "read_knowledge_document") return "正在准备工具：读取知识库文档…";
  if (name === "connect_ssh_host") return "正在准备工具：打开 SSH 主机连接…";
  if (name === "read_active_terminal_output") return "正在准备工具：读取当前终端输出…";
  if (name === "read_sftp_file") return "正在准备工具：读取 SFTP 远端文件…";
  if (name === "run_ssh_diagnostic") return "正在准备工具：生成远端只读诊断命令…";
  if (name.startsWith("mcp__")) return `正在准备 MCP 工具：${mcpWireToolDisplayName(name)}…`;
  return `正在准备工具：${name}…`;
}

function subagentStatusLabel(status: SubagentTaskStatus): string {
  switch (status) {
    case "running": return "执行中";
    case "waiting_approval": return "等待审批";
    case "completed": return "已完成";
    case "failed": return "失败";
    case "cancelled": return "已取消";
  }
}

function SubagentBoardView({ board }: { board: SubagentBoardState }) {
  const total = board.tasks.length;
  const completedCount = board.tasks.filter(t => t.status === "completed").length;
  const failedCount = board.tasks.filter(t => t.status === "failed").length;
  const recoveredCount = board.tasks.filter(t => t.status === "completed" && t.attempts > 1).length;
  const activeCount = board.tasks.filter(t => t.status === "running" || t.status === "waiting_approval").length;
  const summaryParts: string[] = [];
  if (activeCount > 0) {
    summaryParts.push(`并行执行中 · 已完成 ${completedCount}/${total}`);
  } else {
    summaryParts.push(`已完成 ${completedCount}/${total}`);
  }
  if (recoveredCount > 0) summaryParts.push(`含 ${recoveredCount} 次恢复`);
  if (failedCount > 0) summaryParts.push(`${failedCount} 项失败`);

  return <section className="ai-assistant-subagent-board" role="region" aria-label="多智能体任务看板">
    <div className="ai-assistant-subagent-board-head">
      <strong>多智能体协同看板</strong>
      <span className="ai-assistant-subagent-board-meta">{summaryParts.join(" · ")}</span>
    </div>
    {board.planSummary && <p className="ai-assistant-subagent-plan">{board.planSummary}</p>}
    <ul className="ai-assistant-subagent-list" role="list" aria-label="子智能体任务列表">
      {board.tasks.map(task => <li key={task.taskId} className="ai-assistant-subagent-item" data-status={task.status}>
        <div className="ai-assistant-subagent-row">
          <div className="ai-assistant-subagent-badges">
            <span className="ai-assistant-subagent-status" data-status={task.status}>{subagentStatusLabel(task.status)}</span>
            <span className="ai-assistant-subagent-role">{subagentRoleLabels[task.role]}</span>
            {task.attempts > 1 && <span className="ai-assistant-subagent-attempt">重试 #{task.attempts}</span>}
          </div>
          {(task.hostName || task.hostId) && <span className="ai-assistant-subagent-host">
            目标：{task.hostName ?? task.hostId}
          </span>}
        </div>
        <strong className="ai-assistant-subagent-title">{task.title}</strong>
        {task.status === "failed" && task.error && <p className="ai-assistant-subagent-error">失败原因：{task.error}</p>}
        {task.toolSteps.length > 0 && <p className="ai-assistant-subagent-steps">{task.toolSteps.join(" · ")}</p>}
        {(task.resultSummary || task.livePreview) && <details className="ai-assistant-tool-details">
          <summary>{task.status === "completed" || !task.livePreview ? `查看${subagentRoleLabels[task.role]}汇报` : "查看实时执行进展"}</summary>
          <pre className="ai-assistant-tool-output"><code>{task.resultSummary || task.livePreview}</code></pre>
        </details>}
      </li>)}
    </ul>
  </section>;
}

function cancelRequest(requestId: string) {
  return invoke<void>("assistant_chat_cancel", { requestId });
}

function ConnectionDetailsTrigger({ tipDisabled, ...props }: Omit<ComponentProps<typeof IconButton>, "icon" | "label"> & {
  tipDisabled: boolean;
}) {
  return <SuTermTooltip content={connectionDetailsLabel} disabled={tipDisabled}>
    <IconButton {...props} type="button" size="sm" icon="info" label={connectionDetailsLabel} />
  </SuTermTooltip>;
}

function TurnView({
  turn, outcome, target, currentProfileRevision, onDraftCommand, onSaveCommand, onConfirmConnect, onResolveApproval, onCancelDiagnostic,
}: {
  turn: DisplayTurn;
  outcome?: TurnOutcome;
  target: AssistantTerminalTarget | null;
  currentProfileRevision: string;
  onDraftCommand: Props["onDraftCommand"];
  onSaveCommand?: Props["onSaveCommand"];
  onConfirmConnect?: (turnId: string, actionId: string, hostId: string) => void;
  onResolveApproval?: (actionId: string, decision: ApprovalDecision, approval?: ToolActionApproval) => void;
  onCancelDiagnostic?: (actionId: string) => void;
}) {
  const draftTarget = turn.source?.target ?? target;
  const canDraft = draftTarget && sameAssistantTarget(draftTarget, target);
  const draftDescription = canDraft ? `放入命令草稿 · ${draftTarget.label}`
    : draftTarget ? "请切回回复关联的终端" : "当前没有可用的终端";
  const sourceKind = turn.attachmentMeta?.kind ?? turn.source?.kind ?? null;
  const sourceTargetLabel = turn.attachmentMeta?.label ?? turn.source?.label ?? "";
  const foreignRevision = outcome !== undefined && turn.profileRevision !== currentProfileRevision;
  const streamingSlots = outcome === undefined ? (turn.streamingTools ?? []) : [];
  const hasToolItems = Boolean(turn.toolActions?.length || streamingSlots.length);
  const waitingApproval = outcome === undefined && (
    turn.toolActions?.some(action =>
      action.approval && (action.approval.type === "terminal_read" || action.approval.state === "pending"))
    || turn.subagentBoard?.tasks.some(t => t.status === "waiting_approval")
  );
  const runningDiagnostic = outcome === undefined && turn.toolActions?.some(action =>
    action.approval && (action.approval.type !== "terminal_read" && action.approval.state === "running"));
  const runningSubagents = outcome === undefined && turn.subagentBoard?.tasks.some(t => t.status === "running");

  return <article className="ai-assistant-turn">
    <div className="ai-assistant-question">
      <strong className="ui-sr-only">你</strong>
      <p>{turn.question}</p>
      {turn.images && turn.images.length > 0 && <div className="ai-assistant-turn-images">
        {turn.images.map(img => <img key={img.id} className="ai-assistant-turn-thumb" src={img.dataUrl} alt={img.name} title={`${img.name} (${formatImageByteSize(img.byteLength)})`} />)}
      </div>}
      {sourceKind && <div className="ai-assistant-source">
        {attachmentLabel[sourceKind]}{sourceTargetLabel ? ` · ${sourceTargetLabel}` : ""}
      </div>}
    </div>
    <div className="ai-assistant-answer">
      <div className="ai-assistant-answer-heading">
        <strong className="ai-assistant-speaker">助手</strong>
        {outcome !== "complete" && <span>{outcome === "stopped" ? "已停止"
          : outcome === "failed" ? "生成失败"
          : waitingApproval ? "等待人工审批…"
          : runningDiagnostic ? "正在执行只读操作…"
          : runningSubagents ? "正在并行协同子智能体…"
          : "正在生成…"}</span>}
        {foreignRevision && <span className="ai-assistant-foreign-turn">其他配置记录（仅显示）</span>}
      </div>
      {turn.subagentBoard && turn.subagentBoard.tasks.length > 0 && <SubagentBoardView board={turn.subagentBoard} />}
      {hasToolItems && <ul className="ai-assistant-tool-list" aria-label="助手工具操作">
        {turn.toolActions?.map(action => {
          if (outcome === undefined && action.approval) {
            const approval = action.approval;
            if (approval.type === "ssh_diagnostic") {
              const canDraftDiag = Boolean(approval.draftTarget && sameAssistantTarget(approval.draftTarget, target));
              return <li key={action.id} className="ai-assistant-approval-card" role="region" aria-label="工具执行审批">
                {action.agentLabel && <span className="ai-assistant-approval-agent">子智能体：{action.agentLabel}</span>}
                <div className="ai-assistant-approval-header">
                  <strong className="ai-assistant-approval-title">
                    {approval.state === "running" ? "正在执行 · 远端只读诊断" : "待审批 · 远端只读诊断"}
                  </strong>
                  <span className="ai-assistant-approval-target">
                    {approval.hostName}{approval.group ? ` · ${approval.group}` : ""}
                  </span>
                </div>
                {approval.reason && <p className="ai-assistant-approval-reason">{approval.reason}</p>}
                <pre className="ai-assistant-approval-command"><code>{approval.command}</code></pre>
                <p className="ai-assistant-approval-meta">
                  受管 SSH exec · 只读策略已校验 · 超时 {approval.timeoutSec}s · 不写入交互终端
                </p>
                <div className="ai-assistant-approval-actions">
                  {approval.state === "pending" ? <>
                    <Button type="button" size="sm" variant="ghost"
                      onClick={() => onResolveApproval?.(action.id, "reject", approval)}>拒绝</Button>
                    {canDraftDiag && <Button type="button" size="sm" variant="secondary"
                      onClick={() => onResolveApproval?.(action.id, "draft", approval)}>放入命令草稿</Button>}
                    <Button type="button" size="sm" variant="primary"
                      onClick={() => onResolveApproval?.(action.id, "approve", approval)}>批准执行</Button>
                  </> : <Button type="button" size="sm" variant="secondary"
                    onClick={() => onCancelDiagnostic?.(action.id)}>取消执行</Button>}
                </div>
              </li>;
            }
            if (approval.type === "sftp_read") {
              return <li key={action.id} className="ai-assistant-approval-card" role="region" aria-label="工具执行审批">
                {action.agentLabel && <span className="ai-assistant-approval-agent">子智能体：{action.agentLabel}</span>}
                <div className="ai-assistant-approval-header">
                  <strong className="ai-assistant-approval-title">
                    {approval.state === "running" ? "正在读取 · SFTP 远端文件" : "待审批 · 读取 SFTP 远端文件"}
                  </strong>
                  <span className="ai-assistant-approval-target">{approval.hostName}</span>
                </div>
                {approval.reason && <p className="ai-assistant-approval-reason">{approval.reason}</p>}
                <pre className="ai-assistant-approval-command"><code>{approval.path}</code></pre>
                <p className="ai-assistant-approval-meta">SFTP 只读读取 · 最多 8000 字符摘录 · 不修改远端文件</p>
                {approval.state === "pending" && <div className="ai-assistant-approval-actions">
                  <Button type="button" size="sm" variant="ghost"
                    onClick={() => onResolveApproval?.(action.id, "reject", approval)}>拒绝</Button>
                  <Button type="button" size="sm" variant="primary"
                    onClick={() => onResolveApproval?.(action.id, "approve", approval)}>批准读取</Button>
                </div>}
              </li>;
            }
            if (approval.type === "mcp_tool") {
              return <li key={action.id} className="ai-assistant-approval-card" role="region" aria-label="工具执行审批">
                {action.agentLabel && <span className="ai-assistant-approval-agent">子智能体：{action.agentLabel}</span>}
                <div className="ai-assistant-approval-header">
                  <strong className="ai-assistant-approval-title">
                    {approval.state === "running" ? "正在调用 · MCP 扩展工具" : "待审批 · MCP 扩展工具"}
                  </strong>
                  <span className="ai-assistant-approval-target">{approval.serverName} · {approval.toolName}</span>
                </div>
                {approval.description && <p className="ai-assistant-approval-reason">{approval.description}</p>}
                <pre className="ai-assistant-approval-command"><code>{approval.argumentsPreview}</code></pre>
                <p className="ai-assistant-approval-meta">外部受管 MCP 工具 · 需经人工批准后调用 · 支持随时中止</p>
                <div className="ai-assistant-approval-actions">
                  {approval.state === "pending" ? <>
                    <Button type="button" size="sm" variant="ghost"
                      onClick={() => onResolveApproval?.(action.id, "reject", approval)}>拒绝</Button>
                    <Button type="button" size="sm" variant="secondary"
                      onClick={() => onResolveApproval?.(action.id, "allow_session", approval)}>本次会话允许</Button>
                    <Button type="button" size="sm" variant="primary"
                      onClick={() => onResolveApproval?.(action.id, "approve", approval)}>批准执行</Button>
                  </> : <Button type="button" size="sm" variant="secondary"
                    onClick={() => onCancelDiagnostic?.(action.id)}>取消执行</Button>}
                </div>
              </li>;
            }
            return <li key={action.id} className="ai-assistant-approval-card" role="region" aria-label="工具执行审批">
              {action.agentLabel && <span className="ai-assistant-approval-agent">子智能体：{action.agentLabel}</span>}
              <div className="ai-assistant-approval-header">
                <strong className="ai-assistant-approval-title">待审批 · 读取当前终端输出</strong>
                <span className="ai-assistant-approval-target">{approval.targetLabel} · 最近 {approval.lineCount} 行</span>
              </div>
              {approval.reason && <p className="ai-assistant-approval-reason">{approval.reason}</p>}
              <details className="ai-assistant-tool-details">
                <summary>查看待发送的终端摘录（{approval.lineCount} 行）</summary>
                <pre className="ai-assistant-tool-output"><code>{approval.previewText}</code></pre>
              </details>
              {approval.sourceNote && <p className="ai-assistant-approval-meta">{approval.sourceNote}</p>}
              <div className="ai-assistant-approval-actions">
                <Button type="button" size="sm" variant="ghost"
                  onClick={() => onResolveApproval?.(action.id, "reject", approval)}>拒绝</Button>
                <Button type="button" size="sm" variant="primary"
                  onClick={() => onResolveApproval?.(action.id, "approve", approval)}>批准发送</Button>
              </div>
            </li>;
          }

          return <li key={action.id} className="ai-assistant-tool-item" data-tone={action.confirmedSummary ? "success" : action.tone}>
            <div className="ai-assistant-tool-row">
              <span className="ai-assistant-tool-summary">{action.confirmedSummary ?? action.summary}</span>
              {action.confirmConnect && !action.confirmedSummary && onConfirmConnect && <Button type="button" size="sm" variant="secondary"
                onClick={() => onConfirmConnect(turn.id, action.id, action.confirmConnect!.hostId)}>
                连接「{action.confirmConnect.hostName}」
              </Button>}
            </div>
            {action.details && <details className="ai-assistant-tool-details">
              <summary>{action.details.summaryLabel}</summary>
              {action.details.command && <div className="ai-assistant-tool-command-wrap">
                <pre className="ai-assistant-tool-command"><code>$ {action.details.command}</code></pre>
                {outcome === "complete" && onSaveCommand && <div className="ai-assistant-tool-command-actions">
                  <Button type="button" size="sm" variant="ghost"
                    onClick={event => onSaveCommand(action.details!.command!, event.currentTarget)}>保存为指令</Button>
                </div>}
              </div>}
              {action.details.previewText !== undefined && <pre className="ai-assistant-tool-output"><code>{action.details.previewText}</code></pre>}
              {(action.details.stdout !== undefined || action.details.stderr !== undefined) && <>
                {action.details.stdout ? <pre className="ai-assistant-tool-output"><code>{action.details.stdout}</code></pre>
                  : !action.details.stderr && <p className="ai-assistant-tool-empty">（无标准输出）</p>}
                {action.details.stderr && <pre className="ai-assistant-tool-output" data-stream="stderr"><code>{action.details.stderr}</code></pre>}
              </>}
            </details>}
          </li>;
        })}
        {streamingSlots.map(slot => <li key={`streaming-${slot.index}`} className="ai-assistant-tool-item" data-tone="running">
          <div className="ai-assistant-tool-row">
            <span className="ai-assistant-tool-summary">{streamingToolLabel(slot.name)}</span>
          </div>
        </li>)}
      </ul>}
      {turn.answer && <AssistantMarkdown text={turn.answer} allowActions={outcome === "complete"}
        draftDescription={draftDescription}
        onDraft={canDraft && draftTarget ? text => onDraftCommand(text, draftTarget) : undefined}
        onSaveCommand={onSaveCommand ? (text, button) => onSaveCommand(text, button) : undefined} />}
      {outcome === "complete" && turn.truncated && <p className="ai-assistant-truncated" role="status">
        回复已达到长度上限，可输入“继续”接着生成。
      </p>}
    </div>
  </article>;
}

function Conversation({
  sessionId, assistantMode, autoRagEnabled, enabledKnowledgeCount, memorySnapshot, profile, activationEpoch, profileLoading, profileError, switching, draftPresent, activeSessionIdRef,
  hasRecordedTurnRef, activeTurnPresentRef, initialSession, hidden, profilePicker, profileFeedback, visible,
  terminalTarget, sessionInfo, captureTerminal, validateTerminalTarget, onDraftCommand, onSaveCommand, onRunTool, onConfirmConnectHost,
  resolveHostName, pendingAttachment, onConsumePendingAttachment,
}: Pick<Props,
  "visible" | "terminalTarget" | "sessionInfo" | "captureTerminal" | "validateTerminalTarget" | "onDraftCommand" | "onSaveCommand"
  | "onRunTool" | "onConfirmConnectHost" | "resolveHostName" | "pendingAttachment" | "onConsumePendingAttachment"
> & {
  sessionId: string;
  assistantMode: AssistantMode;
  autoRagEnabled: boolean;
  enabledKnowledgeCount: number;
  memorySnapshot: AssistantMemorySnapshot;
  profile: AssistantProfile;
  activationEpoch: AssistantActivation["epoch"];
  profileLoading: boolean;
  profileError: string;
  switching: boolean;
  draftPresent: RefObject<boolean>;
  activeSessionIdRef: RefObject<string | null>;
  hasRecordedTurnRef: RefObject<boolean>;
  activeTurnPresentRef: RefObject<boolean>;
  initialSession: AssistantHistorySessionDetail | null;
  hidden: boolean;
  profilePicker: ReactNode;
  profileFeedback: ReactNode;
}) {
  const sessionIdRef = useRef<string>(sessionId);
  const [turns, setTurns] = useState<Array<DisplayTurn & { outcome: TurnOutcome }>>(() =>
    (initialSession?.turns ?? []).map(stored => {
      const subagentBoard = restoreSubagentBoard(stored.subagentBoard);
      return {
        id: stored.id,
        question: stored.question,
        answer: stored.answer,
        outcome: stored.outcome,
        truncated: stored.truncated,
        attachedTerminal: stored.attachedTerminal,
        profileRevision: stored.profileRevision,
        source: null,
        attachmentMeta: stored.attachedTerminal && stored.attachmentKind
          ? { kind: stored.attachmentKind, label: stored.attachmentLabel ?? "" }
          : null,
        toolActions: stored.toolAudit?.map(entry => ({
          id: entry.id,
          summary: entry.summary,
          tone: entry.tone,
          ...(entry.command ? { details: { summaryLabel: "查看当时诊断命令", command: entry.command } } : {}),
        })),
        ...(subagentBoard ? { subagentBoard } : {}),
      };
    }),
  );
  const [pending, setPending] = useState<DisplayTurn | null>(null);
  const [question, setQuestion] = useState("");
  const [attachment, setAttachment] = useState<AttachmentPreview | null>(null);
  const [images, setImages] = useState<AssistantImageAttachment[]>([]);
  const [dismissedInfoKey, setDismissedInfoKey] = useState<string | null>(null);
  const [slashMenuForcedOpen, setSlashMenuForcedOpen] = useState(false);
  const [slashDismissedInput, setSlashDismissedInput] = useState<string | null>(null);
  const [activeSlashIndex, setActiveSlashIndex] = useState(0);
  const [error, setError] = useState("");
  const [scopeError, setScopeError] = useState("");
  const active = useRef<ActiveRequest | null>(null);
  const latestRequestId = useRef<string | null>(null);
  const imagesRef = useRef<AssistantImageAttachment[]>([]);
  imagesRef.current = images;
  const approvalResolversRef = useRef<Map<string, (choice: ApprovalDecision | "aborted") => void>>(new Map());
  const diagnosticCancelsRef = useRef<Map<string, () => void>>(new Map());
  const sessionTrustedMcpToolsRef = useRef<Set<string>>(new Set());
  const localFileInputRef = useRef<HTMLInputElement>(null);
  const imageFileInputRef = useRef<HTMLInputElement>(null);
  const editorInputRef = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followReply = useRef(true);
  const leadingSlashQuery = extractLeadingSlashQuery(question);
  const autoSlashOpen = !pending && leadingSlashQuery !== null && slashDismissedInput !== question;
  const slashQuery = autoSlashOpen ? leadingSlashQuery : (slashMenuForcedOpen && !pending ? "" : null);
  const slashOptions = slashQuery !== null ? filterSlashTemplates(slashQuery, memorySnapshot.templates) : [];
  const slashMenuOpen = slashQuery !== null && slashOptions.length > 0;
  const safeSlashIndex = slashOptions.length > 0 ? Math.min(activeSlashIndex, slashOptions.length - 1) : 0;
  const slashListboxId = `ai-slash-listbox-${sessionId}`;
  const slashOptionId = (cmd: string) => `ai-slash-opt-${sessionId}-${cmd}`;
  const activeSlashOptionId = slashMenuOpen && slashOptions[safeSlashIndex]
    ? slashOptionId(slashOptions[safeSlashIndex].command)
    : undefined;
  const stale = attachment !== null && attachment.target !== null && !sameAssistantTarget(attachment.target, terminalTarget);
  const profileIssue = profileError || scopeError;
  const profileUnavailable = profileLoading || !!profileIssue;
  const sendLabel = pending ? "停止生成" : "发送给助手";
  const hasDraft = !pending && (!!question.trim() || attachment !== null || images.length > 0);
  const sessionInfoKey = sessionInfo
    ? `${sessionInfo.target.sessionId}:${sessionInfo.target.attempt}:${sessionInfo.target.paneId ?? ""}`
    : "";
  const sessionInfoText = formatAssistantSessionInfo(sessionInfo);
  const sessionInfoDismissed = Boolean(sessionInfoKey && dismissedInfoKey === sessionInfoKey);
  const activeSessionInfoText = sessionInfoText && !sessionInfoDismissed ? sessionInfoText : "";

  useLayoutEffect(() => {
    activeSessionIdRef.current = sessionIdRef.current;
    hasRecordedTurnRef.current = Boolean(initialSession?.turns.length);
    return () => {
      if (activeSessionIdRef.current === sessionIdRef.current) activeSessionIdRef.current = null;
      hasRecordedTurnRef.current = false;
      activeTurnPresentRef.current = false;
    };
  }, [activeSessionIdRef, hasRecordedTurnRef, activeTurnPresentRef, initialSession]);

  useLayoutEffect(() => {
    activeTurnPresentRef.current = turns.length > 0 || pending !== null;
  }, [activeTurnPresentRef, turns.length, pending]);

  useLayoutEffect(() => {
    draftPresent.current = hasDraft;
    return () => { draftPresent.current = false; };
  }, [draftPresent, hasDraft]);

  useLayoutEffect(() => () => {
    const request = active.current;
    active.current = null;
    latestRequestId.current = null;
    if (request) {
      const ids = [...request.activeRequestIds];
      for (const abortFn of [...request.abortCallbacks]) abortFn();
      for (const reqId of ids) {
        void cancelRequest(reqId).catch(() => undefined);
      }
    }
    approvalResolversRef.current.clear();
    diagnosticCancelsRef.current.clear();
  }, []);

  useLayoutEffect(() => {
    const view = transcript.current;
    if (visible && !hidden && view && followReply.current) view.scrollTop = view.scrollHeight;
  }, [visible, hidden, pending, turns]);

  useEffect(() => {
    if (!pendingAttachment) return;
    onConsumePendingAttachment?.(pendingAttachment.id);
    if (active.current) {
      setError("助手正在生成回复，请停止或等待完成后再附加终端内容。");
      return;
    }
    setAttachment(pendingAttachment.attachment);
    setError("");
  }, [pendingAttachment, onConsumePendingAttachment]);

  useEffect(() => {
    setActiveSlashIndex(0);
  }, [slashQuery]);

  function applySlashTemplate(template: SlashTemplateOption) {
    const replaceWholeInput = leadingSlashQuery !== null || !question.trim();
    const rawNext = replaceWholeInput
      ? template.prompt
      : `${question.replace(/\s+$/u, "")}\n${template.prompt}`;
    let nextText = rawNext.slice(0, assistantQuestionLimit);
    if (rawNext.length > assistantQuestionLimit) {
      const lastCode = nextText.charCodeAt(nextText.length - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        nextText = nextText.slice(0, -1);
      }
    }
    setQuestion(nextText);
    setSlashMenuForcedOpen(false);
    setSlashDismissedInput(null);
    setActiveSlashIndex(0);
    setError("");
    editorInputRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      const input = editorInputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      const end = input.value.length;
      input.setSelectionRange(end, end);
    });
  }

  function toggleSlashTemplateMenu() {
    if (pending) return;
    if (slashMenuOpen) {
      setSlashMenuForcedOpen(false);
      if (leadingSlashQuery !== null) {
        if (question === "/") setQuestion("");
        else setSlashDismissedInput(question);
      }
      editorInputRef.current?.focus({ preventScroll: true });
      return;
    }
    setActiveSlashIndex(0);
    setSlashDismissedInput(null);
    if (!question.trim()) {
      setSlashMenuForcedOpen(false);
      setQuestion("/");
    } else if (leadingSlashQuery === null) {
      setSlashMenuForcedOpen(true);
    }
    editorInputRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      const input = editorInputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      const end = input.value.length;
      input.setSelectionRange(end, end);
    });
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!slashMenuOpen || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const nextIdx = (safeSlashIndex + 1) % slashOptions.length;
      setActiveSlashIndex(nextIdx);
      const nextCmd = slashOptions[nextIdx]?.command;
      if (nextCmd) document.getElementById(slashOptionId(nextCmd))?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const nextIdx = (safeSlashIndex + slashOptions.length - 1) % slashOptions.length;
      setActiveSlashIndex(nextIdx);
      const nextCmd = slashOptions[nextIdx]?.command;
      if (nextCmd) document.getElementById(slashOptionId(nextCmd))?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (
      (event.key === "Enter" || event.key === "Tab")
      && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
    ) {
      const selected = slashOptions[safeSlashIndex];
      if (selected) {
        event.preventDefault();
        applySlashTemplate(selected);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setSlashMenuForcedOpen(false);
      if (leadingSlashQuery !== null) {
        setSlashDismissedInput(question);
      }
    }
  }

  function readTerminal(kind: "selection" | "tail") {
    if (active.current) return;
    setError("");
    try {
      const captured = captureTerminal(kind);
      const text = assistantSummary(captured.text);
      if (!text.trim()) throw new Error(kind === "selection" ? "请先在当前终端选择文本。" : "当前终端没有可用的文本摘录。");
      setAttachment({ ...captured, text, kind });
    } catch (reason) {
      setError(assistantErrorText(reason));
    }
  }

  async function addImageFiles(files: readonly File[]) {
    if (!files.length) return;
    if (active.current) {
      setError("助手正在生成回复，请停止或等待完成后再添加图片。");
      return;
    }
    setError("");
    const snapshot = [...imagesRef.current];
    let runningBytes = snapshot.reduce((sum, item) => sum + item.byteLength, 0);
    try {
      const preparedBatch: AssistantImageAttachment[] = [];
      for (const file of files) {
        if (snapshot.length + preparedBatch.length >= assistantMaxImageCount) {
          throw new Error("单次提问最多附加 4 张图片。");
        }
        if (file.size === 0) {
          throw new Error("所选图片文件为空。");
        }
        if (file.size > assistantMaxSingleImageBytes) {
          throw new Error("单张图片超过 4 MB 上限，请压缩或裁剪后再添加。");
        }
        if (runningBytes + file.size > assistantMaxTotalImageBytes) {
          throw new Error("单次附加图片总大小超过 8 MB 上限。");
        }
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        if (active.current) return;
        const prepared = prepareAssistantImageAttachment(
          file.name,
          rawBytes,
          snapshot.length + preparedBatch.length,
          runningBytes,
        );
        preparedBatch.push(prepared);
        runningBytes += prepared.byteLength;
      }
      if (active.current || !preparedBatch.length) return;
      const nextImages = [...imagesRef.current];
      let verifyBytes = nextImages.reduce((sum, item) => sum + item.byteLength, 0);
      for (const item of preparedBatch) {
        if (nextImages.length >= assistantMaxImageCount) {
          throw new Error("单次提问最多附加 4 张图片。");
        }
        if (verifyBytes + item.byteLength > assistantMaxTotalImageBytes) {
          throw new Error("单次附加图片总大小超过 8 MB 上限。");
        }
        nextImages.push(item);
        verifyBytes += item.byteLength;
      }
      imagesRef.current = nextImages;
      setImages(nextImages);
    } catch (reason) {
      setError(assistantErrorText(reason));
    }
  }

  async function handleImageFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (!selected.length) return;
    await addImageFiles(selected);
  }

  function handleEditorPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (event.clipboardData?.getData("text/plain")) return;
    const pastedFiles: File[] = [];
    const items = event.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) pastedFiles.push(file);
        }
      }
    }
    if (pastedFiles.length === 0 && event.clipboardData?.files?.length) {
      for (const file of Array.from(event.clipboardData.files)) {
        if (file.type.startsWith("image/")) pastedFiles.push(file);
      }
    }
    if (pastedFiles.length === 0) return;
    event.preventDefault();
    void addImageFiles(pastedFiles);
  }

  async function handleLocalFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || active.current) return;
    if (isImageFileName(file.name)) {
      await addImageFiles([file]);
      return;
    }
    if (file.size > 0) {
      const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
      if (active.current) return;
      if (detectAssistantImageMimeType(head) !== null) {
        await addImageFiles([file]);
        return;
      }
    }
    setError("");
    try {
      const richDoc = isBinaryOfficeOrPdfFileName(file.name);
      const byteLimit = richDoc ? assistantRichDocumentLimitBytes : assistantLocalFileLimitBytes;
      if (file.size > byteLimit) {
        throw new Error(
          richDoc
            ? "PDF / Office 文档超过 16 MB 上限，请拆分后再添加。"
            : "文本文件超过 512 KB 上限，请截取关键片段或导入本地知识库。",
        );
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (active.current) return;
      const excerpt = richDoc && isTauri()
        ? await extractAssistantDocumentAttachment(file.name, bytes)
        : extractLocalTextFileExcerpt(file.name, bytes);
      if (active.current) return;
      setAttachment({
        kind: "local-file",
        target: null,
        label: excerpt.label,
        text: excerpt.text,
        sourceNote: excerpt.sourceNote,
      });
    } catch (reason) {
      setError(assistantErrorText(reason));
    }
  }

  function finish(request: ActiveRequest, outcome: TurnOutcome, message = "", persist = true) {
    if (active.current !== request) return;
    active.current = null;
    setPending(null);
    const finalized: DisplayTurn & { outcome: TurnOutcome } = { ...request.turn, outcome };
    setTurns(previous => [...previous.slice(1 - transcriptTurnLimit), finalized]);
    if (outcome === "complete") {
      setQuestion("");
      setSlashMenuForcedOpen(false);
      setSlashDismissedInput(null);
      setAttachment(null);
      imagesRef.current = [];
      setImages([]);
      setDismissedInfoKey(null);
    }
    setError(message);
    if (persist && isTauri() && finalized.question.trim()) {
      const currentSessionId = sessionIdRef.current;
      const toolAudit: AssistantToolAuditEntry[] | undefined = finalized.toolActions?.length
        ? finalized.toolActions.map(action => ({
            id: action.id,
            summary: action.confirmedSummary ?? action.summary,
            tone: action.confirmedSummary
              ? "success"
              : action.tone === "running"
                ? "neutral"
                : action.tone,
            ...(action.details?.command ? { command: action.details.command } : {}),
          }))
        : undefined;
      const subagentBoard = toStoredSubagentBoard(finalized.subagentBoard);
      const finalizedMeta = finalized.attachmentMeta
        ?? (finalized.source ? { kind: finalized.source.kind, label: finalized.source.label } : null);
      void recordAssistantHistoryTurn({
        sessionId: currentSessionId,
        turnId: finalized.id,
        question: finalized.question,
        answer: finalized.answer,
        outcome,
        truncated: Boolean(finalized.truncated),
        profileId: profile.id,
        profileRevision: finalized.profileRevision,
        attachedTerminal: finalized.attachedTerminal,
        attachmentKind: finalizedMeta?.kind ?? null,
        attachmentLabel: finalizedMeta?.label || null,
        ...(toolAudit ? { toolAudit } : {}),
        ...(subagentBoard ? { subagentBoard } : {}),
      }).then(saved => {
        if (saved && activeSessionIdRef.current === currentSessionId) hasRecordedTurnRef.current = true;
      }, () => undefined);
    }
  }

  function runningToolLabel(name: string): string {
    if (name === "dispatch_subagents") return "正在并行协调子智能体执行子任务…";
    if (name === "retry_subagent_task") return "正在执行子智能体失败恢复重试…";
    if (name === "list_ssh_hosts") return "正在检索 SSH 主机列表…";
    if (name === "get_workbench_status") return "正在读取工作台状态…";
    if (name === "search_saved_commands") return "正在检索常用指令库…";
    if (name === "search_knowledge_base") return "正在检索本地知识库…";
    if (name === "read_knowledge_document") return "正在读取知识库文档…";
    if (name === "connect_ssh_host") return "正在打开 SSH 主机连接…";
    if (name === "read_active_terminal_output") return "正在准备终端摘录审批…";
    if (name === "read_sftp_file") return "正在准备 SFTP 文件读取审批…";
    if (name === "run_ssh_diagnostic") return "正在校验远端只读诊断命令…";
    if (name.startsWith("mcp__")) return `正在准备 MCP 工具调用：${mcpWireToolDisplayName(name)}…`;
    return `正在执行 ${name}…`;
  }

  function waitForUserApproval(stream: ActiveRequest, actionId: string): Promise<ApprovalDecision | "aborted"> {
    return new Promise(resolve => {
      const abortFn = () => done("aborted");
      const done = (choice: ApprovalDecision | "aborted") => {
        approvalResolversRef.current.delete(actionId);
        stream.abortCallbacks.delete(abortFn);
        resolve(choice);
      };
      approvalResolversRef.current.set(actionId, done);
      stream.abortCallbacks.add(abortFn);
    });
  }

  function handleResolveApproval(actionId: string, decision: ApprovalDecision, approval?: ToolActionApproval) {
    const pendingResolver = approvalResolversRef.current.get(actionId);
    if (!pendingResolver) return;
    if (decision === "draft" && approval?.type === "ssh_diagnostic") {
      if (!approval.draftTarget || !sameAssistantTarget(approval.draftTarget, terminalTarget)) {
        setError("当前终端已切换或断开，请切回对应主机终端后再放入命令草稿。");
        return;
      }
      try {
        onDraftCommand(approval.command, approval.draftTarget);
      } catch (reason) {
        setError(assistantErrorText(reason));
        return;
      }
    }
    setError("");
    pendingResolver(decision);
  }

  function handleCancelDiagnostic(actionId: string) {
    diagnosticCancelsRef.current.get(actionId)?.();
  }

  async function runModelStream(
    stream: ActiveRequest,
    stepRequestId: string,
    stepMessages: AssistantRequestMessage[],
    enableTools: boolean,
    agentRole: AssistantAgentRole | undefined,
    callbacks: {
      onDelta(text: string): void;
      onToolCallDelta?(slot: StreamingToolSlot): void;
      onSettled?(): void;
    },
  ): Promise<{ stepText: string; toolCalls: AssistantToolCall[]; truncated: boolean } | null> {
    if (active.current !== stream) return null;
    let stepText = "";
    let stepToolCalls: AssistantToolCall[] = [];
    let stepTruncated = false;
    let channelDone = false;
    let invokeResolved = false;
    let aborted = false;
    let settleStep: (() => void) | null = null;
    const bothDone = new Promise<void>(resolve => { settleStep = resolve; });
    const checkDone = () => {
      if (channelDone && invokeResolved) settleStep?.();
    };
    const abortThisStep = () => {
      aborted = true;
      settleStep?.();
    };

    const onEvent = new Channel<StreamEvent>(event => {
      if (aborted || active.current !== stream || !stream.activeRequestIds.has(stepRequestId)) return;
      if (event.type === "delta") {
        stepText += event.text;
        callbacks.onDelta(stepText);
      } else if (event.type === "toolCallDelta") {
        callbacks.onToolCallDelta?.({ index: event.index, id: event.id, name: event.name });
      } else if (event.type === "toolCalls") {
        stepToolCalls = event.calls;
      } else if (event.type === "done") {
        stepTruncated = Boolean(event.truncated);
        channelDone = true;
        checkDone();
      }
    });

    stream.activeRequestIds.add(stepRequestId);
    stream.abortCallbacks.add(abortThisStep);
    latestRequestId.current = stepRequestId;
    try {
      await invoke<void>("assistant_chat_stream", {
        request: {
          requestId: stepRequestId,
          profileId: profile.id,
          revision: profile.connectionRevision,
          activationEpoch,
          messages: stepMessages,
          ...(enableTools ? { enableTools: true } : {}),
          ...(agentRole ? { agentRole } : {}),
        },
        onEvent,
      });
      if (aborted || active.current !== stream) return null;
      invokeResolved = true;
      checkDone();
      await bothDone;
      if (aborted || active.current !== stream) return null;
      callbacks.onSettled?.();
      return { stepText, toolCalls: stepToolCalls, truncated: stepTruncated };
    } finally {
      stream.activeRequestIds.delete(stepRequestId);
      stream.abortCallbacks.delete(abortThisStep);
    }
  }

  async function runStep(
    stream: ActiveRequest,
    stepRequestId: string,
    stepMessages: AssistantRequestMessage[],
    enableTools: boolean,
    agentRole?: AssistantAgentRole,
  ): Promise<{ stepText: string; toolCalls: AssistantToolCall[]; truncated: boolean } | null> {
    const baseAnswer = stream.turn.answer;
    const prefix = baseAnswer && !baseAnswer.endsWith("\n") ? `${baseAnswer}\n\n` : baseAnswer;
    stream.currentRequestId = stepRequestId;
    return runModelStream(stream, stepRequestId, stepMessages, enableTools, agentRole, {
      onDelta(accumulatedStepText) {
        stream.turn = { ...stream.turn, answer: prefix + accumulatedStepText };
        setPending(stream.turn);
      },
      onToolCallDelta(nextSlot) {
        const currentSlots = stream.turn.streamingTools ?? [];
        const streamingTools = currentSlots.some(slot => slot.index === nextSlot.index)
          ? currentSlots.map(slot => slot.index === nextSlot.index ? nextSlot : slot)
          : [...currentSlots, nextSlot];
        stream.turn = { ...stream.turn, streamingTools };
        setPending(stream.turn);
      },
      onSettled() {
        if (stream.turn.streamingTools?.length) {
          stream.turn = { ...stream.turn, streamingTools: undefined };
          setPending(stream.turn);
        }
      },
    });
  }

  function upsertToolBadge(stream: ActiveRequest, badge: ToolActionBadge) {
    const existing = stream.turn.toolActions ?? [];
    const found = existing.some(item => item.id === badge.id);
    stream.turn = {
      ...stream.turn,
      toolActions: found
        ? existing.map(item => item.id === badge.id ? badge : item)
        : [...existing, badge],
    };
    setPending(stream.turn);
  }

  function removeToolBadge(stream: ActiveRequest, badgeId: string) {
    stream.turn = {
      ...stream.turn,
      toolActions: (stream.turn.toolActions ?? []).filter(item => item.id !== badgeId),
    };
    setPending(stream.turn);
  }

  function updateSubagentBoard(
    stream: ActiveRequest,
    updater: (board: SubagentBoardState) => SubagentBoardState,
  ) {
    const current = stream.turn.subagentBoard ?? { planSummary: "", tasks: [] };
    stream.turn = { ...stream.turn, subagentBoard: updater(current) };
    setPending(stream.turn);
  }

  function updateSubagentTask(
    stream: ActiveRequest,
    taskId: string,
    updater: (task: SubagentTaskItem) => SubagentTaskItem,
  ) {
    updateSubagentBoard(stream, board => ({
      ...board,
      tasks: board.tasks.map(task => task.taskId === taskId ? updater(task) : task),
    }));
  }

  async function executeSingleToolCall(
    stream: ActiveRequest,
    call: AssistantToolCall,
    badgeId: string,
    attachedTerminal: boolean,
    options?: {
      subagent?: { roleLabel: string; agentLabel: string; onWaitingApproval(waiting: boolean): void };
    },
  ): Promise<{ resultJson: string; summary: string; tone: "neutral" | "success" | "warning" } | null> {
    if (!onRunTool || active.current !== stream) return null;
    const subagent = options?.subagent;
    const prefixSummary = (text: string) => (subagent ? `[${subagent.roleLabel}] ${text}` : text);

    if (!subagent) {
      upsertToolBadge(stream, {
        id: badgeId,
        summary: runningToolLabel(call.name),
        tone: "running",
      });
    }

    let executed: AssistantToolExecution;
    try {
      executed = await onRunTool(call, { attachedTerminal });
    } catch (reason) {
      const errText = assistantErrorText(reason);
      executed = {
        kind: "immediate",
        resultJson: encodeAssistantToolJson({ ok: false, error: errText }),
        summary: `工具执行失败：${errText}`,
        tone: "warning",
      };
    }
    if (active.current !== stream) return null;

    if (executed.kind === "approve_terminal_read") {
      upsertToolBadge(stream, {
        id: badgeId,
        agentLabel: subagent?.agentLabel,
        summary: prefixSummary(`待审批 · 读取当前终端输出：${executed.targetLabel}`),
        tone: "running",
        approval: {
          type: "terminal_read",
          targetLabel: executed.targetLabel,
          lineCount: executed.lineCount,
          reason: executed.reason,
          previewText: executed.previewText,
          sourceNote: executed.sourceNote,
        },
      });
      subagent?.onWaitingApproval(true);
      followReply.current = true;
      const decision = await waitForUserApproval(stream, badgeId);
      subagent?.onWaitingApproval(false);
      if (decision === "aborted" || active.current !== stream) return null;
      if (decision === "approve") {
        const cleanSummary = `已读取终端输出：${executed.targetLabel}（${executed.lineCount} 行）`;
        upsertToolBadge(stream, {
          id: badgeId,
          summary: prefixSummary(cleanSummary),
          tone: "success",
          details: {
            summaryLabel: `查看已发送的终端摘录（${executed.lineCount} 行）`,
            previewText: executed.previewText,
          },
        });
        return {
          summary: cleanSummary,
          tone: "success",
          resultJson: encodeAssistantToolJson({
            ok: true,
            target: executed.targetLabel,
            lineCount: executed.lineCount,
            ...(executed.sourceNote ? { sourceNote: executed.sourceNote } : {}),
            output: executed.previewText,
          }),
        };
      }
      const rejectedSummary = `已拒绝读取终端输出：${executed.targetLabel}`;
      upsertToolBadge(stream, {
        id: badgeId,
        summary: prefixSummary(rejectedSummary),
        tone: "warning",
      });
      return {
        summary: rejectedSummary,
        tone: "warning",
        resultJson: encodeAssistantToolJson({
          ok: false,
          status: "rejected_by_user",
          message: "用户拒绝发送当前终端输出，请根据已有信息回答或提示用户手动选择文本附加。",
        }),
      };
    }

    if (executed.kind === "approve_sftp_read") {
      const sftpApproval: Extract<ToolActionApproval, { type: "sftp_read" }> = {
        type: "sftp_read",
        state: "pending",
        hostName: executed.hostName,
        path: executed.path,
        reason: executed.reason,
      };
      upsertToolBadge(stream, {
        id: badgeId,
        agentLabel: subagent?.agentLabel,
        summary: prefixSummary(`待审批 · 读取 SFTP 文件：${executed.hostName}:${executed.path}`),
        tone: "running",
        approval: sftpApproval,
      });
      subagent?.onWaitingApproval(true);
      followReply.current = true;
      const decision = await waitForUserApproval(stream, badgeId);
      subagent?.onWaitingApproval(false);
      if (decision === "aborted" || active.current !== stream) return null;
      if (decision !== "approve") {
        const rejectedSummary = `已拒绝读取 SFTP 文件：${executed.hostName}:${executed.path}`;
        upsertToolBadge(stream, {
          id: badgeId,
          summary: prefixSummary(rejectedSummary),
          tone: "warning",
        });
        return {
          summary: rejectedSummary,
          tone: "warning",
          resultJson: encodeAssistantToolJson({
            ok: false,
            status: "rejected_by_user",
            path: executed.path,
            message: "用户拒绝读取该 SFTP 远端文件，请勿重复请求同一路径。",
          }),
        };
      }
      upsertToolBadge(stream, {
        id: badgeId,
        agentLabel: subagent?.agentLabel,
        summary: prefixSummary(`正在读取 SFTP 文件：${executed.hostName}:${executed.path}…`),
        tone: "running",
        approval: { ...sftpApproval, state: "running" },
      });
      try {
        const readResult = await executed.readFile();
        if (active.current !== stream) return null;
        const okSummary = `已读取 SFTP 文件：${executed.hostName}:${executed.path}`;
        upsertToolBadge(stream, {
          id: badgeId,
          summary: prefixSummary(okSummary),
          tone: "success",
          details: {
            summaryLabel: `查看已读取的文件内容${readResult.sourceNote ? "（已截取）" : ""}`,
            previewText: readResult.text,
          },
        });
        return {
          summary: okSummary,
          tone: "success",
          resultJson: encodeAssistantToolJson({
            ok: true,
            hostName: executed.hostName,
            path: executed.path,
            ...(readResult.sourceNote ? { sourceNote: readResult.sourceNote } : {}),
            content: readResult.text,
          }),
        };
      } catch (reason) {
        if (active.current !== stream) return null;
        const errMsg = assistantErrorText(reason);
        const failSummary = `读取 SFTP 文件失败：${errMsg}`;
        upsertToolBadge(stream, {
          id: badgeId,
          summary: prefixSummary(failSummary),
          tone: "warning",
        });
        return {
          summary: failSummary,
          tone: "warning",
          resultJson: encodeAssistantToolJson({
            ok: false,
            path: executed.path,
            error: errMsg,
          }),
        };
      }
    }

    if (executed.kind === "approve_ssh_diagnostic") {
      const approvalInfo: Extract<ToolActionApproval, { type: "ssh_diagnostic" }> = {
        type: "ssh_diagnostic",
        state: "pending",
        hostId: executed.hostId,
        hostName: executed.hostName,
        group: executed.group,
        command: executed.command,
        reason: executed.reason,
        timeoutSec: executed.timeoutSec,
        draftTarget: executed.draftTarget,
      };
      upsertToolBadge(stream, {
        id: badgeId,
        agentLabel: subagent?.agentLabel,
        summary: prefixSummary(`待审批 · 远端只读诊断：${executed.hostName}`),
        tone: "running",
        approval: approvalInfo,
      });
      subagent?.onWaitingApproval(true);
      followReply.current = true;
      const decision = await waitForUserApproval(stream, badgeId);
      subagent?.onWaitingApproval(false);
      if (decision === "aborted" || active.current !== stream) return null;

      if (decision === "draft") {
        const draftSummary = `已放入命令草稿：${executed.hostName}`;
        upsertToolBadge(stream, {
          id: badgeId,
          summary: prefixSummary(draftSummary),
          tone: "neutral",
          details: { summaryLabel: "查看诊断命令", command: executed.command },
        });
        return {
          summary: draftSummary,
          tone: "neutral",
          resultJson: encodeAssistantToolJson({
            ok: false,
            status: "moved_to_draft",
            hostId: executed.hostId,
            hostName: executed.hostName,
            command: executed.command,
            message: "用户选择将该命令放入交互终端的命令草稿自行核对执行，无需重复发起执行。",
          }),
        };
      }

      if (decision === "reject") {
        const rejectSummary = `已拒绝远端诊断：${executed.hostName}`;
        upsertToolBadge(stream, {
          id: badgeId,
          summary: prefixSummary(rejectSummary),
          tone: "warning",
          details: { summaryLabel: "查看已拒绝的命令", command: executed.command },
        });
        return {
          summary: rejectSummary,
          tone: "warning",
          resultJson: encodeAssistantToolJson({
            ok: false,
            status: "rejected_by_user",
            hostId: executed.hostId,
            hostName: executed.hostName,
            command: executed.command,
            message: "用户拒绝了本次远端诊断命令执行，请勿重复发起相同命令。",
          }),
        };
      }

      upsertToolBadge(stream, {
        id: badgeId,
        agentLabel: subagent?.agentLabel,
        summary: prefixSummary(`正在远端执行诊断：${executed.hostName}…`),
        tone: "running",
        approval: { ...approvalInfo, state: "running" },
      });
      const execAbort = new AbortController();
      const abortExec = () => execAbort.abort();
      diagnosticCancelsRef.current.set(badgeId, abortExec);
      stream.abortCallbacks.add(abortExec);
      let diagResult: DiagnosticExecResult;
      try {
        diagResult = await executed.execute(execAbort.signal);
      } finally {
        diagnosticCancelsRef.current.delete(badgeId);
        stream.abortCallbacks.delete(abortExec);
      }
      if (active.current !== stream) return null;

      const okZero = diagResult.reason === "completed" && diagResult.exitCode === 0;
      const summary = okZero
        ? `已执行远端诊断：${executed.hostName}（退出码 0）`
        : diagResult.reason === "completed"
          ? `远端诊断已结束：${executed.hostName}（退出码 ${diagResult.exitCode ?? "未知"}）`
          : diagResult.reason === "timedOut"
            ? `远端诊断超时（${executed.timeoutSec}s）：${executed.hostName}`
            : diagResult.reason === "cancelled"
              ? `已取消远端诊断：${executed.hostName}`
              : `远端诊断失败：${executed.hostName}${diagResult.message ? `（${diagResult.message}）` : ""}`;
      const tone = okZero ? "success" : "warning";
      upsertToolBadge(stream, {
        id: badgeId,
        summary: prefixSummary(summary),
        tone,
        details: {
          summaryLabel: `查看命令与输出${diagResult.truncated ? "（已截断）" : ""}`,
          command: executed.command,
          stdout: diagResult.stdout,
          stderr: diagResult.stderr,
        },
      });
      return {
        summary,
        tone,
        resultJson: encodeAssistantToolJson({
          ok: diagResult.reason === "completed",
          status: diagResult.reason,
          hostId: executed.hostId,
          hostName: executed.hostName,
          command: executed.command,
          exitCode: diagResult.exitCode,
          stdout: diagResult.stdout,
          stderr: diagResult.stderr,
          truncated: diagResult.truncated,
          ...(diagResult.message ? { message: diagResult.message } : {}),
        }),
      };
    }

    if (executed.kind === "approve_mcp_tool") {
      const trustKey = `${executed.serverId}:${executed.toolName}`;
      const mcpApproval: Extract<ToolActionApproval, { type: "mcp_tool" }> = {
        type: "mcp_tool",
        state: "pending",
        serverName: executed.serverName,
        toolName: executed.toolName,
        description: executed.description,
        argumentsPreview: executed.argumentsPreview,
      };

      if (!sessionTrustedMcpToolsRef.current.has(trustKey)) {
        upsertToolBadge(stream, {
          id: badgeId,
          agentLabel: subagent?.agentLabel,
          summary: prefixSummary(`待审批 · MCP 工具：${executed.serverName} · ${executed.toolName}`),
          tone: "running",
          approval: mcpApproval,
        });
        subagent?.onWaitingApproval(true);
        followReply.current = true;
        const decision = await waitForUserApproval(stream, badgeId);
        subagent?.onWaitingApproval(false);
        if (decision === "aborted" || active.current !== stream) return null;

        if (decision === "reject" || (decision !== "approve" && decision !== "allow_session")) {
          const rejectSummary = `已拒绝 MCP 工具：${executed.serverName} · ${executed.toolName}`;
          upsertToolBadge(stream, {
            id: badgeId,
            summary: prefixSummary(rejectSummary),
            tone: "warning",
            details: {
              summaryLabel: "查看已拒绝的调用参数",
              previewText: executed.argumentsPreview,
            },
          });
          return {
            summary: rejectSummary,
            tone: "warning",
            resultJson: encodeAssistantToolJson({
              ok: false,
              status: "rejected_by_user",
              serverName: executed.serverName,
              toolName: executed.toolName,
              message: "用户拒绝了本次外部 MCP 工具调用，请勿重复发起相同调用。",
            }),
          };
        }
        if (decision === "allow_session") {
          sessionTrustedMcpToolsRef.current.add(trustKey);
        }
      }

      upsertToolBadge(stream, {
        id: badgeId,
        agentLabel: subagent?.agentLabel,
        summary: prefixSummary(`正在调用 MCP 工具：${executed.serverName} · ${executed.toolName}…`),
        tone: "running",
        approval: { ...mcpApproval, state: "running" },
      });
      const mcpAbort = new AbortController();
      const abortMcp = () => mcpAbort.abort();
      diagnosticCancelsRef.current.set(badgeId, abortMcp);
      stream.abortCallbacks.add(abortMcp);
      try {
        const mcpRes = await executed.execute(mcpAbort.signal);
        if (active.current !== stream) return null;

        const detailText = `调用参数:\n${executed.argumentsPreview}\n\n返回结果:\n${mcpRes.output}`;
        const mcpSummary = mcpRes.isError
          ? `MCP 工具返回错误：${executed.serverName} · ${executed.toolName}`
          : `已调用 MCP 工具：${executed.serverName} · ${executed.toolName}`;
        const tone = mcpRes.isError ? "warning" : "success";
        upsertToolBadge(stream, {
          id: badgeId,
          summary: prefixSummary(mcpSummary),
          tone,
          details: {
            summaryLabel: `查看调用参数与返回结果${mcpRes.truncated ? "（已截断）" : ""}`,
            previewText: detailText,
          },
        });
        return {
          summary: mcpSummary,
          tone,
          resultJson: encodeAssistantToolJson({
            ok: !mcpRes.isError,
            serverName: executed.serverName,
            toolName: executed.toolName,
            truncated: mcpRes.truncated,
            output: mcpRes.output,
          }),
        };
      } catch (reason) {
        if (active.current !== stream) return null;
        const errMsg = assistantErrorText(reason);
        const failSummary = `调用 MCP 工具失败：${executed.serverName} · ${executed.toolName}（${errMsg}）`;
        upsertToolBadge(stream, {
          id: badgeId,
          summary: prefixSummary(failSummary),
          tone: "warning",
          details: {
            summaryLabel: "查看调用参数",
            previewText: executed.argumentsPreview,
          },
        });
        return {
          summary: failSummary,
          tone: "warning",
          resultJson: encodeAssistantToolJson({
            ok: false,
            serverName: executed.serverName,
            toolName: executed.toolName,
            error: errMsg,
          }),
        };
      } finally {
        diagnosticCancelsRef.current.delete(badgeId);
        stream.abortCallbacks.delete(abortMcp);
      }
    }

    const tone = executed.tone ?? "neutral";
    if (!subagent) {
      upsertToolBadge(stream, {
        id: badgeId,
        summary: executed.summary,
        tone,
        confirmConnect: executed.confirmConnect,
        details: executed.details,
      });
    } else {
      removeToolBadge(stream, badgeId);
    }
    return {
      resultJson: executed.resultJson,
      summary: executed.summary,
      tone,
    };
  }

  async function runSubagentTask(
    stream: ActiveRequest,
    taskId: string,
    attachedTerminal: boolean,
  ): Promise<void> {
    const boardSnap = stream.turn.subagentBoard;
    const initialTask = boardSnap?.tasks.find(t => t.taskId === taskId);
    if (!boardSnap || !initialTask || active.current !== stream) return;

    const prompt = buildSubagentPrompt(initialTask, boardSnap, activeSessionInfoText);
    const subMessages: AssistantRequestMessage[] = [{ role: "user", content: prompt }];
    const roleLabel = subagentRoleLabels[initialTask.role];
    const agentLabel = `${roleLabel} · ${initialTask.title}`;
    let collectedText = "";

    try {
      for (let round = 0; round <= maxSubagentRounds; round++) {
        if (active.current !== stream) return;
        const enableTools = Boolean(onRunTool) && round < maxSubagentRounds;
        const subStepId = crypto.randomUUID();
        const basePreview = collectedText;
        const stepPrefix = basePreview && !basePreview.endsWith("\n") ? `${basePreview}\n\n` : basePreview;

        const stepResult = await runModelStream(
          stream,
          subStepId,
          subMessages,
          enableTools,
          initialTask.role,
          {
            onDelta(accumulatedStep) {
              updateSubagentTask(stream, taskId, t => ({
                ...t,
                livePreview: stepPrefix + accumulatedStep,
              }));
            },
          },
        );
        if (!stepResult || active.current !== stream) return;
        if (stepResult.stepText.trim()) {
          collectedText = stepPrefix + stepResult.stepText;
        }
        if (!enableTools || !onRunTool || stepResult.toolCalls.length === 0) {
          break;
        }

        subMessages.push({
          role: "assistant",
          content: stepResult.stepText.trim() ? stepResult.stepText : null,
          toolCalls: stepResult.toolCalls,
        });

        for (const call of stepResult.toolCalls) {
          if (active.current !== stream) return;
          if (!isToolAllowedForSubagent(initialTask.role, call.name)) {
            const deniedMsg = `子智能体角色“${roleLabel}”无权调用工具 ${call.name}。`;
            updateSubagentTask(stream, taskId, t => ({
              ...t,
              toolSteps: [...t.toolSteps, `已拦截越权工具：${call.name}`],
            }));
            subMessages.push({
              role: "tool",
              toolCallId: call.id,
              content: encodeAssistantToolJson({ ok: false, error: deniedMsg }),
            });
            continue;
          }

          const outcome = await executeSingleToolCall(
            stream,
            call,
            `${taskId}:${call.id}`,
            attachedTerminal,
            {
              subagent: {
                roleLabel,
                agentLabel,
                onWaitingApproval(waiting) {
                  updateSubagentTask(stream, taskId, t => ({
                    ...t,
                    status: waiting ? "waiting_approval" : "running",
                  }));
                },
              },
            },
          );
          if (!outcome || active.current !== stream) return;

          updateSubagentTask(stream, taskId, t => ({
            ...t,
            toolSteps: [...t.toolSteps, outcome.summary],
          }));
          subMessages.push({
            role: "tool",
            toolCallId: call.id,
            content: outcome.resultJson,
          });
        }
      }

      if (active.current !== stream) return;
      const latestTask = stream.turn.subagentBoard?.tasks.find(t => t.taskId === taskId);
      const finalSummary = collectedText.trim() || latestTask?.toolSteps.join("；") || "";
      if (!finalSummary) {
        updateSubagentTask(stream, taskId, t => ({
          ...t,
          status: "failed",
          livePreview: "",
          error: "子智能体未返回有效结论。",
        }));
        return;
      }
      updateSubagentTask(stream, taskId, t => ({
        ...t,
        status: "completed",
        livePreview: "",
        resultSummary: finalSummary,
        error: undefined,
      }));
    } catch (reason) {
      if (active.current !== stream) return;
      const errMsg = assistantErrorText(reason);
      if (errMsg === profileChangedMessage || errMsg === activationChangedMessage) {
        throw reason;
      }
      updateSubagentTask(stream, taskId, t => ({
        ...t,
        status: "failed",
        livePreview: "",
        error: errMsg,
      }));
    }
  }

  async function send() {
    if (active.current || stale || profileUnavailable || switching) return;
    setError("");
    let request: ActiveRequest | null = null;
    try {
      const excerpt = assistantSummary(attachment?.text ?? "");
      const source: AttachmentSource | null = attachment && excerpt
        ? { kind: attachment.kind, target: attachment.target, label: attachmentDisplayLabel(attachment) }
        : null;
      const sentImages = [...images];
      const hasAttachedContext = source !== null || sentImages.length > 0;
      const typedQuestion = assistantQuestion(question);
      const displayedQuestion = typedQuestion || (sentImages.length > 0 ? assistantDefaultImagePrompt : "");
      if (!displayedQuestion) throw new Error("请输入要发送的问题。");
      if (attachment?.target) validateTerminalTarget(attachment.target);

      let ragCitations: AssistantKnowledgeCitation[] = [];
      if (autoRagEnabled && isTauri()) {
        try {
          const hits = await searchAssistantKnowledge(typedQuestion || displayedQuestion, 4);
          ragCitations = hits.map(hit => ({
            docId: hit.docId,
            docTitle: hit.docTitle,
            sectionTitle: hit.sectionTitle,
            snippet: hit.snippet,
            fileType: hit.fileType,
            matchSource: hit.matchSource,
            score: hit.score,
          }));
        } catch {
          // Non-fatal: proceed without RAG chunks if local search fails.
        }
      }
      const knowledgeContext = formatKnowledgeRagPromptBlock(ragCitations);
      const userMemoryBlock = formatUserMemoryPromptBlock(
        memorySnapshot.memories,
        memorySnapshot.memoryEnabled,
      );
      const baseMessages = assistantMessages(
        turns.filter(turn => turn.outcome === "complete"),
        displayedQuestion,
        excerpt,
        profile.connectionRevision,
        activeSessionInfoText,
        source ? { kind: source.kind, label: source.label } : null,
        knowledgeContext,
        sentImages.length > 0
          ? sentImages.map(img => ({ mimeType: img.mimeType, dataBase64: img.dataBase64 }))
          : undefined,
        userMemoryBlock,
      );
      const attachmentMeta: AttachmentMeta | null = source && sentImages.length > 0
        ? { kind: source.kind, label: formatMixedAttachmentLabel(source.label, sentImages.length) }
        : source
          ? { kind: source.kind, label: source.label }
          : sentImages.length > 0
            ? { kind: "image", label: formatImageAttachmentLabel(sentImages) }
            : null;
      const sentThumbnails: SentImagePreview[] | undefined = sentImages.length > 0
        ? sentImages.map(({ id, name, byteLength, dataUrl }) => ({ id, name, byteLength, dataUrl }))
        : undefined;
      const initialBadges: ToolActionBadge[] = ragCitations.length > 0
        ? [{
            id: `rag-${crypto.randomUUID().slice(0, 8)}`,
            summary: formatCitationAuditSummary(ragCitations),
            tone: "neutral",
            details: {
              summaryLabel: `查看引用的知识库片段（${ragCitations.length} 处）`,
              previewText: ragCitations
                .map((c, idx) => `[${idx + 1}] 《${c.docTitle}》${c.sectionTitle ? ` · ${c.sectionTitle}` : ""}${c.matchSource ? `（${knowledgeMatchSourceLabel(c.matchSource)}）` : ""}\n${c.snippet}`)
                .join("\n\n"),
            },
          }]
        : [];
      const turnId = crypto.randomUUID();
      const stream: ActiveRequest = {
        currentRequestId: turnId,
        activeRequestIds: new Set<string>(),
        abortCallbacks: new Set<() => void>(),
        turn: {
          id: turnId,
          question: displayedQuestion,
          answer: "",
          source,
          attachmentMeta,
          ...(sentThumbnails ? { images: sentThumbnails } : {}),
          attachedTerminal: hasAttachedContext,
          profileRevision: profile.connectionRevision,
          truncated: false,
          toolActions: initialBadges,
        },
      };
      request = stream;
      active.current = stream;
      latestRequestId.current = turnId;
      followReply.current = true;
      setPending(stream.turn);

      const isMultiAgent = assistantMode === "multi";
      const mainAgentRole: AssistantAgentRole | undefined = isMultiAgent ? "supervisor" : undefined;
      const stepMessages: AssistantRequestMessage[] = [...baseMessages];
      for (let round = 0; round <= maxToolRounds; round++) {
        const enableTools = (assistantMode === "agent" || isMultiAgent) && Boolean(onRunTool) && round < maxToolRounds;
        const stepId = round === 0 ? turnId : crypto.randomUUID();
        const result = await runStep(stream, stepId, stepMessages, enableTools, mainAgentRole);
        if (!result || active.current !== stream) return;
        if (result.truncated) {
          stream.turn = { ...stream.turn, truncated: true };
          setPending(stream.turn);
        }
        if (!enableTools || !onRunTool || result.toolCalls.length === 0) {
          break;
        }

        stepMessages.push({
          role: "assistant",
          content: result.stepText.trim() ? result.stepText : null,
          toolCalls: result.toolCalls,
        });

        for (const call of result.toolCalls) {
          if (active.current !== stream) return;

          if (isMultiAgent && call.name === "dispatch_subagents") {
            const parsedDispatch = parseDispatchSubagentsInput(
              call.arguments,
              stream.turn.subagentBoard ?? null,
            );
            if (!parsedDispatch.ok) {
              upsertToolBadge(stream, {
                id: call.id,
                summary: `子任务拆分参数无效：${parsedDispatch.error}`,
                tone: "warning",
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({ ok: false, error: parsedDispatch.error }),
              });
              continue;
            }

            const newTasks: SubagentTaskItem[] = parsedDispatch.tasks.map(spec => ({
              taskId: spec.taskId,
              title: spec.title,
              role: spec.role,
              objective: spec.objective,
              ...(spec.hostId ? { hostId: spec.hostId } : {}),
              ...(spec.hostId && resolveHostName?.(spec.hostId)
                ? { hostName: resolveHostName(spec.hostId) }
                : {}),
              status: "running",
              attempts: 1,
              toolSteps: [],
              livePreview: "",
              resultSummary: "",
            }));

            updateSubagentBoard(stream, board => ({
              planSummary: parsedDispatch.planSummary || board.planSummary,
              tasks: [...board.tasks, ...newTasks],
            }));
            upsertToolBadge(stream, {
              id: call.id,
              summary: `正在并行执行 ${newTasks.length} 项子智能体任务…`,
              tone: "running",
            });
            followReply.current = true;

            await Promise.all(
              newTasks.map(task => runSubagentTask(stream, task.taskId, hasAttachedContext)),
            );
            if (active.current !== stream) return;

            const finalBoard = stream.turn.subagentBoard!;
            const boardSummary = summarizeSubagentBoardResult(
              finalBoard,
              newTasks.map(t => t.taskId),
            );
            const auditText = formatMultiAgentAuditSummary(finalBoard);
            upsertToolBadge(stream, {
              id: call.id,
              summary: auditText,
              tone: boardSummary.failedCount > 0 ? "warning" : "success",
              details: {
                summaryLabel: `查看本批并行子任务汇总（${newTasks.length} 项）`,
                previewText: finalBoard.tasks
                  .filter(t => newTasks.some(n => n.taskId === t.taskId))
                  .map(t => `[${t.taskId}] ${subagentRoleLabels[t.role]}《${t.title}》（${subagentStatusLabel(t.status)}）\n${t.status === "completed" ? t.resultSummary : (t.error ?? "")}`)
                  .join("\n\n"),
              },
            });
            stepMessages.push({
              role: "tool",
              toolCallId: call.id,
              content: encodeAssistantToolJson(boardSummary),
            });
            continue;
          }

          if (isMultiAgent && call.name === "retry_subagent_task") {
            const parsedRetry = parseRetrySubagentInput(
              call.arguments,
              stream.turn.subagentBoard ?? null,
            );
            if (!parsedRetry.ok) {
              upsertToolBadge(stream, {
                id: call.id,
                summary: `子任务恢复重试被拒绝：${parsedRetry.error}`,
                tone: "warning",
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({ ok: false, error: parsedRetry.error }),
              });
              continue;
            }

            updateSubagentTask(stream, parsedRetry.taskId, task => ({
              ...task,
              role: parsedRetry.fallbackRole ?? task.role,
              objective: parsedRetry.revisedObjective ?? task.objective,
              status: "running",
              attempts: task.attempts + 1,
              livePreview: "",
            }));
            upsertToolBadge(stream, {
              id: call.id,
              summary: `正在恢复重试子任务：${parsedRetry.taskId}…`,
              tone: "running",
            });
            followReply.current = true;

            await runSubagentTask(stream, parsedRetry.taskId, hasAttachedContext);
            if (active.current !== stream) return;

            const finalBoard = stream.turn.subagentBoard!;
            const retriedTask = finalBoard.tasks.find(t => t.taskId === parsedRetry.taskId)!;
            const recovered = retriedTask.status === "completed";
            upsertToolBadge(stream, {
              id: call.id,
              summary: recovered
                ? `已完成失败恢复重试：《${retriedTask.title}》（${subagentRoleLabels[retriedTask.role]}）`
                : `子任务重试仍失败：《${retriedTask.title}》（${retriedTask.error ?? "未知原因"}）`,
              tone: recovered ? "success" : "warning",
              details: {
                summaryLabel: "查看恢复重试结果",
                previewText: recovered ? retriedTask.resultSummary : (retriedTask.error ?? ""),
              },
            });
            stepMessages.push({
              role: "tool",
              toolCallId: call.id,
              content: encodeAssistantToolJson(
                summarizeSubagentBoardResult(finalBoard, [parsedRetry.taskId]),
              ),
            });
            continue;
          }

          const singleOutcome = await executeSingleToolCall(
            stream,
            call,
            call.id,
            hasAttachedContext,
          );
          if (!singleOutcome || active.current !== stream) return;
          stepMessages.push({
            role: "tool",
            toolCallId: call.id,
            content: singleOutcome.resultJson,
          });
        }
      }

      if (active.current !== stream) return;
      if (!stream.turn.answer.trim() && stream.turn.toolActions?.length) {
        stream.turn = {
          ...stream.turn,
          answer: `${stream.turn.toolActions.map(item => item.summary).join("；")}。`,
        };
      }
      if (!stream.turn.answer.trim()) {
        finish(stream, "failed", "助手没有返回可显示的文本。");
      } else {
        finish(stream, "complete");
      }
    } catch (reason) {
      const message = assistantErrorText(reason);
      if (!request) setError(message);
      else if (active.current !== request) return;
      else if (message === profileChangedMessage || message === activationChangedMessage) {
        setScopeError(message);
        finish(request, "failed", "", false);
      } else finish(request, "failed", message);
    }
  }

  function stop() {
    const request = active.current;
    if (!request) return;
    const activeIds = request.activeRequestIds.size > 0
      ? [...request.activeRequestIds]
      : [request.currentRequestId];
    for (const abortFn of [...request.abortCallbacks]) {
      abortFn();
    }
    approvalResolversRef.current.clear();
    diagnosticCancelsRef.current.clear();
    request.turn = {
      ...request.turn,
      streamingTools: undefined,
      subagentBoard: request.turn.subagentBoard
        ? {
            ...request.turn.subagentBoard,
            tasks: request.turn.subagentBoard.tasks.map(task =>
              task.status === "running" || task.status === "waiting_approval"
                ? { ...task, status: "cancelled", livePreview: "" }
                : task,
            ),
          }
        : undefined,
      toolActions: request.turn.toolActions?.map(item =>
        item.approval
          ? {
              id: item.id,
              summary: item.approval.type === "ssh_diagnostic"
                ? `已停止远端诊断：${item.approval.hostName}`
                : item.approval.type === "sftp_read"
                  ? `已停止读取 SFTP 文件：${item.approval.hostName}:${item.approval.path}`
                  : item.approval.type === "mcp_tool"
                    ? `已停止 MCP 工具调用：${item.approval.serverName} · ${item.approval.toolName}`
                    : `已停止读取终端输出：${item.approval.targetLabel}`,
              tone: "warning",
              details: item.approval.type === "ssh_diagnostic"
                ? { summaryLabel: "查看未执行的命令", command: item.approval.command }
                : item.approval.type === "mcp_tool"
                  ? { summaryLabel: "查看未完成的调用参数", previewText: item.approval.argumentsPreview }
                  : undefined,
            }
          : item.tone === "running"
            ? { ...item, summary: `${item.summary.replace(/…$/u, "")}（已停止）`, tone: "warning" }
            : item,
      ),
    };
    finish(request, "stopped");
    for (const reqId of activeIds) {
      void cancelRequest(reqId).catch(reason => {
        if (latestRequestId.current === reqId) setError(assistantErrorText(reason));
      });
    }
  }

  function handleConfirmConnect(turnId: string, actionId: string, hostId: string) {
    if (!onConfirmConnectHost) return;
    const outcome = onConfirmConnectHost(hostId);
    if (!outcome.ok) {
      setError(outcome.summary);
      return;
    }
    setError("");
    setTurns(previous => previous.map(turn => turn.id !== turnId ? turn : {
      ...turn,
      toolActions: turn.toolActions?.map(action => action.id !== actionId ? action : {
        ...action,
        confirmedSummary: outcome.summary,
      }),
    }));
  }

  function focusEditorAtEnd() {
    editorInputRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      const input = editorInputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      const end = input.value.length;
      input.setSelectionRange(end, end);
    });
  }

  function prefillWelcomePrompt(nextPrompt: string) {
    if (pending || switching || profileUnavailable) return;
    setQuestion(nextPrompt);
    setSlashMenuForcedOpen(false);
    setSlashDismissedInput(null);
    setError("");
    focusEditorAtEnd();
  }

  function openSlashMenuFromWelcome() {
    if (pending || switching || profileUnavailable) return;
    setActiveSlashIndex(0);
    setSlashDismissedInput(null);
    setSlashMenuForcedOpen(false);
    setQuestion("/");
    setError("");
    focusEditorAtEnd();
  }

  function startAnalyzeRecentTerminal() {
    if (pending || switching || profileUnavailable) return;
    setError("");
    if (terminalTarget && (!attachment || stale)) {
      try {
        const captured = captureTerminal("tail");
        const text = assistantSummary(captured.text);
        if (text.trim()) {
          setAttachment({ ...captured, text, kind: "tail" });
        }
      } catch {
        // Keep quick-start smooth even when terminal scrollback is currently empty.
      }
    }
    prefillWelcomePrompt("请分析最近终端输出中的关键信息或异常，并给出排查建议。");
  }

  const welcomeStatusBadges: string[] = [];
  if (terminalTarget) {
    welcomeStatusBadges.push(
      terminalTarget.label ? `已关联 · ${terminalTarget.label}` : "已关联当前终端",
    );
  }
  if (enabledKnowledgeCount > 0) {
    welcomeStatusBadges.push(`知识库 · ${enabledKnowledgeCount} 篇就绪`);
  }

  const welcomeSuggestions: AssistantWelcomeSuggestion[] = terminalTarget
    ? [
        {
          id: "analyze-tail",
          icon: <ScrollText size={15} />,
          title: "分析最近终端输出",
          description: "自动附带当前终端摘录并定位异常线索",
          onSelect: startAnalyzeRecentTerminal,
        },
        {
          id: "check-network",
          icon: <Activity size={15} />,
          title: "排查连接与端口监听",
          description: "梳理连通性、监听队列与防火墙检查步骤",
          onSelect: () => prefillWelcomePrompt("请帮我排查当前主机的网络连接、服务端口监听与防火墙状态。"),
        },
        {
          id: "explain-errors",
          icon: <FileSearch size={15} />,
          title: "解释报错与日志",
          description: "解析错误堆栈、退出码或系统日志含义",
          onSelect: () => prefillWelcomePrompt("请帮我解释以下报错或日志的根本原因，并给出安全的只读验证命令："),
        },
        {
          id: "browse-slash",
          icon: <Slash size={15} />,
          title: "浏览 / 快捷模板",
          description: "呼出内置与自定义运维提示词模板",
          onSelect: openSlashMenuFromWelcome,
        },
      ]
    : [
        {
          id: "ssh-config",
          icon: <Terminal size={15} />,
          title: "排查 SSH 连接或配置问题",
          description: "定位超时、密钥权限、跳板机或 sshd 配置异常",
          onSelect: () => prefillWelcomePrompt("请帮我排查 SSH 连接超时、密钥认证或 sshd 配置问题，并列出检查步骤。"),
        },
        {
          id: "local-doc",
          icon: <FileText size={15} />,
          title: "分析本地日志或配置文档",
          description: "填入排障提示，可配合下方按钮附加本地文档",
          onSelect: () => prefillWelcomePrompt("请帮我分析所附配置文件或日志中的异常项与优化建议。"),
        },
        {
          id: "browse-slash",
          icon: <Slash size={15} />,
          title: "浏览 / 快捷提示词模板",
          description: "呼出内置与自定义运维排障提示词模板",
          onSelect: openSlashMenuFromWelcome,
        },
      ];

  return <div className="ai-assistant-body" hidden={hidden}>
    {profileUnavailable && <div className="ai-assistant-unavailable">
      <Notice tone={profileLoading ? "info" : "danger"} announce>
        {profileLoading ? "正在读取 AI 助手配置…" : profileIssue}
      </Notice>
      {!profileLoading && <Button size="sm" variant="secondary"
        onClick={() => void refreshAssistantProfiles().then(() => setScopeError(""))}>重试读取配置</Button>}
    </div>}
    <div ref={transcript} className="ai-assistant-transcript ui-scroll-area" role="log" aria-label="助手对话"
      aria-busy={!!pending} tabIndex={turns.length || pending ? 0 : undefined} onScroll={event => {
        const view = event.currentTarget;
        if (visible && !hidden) followReply.current = view.scrollHeight - view.scrollTop - view.clientHeight < 24;
      }}>
      {!turns.length && !pending && <AssistantWelcome
        title={terminalTarget ? "终端排障助手已就绪" : "运维与连接助手已就绪"}
        subtitle={terminalTarget
          ? "可直接提问，或附加终端选区、摘录、截图与本地文档协同诊断。"
          : "在下方输入问题，或附加本地日志、配置文件与截图开始排查。"}
        disabled={switching || profileUnavailable || !!pending}
        statusBadges={welcomeStatusBadges}
        suggestions={welcomeSuggestions}
      />}
      {turns.map(turn => <TurnView key={turn.id} turn={turn} outcome={turn.outcome}
        target={terminalTarget} currentProfileRevision={profile.connectionRevision}
        onDraftCommand={onDraftCommand} onSaveCommand={onSaveCommand} onConfirmConnect={handleConfirmConnect} />)}
      {pending && <TurnView turn={pending} target={terminalTarget} currentProfileRevision={profile.connectionRevision}
        onDraftCommand={onDraftCommand} onSaveCommand={onSaveCommand}
        onResolveApproval={handleResolveApproval} onCancelDiagnostic={handleCancelDiagnostic} />}
    </div>
    <input ref={imageFileInputRef} type="file" hidden multiple accept={imageFileAccept}
      data-testid="assistant-image-input" onChange={event => void handleImageFileChange(event)} />
    <form className="ai-assistant-compose ui-scroll-area" autoComplete="off" onKeyDown={event => {
      if (slashMenuOpen && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        setSlashMenuForcedOpen(false);
        if (leadingSlashQuery !== null) {
          setSlashDismissedInput(question);
        }
        editorInputRef.current?.focus({ preventScroll: true });
      }
    }} onSubmit={event => {
      event.preventDefault();
      void send();
    }}>
      <input ref={localFileInputRef} type="file" hidden accept={localFileAccept}
        onChange={event => void handleLocalFileChange(event)} />
      {attachment && <div className="ai-assistant-attachment">
        <div className="ai-assistant-attachment-heading">
          <strong>{attachmentLabel[attachment.kind]}{attachmentDisplayLabel(attachment) ? ` · ${attachmentDisplayLabel(attachment)}` : ""}</strong>
          <SuTermTooltip content="移除终端附件">
            <IconButton type="button" icon="close" size="sm" variant="ghost" label="移除终端附件"
              disabled={!!pending} onClick={() => { setAttachment(null); setError(""); }} />
          </SuTermTooltip>
        </div>
        <TextArea label="发送前核对终端附件" hideLabel rows={3} spellCheck={false} disabled={!!pending}
          value={attachment.text} maxLength={assistantSummaryLimit} onChange={event => {
            const text = event.target.value;
            setAttachment(previous => previous && { ...previous, text });
          }} />
        {attachment.sourceNote && <p className="ai-assistant-source">{attachment.sourceNote}</p>}
        {stale && <Notice tone="warning" announce>终端或连接已变化。请移除附件，或从当前终端重新获取。</Notice>}
      </div>}
      {images.length > 0 && <div className="ai-assistant-image-strip" role="region" aria-label="待发送图片附件">
        <div className="ai-assistant-attachment-heading">
          <strong>图片附件 · 已选 {images.length}/{assistantMaxImageCount} 张</strong>
        </div>
        <ul className="ai-assistant-image-list" role="list">
          {images.map(img => <li key={img.id} className="ai-assistant-image-item">
            <img className="ai-assistant-image-thumb" src={img.dataUrl} alt={img.name} />
            <div className="ai-assistant-image-meta">
              <span className="ai-assistant-image-name" title={img.name}>{img.name}</span>
              <span className="ai-assistant-image-size">{formatImageByteSize(img.byteLength)}</span>
            </div>
            <SuTermTooltip content={`移除图片 ${img.name}`}>
              <IconButton type="button" icon="close" size="sm" variant="ghost" label={`移除图片 ${img.name}`}
                disabled={!!pending} onClick={() => {
                  const next = images.filter(item => item.id !== img.id);
                  imagesRef.current = next;
                  setImages(next);
                  setError("");
                }} />
            </SuTermTooltip>
          </li>)}
        </ul>
      </div>}
      {error && <Notice tone="danger" announce>{error}</Notice>}
      {sessionInfoText && (!sessionInfoDismissed ? <div className="ai-assistant-context" role="region" aria-label="当前会话信息">
        <span className="ai-assistant-context-text" title={sessionInfoText}>{sessionInfoText}</span>
        <SuTermTooltip content="取消本次会话信息">
          <IconButton type="button" icon="close" size="sm" variant="ghost" label="取消本次会话信息"
            disabled={!!pending} onClick={() => setDismissedInfoKey(sessionInfoKey)} />
        </SuTermTooltip>
      </div> : <div className="ai-assistant-context-dismissed">
        <span>本次不附带会话信息</span>
        <button type="button" className="ai-assistant-context-restore" disabled={!!pending}
          onClick={() => setDismissedInfoKey(null)}>恢复</button>
      </div>)}
      {slashMenuOpen && <div id={slashListboxId} className="ai-assistant-slash-menu" role="listbox" aria-label="快捷提示词模板列表">
        {slashOptions.map((item, idx) => {
          const isActive = idx === safeSlashIndex;
          return <div key={`${item.builtIn ? "builtin" : "custom"}:${item.id}`}
            id={slashOptionId(item.command)}
            role="option"
            aria-selected={isActive}
            className="ai-assistant-slash-option"
            data-active={isActive || undefined}
            onMouseEnter={() => setActiveSlashIndex(idx)}
            onMouseDown={event => event.preventDefault()}
            onClick={() => applySlashTemplate(item)}>
            <div className="ai-assistant-slash-option-head">
              <code className="ai-assistant-slash-cmd">/{item.command}</code>
              <strong className="ai-assistant-slash-title">{item.title}</strong>
              <span className="ai-assistant-slash-badge" data-builtin={item.builtIn ? "true" : "false"}>
                {item.builtIn ? "内置" : "自定义"}
              </span>
            </div>
            {item.description && <span className="ai-assistant-slash-desc">{item.description}</span>}
          </div>;
        })}
      </div>}
      <div className="ai-assistant-editor">
        <textarea ref={editorInputRef} className="ai-assistant-editor-input" aria-label="要发送的问题"
          aria-controls={slashMenuOpen ? slashListboxId : undefined}
          aria-activedescendant={activeSlashOptionId}
          placeholder={images.length > 0 ? "输入问题（留空则直接分析所附图片）" : "输入问题（输入 / 调用快捷提示词）"}
          rows={2} value={question} disabled={!!pending} maxLength={assistantQuestionLimit}
          onKeyDown={handleEditorKeyDown}
          onPaste={handleEditorPaste}
          onChange={event => {
            const nextVal = event.target.value;
            setQuestion(nextVal);
            setSlashMenuForcedOpen(false);
            setSlashDismissedInput(null);
          }} />
        <div className="ai-assistant-editor-toolbar">
          <div className="ai-assistant-capture-actions">
            <SuTermTooltip content="插入 / 快捷提示词模板">
              <Button type="button" size="sm" variant={slashMenuOpen ? "secondary" : "ghost"} data-icon-only
                aria-label="快捷提示词模板" aria-haspopup="listbox" aria-expanded={slashMenuOpen}
                aria-controls={slashMenuOpen ? slashListboxId : undefined}
                disabled={!!pending} onClick={toggleSlashTemplateMenu}>
                <Slash size={15} aria-hidden="true" />
              </Button>
            </SuTermTooltip>
            {(!attachment || stale) && <SuTermTooltip content="添加本地文件（支持文本、PDF、Word、Excel、CSV）">
              <Button type="button" size="sm" variant="ghost" data-icon-only aria-label="添加本地文本文件"
                disabled={!!pending} onClick={() => localFileInputRef.current?.click()}>
                <FileText size={16} aria-hidden="true" />
              </Button>
            </SuTermTooltip>}
            {images.length < assistantMaxImageCount && <SuTermTooltip content="添加或粘贴图片（PNG / JPEG / WebP，最多 4 张）">
              <Button type="button" size="sm" variant="ghost" data-icon-only aria-label="添加图片"
                disabled={!!pending} onClick={() => imageFileInputRef.current?.click()}>
                <ImagePlus size={16} aria-hidden="true" />
              </Button>
            </SuTermTooltip>}
            {(!attachment || stale) && terminalTarget && <>
              <SuTermTooltip content="添加终端选区">
                <Button type="button" size="sm" variant="ghost" data-icon-only aria-label="添加终端选区"
                  disabled={!!pending} data-terminal-action="attach" onClick={() => readTerminal("selection")}>
                  <TextCursorInput size={16} aria-hidden="true" />
                </Button>
              </SuTermTooltip>
              <SuTermTooltip content="添加终端摘录">
                <Button type="button" size="sm" variant="ghost" data-icon-only aria-label="添加终端摘录"
                  disabled={!!pending} onClick={() => readTerminal("tail")}>
                  <ScrollText size={16} aria-hidden="true" />
                </Button>
              </SuTermTooltip>
            </>}
          </div>
          {profilePicker}
          <SuTermTooltip content={sendLabel}>
            <Button type={pending ? "button" : "submit"} size="sm" variant={pending ? "secondary" : "primary"}
              data-icon-only aria-label={sendLabel}
              disabled={!pending && ((!assistantQuestion(question) && images.length === 0) || stale || profileUnavailable || switching)}
              onClick={event => {
                // A second click at the same position must not act on the newly changed action.
                if (event.detail > 1 || pending) event.preventDefault();
                if (pending && event.detail <= 1) stop();
              }}>
              {pending ? <Square size={12} fill="currentColor" aria-hidden="true" /> : <ArrowUp size={17} aria-hidden="true" />}
            </Button>
          </SuTermTooltip>
        </div>
      </div>
      {profileFeedback}
    </form>
  </div>;
}

export function AiAssistant({ onClose, onOpenSettings, enabledMcpToolCount = 0, ...conversationProps }: Props) {
  const { collection: { profiles, defaultId, active }, loading, loaded: profilesLoaded, error } = useAssistantProfiles(conversationProps.visible);
  const historyState = useAssistantHistoryStatus(conversationProps.visible);
  const knowledgeState = useAssistantKnowledge(conversationProps.visible);
  const memoryState = useAssistantMemory(conversationProps.visible);
  const enabledMemoryCount = memoryState.snapshot.memories.filter(item => item.enabled).length;
  const [assistantMode, setAssistantMode] = useState<AssistantMode>(readInitialAssistantMode);
  const [conversationId, setConversationId] = useState(0);
  const [draftSessionId, setDraftSessionId] = useState(() => crypto.randomUUID());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [historyLoadError, setHistoryLoadError] = useState("");
  const [historyOpening, setHistoryOpening] = useState(false);
  const [loadedSession, setLoadedSession] = useState<{ scopeKey: string; detail: AssistantHistorySessionDetail } | null>(null);
  const [switchConfirmation, setSwitchConfirmation] = useState<{ conversationKey: string; targetId: string } | null>(null);
  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState("");
  const [connectionDetailsOpen, setConnectionDetailsOpen] = useState(false);
  const draftPresent = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);
  const hasRecordedTurnRef = useRef(false);
  const activeTurnPresentRef = useRef(false);
  const lastClearedVersion = useRef(historyState.clearedVersion);
  const clearedVersionRef = useRef(historyState.clearedVersion);
  clearedVersionRef.current = historyState.clearedVersion;
  const baseScopeKeyRef = useRef("");
  const historyTriggerRef = useRef<HTMLButtonElement>(null);
  const knowledgeTriggerRef = useRef<HTMLButtonElement>(null);
  const profileTrigger = useRef<HTMLButtonElement>(null);
  const profileFeedbackRef = useRef<HTMLDivElement>(null);
  const focusAfterActivation = useRef(false);
  const desktop = isTauri();
  const profile = active && profiles.find(candidate => candidate.id === active.profileId);
  const baseScopeKey = profile && active ? `${profile.id}:${profile.connectionRevision}:${active.epoch}:${conversationId}` : "";
  baseScopeKeyRef.current = baseScopeKey;
  const activeLoadedSession = loadedSession && loadedSession.scopeKey === baseScopeKey ? loadedSession.detail : null;
  const currentSessionId = activeLoadedSession?.summary.id ?? draftSessionId;
  const conversationKey = baseScopeKey ? `${baseScopeKey}:${currentSessionId}` : "";
  const switchTarget = switchConfirmation?.conversationKey === conversationKey
    ? profiles.find(candidate => candidate.id === switchConfirmation.targetId) : undefined;
  const switching = activating || !!switchTarget || historyOpening;
  const canChooseProfile = profiles.length > 0 && !loading && !error;

  function selectAssistantMode(nextMode: AssistantMode) {
    setAssistantMode(nextMode);
    try {
      localStorage.setItem(modePreferenceKey, nextMode);
    } catch {
      // Ignore storage quota errors; mode still applies to active conversation.
    }
  }

  function resetToFreshConversation() {
    setLoadedSession(null);
    setDraftSessionId(crypto.randomUUID());
    setConversationId(previous => previous + 1);
  }

  useLayoutEffect(() => {
    if (!conversationProps.visible) setConnectionDetailsOpen(false);
  }, [conversationProps.visible]);

  useEffect(() => {
    if (!conversationProps.pendingAttachment) return;
    if (!conversationProps.visible || !desktop || (profilesLoaded && !loading && (!profile || !active))) {
      conversationProps.onConsumePendingAttachment?.(conversationProps.pendingAttachment.id);
      return;
    }
    setHistoryOpen(false);
    setKnowledgeOpen(false);
  }, [conversationProps.pendingAttachment, conversationProps.visible, conversationProps.onConsumePendingAttachment, desktop, profilesLoaded, loading, profile, active]);

  useEffect(() => {
    if (historyState.clearedVersion === lastClearedVersion.current) return;
    lastClearedVersion.current = historyState.clearedVersion;
    if (activeLoadedSession || hasRecordedTurnRef.current || activeTurnPresentRef.current) {
      resetToFreshConversation();
    }
  }, [historyState.clearedVersion, activeLoadedSession]);

  useLayoutEffect(() => {
    if (activating || !focusAfterActivation.current) return;
    focusAfterActivation.current = false;
    if (conversationProps.visible && document.activeElement === document.body) {
      profileTrigger.current?.focus({ preventScroll: true });
    }
  }, [activating, conversationProps.visible]);

  useLayoutEffect(() => {
    if (conversationProps.visible && (switchTarget || activationError)) {
      profileFeedbackRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [switchTarget, activationError, conversationProps.visible]);

  async function activate(profileId: string) {
    setActivationError("");
    setActivating(true);
    setConnectionDetailsOpen(false);
    focusAfterActivation.current = true;
    try {
      await activateAssistantProfile(profileId);
      setSwitchConfirmation(null);
      setLoadedSession(null);
      setDraftSessionId(crypto.randomUUID());
      setHistoryOpen(false);
      setKnowledgeOpen(false);
    } catch (reason) {
      setActivationError(assistantErrorText(reason));
    } finally {
      setActivating(false);
    }
  }

  function chooseProfile(profileId: string) {
    if (activating || loading || error || profileId === profile?.id) return;
    setActivationError("");
    if (draftPresent.current) {
      setSwitchConfirmation({ conversationKey, targetId: profileId });
    } else {
      void activate(profileId);
    }
  }

  async function openHistorySession(sessionId: string) {
    if (!baseScopeKey || historyOpening) return;
    const expectedScope = baseScopeKey;
    const expectedCleared = clearedVersionRef.current;
    setHistoryLoadError("");
    setHistoryOpening(true);
    try {
      const detail = await getAssistantHistorySession(sessionId);
      if (baseScopeKeyRef.current !== expectedScope || clearedVersionRef.current !== expectedCleared) return;
      if (!detail) {
        setHistoryLoadError("该历史会话已不存在或已过期。");
        return;
      }
      const nextConversationId = conversationId + 1;
      const nextScope = profile && active ? `${profile.id}:${profile.connectionRevision}:${active.epoch}:${nextConversationId}` : "";
      setConversationId(nextConversationId);
      setLoadedSession(nextScope ? { scopeKey: nextScope, detail } : null);
      setHistoryOpen(false);
      setKnowledgeOpen(false);
    } catch (reason) {
      if (baseScopeKeyRef.current === expectedScope && clearedVersionRef.current === expectedCleared) {
        setHistoryLoadError(assistantErrorText(reason));
      }
    } finally {
      setHistoryOpening(false);
    }
  }

  const profilePicker = <div className="ai-assistant-profile-picker">
    <DropdownMenu side="top" align="start" trigger={<Button ref={profileTrigger} type="button" size="sm" variant="ghost"
      disabled={!canChooseProfile} aria-label={profile ? "切换 AI 配置" : "选择 AI 配置"}
      aria-description={profile ? `${profile.name} · ${profile.model}` : undefined}>
      <span className="ai-assistant-profile-label">
        <ChevronDown size={13} aria-hidden="true" />
        <span className="ai-assistant-profile-name">{profile ? profile.name : "选择 AI 配置"}</span>
        {profile && <span className="ai-assistant-profile-model">{profile.model}</span>}
      </span>
    </Button>} items={profiles.map(candidate => {
      const isDefault = candidate.id === defaultId;
      const isCurrent = candidate.id === profile?.id;
      const state = isDefault ? isCurrent ? "（默认 · 当前）" : "（默认）" : isCurrent ? "（当前）" : "";
      return { id: candidate.id, label: `${candidate.name}${state}`, disabled: isCurrent || activating,
        onSelect: () => chooseProfile(candidate.id) };
    })} />
    {profile && <Popover title={connectionDetailsLabel} side="top" align="end"
      open={connectionDetailsOpen && conversationProps.visible && !historyOpen && !knowledgeOpen} onOpenChange={setConnectionDetailsOpen}
      trigger={<ConnectionDetailsTrigger tipDisabled={connectionDetailsOpen} />}>
      <dl className="ai-assistant-profile-details">
        <dt>配置</dt><dd>{profile.name}</dd>
        <dt>模型</dt><dd>{profile.model}</dd>
        <dt>对话模式</dt>
        <dd>{assistantMode === "agent"
          ? (enabledMcpToolCount > 0 ? `排障助手（内置 + ${enabledMcpToolCount} 个 MCP 工具）` : "排障助手（内置工作台工具）")
          : assistantMode === "multi"
            ? `多智能体协同（Supervisor + 4 类专职子智能体${enabledMcpToolCount > 0 ? ` · ${enabledMcpToolCount} 个 MCP 工具` : ""}）`
            : "仅问答（不调用工具）"}</dd>
        <dt>本地知识库</dt>
        <dd>{knowledgeState.status.enabledCount > 0
          ? `已启用 ${knowledgeState.status.enabledCount} 篇（${knowledgeState.status.autoRag ? "自动检索开启" : "仅工具按需检索"}${knowledgeState.status.embeddingEnabled ? ` · 混合检索 ${knowledgeState.status.embeddedChunkCount}/${knowledgeState.status.chunkCount}` : ""}）`
          : (knowledgeState.status.embeddingEnabled ? "暂无启用文档（已开启混合检索）" : "暂无启用文档")}</dd>
        <dt>长期偏好记忆</dt>
        <dd>{memoryState.snapshot.memoryEnabled
          ? (enabledMemoryCount > 0 ? `已启用 ${enabledMemoryCount} 条偏好` : "已开启（暂无条目）")
          : "已关闭"}</dd>
        <dt>网络代理</dt><dd>{isLoopbackHttpEndpoint(profile.endpoint)
          ? "本机回环直连（跳过代理）"
          : assistantProxyLabels[profile.proxyMode ?? "system"]}</dd>
        <dt>发送目标</dt><dd>{profile.endpoint}</dd>
      </dl>
    </Popover>}
  </div>;
  const profileFeedback = (switchTarget || activationError) && <div ref={profileFeedbackRef} className="ai-assistant-profile-feedback">
    {switchTarget && <div className="ai-assistant-switch" role="group" aria-label="确认切换 AI 配置">
      <Notice tone="warning" announce>切换到「{switchTarget.name}」将开启新对话，并清除未发送的问题和终端附件。</Notice>
      <div className="ai-assistant-switch-actions">
        <Button type="button" size="sm" variant="secondary" disabled={activating}
          onClick={() => {
            setSwitchConfirmation(null);
            setActivationError("");
            profileTrigger.current?.focus({ preventScroll: true });
          }}>取消切换</Button>
        <Button type="button" size="sm" disabled={activating || loading || !!error}
          onClick={() => {
            profileTrigger.current?.focus({ preventScroll: true });
            void activate(switchTarget.id);
          }}>确认切换</Button>
      </div>
    </div>}
    {activationError && <Notice tone="danger" announce>{activationError}</Notice>}
  </div>;

  const subviewOpen = historyOpen || knowledgeOpen;
  const activeSubview: AssistantShellSubview = historyOpen
    ? "history"
    : knowledgeOpen
      ? "knowledge"
      : "chat";
  const autoRagEnabled = knowledgeState.status.autoRag && knowledgeState.status.enabledCount > 0;

  function returnToChatFromSubview() {
    if (historyOpen) {
      setHistoryOpen(false);
      historyTriggerRef.current?.focus({ preventScroll: true });
    } else if (knowledgeOpen) {
      setKnowledgeOpen(false);
      knowledgeTriggerRef.current?.focus({ preventScroll: true });
    }
  }

  return <AssistantShell
    title="AI 助手"
    subview={activeSubview}
    onBackToChat={returnToChatFromSubview}
    mode={desktop && profile ? {
      value: assistantMode,
      disabled: switching,
      onChange: selectAssistantMode,
      options: [
        {
          id: "agent",
          shortLabel: "排障助手",
          menuLabel: assistantMode === "agent" ? "排障助手（当前 · 工作台与 MCP 工具）" : "排障助手（工作台与 MCP 工具）",
          description: "排障助手（启用工具）",
        },
        {
          id: "multi",
          shortLabel: "多智能体",
          menuLabel: assistantMode === "multi" ? "多智能体（当前 · Supervisor 与并行子智能体）" : "多智能体（Supervisor 与并行子智能体）",
          description: "多智能体（Supervisor 拆分与并行子智能体）",
        },
        {
          id: "ask",
          shortLabel: "仅问答",
          menuLabel: assistantMode === "ask" ? "仅问答（当前 · 纯问答与命令草稿）" : "仅问答（纯问答与命令草稿）",
          description: "仅问答（不调用工具）",
        },
      ],
    } : null}
    showDesktopActions={desktop}
    actionsDisabled={!profile || switching}
    knowledgeTriggerRef={knowledgeTriggerRef}
    historyTriggerRef={historyTriggerRef}
    onToggleKnowledge={() => {
      setConnectionDetailsOpen(false);
      setHistoryOpen(false);
      setKnowledgeOpen(previous => !previous);
    }}
    onToggleHistory={() => {
      setConnectionDetailsOpen(false);
      setKnowledgeOpen(false);
      setHistoryLoadError("");
      setHistoryOpen(previous => !previous);
    }}
    onNewConversation={() => {
      setHistoryOpen(false);
      setKnowledgeOpen(false);
      setHistoryLoadError("");
      resetToFreshConversation();
    }}
    onOpenSettings={onOpenSettings}
    onClose={onClose}
    renderTooltip={(content, child) => <SuTermTooltip content={content}>{child}</SuTermTooltip>}
  >
    {desktop && profile && active ? <>
      {knowledgeOpen && <AssistantKnowledgePanel visible={knowledgeOpen && conversationProps.visible} disabled={switching} />}
      {historyOpen && <>
        {historyLoadError && <div className="ai-assistant-history-banner">
          <Notice tone="danger" announce>{historyLoadError}</Notice>
        </div>}
        <AssistantHistoryList
          visible={historyOpen && conversationProps.visible}
          activeSessionId={currentSessionId}
          historyRevision={historyState.revision}
          historyEnabled={historyState.status.enabled}
          disabled={historyOpening}
          onSelect={sessionId => void openHistorySession(sessionId)}
          onDeleted={sessionId => {
            if (currentSessionId === sessionId || activeSessionIdRef.current === sessionId || activeLoadedSession?.summary.id === sessionId) {
              resetToFreshConversation();
            }
          }}
        />
      </>}
      <Conversation key={conversationKey} sessionId={currentSessionId} assistantMode={assistantMode}
        autoRagEnabled={autoRagEnabled} enabledKnowledgeCount={knowledgeState.status.enabledCount}
        memorySnapshot={memoryState.snapshot} profile={profile} activationEpoch={active.epoch}
        profileLoading={loading} profileError={error} switching={switching} draftPresent={draftPresent}
        activeSessionIdRef={activeSessionIdRef} hasRecordedTurnRef={hasRecordedTurnRef}
        activeTurnPresentRef={activeTurnPresentRef} initialSession={activeLoadedSession} hidden={subviewOpen}
        profilePicker={profilePicker} profileFeedback={profileFeedback} {...conversationProps} />
    </> : desktop && canChooseProfile ? <div className="ai-assistant-profile-empty">{profilePicker}{profileFeedback}</div>
      : <div className="ai-assistant-unavailable">
        {!desktop ? <Notice tone="info">请在 SuTerm 桌面应用中使用 AI 助手。</Notice>
          : loading ? <Notice tone="info" announce>正在读取 AI 助手配置…</Notice>
          : error ? <>
            <Notice tone="danger" announce>{error}</Notice>
            <Button size="sm" variant="secondary" onClick={() => void refreshAssistantProfiles()}>重试读取配置</Button>
          </> : <>
            <p>配置服务地址和模型后开始对话。</p>
            <Button size="sm" onClick={onOpenSettings}>配置 AI 助手</Button>
          </>}
      </div>}
  </AssistantShell>;
}
