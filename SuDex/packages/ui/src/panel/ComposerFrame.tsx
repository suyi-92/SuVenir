import React from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Code2,
  CornerDownRight,
  FileCode2,
  FileText,
  Folder,
  GitBranch,
  Hand,
  Layers,
  ListTodo,
  Lock,
  Plus,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  DropdownMenu,
  IconButton,
  Inline,
  NavItem,
  Notice,
  Popover,
  Stack,
  TextArea,
  Tooltip,
} from '@sukit/primitives';
import { ComposerCard } from '@sukit/workbench';
import { formatByteSizeShort, formatCompactTokenCount } from './TranscriptRows.tsx';
import {
  CONTEXT_WINDOW_QUICK_PRESETS,
  parseCustomContextWindowInput,
  ContextRingIcon,
  CodexBoltIcon,
  CodexReasoningSlider,
} from './ModelReasoningControls.tsx';
import {
  formatContextWindowShort,
  formatUsdCost,
  type getModelReasoningMenuMeta,
  type ReasoningMenuOptionMeta,
  estimateUsageCostBreakdown,
} from '../modelCapabilities.ts';
import type {
  ApprovalMode,
  ImageAttachmentInput,
  InboxDeliveryMode,
  ProviderProfile,
  QueuedPromptItem,
  ReasoningEffort,
  SkillEntry,
  TextAttachmentInput,
  SuDexClient,
  ThreadSnapshot,
  TodoStatus,
  ConversationItem,
  ContextUsage,
  ResolvedModelCapabilities,
} from '../types.ts';

export const APPROVAL_MODE_OPTIONS: ReadonlyArray<{
  value: ApprovalMode;
  label: string;
  description: string;
  buttonLabel: string;
  shortLabel: string;
  isPrimary?: boolean;
}> = [
  {
    value: 'confirmWrites',
    label: '请求批准',
    description: '改码、命令与外部调用前始终询问',
    buttonLabel: '请求批准',
    shortLabel: '请求批准',
    isPrimary: true,
  },
  {
    value: 'workspaceAuto',
    label: '自动批准改码',
    description: '仅对终端命令与风险操作请求批准',
    buttonLabel: '自动改码',
    shortLabel: '自动改码',
    isPrimary: true,
  },
  {
    value: 'fullAccess',
    label: '完全访问权限',
    description: '工作区内改码与常规命令免确认执行',
    buttonLabel: '完全访问',
    shortLabel: '完全访问',
    isPrimary: true,
  },
  {
    value: 'planOnly',
    label: '规划只读模式',
    description: '仅只读检索与制定计划，禁写与命令',
    buttonLabel: '规划模式',
    shortLabel: '规划',
    isPrimary: false,
  },
];

export interface SlashCommandDef {
  workspaceCommand?: boolean;
  command: string;
  description: string;
  presetId?: string;
  presetName?: string;
}

export interface PendingImageAttachment extends ImageAttachmentInput {
  id: string;
  previewDataUrl: string;
}

export interface PendingTextAttachment extends TextAttachmentInput {
  id: string;
  byteLen: number;
  lineCount: number;
}

interface ComposerFrameProps {
  hiddenTextInputRef: React.RefObject<HTMLInputElement | null>;
  ingestTextFiles: (files: File[], sourceLabel: string) => Promise<void>;
  userPausedFollow: boolean;
  isEmptyHero: boolean;
  handleResumeFollow: () => void;
  slashPopupOpen: boolean;
  slashMatches: SlashCommandDef[];
  slashActiveIdx: number;
  executeSlashCommand: (cmdOrDef: string | SlashCommandDef, argText?: string) => Promise<void>;
  skillPopupOpen: boolean;
  skillMatches: SkillEntry[];
  skillActiveIdx: number;
  selectSkillItem: (skill: SkillEntry) => void;
  mentionPopupOpen: boolean;
  mentionItems: string[];
  mentionActiveIdx: number;
  selectMentionFile: (relPath: string) => void;
  snapshot: ThreadSnapshot | null;
  planCardOpen: boolean;
  setPlanCardOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showPlanExecuteBanner: boolean;
  handleSelectApprovalMode: (mode: ApprovalMode) => Promise<void>;
  handleConfirmPlanAndExecute: () => Promise<void>;
  client: SuDexClient;
  handleCancelQueuedItem: (queuedItem: QueuedPromptItem, recallToDraft: boolean) => Promise<void>;
  isDraggingImages: boolean;
  handleComposerDragOver: (e: React.DragEvent<HTMLDivElement>) => void;
  handleComposerDragLeave: (e: React.DragEvent<HTMLDivElement>) => void;
  handleComposerDrop: (e: React.DragEvent<HTMLDivElement>) => void;
  referencedFiles: string[];
  pinnedSkills: string[];
  pendingImages: PendingImageAttachment[];
  pendingTextFiles: PendingTextAttachment[];
  activeModelCaps: ResolvedModelCapabilities | null;
  setPinnedSkills: React.Dispatch<React.SetStateAction<string[]>>;
  setReferencedFiles: React.Dispatch<React.SetStateAction<string[]>>;
  setPendingTextFiles: React.Dispatch<React.SetStateAction<PendingTextAttachment[]>>;
  setPendingImages: React.Dispatch<React.SetStateAction<PendingImageAttachment[]>>;
  compacting: boolean;
  isStreaming: boolean;
  isAwaitingApproval: boolean;
  handlePickImages: () => Promise<void>;
  handlePickTextFiles: () => Promise<void>;
  setMentionDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  setComposerCursor: React.Dispatch<React.SetStateAction<number | null>>;
  enabledSkillEntries: SkillEntry[];
  setSkillDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  supportsApprovalModeToggle: boolean;
  approvalPopoverOpen: boolean;
  setApprovalPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  approvalMode: ApprovalMode;
  approvalButtonLabel: string;
  canToggleWorktreeIsolation: boolean;
  draftIsolateWorktree: boolean;
  isolatingWorktree: boolean;
  handleToggleOrIsolateWorktree: () => Promise<void>;
  displayContextUsage: ContextUsage | null;
  contextPopoverOpen: boolean;
  setContextPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  presentation: 'sidebar' | 'workspace';
  canConfigureThreadContextWindow: boolean;
  effectiveContextWindowOverride: number | null;
  handleChangeThreadContextWindow: (nextOverride: number | null) => Promise<void>;
  customContextInput: string;
  setCustomContextInput: React.Dispatch<React.SetStateAction<string>>;
  activeModelId: string;
  providerById: ReadonlyMap<string, ProviderProfile>;
  handleCompactThread: (focusNote?: string | null) => Promise<void>;
  modelPopoverOpen: boolean;
  setModelPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  refreshProvidersFromHost: () => Promise<ProviderProfile[] | null>;
  currentModelDisplay: string;
  groupedModelSections: {
    providerId: string;
    groupTitle: string;
    models: { id: string; displayLabel: string; isCurrent: boolean }[];
  }[];
  handleSelectModel: (providerId: string, modelId: string) => Promise<void>;
  handleOpenSettingsForProvider: (providerId?: string | null) => Promise<void>;
  activeProvider: ProviderProfile | null;
  allowedReasoningOptions: ReasoningMenuOptionMeta[];
  reasoningPopoverOpen: boolean;
  setReasoningPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  effectiveReasoningEffort: ReasoningEffort;
  fastMode: boolean;
  effectiveSliderTier: Exclude<ReasoningEffort, 'auto'>;
  reasoningButtonLabel: string;
  reasoningMenuMeta: ReturnType<typeof getModelReasoningMenuMeta> | null;
  handleSelectReasoningEffort: (nextEffort: ReasoningEffort, opts?: { keepOpen?: boolean; }) => Promise<void>;
  handleToggleFastMode: () => Promise<void>;
  canInFlightEnqueue: boolean;
  canSendDraft: boolean;
  handleEnqueueInFlightPrompt: (mode: InboxDeliveryMode) => Promise<void>;
  handleInterrupt: () => Promise<void>;
  submitPrompt: (text: string) => Promise<void>;
  draft: string;
  suppressNextNewlineRef: React.RefObject<boolean>;
  setSlashDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  handleComposerPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  composingRef: React.RefObject<boolean>;
  handleComposerKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
}

export function ComposerFrame({
  hiddenTextInputRef,
  ingestTextFiles,
  userPausedFollow,
  isEmptyHero,
  handleResumeFollow,
  slashPopupOpen,
  slashMatches,
  slashActiveIdx,
  executeSlashCommand,
  skillPopupOpen,
  skillMatches,
  skillActiveIdx,
  selectSkillItem,
  mentionPopupOpen,
  mentionItems,
  mentionActiveIdx,
  selectMentionFile,
  snapshot,
  planCardOpen,
  setPlanCardOpen,
  showPlanExecuteBanner,
  handleSelectApprovalMode,
  handleConfirmPlanAndExecute,
  client,
  handleCancelQueuedItem,
  isDraggingImages,
  handleComposerDragOver,
  handleComposerDragLeave,
  handleComposerDrop,
  referencedFiles,
  pinnedSkills,
  pendingImages,
  pendingTextFiles,
  activeModelCaps,
  setPinnedSkills,
  setReferencedFiles,
  setPendingTextFiles,
  setPendingImages,
  compacting,
  isStreaming,
  isAwaitingApproval,
  handlePickImages,
  handlePickTextFiles,
  setMentionDismissed,
  setDraft,
  setComposerCursor,
  enabledSkillEntries,
  setSkillDismissed,
  supportsApprovalModeToggle,
  approvalPopoverOpen,
  setApprovalPopoverOpen,
  approvalMode,
  approvalButtonLabel,
  canToggleWorktreeIsolation,
  draftIsolateWorktree,
  isolatingWorktree,
  handleToggleOrIsolateWorktree,
  displayContextUsage,
  contextPopoverOpen,
  setContextPopoverOpen,
  presentation,
  canConfigureThreadContextWindow,
  effectiveContextWindowOverride,
  handleChangeThreadContextWindow,
  customContextInput,
  setCustomContextInput,
  activeModelId,
  providerById,
  handleCompactThread,
  modelPopoverOpen,
  setModelPopoverOpen,
  refreshProvidersFromHost,
  currentModelDisplay,
  groupedModelSections,
  handleSelectModel,
  handleOpenSettingsForProvider,
  activeProvider,
  allowedReasoningOptions,
  reasoningPopoverOpen,
  setReasoningPopoverOpen,
  effectiveReasoningEffort,
  fastMode,
  effectiveSliderTier,
  reasoningButtonLabel,
  reasoningMenuMeta,
  handleSelectReasoningEffort,
  handleToggleFastMode,
  canInFlightEnqueue,
  canSendDraft,
  handleEnqueueInFlightPrompt,
  handleInterrupt,
  submitPrompt,
  draft,
  suppressNextNewlineRef,
  setSlashDismissed,
  handleComposerPaste,
  composingRef,
  handleComposerKeyDown,
}: ComposerFrameProps) {
  const sessionCostSummary = React.useMemo(() => {
    const usageItems = (snapshot?.items ?? []).filter(
      (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
        it.kind === 'assistantMessage' && Boolean(it.usage),
    );
    if (usageItems.length > 0) {
      let estimatedCostUsd = 0;
      let uncachedEquivalentUsd = 0;
      let cacheSavedUsd = 0;
      let totalInputTokens = 0;
      let cacheReadTokens = 0;
      let outputTokens = 0;
      let allLocalFree = true;
      for (const it of usageItems) {
        const u = it.usage!;
        const prov = providerById.get(it.providerId) ?? activeProvider;
        const step = estimateUsageCostBreakdown({
          protocol: prov?.protocol ?? 'openAiResponses',
          modelId: it.modelId || activeModelId,
          isLocalLoopback: prov?.isLocalLoopback,
          costMultiplier: prov?.capabilities?.compat?.costMultiplier,
          uncachedInputTokens: u.inputTokens,
          cacheReadTokens: u.cacheReadTokens ?? 0,
          cacheWriteTokens: u.cacheWriteTokens ?? 0,
          outputTokens: u.outputTokens,
        });
        if (!step.isLocalFree) {
          allLocalFree = false;
        }
        estimatedCostUsd += step.estimatedCostUsd;
        uncachedEquivalentUsd += step.uncachedEquivalentUsd;
        cacheSavedUsd += step.cacheSavedUsd;
        totalInputTokens += step.totalInputTokens;
        cacheReadTokens += step.cacheReadTokens;
        outputTokens += step.outputTokens;
      }
      const cacheHitPercent =
        totalInputTokens > 0 ? Math.min(100, Math.round((cacheReadTokens / totalInputTokens) * 100)) : 0;
      const activeMult = activeProvider?.capabilities?.compat?.costMultiplier;
      return {
        isLocalFree: allLocalFree,
        hasUsage: totalInputTokens > 0 || outputTokens > 0,
        multiplier:
          typeof activeMult === 'number' && Number.isFinite(activeMult) && activeMult >= 0
            ? activeMult
            : 1,
        estimatedCostUsd,
        uncachedEquivalentUsd,
        cacheSavedUsd,
        cacheHitPercent,
      };
    }

    const totalIn = displayContextUsage?.sessionInputTokens ?? 0;
    const cacheRead = displayContextUsage?.sessionCacheReadTokens ?? 0;
    const uncached = Math.max(0, totalIn - cacheRead);
    const outTok = displayContextUsage?.sessionOutputTokens ?? 0;
    return estimateUsageCostBreakdown({
      protocol: activeProvider?.protocol ?? 'openAiResponses',
      modelId: activeModelId,
      isLocalLoopback: activeProvider?.isLocalLoopback,
      costMultiplier: activeProvider?.capabilities?.compat?.costMultiplier,
      uncachedInputTokens: uncached,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: 0,
      outputTokens: outTok,
    });
  }, [activeModelId, activeProvider, displayContextUsage, providerById, snapshot?.items]);

  const composerPopupPlacement = isEmptyHero ? 'bottom' : 'top';

  return (
    <div className="sudex-composer-frame">
      <input
        ref={hiddenTextInputRef}
        type="file"
        multiple
        hidden
        accept=".log,.txt,.md,.json,.jsonl,.diff,.patch,.csv,.toml,.yaml,.yml,.xml,.ini,.conf,.rs,.ts,.tsx,.js,.py,.ps1,.sh,.sql,.html,.css"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0) {
            void ingestTextFiles(files, '选择文本文件');
          }
        }}
        data-testid="sudex-hidden-text-file-input"
      />
      {userPausedFollow && !isEmptyHero ? (
        <div className="sudex-follow-pill" data-testid="sudex-JumpToLatest">
          <Tooltip content="回到最新" side="top">
            <IconButton
              icon={<ArrowDown size={15} strokeWidth={1.9} />}
              label="回到最新"
              variant="secondary"
              size="sm"
              onClick={handleResumeFollow}
            />
          </Tooltip>
        </div>
      ) : null}

      {slashPopupOpen ? (
        <div
          className="sudex-composer-popup sk-scroll"
          data-placement={composerPopupPlacement}
          role="listbox"
          aria-label="快捷斜杠命令"
          data-testid="sudex-slash-popup"
        >
          {slashMatches.map((cmd, idx) => {
            const isActive = idx === Math.min(slashActiveIdx, slashMatches.length - 1);
            const testSlug = cmd.command.slice(1).replace(/[^a-zA-Z0-9_-]/g, '-');
            return (
              <div
                key={cmd.command}
                className="sudex-composer-popup-row"
                data-active={isActive ? 'true' : undefined}
                role="option"
                aria-selected={isActive}
              >
                <NavItem
                  compact
                  active={isActive}
                  label={`${cmd.command} · ${cmd.description}`}
                  onClick={() => void executeSlashCommand(cmd)}
                  data-testid={`sudex-slash-item-${testSlug}`}
                />
              </div>
            );
          })}
        </div>
      ) : skillPopupOpen ? (
        <div
          className="sudex-composer-popup sk-scroll"
          data-placement={composerPopupPlacement}
          role="listbox"
          aria-label="显式直注技能规范"
          data-testid="sudex-skill-popup"
        >
          {skillMatches.map((sk, idx) => {
            const isActive = idx === Math.min(skillActiveIdx, skillMatches.length - 1);
            return (
              <div
                key={sk.id}
                className="sudex-composer-popup-row"
                data-active={isActive ? 'true' : undefined}
                role="option"
                aria-selected={isActive}
              >
                <NavItem
                  compact
                  active={isActive}
                  leading={<Sparkles size={13} strokeWidth={1.75} />}
                  label={`$${sk.name}${sk.description ? ` · ${sk.description}` : ''}`}
                  onClick={() => selectSkillItem(sk)}
                  data-testid={`sudex-skill-item-${sk.name}`}
                />
              </div>
            );
          })}
        </div>
      ) : mentionPopupOpen ? (
        <div
          className="sudex-composer-popup sk-scroll"
          data-placement={composerPopupPlacement}
          role="listbox"
          aria-label="引用工作区文件"
          data-testid="sudex-mention-popup"
        >
          {mentionItems.map((relPath, idx) => {
            const isActive = idx === Math.min(mentionActiveIdx, mentionItems.length - 1);
            const isDirEntry = relPath.endsWith('/');
            return (
              <div
                key={relPath}
                className="sudex-composer-popup-row"
                data-active={isActive ? 'true' : undefined}
                role="option"
                aria-selected={isActive}
              >
                <NavItem
                  compact
                  active={isActive}
                  leading={
                    isDirEntry ? (
                      <Folder size={13} strokeWidth={1.75} />
                    ) : (
                      <FileCode2 size={13} strokeWidth={1.7} />
                    )
                  }
                  label={relPath}
                  onClick={() => selectMentionFile(relPath)}
                  data-testid={`sudex-mention-item-${idx}`}
                />
              </div>
            );
          })}
        </div>
      ) : null}

      {(snapshot?.todos?.length ?? 0) > 0 ? (() => {
        const todos = snapshot?.todos ?? [];
        const completedCount = todos.filter((t) => t.status === 'completed').length;
        const activeStep =
          todos.find((t) => t.status === 'inProgress') ??
          todos.find((t) => t.status === 'pending') ??
          null;
        const formatTodoBadge = (status: TodoStatus): string => {
          switch (status) {
            case 'completed':
              return '已完成';
            case 'inProgress':
              return '进行中';
            case 'blocked':
              return '受阻';
            default:
              return '待办';
          }
        };
        return (
          <div className="sudex-plan-card" data-testid="sudex-plan-card">
            <button
              type="button"
              className="sudex-plan-card-head"
              aria-expanded={planCardOpen}
              onClick={() => setPlanCardOpen((v) => !v)}
              data-testid="sudex-plan-card-toggle"
            >
              <span className="sudex-plan-card-title-group">
                <ListTodo size={13.5} strokeWidth={1.85} />
                <span className="sudex-plan-card-title">
                  {`任务计划 · ${completedCount}/${todos.length}`}
                </span>
                {!planCardOpen && activeStep ? (
                  <span className="sudex-plan-card-current">{activeStep.content}</span>
                ) : null}
              </span>
              <ChevronRight
                size={13}
                strokeWidth={1.85}
                className="sudex-plan-card-chevron"
                data-open={planCardOpen ? 'true' : undefined}
                aria-hidden="true"
              />
            </button>
            {planCardOpen ? (
              <div className="sudex-plan-card-list" data-testid="sudex-plan-card-list">
                {todos.map((td) => (
                  <div
                    key={td.id}
                    className="sudex-plan-todo-row"
                    data-status={td.status}
                    data-testid="sudex-plan-todo-item"
                  >
                    <span className="sudex-plan-todo-status" data-status={td.status}>
                      {td.status === 'completed' ? (
                        <Check size={11} strokeWidth={2.3} />
                      ) : (
                        formatTodoBadge(td.status)
                      )}
                    </span>
                    <span className="sudex-plan-todo-text">{td.content}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        );
      })() : null}

      {showPlanExecuteBanner ? (
        <div
          className="sudex-plan-execute-banner"
          data-testid="sudex-plan-execute-banner"
        >
          <div className="sudex-plan-execute-copy">
            <span className="sudex-plan-execute-title">规划方案已就绪（当前为只读模式）</span>
            <span className="sudex-plan-execute-sub">
              可在输入框补充调整意见后一键切换至写确认模式并开始执行
            </span>
          </div>
          <div className="sudex-plan-execute-actions">
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void handleSelectApprovalMode('confirmWrites')}
              data-testid="sudex-plan-switch-only-btn"
            >
              仅切回写确认
            </Button>
            <Button
              variant="primary"
              size="xs"
              icon={<CornerDownRight size={12} strokeWidth={2} />}
              onClick={() => void handleConfirmPlanAndExecute()}
              data-testid="sudex-plan-execute-btn"
            >
              确认方案并切换执行
            </Button>
          </div>
        </div>
      ) : null}

      {(snapshot?.queuedPrompts?.length ?? 0) > 0 ? (
        <div className="sudex-queue-bar" data-testid="sudex-queue-bar">
          {(snapshot?.queuedPrompts ?? []).map((qItem) => {
            const extraMeta = [
              (qItem.pinnedSkills?.length ?? 0) > 0
                ? `$${qItem.pinnedSkills!.length}`
                : '',
              (qItem.referencedFiles?.length ?? 0) > 0
                ? `@${qItem.referencedFiles!.length}`
                : '',
              (qItem.attachments?.length ?? 0) > 0
                ? `${qItem.attachments!.length} 图`
                : '',
              (qItem.textAttachments?.length ?? 0) > 0
                ? `${qItem.textAttachments!.length} 文`
                : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <div
                key={qItem.id}
                className="sudex-queue-row"
                data-mode={qItem.mode}
                data-testid="sudex-queue-item"
              >
                <span className="sudex-queue-badge" data-mode={qItem.mode}>
                  {qItem.mode === 'steer' ? '下一步纠偏' : '排队下一轮'}
                </span>
                <span className="sudex-queue-text">
                  {qItem.text ||
                    ((qItem.attachments?.length ?? 0) > 0 ? '（图片附件）' : '（文本附件）')}
                </span>
                {extraMeta ? <span className="sudex-queue-meta">{extraMeta}</span> : null}
                <div className="sudex-queue-actions">
                  {client.cancelQueuedPrompt ? (
                    <>
                      <button
                        type="button"
                        className="sudex-queue-action-btn"
                        onClick={() => void handleCancelQueuedItem(qItem, true)}
                        data-testid="sudex-queue-recall-btn"
                      >
                        编辑
                      </button>
                      <Tooltip content="撤回该条排队消息">
                        <button
                          type="button"
                          className="sudex-queue-action-btn"
                          aria-label="撤回排队消息"
                          onClick={() => void handleCancelQueuedItem(qItem, false)}
                          data-testid="sudex-queue-cancel-btn"
                        >
                          <X size={12} strokeWidth={1.9} />
                        </button>
                      </Tooltip>
                    </>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      <div
        className="sudex-composer-card-wrap"
        data-drop-active={isDraggingImages ? 'true' : undefined}
        onDragOver={handleComposerDragOver}
        onDragLeave={handleComposerDragLeave}
        onDrop={handleComposerDrop}
        data-testid="sudex-composer-dropzone"
      >
        <ComposerCard
          className="sudex-composer-card"
          header={
            referencedFiles.length > 0 ||
            pinnedSkills.length > 0 ||
            pendingImages.length > 0 ||
            pendingTextFiles.length > 0 ? (
              <Stack gap={2} style={{ width: '100%' }}>
                {pendingImages.length > 0 &&
                activeModelCaps &&
                activeModelCaps.supportsVision === false ? (
                  <div data-testid="sudex-vision-hint">
                    <Notice tone="info">
                      当前模型标注不支持识图，可切换支持视觉的模型，或继续尝试发送给兼容中转。
                    </Notice>
                  </div>
                ) : null}

                {referencedFiles.length > 0 || pinnedSkills.length > 0 ? (
                  <div className="sudex-composer-context">
                    <Inline gap={1} wrap>
                      {pinnedSkills.map((skName) => (
                        <span
                          key={`sk:${skName}`}
                          className="sudex-ref-chip sudex-skill-chip"
                          data-testid="sudex-pinned-skill-chip"
                        >
                          <Sparkles size={11.5} strokeWidth={1.85} aria-hidden="true" />
                          <span className="sudex-ref-chip-label">{`$${skName}`}</span>
                          <Tooltip content={`移除技能 $${skName}`}>
                            <IconButton
                              icon={<X size={12} strokeWidth={1.8} />}
                              label={`移除技能 $${skName}`}
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                setPinnedSkills((prev) => prev.filter((s) => s !== skName))
                              }
                            />
                          </Tooltip>
                        </span>
                      ))}
                      {referencedFiles.map((relPath) => (
                        <span
                          key={relPath}
                          className="sudex-ref-chip"
                          data-dir={relPath.endsWith('/') ? 'true' : undefined}
                          data-testid="sudex-ref-file-chip"
                        >
                          {relPath.endsWith('/') ? (
                            <Folder size={11.5} strokeWidth={1.8} aria-hidden="true" />
                          ) : null}
                          <span className="sudex-ref-chip-label">{`@${relPath}`}</span>
                          <Tooltip content={`移除引用 ${relPath}`}>
                            <IconButton
                              icon={<X size={12} strokeWidth={1.8} />}
                              label={`移除引用 ${relPath}`}
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                setReferencedFiles((prev) => prev.filter((f) => f !== relPath))
                              }
                            />
                          </Tooltip>
                        </span>
                      ))}
                    </Inline>
                  </div>
                ) : null}

                {pendingTextFiles.length > 0 ? (
                  <div
                    className="sudex-pending-text-files"
                    data-testid="sudex-pending-text-files"
                  >
                    {pendingTextFiles.map((tf) => (
                      <div
                        key={tf.id}
                        className="sudex-text-file-chip"
                        data-testid="sudex-text-file-chip"
                      >
                        <FileText size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span className="sudex-text-file-chip-name">{tf.name}</span>
                        <span className="sudex-text-file-chip-meta">
                          {`${tf.lineCount} 行 · ${formatByteSizeShort(tf.byteLen)}`}
                        </span>
                        <Tooltip content={`移除文件 ${tf.name}`}>
                          <IconButton
                            icon={<X size={12} strokeWidth={1.8} />}
                            label={`移除文件 ${tf.name}`}
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              setPendingTextFiles((prev) => prev.filter((item) => item.id !== tf.id))
                            }
                          />
                        </Tooltip>
                      </div>
                    ))}
                  </div>
                ) : null}

                {pendingImages.length > 0 ? (
                  <div
                    className="sudex-pending-images"
                    data-testid="sudex-pending-images"
                  >
                    {pendingImages.map((img) => (
                      <div key={img.id} className="sudex-image-chip">
                        <img
                          src={img.previewDataUrl}
                          alt={img.name}
                          className="sudex-image-thumb"
                        />
                        <span className="sudex-image-chip-name">
                          {img.name}
                        </span>
                        <Tooltip content={`移除图片 ${img.name}`}>
                          <IconButton
                            icon={<X size={12} strokeWidth={1.8} />}
                            label={`移除图片 ${img.name}`}
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              setPendingImages((prev) => prev.filter((item) => item.id !== img.id))
                            }
                          />
                        </Tooltip>
                      </div>
                    ))}
                  </div>
                ) : null}
              </Stack>
            ) : undefined
          }
          footerLeft={
            <div className="sudex-composer-left-bar">
              <DropdownMenu
                side="top"
                align="start"
                tooltip="附加图片/日志、引用文件目录或直注技能"
                trigger={
                  <IconButton
                    icon={<Plus size={15} strokeWidth={1.85} />}
                    label="附加图片/日志、引用文件目录或直注技能"
                    variant="ghost"
                    size="xs"
                    className="sudex-composer-attach-btn"
                    disabled={
                      compacting ||
                      ((isStreaming || isAwaitingApproval) && !client.enqueuePrompt)
                    }
                    data-testid="sudex-attach-menu"
                  />
                }
                items={[
                  ...(client.pickImageFiles
                    ? [
                        {
                          id: 'attach-pick-image',
                          label: '附加图片…（PNG / JPEG / WebP / GIF）',
                          icon: <FileCode2 size={14} strokeWidth={1.7} />,
                          onSelect: () => {
                            void handlePickImages();
                          },
                        },
                      ]
                    : []),
                  {
                    id: 'attach-pick-text',
                    label: '附加文本或日志文件…（.log / .txt / 源码）',
                    icon: <FileText size={14} strokeWidth={1.7} />,
                    onSelect: () => {
                      void handlePickTextFiles();
                    },
                  },
                  ...(client.listWorkspaceFiles
                    ? [
                        {
                          id: 'attach-mention-file',
                          label: '引用工作区文件或目录 (@)',
                          icon: <Code2 size={14} strokeWidth={1.7} />,
                          onSelect: () => {
                            setMentionDismissed(false);
                            setDraft((prev) => {
                              const next =
                                !prev || prev.endsWith(' ') || prev.endsWith('\n')
                                  ? `${prev}@`
                                  : `${prev} @`;
                              setComposerCursor(next.length);
                              return next;
                            });
                          },
                        },
                      ]
                    : []),
                  ...(enabledSkillEntries.length > 0
                    ? [
                        {
                          id: 'attach-pin-skill',
                          label: '直注技能规范 ($)',
                          icon: <Sparkles size={14} strokeWidth={1.75} />,
                          onSelect: () => {
                            setSkillDismissed(false);
                            setDraft((prev) => {
                              const next =
                                !prev || prev.endsWith(' ') || prev.endsWith('\n')
                                  ? `${prev}$`
                                  : `${prev} $`;
                              setComposerCursor(next.length);
                              return next;
                            });
                          },
                        },
                      ]
                    : []),
                ]}
              />
              {supportsApprovalModeToggle ? (
                <Popover
                  open={approvalPopoverOpen}
                  onOpenChange={setApprovalPopoverOpen}
                  side="top"
                  align="start"
                  className="sudex-picker-popover sudex-approval-popover"
                  trigger={
                    <Button
                      variant="ghost"
                      size="xs"
                      className="sudex-composer-approval-btn"
                      data-mode={approvalMode}
                      icon={
                        approvalMode === 'planOnly' ? (
                          <ListTodo size={13.5} strokeWidth={1.85} />
                        ) : approvalMode === 'fullAccess' ? (
                          <ShieldAlert size={13.5} strokeWidth={1.85} />
                        ) : approvalMode === 'workspaceAuto' ? (
                          <Terminal size={13.5} strokeWidth={1.8} />
                        ) : (
                          <Hand size={13.5} strokeWidth={1.75} />
                        )
                      }
                      data-testid="sudex-approval-mode-selector"
                    >
                      <span className="sudex-footer-btn-text">{approvalButtonLabel}</span>
                    </Button>
                  }
                >
                  <div
                    className="sudex-approval-popover-body"
                    role="menu"
                    aria-label="审批策略切换"
                    data-testid="sudex-approval-popover"
                  >
                    <div className="sudex-approval-popover-head">
                      <span>应如何批准 SuDex 操作？</span>
                      <span className="sudex-approval-popover-kbd">Shift+Tab</span>
                    </div>
                    <div className="sudex-approval-options-list">
                      {APPROVAL_MODE_OPTIONS.filter((o) => o.isPrimary).map((opt) => {
                        const isSelected = approvalMode === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="menuitem"
                            className="sudex-approval-option-card"
                            data-mode={opt.value}
                            data-active={isSelected ? 'true' : undefined}
                            onClick={() => void handleSelectApprovalMode(opt.value)}
                            data-testid={`sudex-approval-opt-${opt.value}`}
                          >
                            <span className="sudex-approval-option-icon" aria-hidden="true">
                              {opt.value === 'confirmWrites' ? (
                                <Hand size={14} strokeWidth={1.75} />
                              ) : opt.value === 'workspaceAuto' ? (
                                <Terminal size={14} strokeWidth={1.75} />
                              ) : (
                                <ShieldAlert size={14} strokeWidth={1.8} />
                              )}
                            </span>
                            <span className="sudex-approval-option-copy">
                              <span className="sudex-approval-option-title">{opt.label}</span>
                              <span className="sudex-approval-option-desc">{opt.description}</span>
                            </span>
                            <span className="sudex-approval-option-check" aria-hidden="true">
                              {isSelected ? <Check size={13.5} strokeWidth={2} /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="sudex-picker-divider" role="separator" />
                    {APPROVAL_MODE_OPTIONS.filter((o) => !o.isPrimary).map((opt) => {
                      const isSelected = approvalMode === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitem"
                          className="sudex-approval-option-card sudex-approval-option-secondary"
                          data-mode={opt.value}
                          data-active={isSelected ? 'true' : undefined}
                          onClick={() => void handleSelectApprovalMode(opt.value)}
                          data-testid={`sudex-approval-opt-${opt.value}`}
                        >
                          <span className="sudex-approval-option-icon" aria-hidden="true">
                            <ListTodo size={13.5} strokeWidth={1.8} />
                          </span>
                          <span className="sudex-approval-option-copy">
                            <span className="sudex-approval-option-title">{opt.label}</span>
                            <span className="sudex-approval-option-desc">{opt.description}</span>
                          </span>
                          <span className="sudex-approval-option-check" aria-hidden="true">
                            {isSelected ? <Check size={13.5} strokeWidth={2} /> : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </Popover>
              ) : null}
              {canToggleWorktreeIsolation ? (
                <Tooltip
                  content={
                    draftIsolateWorktree
                      ? '已开启独立 Git Worktree 隔离（首轮自动新建分支与工作树，点击关闭）'
                      : '为本会话创建独立 Git Worktree 分支，与主目录互不干扰并行改码'
                  }
                >
                  <Button
                    variant="ghost"
                    size="xs"
                    className="sudex-composer-worktree-btn"
                    data-active={draftIsolateWorktree ? 'true' : undefined}
                    loading={isolatingWorktree}
                    icon={<GitBranch size={13} strokeWidth={1.85} />}
                    onClick={() => void handleToggleOrIsolateWorktree()}
                    data-testid="sudex-isolate-worktree-btn"
                  >
                    <span className="sudex-footer-btn-text">
                      {draftIsolateWorktree ? 'Worktree 隔离' : '独立分支'}
                    </span>
                  </Button>
                </Tooltip>
              ) : null}
              {isAwaitingApproval ? (
                <Badge tone="accent">等待审批确认</Badge>
              ) : snapshot?.pendingModelSwitch ? (
                <Badge tone="accent">下轮生效</Badge>
              ) : null}
            </div>
          }
          footerRight={
            <div className="sudex-composer-right-bar">
              {displayContextUsage ? (
                <Popover
                  open={contextPopoverOpen}
                  onOpenChange={setContextPopoverOpen}
                  side="top"
                  align="end"
                  className="sudex-usage-popover"
                  trigger={
                    <Button
                      variant={displayContextUsage.usagePercent >= 75 ? 'secondary' : 'ghost'}
                      size="xs"
                      className="sudex-composer-context-btn"
                      loading={compacting}
                      aria-label={`上下文 ${displayContextUsage.usagePercent}%（上限 ${formatContextWindowShort(displayContextUsage.contextWindow)}）`}
                      data-testid="sudex-context-usage"
                    >
                      <span className="sudex-context-ring-inner">
                        <ContextRingIcon percent={displayContextUsage.usagePercent} />
                        {displayContextUsage.usagePercent > 0 ? (
                          <span className="sudex-footer-btn-text sudex-context-pct-text">
                            {`${displayContextUsage.usagePercent}%`}
                          </span>
                        ) : presentation === 'workspace' ? (
                          <span className="sudex-footer-btn-text sudex-context-pct-text sudex-context-cap-text">
                            {formatContextWindowShort(displayContextUsage.contextWindow)}
                          </span>
                        ) : null}
                        <span className="sudex-sr-only">
                          {`上下文 ${displayContextUsage.usagePercent}%`}
                        </span>
                      </span>
                    </Button>
                  }
                >
                  <div
                    className="sudex-usage-popover-body"
                    data-testid="sudex-usage-popover"
                  >
                    <div className="sudex-usage-head">
                      <span className="sudex-usage-title">上下文与 Token 计量</span>
                      {displayContextUsage.anchoredToProviderUsage ? (
                        <Badge tone="positive">API 真值锚定</Badge>
                      ) : (
                        <Badge tone="neutral">本地估算</Badge>
                      )}
                    </div>

                    <div className="sudex-usage-window-block">
                      <div className="sudex-usage-window-numbers">
                        <span>
                          {`${displayContextUsage.estimatedTokens.toLocaleString()} / ${displayContextUsage.contextWindow.toLocaleString()} tok`}
                        </span>
                        <span>{`${displayContextUsage.usagePercent}%`}</span>
                      </div>
                      <div className="sudex-usage-meter" aria-hidden="true">
                        <div
                          className="sudex-usage-meter-fill"
                          data-warn={displayContextUsage.usagePercent >= 80 ? 'true' : undefined}
                          style={{
                            width: `${Math.min(100, Math.max(0, displayContextUsage.usagePercent))}%`,
                          }}
                        />
                      </div>
                    </div>

                    <div
                      className="sudex-usage-window-setting"
                      data-locked={!canConfigureThreadContextWindow ? 'true' : undefined}
                      data-testid="sudex-usage-window-setting"
                    >
                      <div className="sudex-usage-setting-head">
                        <span className="sudex-usage-setting-label">上下文上限</span>
                        <span className="sudex-usage-setting-status">
                          {!canConfigureThreadContextWindow ? (
                            <>
                              <Lock size={10} strokeWidth={2} aria-hidden="true" />
                              <span>
                                {effectiveContextWindowOverride
                                  ? `${formatContextWindowShort(effectiveContextWindowOverride)} · 对话开启后已锁定`
                                  : `默认 ${formatContextWindowShort(displayContextUsage.contextWindow)} · 对话开启后已锁定`}
                              </span>
                            </>
                          ) : (
                            <span>
                              {`默认 ${formatContextWindowShort(
                                activeModelCaps?.contextWindow ?? 128_000,
                              )} · 未开聊可设`}
                            </span>
                          )}
                        </span>
                      </div>
                      {canConfigureThreadContextWindow ? (
                        <>
                          <div className="sudex-usage-preset-pills">
                            {CONTEXT_WINDOW_QUICK_PRESETS.map((preset) => {
                              const isActive =
                                preset.value === null
                                  ? effectiveContextWindowOverride === null
                                  : effectiveContextWindowOverride === preset.value;
                              return (
                                <button
                                  key={preset.label}
                                  type="button"
                                  className="sudex-usage-preset-pill"
                                  data-active={isActive ? 'true' : undefined}
                                  disabled={isStreaming}
                                  onClick={() =>
                                    void handleChangeThreadContextWindow(preset.value)
                                  }
                                  data-testid={`sudex-context-preset-${preset.label}`}
                                >
                                  {preset.label}
                                </button>
                              );
                            })}
                          </div>
                          <div className="sudex-usage-custom-row">
                            <input
                              type="text"
                              className="sudex-usage-custom-input"
                              aria-label="自定义上下文窗口长度"
                              placeholder="自定义，如 272K 或 160000"
                              disabled={isStreaming}
                              value={customContextInput}
                              onChange={(e) => setCustomContextInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  const parsed = parseCustomContextWindowInput(customContextInput);
                                  if (parsed !== null || !customContextInput.trim()) {
                                    void handleChangeThreadContextWindow(parsed);
                                  }
                                }
                              }}
                              data-testid="sudex-thread-context-window-input"
                            />
                            <button
                              type="button"
                              className="sudex-usage-custom-apply"
                              disabled={isStreaming}
                              onClick={() => {
                                const parsed = parseCustomContextWindowInput(customContextInput);
                                if (parsed !== null || !customContextInput.trim()) {
                                  void handleChangeThreadContextWindow(parsed);
                                }
                              }}
                              data-testid="sudex-thread-context-window-apply"
                            >
                              应用
                            </button>
                          </div>
                        </>
                      ) : null}
                    </div>

                    {(displayContextUsage.cacheStatusNote || displayContextUsage.lastStepCacheHitPercent != null) && (
                      <div className="sudex-usage-note" data-testid="sudex-step-cache">
                        {['最近一步', displayContextUsage.cacheStatusNote,
                          displayContextUsage.lastStepCacheHitPercent != null && `命中率 ${displayContextUsage.lastStepCacheHitPercent}%`,
                        ].filter(Boolean).join(' · ')}
                      </div>
                    )}
                    <div
                      className="sudex-usage-grid"
                      data-testid="sudex-usage-telemetry-grid"
                    >
                      <div className="sudex-usage-stat">
                        <span className="sudex-usage-stat-label">累计输入</span>
                        <span className="sudex-usage-stat-value">
                          {`${formatCompactTokenCount(displayContextUsage.sessionInputTokens ?? 0)} tok`}
                        </span>
                      </div>
                      <div className="sudex-usage-stat">
                        <span className="sudex-usage-stat-label">KV 缓存命中</span>
                        <span className="sudex-usage-stat-value">
                          {(displayContextUsage.sessionInputTokens ?? 0) > 0
                            ? `${Math.round(((displayContextUsage.sessionCacheReadTokens ?? 0) / (displayContextUsage.sessionInputTokens ?? 1)) * 100)}% (${formatCompactTokenCount(displayContextUsage.sessionCacheReadTokens ?? 0)})`
                            : '—'}
                        </span>
                      </div>
                      <div className="sudex-usage-stat">
                        <span className="sudex-usage-stat-label">累计输出</span>
                        <span className="sudex-usage-stat-value">
                          {`${formatCompactTokenCount(displayContextUsage.sessionOutputTokens ?? 0)} tok`}
                        </span>
                      </div>
                      <div className="sudex-usage-stat">
                        <span className="sudex-usage-stat-label">最近响应性能</span>
                        <span className="sudex-usage-stat-value">
                          {displayContextUsage.lastOutputTokens &&
                          displayContextUsage.lastDurationMs &&
                          displayContextUsage.lastDurationMs > 0
                            ? `${((displayContextUsage.lastOutputTokens * 1000) / displayContextUsage.lastDurationMs).toFixed(1)} tok/s${displayContextUsage.lastTtftMs != null ? ` · ${displayContextUsage.lastTtftMs}ms` : ''}`
                            : displayContextUsage.lastTtftMs != null
                              ? `TTFT ${displayContextUsage.lastTtftMs}ms`
                              : '—'}
                        </span>
                      </div>
                    </div>

                    <div
                      className="sudex-usage-cost-card"
                      data-testid="sudex-usage-cost-card"
                    >
                      <div className="sudex-usage-cost-head">
                        <span className="sudex-usage-setting-label">预估费用与缓存节省</span>
                        <Badge tone={sessionCostSummary.isLocalFree ? 'positive' : 'neutral'}>
                          {sessionCostSummary.isLocalFree
                            ? '本地免计费'
                            : sessionCostSummary.multiplier !== 1
                              ? `倍率 ${sessionCostSummary.multiplier}x`
                              : '参考单价'}
                        </Badge>
                      </div>
                      <div className="sudex-usage-cost-grid">
                        <div className="sudex-usage-stat">
                          <span className="sudex-usage-stat-label">本会话预估开销</span>
                          <span
                            className="sudex-usage-stat-value"
                            data-testid="sudex-usage-estimated-cost"
                          >
                            {sessionCostSummary.isLocalFree
                              ? '本地免计费 ($0.00)'
                              : formatUsdCost(sessionCostSummary.estimatedCostUsd)}
                          </span>
                        </div>
                        <div className="sudex-usage-stat">
                          <span className="sudex-usage-stat-label">KV 缓存已省</span>
                          <span
                            className="sudex-usage-stat-value sudex-usage-cache-saved"
                            data-positive={
                              !sessionCostSummary.isLocalFree && sessionCostSummary.cacheSavedUsd > 0
                                ? 'true'
                                : undefined
                            }
                            data-testid="sudex-usage-cache-saved"
                          >
                            {sessionCostSummary.isLocalFree
                              ? '—'
                              : sessionCostSummary.cacheSavedUsd > 0
                                ? `省 ${formatUsdCost(sessionCostSummary.cacheSavedUsd)} (${sessionCostSummary.cacheHitPercent}%)`
                                : '$0.0000'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div
                      className="sudex-usage-autocompact-row"
                      data-testid="sudex-usage-autocompact-note"
                    >
                      {`自动阈值压缩 · 达 ${activeModelCaps?.autoCompactPercent ?? 90}% 水位线或窗口超限时自动无损收敛`}
                    </div>

                    {displayContextUsage.hasCompactionSummary ? (
                      <div className="sudex-usage-note">
                        已启用历史摘要压缩（原对话记录在本地无损保留）
                      </div>
                    ) : null}

                    {client.compactThread && snapshot ? (
                      <div className="sudex-usage-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<Layers size={13.5} strokeWidth={1.7} />}
                          disabled={isStreaming || isAwaitingApproval || compacting}
                          loading={compacting}
                          onClick={() => {
                            setContextPopoverOpen(false);
                            void handleCompactThread();
                          }}
                          data-testid="sudex-compact-now-btn"
                        >
                          压缩历史上下文 (/compact)
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </Popover>
              ) : null}
              <div className="sudex-model-selector-wrap">
                <Popover
                  open={modelPopoverOpen}
                  onOpenChange={(open) => {
                    setModelPopoverOpen(open);
                    if (open) {
                      void refreshProvidersFromHost();
                    }
                  }}
                  side="top"
                  align="end"
                  className="sudex-picker-popover sudex-model-popover"
                  trigger={
                    <Button
                      variant="ghost"
                      size="xs"
                      className="sudex-composer-model-btn"
                      data-testid="sudex-model-selector"
                    >
                      <span className="sudex-footer-btn-text">{currentModelDisplay}</span>
                    </Button>
                  }
                >
                  <div
                    className="sudex-model-popover-body"
                    role="menu"
                    aria-label="选择模型"
                    data-testid="sudex-model-popover"
                  >
                    <div className="sudex-picker-popover-head">选择模型</div>
                    {groupedModelSections.length > 0 ? (
                      <div className="sudex-model-popover-scroll sk-scroll">
                        {groupedModelSections.map((sec) => (
                          <div key={sec.providerId} className="sudex-picker-group">
                            <div className="sudex-picker-group-label">{sec.groupTitle}</div>
                            <div className="sudex-picker-group-items">
                              {sec.models.map((m) => (
                                <button
                                  key={`${sec.providerId}:${m.id}`}
                                  type="button"
                                  role="menuitem"
                                  className="sudex-picker-option-row"
                                  data-active={m.isCurrent ? 'true' : undefined}
                                  onClick={() => void handleSelectModel(sec.providerId, m.id)}
                                  data-testid={`sudex-model-opt-${sec.providerId}-${m.id}`}
                                >
                                  <span className="sudex-picker-option-label">
                                    {m.displayLabel}
                                  </span>
                                  <span className="sudex-picker-option-check" aria-hidden="true">
                                    {m.isCurrent ? <Check size={13.5} strokeWidth={2} /> : null}
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div
                        className="sudex-model-popover-empty"
                        data-testid="sudex-model-popover-empty"
                      >
                        尚未配置可用模型
                      </div>
                    )}
                    <div className="sudex-picker-divider" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      className="sudex-picker-footer-btn"
                      onClick={() => {
                        setModelPopoverOpen(false);
                        void handleOpenSettingsForProvider(activeProvider?.id);
                      }}
                      data-testid="sudex-model-open-settings"
                    >
                      <Settings size={13} strokeWidth={1.75} aria-hidden="true" />
                      <span>API 与模型设置…</span>
                    </button>
                  </div>
                </Popover>
              </div>
              {activeModelCaps?.supportsReasoning ? (
                allowedReasoningOptions.length > 1 ? (
                  <Popover
                    open={reasoningPopoverOpen}
                    onOpenChange={setReasoningPopoverOpen}
                    side="top"
                    align="end"
                    className="sudex-picker-popover sudex-reasoning-popover"
                    trigger={
                      <Button
                        variant="ghost"
                        size="xs"
                        className="sudex-composer-effort-btn"
                        data-elevated={
                          effectiveReasoningEffort !== 'auto' || fastMode ? 'true' : 'false'
                        }
                        data-tier={effectiveSliderTier}
                        data-fast={fastMode ? 'true' : undefined}
                        data-testid="sudex-reasoning-selector"
                      >
                        <span className="sudex-composer-effort-inner">
                          {fastMode ? (
                            <CodexBoltIcon
                              active
                              size={11.5}
                              className="sudex-composer-effort-fast-icon"
                            />
                          ) : null}
                          <span className="sudex-composer-effort-label">
                            {reasoningButtonLabel}
                          </span>
                        </span>
                      </Button>
                    }
                  >
                    <CodexReasoningSlider
                      options={allowedReasoningOptions}
                      defaultSliderValue={reasoningMenuMeta?.defaultSliderValue ?? 'medium'}
                      effectiveValue={effectiveReasoningEffort}
                      fastMode={fastMode}
                      modelDisplayLabel={currentModelDisplay}
                      onSelectEffort={(next, opts) => void handleSelectReasoningEffort(next, opts)}
                      onToggleFastMode={() => void handleToggleFastMode()}
                      onSwitchToModelPicker={() => {
                        setReasoningPopoverOpen(false);
                        void refreshProvidersFromHost();
                        setModelPopoverOpen(true);
                      }}
                    />
                  </Popover>
                ) : (
                  <Tooltip content="当前模型固定启用深度思考推理">
                    <span
                      className="sudex-composer-reasoning-tag"
                      data-testid="sudex-reasoning-fixed"
                    >
                      思考
                    </span>
                  </Tooltip>
                )
              ) : null}
              {isStreaming || isAwaitingApproval ? (
                <>
                  {canInFlightEnqueue && canSendDraft ? (
                    <>
                      <Tooltip content="加入下一轮排队，当前轮次完成后自动发送 (Alt+Enter)">
                        <Button
                          variant="secondary"
                          size="xs"
                          className="sudex-composer-queue-btn"
                          disabled={compacting}
                          onClick={() => void handleEnqueueInFlightPrompt('followUp')}
                          data-testid="sudex-followup-btn"
                        >
                          排队
                        </Button>
                      </Tooltip>
                      <Tooltip content="在当前步骤结束后立即注入本轮纠偏 (Enter)">
                        <Button
                          variant="primary"
                          size="xs"
                          icon={<CornerDownRight size={12} strokeWidth={2} />}
                          className="sudex-composer-steer-btn"
                          disabled={compacting}
                          onClick={() => void handleEnqueueInFlightPrompt('steer')}
                          data-testid="sudex-steer-btn"
                        >
                          插话
                        </Button>
                      </Tooltip>
                    </>
                  ) : null}
                  <Tooltip content="停止生成">
                    <IconButton
                      icon={<Square size={10} fill="currentColor" strokeWidth={2} />}
                      label="停止生成"
                      variant="primary"
                      size="sm"
                      className="sudex-composer-submit-btn sudex-composer-stop-btn"
                      onClick={() => void handleInterrupt()}
                      data-testid="sudex-stop-btn"
                    />
                  </Tooltip>
                </>
              ) : (
                <Tooltip content={canSendDraft ? '发送消息 (Enter)' : '输入内容后发送'}>
                  <IconButton
                    icon={<ArrowUp size={15} strokeWidth={2.25} />}
                    label="发送消息"
                    variant="primary"
                    size="sm"
                    className="sudex-composer-submit-btn"
                    disabled={!canSendDraft || isAwaitingApproval || compacting}
                    onClick={() => void submitPrompt(draft)}
                    data-testid="sudex-send-btn"
                  />
                </Tooltip>
              )}
            </div>
          }
        >
          <TextArea
            variant="bare"
            autoResize
            maxAutoHeight={200}
            aria-label="输入对话消息"
            placeholder={
              canInFlightEnqueue
                ? isAwaitingApproval
                  ? '可先输入插话纠偏或按 Alt+Enter 排队下一轮…'
                  : '补充插话纠偏 (Enter)，或按 Alt+Enter 排队下一轮…'
                : approvalMode === 'planOnly'
                  ? '先只读分析代码并制定计划（禁写与运行命令，Shift+Tab 切换模式）…'
                  : '和 SuDex 一起工作…'
            }
            rows={1}
            value={draft}
            onBeforeInput={(e) => {
              const inputType = (e.nativeEvent as InputEvent).inputType;
              if (
                suppressNextNewlineRef.current &&
                (inputType === 'insertLineBreak' || (e.nativeEvent as InputEvent).data === '\n')
              ) {
                e.preventDefault();
                suppressNextNewlineRef.current = false;
              }
            }}
            onChange={(e) => {
              let nextValue = e.target.value;
              let nextCursor = e.target.selectionStart ?? nextValue.length;
              if (suppressNextNewlineRef.current && nextValue.endsWith('\n')) {
                nextValue = nextValue.slice(0, -1);
                nextCursor = Math.min(nextCursor, nextValue.length);
                suppressNextNewlineRef.current = false;
              }
              setDraft(nextValue);
              setComposerCursor(nextCursor);
              setMentionDismissed(false);
              setSkillDismissed(false);
              setSlashDismissed(false);
            }}
            onSelect={(e) => {
              const target = e.currentTarget;
              setComposerCursor(target.selectionStart ?? target.value.length);
            }}
            onClick={(e) => {
              const target = e.currentTarget;
              setComposerCursor(target.selectionStart ?? target.value.length);
            }}
            onPaste={handleComposerPaste}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onBlur={() => {
              composingRef.current = false;
            }}
            onKeyDown={handleComposerKeyDown}
            data-testid="sudex-composer-input"
          />
        </ComposerCard>
      </div>
    </div>
  );
}
