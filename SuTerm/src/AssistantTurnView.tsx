import { useState, type ReactElement, type ReactNode } from "react";
import { Button } from "@sukit/core";
import { ChevronDown, ChevronRight, ShieldAlert, Sparkles } from "lucide-react";
import { AssistantMarkdown, type AssistantCodeBlockAction } from "./AssistantMarkdown";

export type AssistantSubagentDisplayStatus =
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export interface AssistantSubagentTaskViewItem {
  taskId: string;
  title: string;
  roleLabel: string;
  status: AssistantSubagentDisplayStatus;
  statusLabel: string;
  attempts: number;
  targetLabel?: string;
  error?: string;
  toolSteps: readonly string[];
  reportToggleLabel?: string;
  reportText?: string;
}

export interface AssistantSubagentBoardData {
  summaryText: string;
  planSummary?: string;
  tasks: readonly AssistantSubagentTaskViewItem[];
}

export interface AssistantApprovalAction {
  id: string;
  label: string;
  variant: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean;
  onClick(): void;
}

export interface AssistantApprovalDescriptor {
  agentBadge?: string;
  state: "pending" | "running";
  title: string;
  target?: string;
  reason?: string;
  codePreview?: string;
  collapsiblePreview?: {
    label: string;
    text: string;
  };
  meta?: string;
  actions: readonly AssistantApprovalAction[];
}

export interface AssistantStepDetailsView {
  summaryLabel: string;
  command?: string;
  onSaveCommand?: (command: string, sourceButton: HTMLButtonElement) => void;
  previewText?: string;
  stdout?: string;
  stderr?: string;
}

export interface AssistantTraceStepItem {
  id: string;
  kind: "step";
  summary: string;
  tone: "neutral" | "success" | "warning" | "running";
  inlineAction?: {
    label: string;
    onClick(): void;
  };
  details?: AssistantStepDetailsView;
}

export interface AssistantTraceApprovalItem {
  id: string;
  kind: "approval";
  approval: AssistantApprovalDescriptor;
}

export type AssistantTraceEntry = AssistantTraceStepItem | AssistantTraceApprovalItem;

export interface AssistantTurnImageView {
  id: string;
  name: string;
  title?: string;
  dataUrl: string;
}

export interface AssistantTurnViewProps {
  question: string;
  images?: readonly AssistantTurnImageView[];
  sourceLabel?: string;
  statusText?: string;
  statusTone?: "running" | "approval" | "warning";
  foreignTurnLabel?: string;
  subagentBoard?: AssistantSubagentBoardData | null;
  traceEntries?: readonly AssistantTraceEntry[];
  answer?: string;
  allowCodeActions?: boolean;
  codeActions?: readonly AssistantCodeBlockAction[];
  truncatedNotice?: string;
  renderTooltip?: (content: string, child: ReactElement) => ReactNode;
}

function DisclosureToggle({
  label,
  open,
  onToggle,
}: {
  label: string;
  open: boolean;
  onToggle(): void;
}) {
  return (
    <div className="ai-assistant-disclosure-toggle">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="ai-assistant-disclosure-label">
          <span className="ai-assistant-disclosure-chevron" aria-hidden="true">
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>
          <span>{label}</span>
        </span>
      </Button>
    </div>
  );
}

function SubagentTaskRow({ task }: { task: AssistantSubagentTaskViewItem }) {
  const [reportOpen, setReportOpen] = useState(false);

  return (
    <li className="ai-assistant-subagent-item" data-status={task.status}>
      <div className="ai-assistant-subagent-row">
        <div className="ai-assistant-subagent-badges">
          <span
            className="ai-assistant-subagent-dot"
            data-status={task.status}
            aria-hidden="true"
          />
          <span className="ai-assistant-subagent-status" data-status={task.status}>
            {task.statusLabel}
          </span>
          <span className="ai-assistant-subagent-sep" aria-hidden="true">·</span>
          <span className="ai-assistant-subagent-role">{task.roleLabel}</span>
          {task.attempts > 1 && (
            <span className="ai-assistant-subagent-attempt">重试 #{task.attempts}</span>
          )}
        </div>
        {task.targetLabel && (
          <span className="ai-assistant-subagent-host">目标：{task.targetLabel}</span>
        )}
      </div>
      <strong className="ai-assistant-subagent-title">{task.title}</strong>
      {task.status === "failed" && task.error && (
        <p className="ai-assistant-subagent-error">失败原因：{task.error}</p>
      )}
      {task.toolSteps.length > 0 && (
        <p className="ai-assistant-subagent-steps">{task.toolSteps.join(" · ")}</p>
      )}
      {task.reportText && task.reportToggleLabel && (
        <div className="ai-assistant-tool-details">
          <DisclosureToggle
            label={task.reportToggleLabel}
            open={reportOpen}
            onToggle={() => setReportOpen(prev => !prev)}
          />
          {reportOpen && (
            <pre className="ai-assistant-tool-output ui-scroll-area">
              <code>{task.reportText}</code>
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

export function AssistantSubagentBoard({
  board,
  renderTooltip,
}: {
  board: AssistantSubagentBoardData;
  renderTooltip?: (content: string, child: ReactElement) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const toggleLabel = expanded ? "收起子任务列表" : "展开子任务列表";
  const wrapTip = (content: string, element: ReactElement): ReactNode =>
    renderTooltip ? renderTooltip(content, element) : element;

  return (
    <section
      className="ai-assistant-subagent-board"
      role="region"
      aria-label="多智能体任务看板"
    >
      <div className="ai-assistant-subagent-board-head">
        <div className="ai-assistant-subagent-board-title">
          <strong>多智能体协同看板</strong>
          <span className="ai-assistant-subagent-board-meta">{board.summaryText}</span>
        </div>
        <span className="ai-assistant-subagent-board-toggle">
          {wrapTip(
            toggleLabel,
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-icon-only
              aria-expanded={expanded}
              aria-label={toggleLabel}
              onClick={() => setExpanded(prev => !prev)}
            >
              {expanded ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
            </Button>,
          )}
        </span>
      </div>
      {expanded && (
        <>
          {board.planSummary && (
            <p className="ai-assistant-subagent-plan">{board.planSummary}</p>
          )}
          <ul
            className="ai-assistant-subagent-list"
            role="list"
            aria-label="子智能体任务列表"
          >
            {board.tasks.map(task => (
              <SubagentTaskRow key={task.taskId} task={task} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function AssistantApprovalCard({
  approval,
}: {
  approval: AssistantApprovalDescriptor;
}) {
  const [previewOpen, setPreviewOpen] = useState(false);

  return (
    <div
      className="ai-assistant-approval-card"
      role="region"
      aria-label="工具执行审批"
      data-state={approval.state}
    >
      <div className="ai-assistant-approval-banner">
        {approval.agentBadge && (
          <span className="ai-assistant-approval-agent">{approval.agentBadge}</span>
        )}
        <div className="ai-assistant-approval-header">
          <span className="ai-assistant-approval-heading-main">
            <ShieldAlert size={13} aria-hidden="true" />
            <strong className="ai-assistant-approval-title">{approval.title}</strong>
          </span>
          {approval.target && (
            <span className="ai-assistant-approval-target">{approval.target}</span>
          )}
        </div>
      </div>
      <div className="ai-assistant-approval-body">
        {approval.reason && (
          <p className="ai-assistant-approval-reason">{approval.reason}</p>
        )}
        {approval.codePreview && (
          <pre className="ai-assistant-approval-command ui-scroll-area">
            <code>{approval.codePreview}</code>
          </pre>
        )}
        {approval.collapsiblePreview && (
          <div className="ai-assistant-tool-details">
            <DisclosureToggle
              label={approval.collapsiblePreview.label}
              open={previewOpen}
              onToggle={() => setPreviewOpen(prev => !prev)}
            />
            {previewOpen && (
              <pre className="ai-assistant-tool-output ui-scroll-area">
                <code>{approval.collapsiblePreview.text}</code>
              </pre>
            )}
          </div>
        )}
        {approval.meta && (
          <p className="ai-assistant-approval-meta">{approval.meta}</p>
        )}
        {approval.actions.length > 0 && (
          <div className="ai-assistant-approval-actions">
            {approval.actions.map(act => (
              <Button
                key={act.id}
                type="button"
                size="sm"
                variant={act.variant}
                disabled={act.disabled}
                onClick={act.onClick}
              >
                {act.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StepTraceRow({ step }: { step: AssistantTraceStepItem }) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  return (
    <li className="ai-assistant-tool-item" data-tone={step.tone}>
      <span className="ai-assistant-tool-dot" data-tone={step.tone} aria-hidden="true" />
      <div className="ai-assistant-tool-content">
        <div className="ai-assistant-tool-row">
          <span className="ai-assistant-tool-summary">{step.summary}</span>
          {step.inlineAction && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={step.inlineAction.onClick}
            >
              {step.inlineAction.label}
            </Button>
          )}
        </div>
        {step.details && (
          <div className="ai-assistant-tool-details">
            <DisclosureToggle
              label={step.details.summaryLabel}
              open={detailsOpen}
              onToggle={() => setDetailsOpen(prev => !prev)}
            />
            {detailsOpen && (
              <div className="ai-assistant-tool-details-body">
                {step.details.command && (
                  <div className="ai-assistant-tool-command-wrap">
                    <pre className="ai-assistant-tool-command ui-scroll-area">
                      <code>$ {step.details.command}</code>
                    </pre>
                    {step.details.onSaveCommand && (
                      <div className="ai-assistant-tool-command-actions">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={event =>
                            step.details!.onSaveCommand!(
                              step.details!.command!,
                              event.currentTarget,
                            )
                          }
                        >
                          保存为指令
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                {step.details.previewText !== undefined && (
                  <pre className="ai-assistant-tool-output ui-scroll-area">
                    <code>{step.details.previewText}</code>
                  </pre>
                )}
                {(step.details.stdout !== undefined || step.details.stderr !== undefined) && (
                  <>
                    {step.details.stdout ? (
                      <pre className="ai-assistant-tool-output ui-scroll-area">
                        <code>{step.details.stdout}</code>
                      </pre>
                    ) : (
                      !step.details.stderr && (
                        <p className="ai-assistant-tool-empty">（无标准输出）</p>
                      )
                    )}
                    {step.details.stderr && (
                      <pre
                        className="ai-assistant-tool-output ui-scroll-area"
                        data-stream="stderr"
                      >
                        <code>{step.details.stderr}</code>
                      </pre>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function AssistantStepTrace({
  entries,
}: {
  entries: readonly AssistantTraceEntry[];
}) {
  return (
    <ul className="ai-assistant-tool-list" aria-label="助手工具操作">
      {entries.map(entry =>
        entry.kind === "approval" ? (
          <li key={entry.id} className="ai-assistant-approval-item">
            <AssistantApprovalCard approval={entry.approval} />
          </li>
        ) : (
          <StepTraceRow key={entry.id} step={entry} />
        ),
      )}
    </ul>
  );
}

export function AssistantTurnView({
  question,
  images,
  sourceLabel,
  statusText,
  statusTone = "running",
  foreignTurnLabel,
  subagentBoard,
  traceEntries,
  answer,
  allowCodeActions = false,
  codeActions,
  truncatedNotice,
  renderTooltip,
}: AssistantTurnViewProps) {
  return (
    <article className="ai-assistant-turn">
      <div className="ai-assistant-question">
        <strong className="ui-sr-only">你</strong>
        <p>{question}</p>
        {images && images.length > 0 && (
          <div className="ai-assistant-turn-images">
            {images.map(img => (
              <img
                key={img.id}
                className="ai-assistant-turn-thumb"
                src={img.dataUrl}
                alt={img.name}
                title={img.title}
              />
            ))}
          </div>
        )}
        {sourceLabel && <div className="ai-assistant-source">{sourceLabel}</div>}
      </div>
      <div className="ai-assistant-answer">
        <div className="ai-assistant-answer-heading">
          <span className="ai-assistant-speaker-wrap">
            <span className="ai-assistant-speaker-mark" aria-hidden="true">
              <Sparkles size={11} />
            </span>
            <strong className="ai-assistant-speaker">助手</strong>
          </span>
          {statusText && (
            <span className="ai-assistant-turn-status" data-tone={statusTone}>
              {statusText}
            </span>
          )}
          {foreignTurnLabel && (
            <span className="ai-assistant-foreign-turn">{foreignTurnLabel}</span>
          )}
        </div>
        {subagentBoard && subagentBoard.tasks.length > 0 && (
          <AssistantSubagentBoard
            board={subagentBoard}
            renderTooltip={renderTooltip}
          />
        )}
        {traceEntries && traceEntries.length > 0 && (
          <AssistantStepTrace entries={traceEntries} />
        )}
        {answer && (
          <AssistantMarkdown
            text={answer}
            allowActions={allowCodeActions}
            codeActions={codeActions}
            renderTooltip={renderTooltip}
          />
        )}
        {truncatedNotice && (
          <p className="ai-assistant-truncated" role="status">
            {truncatedNotice}
          </p>
        )}
      </div>
    </article>
  );
}
