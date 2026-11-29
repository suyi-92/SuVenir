import React from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  CornerDownRight,
  FileText,
  GitBranch,
  Layers,
  RefreshCw,
  Settings,
  SquarePen,
  Terminal,
} from 'lucide-react';
import {
  Badge,
  Button,
  Collapsible,
  Inline,
  Notice,
  Popover,
  Spinner,
  Stack,
  Text,
} from '@sukit/primitives';
import { DiffView } from '@sukit/workbench';
import { UserInputRequestCard } from './UserInputRequestCard.tsx';
import { MarkdownContent } from '../markdown.tsx';
import {
  estimateUsageCostBreakdown,
  formatUsdCost,
} from '../modelCapabilities.ts';
import type {
  ActionState,
  ApprovalChoice,
  ConversationItem,
  ForkMode,
  ImageAttachmentInput,
  ProviderProfile,
  UserQuestionAnswer,
} from '../types.ts';

function PanelSectionCard({
  title,
  description,
  children,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="sudex-section-card">
      <div className="sudex-section-card-head">
        <Text size="label">{title}</Text>
        {description ? (
          <Text size="small" tone="muted">
            {description}
          </Text>
        ) : null}
      </div>
      {children}
    </section>
  );
}

export function formatCompactTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export function formatByteSizeShort(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export interface FailedTurnRetryInfo {
  promptText: string;
  contextLabel: string | null;
  referencedFiles: string[];
  attachments: ImageAttachmentInput[];
  missingAttachmentsCount: number;
  providerId: string;
  canShowRetry: boolean;
}

function formatActionStateLabel(state: ActionState): string {
  switch (state) {
    case 'proposed':
      return '准备中';
    case 'awaitingApproval':
      return '待审批';
    case 'queued':
      return '排队中';
    case 'running':
      return '运行中';
    case 'succeeded':
      return '已完成';
    case 'failed':
      return '执行失败';
    case 'cancelled':
      return '已取消';
    case 'unknown':
      return '待核实';
  }
}

function actionBadgeTone(
  state: ActionState,
): 'neutral' | 'positive' | 'accent' | 'danger' {
  switch (state) {
    case 'succeeded':
      return 'positive';
    case 'running':
    case 'queued':
    case 'awaitingApproval':
      return 'accent';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

function DiffPreviewView({ diff }: { diff: string }) {
  return (
    <div data-testid="sudex-diff-preview">
      <DiffView diff={diff} />
    </div>
  );
}

function formatApprovalDecisionMeta(decision: ApprovalChoice): {
  label: string;
  tone: 'neutral' | 'positive' | 'accent' | 'danger';
} {
  switch (decision) {
    case 'approveOnce':
      return { label: '已允许执行', tone: 'positive' };
    case 'approveForThread':
      return { label: '本会话已授权', tone: 'positive' };
    case 'approvePrefix':
      return { label: '已加入前缀白名单', tone: 'positive' };
    case 'reject':
      return { label: '已拒绝', tone: 'neutral' };
  }
}

function ActionItemRow({
  item,
  compact,
  highlighted,
  undoingItemId,
  canUndo,
  isBusy,
  onUndoAction,
}: {
  item: Extract<ConversationItem, { kind: 'action' }>;
  compact?: boolean;
  highlighted: boolean;
  undoingItemId: string | null;
  canUndo: boolean;
  isBusy: boolean;
  onUndoAction: (itemId: string) => Promise<void>;
}) {
  const isStreamingCommand =
    (item.toolName === 'command_run' || item.toolName === 'delegate_subagent') &&
    item.state === 'running' &&
    Boolean(item.outputText);
  const [userOpenOverride, setUserOpenOverride] = React.useState<boolean | null>(null);
  const wasStreamingRef = React.useRef(isStreamingCommand);
  const outputRef = React.useRef<HTMLPreElement | null>(null);
  const stickyBottomRef = React.useRef(true);
  const programmaticOutputScrollRef = React.useRef(false);

  React.useEffect(() => {
    if (highlighted) {
      setUserOpenOverride(true);
    }
  }, [highlighted]);

  React.useEffect(() => {
    if (!wasStreamingRef.current && isStreamingCommand) {
      stickyBottomRef.current = true;
    }
    if (wasStreamingRef.current && !isStreamingCommand) {
      // Preserve explicit user-open (`true`) while collapsing auto-opened (`null`) or user-closed (`false`).
      setUserOpenOverride((cur) => (cur === true ? true : null));
    }
    wasStreamingRef.current = isStreamingCommand;
  }, [isStreamingCommand]);

  const handleOutputScroll = React.useCallback(() => {
    if (programmaticOutputScrollRef.current) return;
    const el = outputRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickyBottomRef.current = distanceFromBottom <= 24;
  }, []);

  React.useEffect(() => {
    const el = outputRef.current;
    if (isStreamingCommand && el && stickyBottomRef.current) {
      programmaticOutputScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      requestAnimationFrame(() => {
        programmaticOutputScrollRef.current = false;
      });
    }
  }, [isStreamingCommand, item.outputText]);

  const effectiveOpen = userOpenOverride ?? (!compact && isStreamingCommand);
  const stateLabel = formatActionStateLabel(item.state);
  const checkSuffix =
    item.toolName === 'sukit_check' &&
    typeof item.exitCode === 'number' &&
    !item.targetLabel.includes('违例')
      ? item.exitCode === 0
        ? ' (0 违例)'
        : ' (检出违例)'
      : '';
  const undoneSuffix = item.undone ? ' · 已撤销' : '';
  const actionTitle = `${stateLabel} · ${item.verb} ${item.targetLabel}${checkSuffix}${undoneSuffix}`;
  const showOutputPre = Boolean(
    item.outputText &&
      (!item.diffPreview ||
        item.toolName === 'command_run' ||
        item.toolName === 'delegate_subagent'),
  );
  const showUndoButton = Boolean(
    canUndo && item.undoToken && !item.undone && item.state === 'succeeded',
  );

  return (
    <div
      className="sudex-item-wrap sudex-item-action"
      data-sudex-item-id={item.id}
      data-highlighted={highlighted ? 'true' : undefined}
      data-testid="sudex-action-row"
    >
      <Collapsible
        flush
        title={compact ? (
          <span className="sudex-command-summary" title={item.targetLabel}>
            {item.state === 'failed' || (item.exitCode != null && item.exitCode !== 0) ? '命令执行失败 · ' : ''}
            {item.toolName?.startsWith('command_bg_') ? `${item.verb} ` : ''}{item.targetLabel}
          </span>
        ) : actionTitle}
        open={effectiveOpen}
        onOpenChange={(nextOpen) => setUserOpenOverride(nextOpen)}
      >
        <Stack gap={2}>
          <Inline gap={2} wrap>
            <Badge tone={actionBadgeTone(item.state)}>{stateLabel}</Badge>
            {item.undone ? (
              <span data-testid="sudex-action-undone-badge">
                <Badge tone="neutral">已撤销</Badge>
              </span>
            ) : null}
            {typeof item.exitCode === 'number' ? (
              <Badge tone={item.exitCode === 0 ? 'positive' : 'danger'}>
                {`退出码 ${item.exitCode}`}
              </Badge>
            ) : null}
            {item.operationId ? (
              <Text size="xs" mono tone="muted">
                ID: {item.operationId}
              </Text>
            ) : null}
            {showUndoButton ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={13} strokeWidth={1.7} />}
                disabled={isBusy || (undoingItemId !== null && undoingItemId !== item.id)}
                loading={undoingItemId === item.id}
                onClick={() => void onUndoAction(item.id)}
                data-testid="sudex-undo-edit-btn"
              >
                撤销修改
              </Button>
            ) : null}
          </Inline>
          {item.detail ? (
            <Text size="small" tone="secondary">
              {item.detail}
            </Text>
          ) : null}
          {item.diffPreview ? <DiffPreviewView diff={item.diffPreview} /> : null}
          {showOutputPre ? (
            <pre
              ref={outputRef}
              className="sudex-cmd-output sk-scroll"
              data-wrap={item.toolName === 'delegate_subagent' ? 'true' : undefined}
              onScroll={handleOutputScroll}
              data-testid="sudex-action-output"
            >
              <code>{item.outputText}</code>
            </pre>
          ) : null}
        </Stack>
      </Collapsible>
    </div>
  );
}

function ReasoningDisclosure({
  title,
  text,
  forceOpen = false,
  streaming,
}: {
  title: string;
  text: string;
  forceOpen?: boolean;
  streaming: boolean;
}) {
  const [manualOpen, setManualOpen] = React.useState<boolean | null>(null);
  const effectiveOpen = forceOpen || (manualOpen ?? streaming);
  return (
    <div className="sudex-reasoning-wrap" data-testid="sudex-reasoning-block">
      <button
        type="button"
        className="sudex-reasoning-trigger"
        aria-expanded={effectiveOpen}
        onClick={() => setManualOpen(!effectiveOpen)}
      >
        <span>{title}</span>
        <ChevronRight
          size={13}
          strokeWidth={1.8}
          className="sudex-reasoning-chevron"
          data-open={effectiveOpen ? 'true' : undefined}
          aria-hidden="true"
        />
      </button>
      {effectiveOpen ? <div className="sudex-reasoning-text">{text}</div> : null}
    </div>
  );
}

export function CommandCluster({ running, count, forceOpen, children }: {
  running: boolean;
  count: number;
  forceOpen: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <div data-testid="sudex-command-cluster">
      <Collapsible
        flush
        open={forceOpen || open}
        onOpenChange={setOpen}
        title={<span className="sudex-command-heading"><Terminal size={14} aria-hidden="true" />
          {running ? '正在运行命令…' : `运行了命令 (${count})`}
        </span>}
      >
        {children}
      </Collapsible>
    </div>
  );
}

export function TurnProcessGroup({
  summaryLabel,
  defaultOpen,
  forceOpen,
  children,
}: {
  summaryLabel: string;
  defaultOpen: boolean;
  forceOpen: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  React.useEffect(() => {
    if (forceOpen) {
      setOpen(true);
    }
  }, [forceOpen]);
  const effectiveOpen = forceOpen || open;
  return (
    <div
      className="sudex-turn-process-group"
      data-open={effectiveOpen ? 'true' : 'false'}
      data-testid="sudex-turn-process-group"
    >
      <button
        type="button"
        className="sudex-turn-process-trigger"
        aria-expanded={effectiveOpen}
        onClick={() => setOpen((prev) => !prev)}
        data-testid="sudex-turn-process-toggle"
      >
        <span className="sudex-turn-process-label">{summaryLabel}</span>
        <ChevronRight
          size={13}
          strokeWidth={1.85}
          className="sudex-turn-process-chevron"
          data-open={effectiveOpen ? 'true' : undefined}
          aria-hidden="true"
        />
      </button>
      {effectiveOpen ? (
        <div className="sudex-turn-process-body" data-testid="sudex-turn-process-body">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export function ConversationItemRow({
  item,
  compactCommand,
  userTimestampLabel,
  turnDurationSec,
  highlighted,
  forceOpenReasoning,
  providerById,
  isTurnRunning,
  isFailedTurn,
  approvingId,
  undoingItemId,
  undoingTurnId,
  canUndo,
  canUndoTurn,
  canFork,
  isBusy,
  canRetry,
  failedRetryInfo,
  showBudgetContinue,
  onCopyCode,
  onCopyMessage,
  onOpenFileRef,
  onRequestApplyCode,
  onForkFromTurn,
  onRespondApproval,
  onRespondUserInput,
  onUndoAction,
  onUndoTurn,
  onContinueBudgetTurn,
  onRetryTurn,
  onOpenProviderSettings,
}: {
  item: ConversationItem;
  compactCommand?: boolean;
  userTimestampLabel?: string | null;
  turnDurationSec: number | null;
  highlighted: boolean;
  forceOpenReasoning?: boolean;
  providerById: ReadonlyMap<string, ProviderProfile>;
  isTurnRunning: boolean;
  isFailedTurn: boolean;
  approvingId: string | null;
  undoingItemId: string | null;
  undoingTurnId: string | null;
  canUndo: boolean;
  canUndoTurn: boolean;
  canFork: boolean;
  isBusy: boolean;
  canRetry: boolean;
  failedRetryInfo: FailedTurnRetryInfo | null;
  showBudgetContinue: boolean;
  onCopyCode: (code: string) => void;
  onCopyMessage: (content: string, label: string) => void;
  onOpenFileRef?: (path: string, line: number | null) => void;
  onRequestApplyCode?: (filePath: string, code: string) => void;
  onForkFromTurn: (
    turnId: string,
    mode: ForkMode,
    seedUserMsg?: Extract<ConversationItem, { kind: 'userMessage' }> | null,
  ) => Promise<void>;
  onRespondApproval: (
    approvalId: string,
    decision: ApprovalChoice,
    planDigest: string,
  ) => Promise<void>;
  onRespondUserInput: (
    requestId: string,
    answers: UserQuestionAnswer[],
    skipped: boolean,
  ) => Promise<void>;
  onUndoAction: (itemId: string) => Promise<void>;
  onUndoTurn: (turnId: string) => Promise<void>;
  onContinueBudgetTurn: () => Promise<void>;
  onRetryTurn: (retryInfo: FailedTurnRetryInfo) => Promise<void>;
  onOpenProviderSettings: (providerId?: string | null) => void;
}) {
  const [copiedInline, setCopiedInline] = React.useState(false);
  const [forkMenuOpen, setForkMenuOpen] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const triggerInlineCopy = (text: string, label: string) => {
    onCopyMessage(text, label);
    setCopiedInline(true);
    if (copyTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(copyTimerRef.current);
    }
    if (typeof window !== 'undefined') {
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedInline(false);
        copyTimerRef.current = null;
      }, 1400);
    }
  };
  if (item.kind === 'userMessage') {
    const refs = item.referencedFiles ?? [];
    const attachments = item.attachments ?? [];
    const textAttachments = item.textAttachments ?? [];
    return (
      <div
        className="sudex-item-wrap sudex-item-user"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
      >
        {userTimestampLabel ? (
          <div className="sudex-turn-timestamp" aria-hidden="true">
            {userTimestampLabel}
          </div>
        ) : null}
        <div className="sudex-user-bubble">
          {item.contextLabel ? (
            <div className="sudex-user-context">
              <Inline gap={1} wrap>
                <span className="sudex-user-ref-pill" data-testid="sudex-user-context-pill">
                  {item.contextLabel}
                </span>
              </Inline>
            </div>
          ) : null}
          {refs.length > 0 ? (
            <div className="sudex-user-context" data-testid="sudex-user-ref-files">
              <Inline gap={1} wrap>
                {refs.map((rel) => (
                  <span key={rel} className="sudex-user-ref-pill">{`@${rel}`}</span>
                ))}
              </Inline>
            </div>
          ) : null}
          {textAttachments.length > 0 ? (
            <div
              className="sudex-user-text-attachments"
              data-testid="sudex-user-text-attachments"
            >
              {textAttachments.map((tatt) => (
                <div key={tatt.id} className="sudex-user-text-attachment-card">
                  <FileText size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span className="sudex-user-text-attachment-name">{tatt.name}</span>
                  <span className="sudex-user-text-attachment-meta">
                    {`${tatt.lineCount} 行 · ${formatByteSizeShort(tatt.byteLen)}${tatt.byteLen > 12 * 1024 ? ' · 大日志折叠' : ''}`}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {attachments.length > 0 ? (
            <div
              className="sudex-user-attachments"
              data-testid="sudex-user-attachments"
            >
              {attachments.map((att) => (
                <div key={att.id} className="sudex-user-attachment-card">
                  {att.previewDataUrl ? (
                    <img
                      src={att.previewDataUrl}
                      alt={att.name}
                      className="sudex-user-attachment-img"
                    />
                  ) : null}
                  <Text size="small" tone="muted">
                    {att.name}
                  </Text>
                </div>
              ))}
            </div>
          ) : null}
          {item.text ? (
            <div className="sudex-user-text">
              {item.text.split(/((?:^|\s)[@$][A-Za-z0-9_./\\-]+)/g).map((seg, sIdx) => {
                if (!seg) return null;
                const match = seg.match(/^(\s*)([@$][A-Za-z0-9_./\\-]+)$/);
                if (match) {
                  return (
                    <React.Fragment key={sIdx}>
                      {match[1]}
                      <span className="sudex-user-token">{match[2]}</span>
                    </React.Fragment>
                  );
                }
                return <React.Fragment key={sIdx}>{seg}</React.Fragment>;
              })}
            </div>
          ) : null}
        </div>
        {item.text || (canFork && item.turnId && !isTurnRunning) ? (
          <div className="sudex-msg-action-bar sudex-user-action-bar">
            {item.text ? (
              <button
                type="button"
                className="sudex-msg-action-btn"
                aria-label="复制提问"
                onClick={() => triggerInlineCopy(item.text, '提问内容')}
                data-testid="sudex-copy-user-msg"
              >
                {copiedInline ? (
                  <>
                    <Check size={12} strokeWidth={2} />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy size={12} strokeWidth={1.8} />
                    <span>复制</span>
                  </>
                )}
              </button>
            ) : null}
            {canFork && item.turnId && !isTurnRunning ? (
              <button
                type="button"
                className="sudex-msg-action-btn"
                aria-label="编辑并分叉"
                onClick={() => void onForkFromTurn(item.turnId, 'retryEdit', item)}
                data-testid="sudex-edit-fork-btn"
              >
                <SquarePen size={12} strokeWidth={1.8} />
                <span>编辑分叉</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (item.kind === 'assistantMessage') {
    const hasReasoning = Boolean(item.reasoningText && item.reasoningText.trim());
    if (!item.text.trim() && !hasReasoning && !item.streaming) {
      if (!item.interrupted || isFailedTurn) {
        return null;
      }
    }
    const reasoningTitle =
      item.streaming && !item.text.trim()
        ? '正在思考…'
        : turnDurationSec
          ? `思考过程 · ${turnDurationSec}s`
          : '思考过程';
    return (
      <div
        className="sudex-item-wrap sudex-item-assistant"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
      >
        {hasReasoning ? (
          <ReasoningDisclosure
            streaming={Boolean(item.streaming && !item.text.trim())}
            title={reasoningTitle}
            text={item.reasoningText ?? ''}
            forceOpen={forceOpenReasoning}
          />
        ) : null}
        {item.text ? (
          <MarkdownContent
            text={item.text}
            onCopyCode={onCopyCode}
            onOpenFileRef={onOpenFileRef}
            onRequestApplyCode={onRequestApplyCode}
          />
        ) : item.streaming ? (
          <div className="sudex-thinking-placeholder">
            <Spinner size={14} />
            <Text size="small" tone="muted">
              {hasReasoning ? '正在整理最终回复…' : '正在生成…'}
            </Text>
          </div>
        ) : null}
        {item.interrupted ? (
          <div className="sudex-assistant-meta">
            <Badge tone="neutral">已中断</Badge>
          </div>
        ) : !item.streaming && (Boolean(item.text.trim()) || (item.usage && item.usage.outputTokens > 0)) ? (
          <div className="sudex-assistant-footer-row">
            {item.text.trim() ? (
              <div className="sudex-msg-action-bar sudex-assistant-action-bar">
                <button
                  type="button"
                  className="sudex-msg-action-btn"
                  aria-label="复制回复"
                  onClick={() => triggerInlineCopy(item.text, '回复内容')}
                  data-testid="sudex-copy-assistant-msg"
                >
                  {copiedInline ? (
                    <>
                      <Check size={12} strokeWidth={2} />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy size={12} strokeWidth={1.8} />
                      <span>复制</span>
                    </>
                  )}
                </button>
                {canFork && item.turnId && !isTurnRunning ? (
                  <Popover
                    open={forkMenuOpen}
                    onOpenChange={setForkMenuOpen}
                    side="top"
                    align="start"
                    className="sudex-picker-popover sudex-fork-popover"
                    trigger={
                      <button
                        type="button"
                        className="sudex-msg-action-btn"
                        aria-label="对话分叉菜单"
                        data-testid="sudex-fork-turn-btn"
                      >
                        <GitBranch size={12} strokeWidth={1.8} />
                        <span>分叉</span>
                      </button>
                    }
                  >
                    <div
                      className="sudex-fork-popover-body"
                      role="menu"
                      aria-label="选择分叉方式"
                      data-testid="sudex-fork-popover"
                    >
                      <div className="sudex-picker-popover-head">选择对话分叉方式</div>
                      <div className="sudex-approval-options-list">
                        <button
                          type="button"
                          role="menuitem"
                          className="sudex-approval-option-card"
                          onClick={() => {
                            setForkMenuOpen(false);
                            if (item.turnId) void onForkFromTurn(item.turnId, 'inclusive');
                          }}
                          data-testid="sudex-fork-mode-inclusive"
                        >
                          <span className="sudex-approval-option-icon" aria-hidden="true">
                            <GitBranch size={13.5} strokeWidth={1.8} />
                          </span>
                          <span className="sudex-approval-option-copy">
                            <span className="sudex-approval-option-title">从此处继续分叉</span>
                            <span className="sudex-approval-option-desc">
                              完整保留截至本轮上下文继续探索
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="sudex-approval-option-card"
                          onClick={() => {
                            setForkMenuOpen(false);
                            if (item.turnId) void onForkFromTurn(item.turnId, 'retryEdit');
                          }}
                          data-testid="sudex-fork-mode-retry"
                        >
                          <span className="sudex-approval-option-icon" aria-hidden="true">
                            <SquarePen size={13.5} strokeWidth={1.8} />
                          </span>
                          <span className="sudex-approval-option-copy">
                            <span className="sudex-approval-option-title">重改此轮提问并分叉</span>
                            <span className="sudex-approval-option-desc">
                              回退至本轮前并自动填回原提问
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="sudex-approval-option-card"
                          onClick={() => {
                            setForkMenuOpen(false);
                            if (item.turnId) void onForkFromTurn(item.turnId, 'summarySeed');
                          }}
                          data-testid="sudex-fork-mode-summary"
                        >
                          <span className="sudex-approval-option-icon" aria-hidden="true">
                            <Layers size={13.5} strokeWidth={1.8} />
                          </span>
                          <span className="sudex-approval-option-copy">
                            <span className="sudex-approval-option-title">
                              仅携本轮结论净空分叉
                            </span>
                            <span className="sudex-approval-option-desc">
                              剥离冗长日志，仅带结论开新会话
                            </span>
                          </span>
                        </button>
                      </div>
                    </div>
                  </Popover>
                ) : null}
                {canUndoTurn && item.turnId ? (
                  <button
                    type="button"
                    className="sudex-msg-action-btn"
                    aria-label="回退本轮修改"
                    disabled={isBusy}
                    onClick={() => void onUndoTurn(item.turnId)}
                    data-testid="sudex-undo-turn-btn"
                  >
                    <RefreshCw size={12} strokeWidth={1.8} />
                    <span>{undoingTurnId === item.turnId ? '回退中…' : '回退本轮修改'}</span>
                  </button>
                ) : null}
              </div>
            ) : null}
            {item.usage && item.usage.outputTokens > 0 ? (() => {
              const itemProv = providerById.get(item.providerId);
              const stepCost = estimateUsageCostBreakdown({
                protocol: itemProv?.protocol ?? 'openAiResponses',
                modelId: item.modelId,
                isLocalLoopback: itemProv?.isLocalLoopback,
                costMultiplier: itemProv?.capabilities?.compat?.costMultiplier,
                uncachedInputTokens: item.usage.inputTokens,
                cacheReadTokens: item.usage.cacheReadTokens ?? 0,
                cacheWriteTokens: item.usage.cacheWriteTokens ?? 0,
                outputTokens: item.usage.outputTokens,
              });
              return (
                <div className="sudex-assistant-telemetry" data-testid="sudex-assistant-telemetry">
                  <span>{`输入 ${formatCompactTokenCount(item.usage.inputTokens + (item.usage.cacheReadTokens ?? 0) + (item.usage.cacheWriteTokens ?? 0))}`}</span>
                  {(item.usage.cacheReadTokens ?? 0) > 0 ? (
                    <span>{`缓存命中 ${formatCompactTokenCount(item.usage.cacheReadTokens ?? 0)}`}</span>
                  ) : null}
                  <span>{`输出 ${formatCompactTokenCount(item.usage.outputTokens)}`}</span>
                  <span data-testid="sudex-turn-cost-pill">
                    {stepCost.isLocalFree
                      ? '本地免计费'
                      : `约 ${formatUsdCost(stepCost.estimatedCostUsd)}`}
                  </span>
                  {item.usage.durationMs && item.usage.durationMs > 0 ? (
                    <span>{`${((item.usage.outputTokens * 1000) / item.usage.durationMs).toFixed(1)} tok/s`}</span>
                  ) : null}
                  {item.usage.ttftMs != null ? <span>{`首字 ${item.usage.ttftMs}ms`}</span> : null}
                </div>
              );
            })() : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (item.kind === 'action') {
    return (
      <ActionItemRow
        compact={compactCommand}
        item={item}
        highlighted={highlighted}
        undoingItemId={undoingItemId}
        canUndo={canUndo}
        isBusy={isBusy}
        onUndoAction={onUndoAction}
      />
    );
  }

  if (item.kind === 'approval') {
    if (item.decision !== null) {
      const meta = formatApprovalDecisionMeta(item.decision);
      return (
        <div
          className="sudex-item-wrap sudex-approval-receipt"
          data-sudex-item-id={item.id}
          data-highlighted={highlighted ? 'true' : undefined}
          data-testid="sudex-approval-receipt"
        >
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <span className="sudex-approval-receipt-text">
            {item.title}
          </span>
        </div>
      );
    }

    if (item.cancelled || !isTurnRunning) {
      return (
        <div
          className="sudex-item-wrap sudex-approval-receipt"
          data-sudex-item-id={item.id}
          data-highlighted={highlighted ? 'true' : undefined}
          data-testid="sudex-approval-receipt"
        >
          <Badge tone="neutral">已取消</Badge>
          <span className="sudex-approval-receipt-text">
            {item.title}
          </span>
        </div>
      );
    }

    const busy = approvingId === item.approvalId;

    return (
      <div
        className="sudex-item-wrap"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
        data-testid="sudex-approval-card"
      >
        <PanelSectionCard title={item.title} description={`影响范围：${item.scopeLabel}`}>
          <Stack gap={3}>
            {item.steps.length > 0 ? (
              <ul className="sudex-md-list">
                {item.steps.map((step, idx) => (
                  <li key={idx}>
                    {step.split(/(`[^`]+`)/g).map((seg, sIdx) =>
                      seg.startsWith('`') && seg.endsWith('`') && seg.length > 2 ? (
                        <code key={sIdx} className="sudex-md-inline-code">
                          {seg.slice(1, -1)}
                        </code>
                      ) : (
                        <React.Fragment key={sIdx}>{seg}</React.Fragment>
                      ),
                    )}
                  </li>
                ))}
              </ul>
            ) : null}

            {item.diffPreview ? (
              <Collapsible title="查看精确变更预览 / 待执行命令" defaultOpen>
                <DiffPreviewView diff={item.diffPreview} />
              </Collapsible>
            ) : null}

            <Inline gap={2} wrap>
              <Button
                variant="primary"
                size="sm"
                loading={busy}
                onClick={() =>
                  void onRespondApproval(item.approvalId, 'approveOnce', item.planDigest)
                }
                data-testid="sudex-approve-once-btn"
              >
                允许一次
              </Button>
              {item.suggestedPrefix ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void onRespondApproval(
                      item.approvalId,
                      'approvePrefix',
                      item.planDigest,
                    )
                  }
                  data-testid="sudex-approve-prefix-btn"
                >
                  {`允许 \`${item.suggestedPrefix}\` 前缀`}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void onRespondApproval(
                    item.approvalId,
                    'approveForThread',
                    item.planDigest,
                  )
                }
                data-testid="sudex-approve-thread-btn"
              >
                本会话允许
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void onRespondApproval(item.approvalId, 'reject', item.planDigest)
                }
                data-testid="sudex-approve-reject-btn"
              >
                拒绝
              </Button>
            </Inline>
          </Stack>
        </PanelSectionCard>
      </div>
    );
  }

  if (item.kind === 'userInputRequest') {
    return (
      <UserInputRequestCard
        item={item}
        highlighted={highlighted}
        isTurnRunning={isTurnRunning}
        busy={approvingId === item.requestId}
        onSubmit={onRespondUserInput}
      />
    );
  }

  if (item.kind === 'modelSwitch') {
    return (
      <div
        className="sudex-model-switch-line"
        data-sudex-item-id={item.id}
        data-testid="sudex-model-switch-notice"
      >
        <span className="sudex-model-switch-rule" aria-hidden="true" />
        <span className="sudex-model-switch-text">
          已切换至 {item.toLabel}
        </span>
        <span className="sudex-model-switch-rule" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="sudex-item-wrap" data-sudex-item-id={item.id}>
      <Notice
        tone={item.tone}
        className={failedRetryInfo ? 'sudex-turn-error-notice' : undefined}
        action={
          failedRetryInfo ? (
            <div className="sudex-failed-actions-inline" data-testid="sudex-failed-turn-actions">
              {failedRetryInfo.canShowRetry ? (
                <Button
                  variant="secondary"
                  size="xs"
                  icon={<RefreshCw size={12} strokeWidth={1.7} />}
                  disabled={!canRetry}
                  onClick={() => void onRetryTurn(failedRetryInfo)}
                  data-testid="sudex-retry-turn-btn"
                >
                  重试
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="xs"
                icon={<Settings size={12} strokeWidth={1.7} />}
                onClick={() => onOpenProviderSettings(failedRetryInfo.providerId)}
                data-testid="sudex-check-api-settings-btn"
              >
                检查 API 设置
              </Button>
            </div>
          ) : showBudgetContinue ? (
            <Button
              variant="primary"
              size="xs"
              icon={<CornerDownRight size={12} strokeWidth={1.9} />}
              disabled={!canRetry}
              onClick={() => void onContinueBudgetTurn()}
              data-testid="sudex-budget-continue-btn"
            >
              继续执行
            </Button>
          ) : undefined
        }
      >
        <div className="sudex-notice-text">{item.text}</div>
      </Notice>
    </div>
  );
}
