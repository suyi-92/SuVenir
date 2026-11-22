import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ComponentProps, type ReactNode, type RefObject } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { Button, DropdownMenu, IconButton, Notice, Popover, TextArea } from "@mono-ui/core";
import { ArrowUp, BookOpen, ChevronDown, FileText, History, MessageSquareMore, ScrollText, Square, TextCursorInput } from "lucide-react";
import { AssistantHistoryList } from "./AssistantHistoryList";
import { AssistantKnowledgePanel } from "./AssistantKnowledgePanel";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { SuTermTooltip } from "./SuTermTooltip";
import {
  assistantLocalFileLimitBytes, assistantMessages, assistantQuestion, assistantQuestionLimit,
  assistantRichDocumentLimitBytes, assistantSummary, assistantSummaryLimit, attachmentDisplayLabel,
  extractLocalTextFileExcerpt, formatAssistantSessionInfo, formatCitationAuditSummary,
  formatKnowledgeRagPromptBlock, isBinaryOfficeOrPdfFileName, mcpWireToolDisplayName, sameAssistantTarget,
  type AssistantAttachment, type AssistantAttachmentKind, type AssistantKnowledgeCitation,
  type AssistantMode, type AssistantRequestMessage, type AssistantSessionInfo, type AssistantTerminalTarget,
  type AssistantToolCall, type AssistantTurn,
} from "./ai-assistant";
import {
  getAssistantHistorySession, recordAssistantHistoryTurn, useAssistantHistoryStatus,
  type AssistantHistorySessionDetail, type AssistantToolAuditEntry,
} from "./assistant-history";
import {
  extractAssistantDocumentAttachment, searchAssistantKnowledge, useAssistantKnowledge,
} from "./assistant-knowledge";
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
  confirmConnect?: { hostId: string; hostName: string };
  confirmedSummary?: string;
  details?: AssistantToolDetails;
  approval?: ToolActionApproval;
}

interface DisplayTurn extends AssistantTurn {
  id: string;
  source: AttachmentSource | null;
  attachmentMeta?: AttachmentMeta | null;
  streamingTools?: StreamingToolSlot[];
  toolActions?: ToolActionBadge[];
}

interface ActiveRequest {
  turn: DisplayTurn;
  currentRequestId: string;
  abortWait?: () => void;
}

const attachmentLabel: Record<AssistantAttachmentKind, string> = {
  selection: "终端选区",
  tail: "终端摘录",
  "local-file": "本地文件",
  "sftp-file": "SFTP 文件",
};
const localFileAccept = ".pdf,.docx,.xlsx,.csv,.tsv,.txt,.log,.conf,.cfg,.ini,.yaml,.yml,.json,.toml,.md,.markdown,.env,.sh,.bash,.zsh,.fish,.ps1,.py,.rs,.ts,.tsx,.js,.css,.xml,.sql,.service";
const transcriptTurnLimit = 100;
const maxToolRounds = 6;
const modePreferenceKey = "suterm.ai.mode.v1";
const connectionDetailsLabel = "AI 连接详情";
const profileChangedMessage = "助手配置已变更，请重新读取后再试。";
const activationChangedMessage = "当前助手配置已切换，请重新选择后再试。";

function readInitialAssistantMode(): AssistantMode {
  try {
    return localStorage.getItem(modePreferenceKey) === "ask" ? "ask" : "agent";
  } catch {
    return "agent";
  }
}

function streamingToolLabel(name: string): string {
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
  const sourceKind = turn.source?.kind ?? turn.attachmentMeta?.kind ?? null;
  const sourceTargetLabel = turn.source?.label ?? turn.attachmentMeta?.label ?? "";
  const foreignRevision = outcome !== undefined && turn.profileRevision !== currentProfileRevision;
  const streamingSlots = outcome === undefined ? (turn.streamingTools ?? []) : [];
  const hasToolItems = Boolean(turn.toolActions?.length || streamingSlots.length);
  const waitingApproval = outcome === undefined && turn.toolActions?.some(action =>
    action.approval && (action.approval.type === "terminal_read" || action.approval.state === "pending"));
  const runningDiagnostic = outcome === undefined && turn.toolActions?.some(action =>
    action.approval && (action.approval.type !== "terminal_read" && action.approval.state === "running"));

  return <article className="ai-assistant-turn">
    <div className="ai-assistant-question">
      <strong className="ui-sr-only">你</strong>
      <p>{turn.question}</p>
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
          : "正在生成…"}</span>}
        {foreignRevision && <span className="ai-assistant-foreign-turn">其他配置记录（仅显示）</span>}
      </div>
      {hasToolItems && <ul className="ai-assistant-tool-list" aria-label="助手工具操作">
        {turn.toolActions?.map(action => {
          if (outcome === undefined && action.approval) {
            const approval = action.approval;
            if (approval.type === "ssh_diagnostic") {
              const canDraftDiag = Boolean(approval.draftTarget && sameAssistantTarget(approval.draftTarget, target));
              return <li key={action.id} className="ai-assistant-approval-card" role="region" aria-label="工具执行审批">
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
  sessionId, assistantMode, autoRagEnabled, profile, activationEpoch, profileLoading, profileError, switching, draftPresent, activeSessionIdRef,
  hasRecordedTurnRef, activeTurnPresentRef, initialSession, hidden, profilePicker, profileFeedback, visible,
  terminalTarget, sessionInfo, captureTerminal, validateTerminalTarget, onDraftCommand, onSaveCommand, onRunTool, onConfirmConnectHost,
  pendingAttachment, onConsumePendingAttachment,
}: Pick<Props,
  "visible" | "terminalTarget" | "sessionInfo" | "captureTerminal" | "validateTerminalTarget" | "onDraftCommand" | "onSaveCommand"
  | "onRunTool" | "onConfirmConnectHost" | "pendingAttachment" | "onConsumePendingAttachment"
> & {
  sessionId: string;
  assistantMode: AssistantMode;
  autoRagEnabled: boolean;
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
    (initialSession?.turns ?? []).map(stored => ({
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
    })),
  );
  const [pending, setPending] = useState<DisplayTurn | null>(null);
  const [question, setQuestion] = useState("");
  const [attachment, setAttachment] = useState<AttachmentPreview | null>(null);
  const [dismissedInfoKey, setDismissedInfoKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [scopeError, setScopeError] = useState("");
  const active = useRef<ActiveRequest | null>(null);
  const latestRequestId = useRef<string | null>(null);
  const approvalResolverRef = useRef<{ actionId: string; resolve: (choice: ApprovalDecision | "aborted") => void } | null>(null);
  const diagnosticCancelRef = useRef<{ actionId: string; cancel: () => void } | null>(null);
  const sessionTrustedMcpToolsRef = useRef<Set<string>>(new Set());
  const localFileInputRef = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followReply = useRef(true);
  const stale = attachment !== null && attachment.target !== null && !sameAssistantTarget(attachment.target, terminalTarget);
  const profileIssue = profileError || scopeError;
  const profileUnavailable = profileLoading || !!profileIssue;
  const sendLabel = pending ? "停止生成" : "发送给助手";
  const hasDraft = !pending && (!!question.trim() || attachment !== null);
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
    request?.abortWait?.();
    if (request) void cancelRequest(request.currentRequestId).catch(() => undefined);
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

  async function handleLocalFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || active.current) return;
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
      setAttachment(null);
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
        attachmentKind: finalized.source?.kind ?? null,
        attachmentLabel: finalized.source?.label || null,
        ...(toolAudit ? { toolAudit } : {}),
      }).then(saved => {
        if (saved && activeSessionIdRef.current === currentSessionId) hasRecordedTurnRef.current = true;
      }, () => undefined);
    }
  }

  function runningToolLabel(name: string): string {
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
      const done = (choice: ApprovalDecision | "aborted") => {
        if (approvalResolverRef.current?.actionId === actionId) {
          approvalResolverRef.current = null;
        }
        stream.abortWait = undefined;
        resolve(choice);
      };
      approvalResolverRef.current = { actionId, resolve: done };
      stream.abortWait = () => done("aborted");
    });
  }

  function handleResolveApproval(actionId: string, decision: ApprovalDecision, approval?: ToolActionApproval) {
    const pendingResolver = approvalResolverRef.current;
    if (!pendingResolver || pendingResolver.actionId !== actionId) return;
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
    pendingResolver.resolve(decision);
  }

  function handleCancelDiagnostic(actionId: string) {
    const running = diagnosticCancelRef.current;
    if (running && running.actionId === actionId) {
      running.cancel();
    }
  }

  async function runStep(
    stream: ActiveRequest,
    stepRequestId: string,
    stepMessages: AssistantRequestMessage[],
    enableTools: boolean,
  ): Promise<{ stepText: string; toolCalls: AssistantToolCall[]; truncated: boolean } | null> {
    let stepText = "";
    let stepToolCalls: AssistantToolCall[] = [];
    let stepTruncated = false;
    let channelDone = false;
    let invokeResolved = false;
    let settleStep: (() => void) | null = null;
    const bothDone = new Promise<void>(resolve => { settleStep = resolve; });
    const checkDone = () => {
      if (channelDone && invokeResolved) settleStep?.();
    };
    const baseAnswer = stream.turn.answer;
    const prefix = baseAnswer && !baseAnswer.endsWith("\n") ? `${baseAnswer}\n\n` : baseAnswer;

    const onEvent = new Channel<StreamEvent>(event => {
      if (active.current !== stream || stream.currentRequestId !== stepRequestId) return;
      if (event.type === "delta") {
        stepText += event.text;
        stream.turn = { ...stream.turn, answer: prefix + stepText };
        setPending(stream.turn);
      } else if (event.type === "toolCallDelta") {
        const currentSlots = stream.turn.streamingTools ?? [];
        const nextSlot: StreamingToolSlot = { index: event.index, id: event.id, name: event.name };
        const streamingTools = currentSlots.some(slot => slot.index === event.index)
          ? currentSlots.map(slot => slot.index === event.index ? nextSlot : slot)
          : [...currentSlots, nextSlot];
        stream.turn = { ...stream.turn, streamingTools };
        setPending(stream.turn);
      } else if (event.type === "toolCalls") {
        stepToolCalls = event.calls;
      } else if (event.type === "done") {
        stepTruncated = Boolean(event.truncated);
        channelDone = true;
        checkDone();
      }
    });

    stream.currentRequestId = stepRequestId;
    stream.abortWait = () => settleStep?.();
    latestRequestId.current = stepRequestId;
    await invoke<void>("assistant_chat_stream", {
      request: {
        requestId: stepRequestId,
        profileId: profile.id,
        revision: profile.connectionRevision,
        activationEpoch,
        messages: stepMessages,
        ...(enableTools ? { enableTools: true } : {}),
      },
      onEvent,
    });
    if (active.current !== stream || stream.currentRequestId !== stepRequestId) return null;
    invokeResolved = true;
    checkDone();
    await bothDone;
    stream.abortWait = undefined;
    if (active.current !== stream || stream.currentRequestId !== stepRequestId) return null;
    if (stream.turn.streamingTools?.length) {
      stream.turn = { ...stream.turn, streamingTools: undefined };
      setPending(stream.turn);
    }
    return { stepText, toolCalls: stepToolCalls, truncated: stepTruncated };
  }

  function updateToolBadge(stream: ActiveRequest, badge: ToolActionBadge) {
    stream.turn = {
      ...stream.turn,
      toolActions: (stream.turn.toolActions ?? []).map(item => item.id === badge.id ? badge : item),
    };
    setPending(stream.turn);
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
      const displayedQuestion = assistantQuestion(question);
      if (!displayedQuestion) throw new Error("请输入要发送的问题。");
      if (attachment?.target) validateTerminalTarget(attachment.target);

      let ragCitations: AssistantKnowledgeCitation[] = [];
      if (autoRagEnabled && isTauri()) {
        try {
          const hits = await searchAssistantKnowledge(displayedQuestion, 4);
          ragCitations = hits.map(hit => ({
            docId: hit.docId,
            docTitle: hit.docTitle,
            sectionTitle: hit.sectionTitle,
            snippet: hit.snippet,
            fileType: hit.fileType,
          }));
        } catch {
          // Non-fatal: proceed without RAG chunks if local search fails.
        }
      }
      const knowledgeContext = formatKnowledgeRagPromptBlock(ragCitations);
      const baseMessages = assistantMessages(
        turns.filter(turn => turn.outcome === "complete"),
        displayedQuestion,
        excerpt,
        profile.connectionRevision,
        activeSessionInfoText,
        source ? { kind: source.kind, label: source.label } : null,
        knowledgeContext,
      );
      const initialBadges: ToolActionBadge[] = ragCitations.length > 0
        ? [{
            id: `rag-${crypto.randomUUID().slice(0, 8)}`,
            summary: formatCitationAuditSummary(ragCitations),
            tone: "neutral",
            details: {
              summaryLabel: `查看引用的知识库片段（${ragCitations.length} 处）`,
              previewText: ragCitations
                .map((c, idx) => `[${idx + 1}] 《${c.docTitle}》${c.sectionTitle ? ` · ${c.sectionTitle}` : ""}\n${c.snippet}`)
                .join("\n\n"),
            },
          }]
        : [];
      const turnId = crypto.randomUUID();
      const stream: ActiveRequest = {
        currentRequestId: turnId,
        turn: {
          id: turnId,
          question: displayedQuestion,
          answer: "",
          source,
          attachedTerminal: source !== null,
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

      const stepMessages: AssistantRequestMessage[] = [...baseMessages];
      for (let round = 0; round <= maxToolRounds; round++) {
        const enableTools = assistantMode === "agent" && Boolean(onRunTool) && round < maxToolRounds;
        const stepId = round === 0 ? turnId : crypto.randomUUID();
        const result = await runStep(stream, stepId, stepMessages, enableTools);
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
          const pendingBadge: ToolActionBadge = {
            id: call.id,
            summary: runningToolLabel(call.name),
            tone: "running",
          };
          stream.turn = {
            ...stream.turn,
            toolActions: [...(stream.turn.toolActions ?? []), pendingBadge],
          };
          setPending(stream.turn);

          let executed: AssistantToolExecution;
          try {
            executed = await onRunTool(call, { attachedTerminal: source !== null });
          } catch (reason) {
            const errText = assistantErrorText(reason);
            executed = {
              kind: "immediate",
              resultJson: encodeAssistantToolJson({ ok: false, error: errText }),
              summary: `工具执行失败：${errText}`,
              tone: "warning",
            };
          }
          if (active.current !== stream) return;

          if (executed.kind === "approve_terminal_read") {
            updateToolBadge(stream, {
              id: call.id,
              summary: `待审批 · 读取当前终端输出：${executed.targetLabel}`,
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
            followReply.current = true;
            const decision = await waitForUserApproval(stream, call.id);
            if (decision === "aborted" || active.current !== stream) return;
            if (decision === "approve") {
              updateToolBadge(stream, {
                id: call.id,
                summary: `已读取终端输出：${executed.targetLabel}（${executed.lineCount} 行）`,
                tone: "success",
                details: {
                  summaryLabel: `查看已发送的终端摘录（${executed.lineCount} 行）`,
                  previewText: executed.previewText,
                },
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: true,
                  target: executed.targetLabel,
                  lineCount: executed.lineCount,
                  ...(executed.sourceNote ? { sourceNote: executed.sourceNote } : {}),
                  output: executed.previewText,
                }),
              });
            } else {
              updateToolBadge(stream, {
                id: call.id,
                summary: `已拒绝读取终端输出：${executed.targetLabel}`,
                tone: "warning",
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: false,
                  status: "rejected_by_user",
                  message: "用户拒绝发送当前终端输出，请根据已有信息回答或提示用户手动选择文本附加。",
                }),
              });
            }
            continue;
          }

          if (executed.kind === "approve_sftp_read") {
            const sftpApproval: Extract<ToolActionApproval, { type: "sftp_read" }> = {
              type: "sftp_read",
              state: "pending",
              hostName: executed.hostName,
              path: executed.path,
              reason: executed.reason,
            };
            updateToolBadge(stream, {
              id: call.id,
              summary: `待审批 · 读取 SFTP 文件：${executed.hostName}:${executed.path}`,
              tone: "running",
              approval: sftpApproval,
            });
            followReply.current = true;
            const decision = await waitForUserApproval(stream, call.id);
            if (decision === "aborted" || active.current !== stream) return;
            if (decision !== "approve") {
              updateToolBadge(stream, {
                id: call.id,
                summary: `已拒绝读取 SFTP 文件：${executed.hostName}:${executed.path}`,
                tone: "warning",
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: false,
                  status: "rejected_by_user",
                  path: executed.path,
                  message: "用户拒绝读取该 SFTP 远端文件，请勿重复请求同一路径。",
                }),
              });
              continue;
            }
            updateToolBadge(stream, {
              id: call.id,
              summary: `正在读取 SFTP 文件：${executed.hostName}:${executed.path}…`,
              tone: "running",
              approval: { ...sftpApproval, state: "running" },
            });
            try {
              const readResult = await executed.readFile();
              if (active.current !== stream) return;
              updateToolBadge(stream, {
                id: call.id,
                summary: `已读取 SFTP 文件：${executed.hostName}:${executed.path}`,
                tone: "success",
                details: {
                  summaryLabel: `查看已读取的文件内容${readResult.sourceNote ? "（已截取）" : ""}`,
                  previewText: readResult.text,
                },
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: true,
                  hostName: executed.hostName,
                  path: executed.path,
                  ...(readResult.sourceNote ? { sourceNote: readResult.sourceNote } : {}),
                  content: readResult.text,
                }),
              });
            } catch (reason) {
              if (active.current !== stream) return;
              const errMsg = assistantErrorText(reason);
              updateToolBadge(stream, {
                id: call.id,
                summary: `读取 SFTP 文件失败：${errMsg}`,
                tone: "warning",
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: false,
                  path: executed.path,
                  error: errMsg,
                }),
              });
            }
            continue;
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
            updateToolBadge(stream, {
              id: call.id,
              summary: `待审批 · 远端只读诊断：${executed.hostName}`,
              tone: "running",
              approval: approvalInfo,
            });
            followReply.current = true;
            const decision = await waitForUserApproval(stream, call.id);
            if (decision === "aborted" || active.current !== stream) return;

            if (decision === "draft") {
              updateToolBadge(stream, {
                id: call.id,
                summary: `已放入命令草稿：${executed.hostName}`,
                tone: "neutral",
                details: { summaryLabel: "查看诊断命令", command: executed.command },
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: false,
                  status: "moved_to_draft",
                  hostId: executed.hostId,
                  hostName: executed.hostName,
                  command: executed.command,
                  message: "用户选择将该命令放入交互终端的命令草稿自行核对执行，无需重复发起执行。",
                }),
              });
              continue;
            }

            if (decision === "reject") {
              updateToolBadge(stream, {
                id: call.id,
                summary: `已拒绝远端诊断：${executed.hostName}`,
                tone: "warning",
                details: { summaryLabel: "查看已拒绝的命令", command: executed.command },
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: false,
                  status: "rejected_by_user",
                  hostId: executed.hostId,
                  hostName: executed.hostName,
                  command: executed.command,
                  message: "用户拒绝了本次远端诊断命令执行，请勿重复发起相同命令。",
                }),
              });
              continue;
            }

            updateToolBadge(stream, {
              id: call.id,
              summary: `正在远端执行诊断：${executed.hostName}…`,
              tone: "running",
              approval: { ...approvalInfo, state: "running" },
            });
            const execAbort = new AbortController();
            diagnosticCancelRef.current = { actionId: call.id, cancel: () => execAbort.abort() };
            stream.abortWait = () => execAbort.abort();
            const diagResult = await executed.execute(execAbort.signal);
            if (diagnosticCancelRef.current?.actionId === call.id) {
              diagnosticCancelRef.current = null;
            }
            stream.abortWait = undefined;
            if (active.current !== stream) return;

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
            updateToolBadge(stream, {
              id: call.id,
              summary,
              tone: okZero ? "success" : "warning",
              details: {
                summaryLabel: `查看命令与输出${diagResult.truncated ? "（已截断）" : ""}`,
                command: executed.command,
                stdout: diagResult.stdout,
                stderr: diagResult.stderr,
              },
            });
            stepMessages.push({
              role: "tool",
              toolCallId: call.id,
              content: encodeAssistantToolJson({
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
            });
            continue;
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
              updateToolBadge(stream, {
                id: call.id,
                summary: `待审批 · MCP 工具：${executed.serverName} · ${executed.toolName}`,
                tone: "running",
                approval: mcpApproval,
              });
              followReply.current = true;
              const decision = await waitForUserApproval(stream, call.id);
              if (decision === "aborted" || active.current !== stream) return;

              if (decision === "reject" || (decision !== "approve" && decision !== "allow_session")) {
                updateToolBadge(stream, {
                  id: call.id,
                  summary: `已拒绝 MCP 工具：${executed.serverName} · ${executed.toolName}`,
                  tone: "warning",
                  details: {
                    summaryLabel: "查看已拒绝的调用参数",
                    previewText: executed.argumentsPreview,
                  },
                });
                stepMessages.push({
                  role: "tool",
                  toolCallId: call.id,
                  content: encodeAssistantToolJson({
                    ok: false,
                    status: "rejected_by_user",
                    serverName: executed.serverName,
                    toolName: executed.toolName,
                    message: "用户拒绝了本次外部 MCP 工具调用，请勿重复发起相同调用。",
                  }),
                });
                continue;
              }
              if (decision === "allow_session") {
                sessionTrustedMcpToolsRef.current.add(trustKey);
              }
            }

            updateToolBadge(stream, {
              id: call.id,
              summary: `正在调用 MCP 工具：${executed.serverName} · ${executed.toolName}…`,
              tone: "running",
              approval: { ...mcpApproval, state: "running" },
            });
            const mcpAbort = new AbortController();
            diagnosticCancelRef.current = { actionId: call.id, cancel: () => mcpAbort.abort() };
            stream.abortWait = () => mcpAbort.abort();
            try {
              const mcpRes = await executed.execute(mcpAbort.signal);
              if (diagnosticCancelRef.current?.actionId === call.id) {
                diagnosticCancelRef.current = null;
              }
              stream.abortWait = undefined;
              if (active.current !== stream) return;

              const detailText = `调用参数:\n${executed.argumentsPreview}\n\n返回结果:\n${mcpRes.output}`;
              updateToolBadge(stream, {
                id: call.id,
                summary: mcpRes.isError
                  ? `MCP 工具返回错误：${executed.serverName} · ${executed.toolName}`
                  : `已调用 MCP 工具：${executed.serverName} · ${executed.toolName}`,
                tone: mcpRes.isError ? "warning" : "success",
                details: {
                  summaryLabel: `查看调用参数与返回结果${mcpRes.truncated ? "（已截断）" : ""}`,
                  previewText: detailText,
                },
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: !mcpRes.isError,
                  serverName: executed.serverName,
                  toolName: executed.toolName,
                  truncated: mcpRes.truncated,
                  output: mcpRes.output,
                }),
              });
            } catch (reason) {
              if (diagnosticCancelRef.current?.actionId === call.id) {
                diagnosticCancelRef.current = null;
              }
              stream.abortWait = undefined;
              if (active.current !== stream) return;
              const errMsg = assistantErrorText(reason);
              updateToolBadge(stream, {
                id: call.id,
                summary: `调用 MCP 工具失败：${executed.serverName} · ${executed.toolName}（${errMsg}）`,
                tone: "warning",
                details: {
                  summaryLabel: "查看调用参数",
                  previewText: executed.argumentsPreview,
                },
              });
              stepMessages.push({
                role: "tool",
                toolCallId: call.id,
                content: encodeAssistantToolJson({
                  ok: false,
                  serverName: executed.serverName,
                  toolName: executed.toolName,
                  error: errMsg,
                }),
              });
            }
            continue;
          }

          updateToolBadge(stream, {
            id: call.id,
            summary: executed.summary,
            tone: executed.tone ?? "neutral",
            confirmConnect: executed.confirmConnect,
            details: executed.details,
          });
          stepMessages.push({
            role: "tool",
            toolCallId: call.id,
            content: executed.resultJson,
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
    const requestId = request.currentRequestId;
    request.abortWait?.();
    request.turn = {
      ...request.turn,
      streamingTools: undefined,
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
          : item,
      ),
    };
    finish(request, "stopped");
    void cancelRequest(requestId).catch(reason => {
      if (latestRequestId.current === requestId) setError(assistantErrorText(reason));
    });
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
      {!turns.length && !pending && <div className="ai-assistant-empty">
        <MessageSquareMore size={26} aria-hidden="true" />
        <p>{terminalTarget ? "可直接提问，也可以附加终端选区、摘录或本地文本文件。" : "在下方输入问题或附加本地日志/配置文件，开始对话。"}</p>
      </div>}
      {turns.map(turn => <TurnView key={turn.id} turn={turn} outcome={turn.outcome}
        target={terminalTarget} currentProfileRevision={profile.connectionRevision}
        onDraftCommand={onDraftCommand} onSaveCommand={onSaveCommand} onConfirmConnect={handleConfirmConnect} />)}
      {pending && <TurnView turn={pending} target={terminalTarget} currentProfileRevision={profile.connectionRevision}
        onDraftCommand={onDraftCommand} onSaveCommand={onSaveCommand}
        onResolveApproval={handleResolveApproval} onCancelDiagnostic={handleCancelDiagnostic} />}
    </div>
    <form className="ai-assistant-compose ui-scroll-area" autoComplete="off" onSubmit={event => {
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
      <div className="ai-assistant-editor">
        <textarea className="ai-assistant-editor-input" aria-label="要发送的问题" placeholder="输入问题"
          rows={2} value={question} disabled={!!pending} maxLength={assistantQuestionLimit}
          onChange={event => setQuestion(event.target.value)} />
        <div className="ai-assistant-editor-toolbar">
          {(!attachment || stale) && <div className="ai-assistant-capture-actions">
            <SuTermTooltip content="添加本地文件（支持文本、PDF、Word、Excel、CSV）">
              <Button type="button" size="sm" variant="ghost" data-icon-only aria-label="添加本地文本文件"
                disabled={!!pending} onClick={() => localFileInputRef.current?.click()}>
                <FileText size={16} aria-hidden="true" />
              </Button>
            </SuTermTooltip>
            {terminalTarget && <>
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
          </div>}
          {profilePicker}
          <SuTermTooltip content={sendLabel}>
            <Button type={pending ? "button" : "submit"} size="sm" variant={pending ? "secondary" : "primary"}
              data-icon-only aria-label={sendLabel}
              disabled={!pending && (!assistantQuestion(question) || stale || profileUnavailable || switching)}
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
          : "仅问答（不调用工具）"}</dd>
        <dt>本地知识库</dt>
        <dd>{knowledgeState.status.enabledCount > 0
          ? `已启用 ${knowledgeState.status.enabledCount} 篇（${knowledgeState.status.autoRag ? "自动检索开启" : "仅工具按需检索"}）`
          : "暂无启用文档"}</dd>
        <dt>网络代理</dt><dd>{assistantProxyLabels[profile.proxyMode ?? "system"]}</dd>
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
  const autoRagEnabled = knowledgeState.status.autoRag && knowledgeState.status.enabledCount > 0;

  return <div className="ai-assistant" onKeyDown={event => {
    if (subviewOpen && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (historyOpen) {
        setHistoryOpen(false);
        historyTriggerRef.current?.focus({ preventScroll: true });
      } else if (knowledgeOpen) {
        setKnowledgeOpen(false);
        knowledgeTriggerRef.current?.focus({ preventScroll: true });
      }
    }
  }}>
    <header className="ai-assistant-heading">
      <div className="ai-assistant-heading-title">
        <h2>{historyOpen ? "历史会话" : knowledgeOpen ? "本地知识库" : "AI 助手"}</h2>
        {desktop && profile && !subviewOpen && <div className="ai-assistant-mode-picker"><DropdownMenu side="bottom" align="start" trigger={
          <Button type="button" size="sm" variant="ghost"
            disabled={switching} aria-label="切换助手模式"
            aria-description={assistantMode === "agent" ? "排障助手（启用工具）" : "仅问答（不调用工具）"}>
            <span className="ai-assistant-mode-label">
              <span>{assistantMode === "agent" ? "排障助手" : "仅问答"}</span>
              <ChevronDown size={12} aria-hidden="true" />
            </span>
          </Button>
        } items={[
          {
            id: "agent",
            label: assistantMode === "agent" ? "排障助手（当前 · 工作台与 MCP 工具）" : "排障助手（工作台与 MCP 工具）",
            disabled: assistantMode === "agent",
            onSelect: () => selectAssistantMode("agent"),
          },
          {
            id: "ask",
            label: assistantMode === "ask" ? "仅问答（当前 · 纯问答与命令草稿）" : "仅问答（纯问答与命令草稿）",
            disabled: assistantMode === "ask",
            onSelect: () => selectAssistantMode("ask"),
          },
        ]} /></div>}
      </div>
      <div className="ai-assistant-heading-actions">
        {desktop && <>
          <SuTermTooltip content={knowledgeOpen ? "返回对话" : "本地知识库"}>
            <Button ref={knowledgeTriggerRef} type="button" size="sm" variant={knowledgeOpen ? "secondary" : "ghost"} data-icon-only
              aria-label="知识库" aria-pressed={knowledgeOpen} disabled={!profile || switching}
              onClick={() => {
                setConnectionDetailsOpen(false);
                setHistoryOpen(false);
                setKnowledgeOpen(previous => !previous);
              }}>
              <BookOpen size={15} aria-hidden="true" />
            </Button>
          </SuTermTooltip>
          <SuTermTooltip content={historyOpen ? "返回对话" : "历史会话"}>
            <Button ref={historyTriggerRef} type="button" size="sm" variant={historyOpen ? "secondary" : "ghost"} data-icon-only
              aria-label="历史会话" aria-pressed={historyOpen} disabled={!profile || switching}
              onClick={() => {
                setConnectionDetailsOpen(false);
                setKnowledgeOpen(false);
                setHistoryLoadError("");
                setHistoryOpen(previous => !previous);
              }}>
              <History size={15} aria-hidden="true" />
            </Button>
          </SuTermTooltip>
          <SuTermTooltip content="新对话">
            <IconButton label="新对话" icon="plus" size="sm" variant="ghost" disabled={!profile || switching}
              onClick={() => {
                setHistoryOpen(false);
                setKnowledgeOpen(false);
                setHistoryLoadError("");
                resetToFreshConversation();
              }} />
          </SuTermTooltip>
          <SuTermTooltip content="AI 助手设置">
            <IconButton label="AI 助手设置" icon="settings" size="sm" variant="ghost" onClick={onOpenSettings} />
          </SuTermTooltip>
        </>}
        <SuTermTooltip content="收起 AI 助手">
          <IconButton label="收起 AI 助手" icon="close" size="sm" variant="ghost" onClick={onClose} />
        </SuTermTooltip>
      </div>
    </header>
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
        autoRagEnabled={autoRagEnabled} profile={profile} activationEpoch={active.epoch}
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
  </div>;
}
