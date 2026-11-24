import React from 'react';
import {
  ActionButton,
  Badge,
  Button,
  Checkbox,
  Collapsible,
  Divider,
  DropdownMenu,
  EmptyState,
  IconButton,
  Inline,
  Notice,
  Panel,
  SelectField,
  Spinner,
  Stack,
  TabBar,
  Text,
  TextArea,
  TextField,
  Tooltip,
  useToast,
  type DropdownMenuItem,
} from '@sukit/core';
import { resolveEndpointPreview, sanitizeUrlForDisplay } from './endpointPreview.ts';
import { isImeComposing, shouldSubmitComposerKey } from './ime.ts';
import { MarkdownContent } from './markdown.tsx';
import type {
  ActionState,
  ApprovalChoice,
  ApprovalMode,
  ConversationItem,
  HistoryOverview,
  HistorySearchResult,
  ModelOption,
  NoticeTone,
  ProviderProfile,
  ReasoningEffort,
  RuntimeEvent,
  SuDexClient,
  ThreadSnapshot,
  WireProtocol,
} from './types.ts';

export type SuDexView = 'chat' | 'history' | 'settings';

export interface SuDexPanelProps {
  client: SuDexClient;
  presentation?: 'sidebar' | 'workspace';
  /** Explicitly opt in/out of the workspace auto-approve selector. Defaults to true only in `workspace` presentation so embedded sidebars (e.g. SuTerm) never expose it accidentally. */
  allowApprovalModeToggle?: boolean;
  activeThreadId?: string | null;
  onActiveThreadChange?: (threadId: string) => void;
  onThreadsChanged?: () => void;
  defaultScopeLabel?: string;
  onContextChipChange?: (active: boolean) => void;
  onClose?: () => void;
}

const STARTER_PROMPTS = [
  '分析项目结构与模块职责边界',
  '解释报错日志并定位根因',
  '对比两种技术方案的取舍',
] as const;

const PROTOCOL_OPTIONS: ReadonlyArray<{ value: WireProtocol; label: string }> = [
  { value: 'openAiResponses', label: 'OpenAI Responses (/v1/responses)' },
  { value: 'anthropicMessages', label: 'Anthropic Messages (/v1/messages)' },
  { value: 'openAiChatCompletions', label: 'OpenAI Chat Completions 兼容' },
];

const REASONING_EFFORT_OPTIONS: ReadonlyArray<{
  value: ReasoningEffort;
  label: string;
  shortLabel: string;
}> = [
  { value: 'auto', label: '自动', shortLabel: '自动' },
  { value: 'low', label: '低', shortLabel: '低' },
  { value: 'medium', label: '中', shortLabel: '中' },
  { value: 'high', label: '高', shortLabel: '高' },
  { value: 'xhigh', label: '极高', shortLabel: '极高' },
];

const APPROVAL_MODE_OPTIONS: ReadonlyArray<{
  value: ApprovalMode;
  label: string;
  buttonLabel: string;
  shortLabel: string;
}> = [
  {
    value: 'confirmWrites',
    label: '写操作确认',
    buttonLabel: '写操作确认',
    shortLabel: '确认',
  },
  {
    value: 'workspaceAuto',
    label: '工作区改文件自动批准（命令仍确认）',
    buttonLabel: '工作区自动改文件',
    shortLabel: '改文件自动',
  },
];

interface ProviderPreset {
  id: string;
  buttonLabel: string;
  name: string;
  protocol: WireProtocol;
  endpoint: string;
  models: ModelOption[];
  defaultModel: string;
}

const PROVIDER_PRESETS: ReadonlyArray<ProviderPreset> = [
  {
    id: 'openai-compat',
    buttonLabel: '新增 OpenAI 兼容',
    name: 'OpenAI 兼容中转',
    protocol: 'openAiResponses',
    endpoint: 'https://api.openai.com/v1',
    models: [{ id: 'gpt-5.4', label: 'GPT-5.4' }],
    defaultModel: 'gpt-5.4',
  },
  {
    id: 'openrouter-preset',
    buttonLabel: 'OpenRouter 预设',
    name: 'OpenRouter',
    protocol: 'openAiChatCompletions',
    endpoint: 'https://openrouter.ai/api/v1',
    models: [
      { id: 'openai/gpt-5.4', label: 'OpenRouter · GPT-5.4' },
      { id: 'anthropic/claude-sonnet-4.5', label: 'OpenRouter · Claude Sonnet 4.5' },
    ],
    defaultModel: 'openai/gpt-5.4',
  },
];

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

function formatRelativeTime(epochMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const d = new Date(epochMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function SuDexPanel({
  client,
  presentation = 'workspace',
  allowApprovalModeToggle,
  activeThreadId: controlledThreadId,
  onActiveThreadChange,
  onThreadsChanged,
  defaultScopeLabel = '@工作区',
  onContextChipChange,
  onClose,
}: SuDexPanelProps) {
  const { toast } = useToast();
  const [view, setView] = React.useState<SuDexView>('chat');
  const [providers, setProviders] = React.useState<ProviderProfile[]>([]);
  const [snapshot, setSnapshot] = React.useState<ThreadSnapshot | null>(null);
  const [draft, setDraft] = React.useState('');
  const [contextChipActive, setContextChipActive] = React.useState<boolean>(
    Boolean(defaultScopeLabel),
  );
  const userDismissedContextRef = React.useRef(false);
  const prevScopeLabelRef = React.useRef(defaultScopeLabel);

  React.useEffect(() => {
    const prev = prevScopeLabelRef.current;
    prevScopeLabelRef.current = defaultScopeLabel;
    if (!prev && defaultScopeLabel && !userDismissedContextRef.current) {
      setContextChipActive(true);
    }
  }, [defaultScopeLabel]);

  React.useEffect(() => {
    onContextChipChange?.(Boolean(contextChipActive && defaultScopeLabel));
  }, [contextChipActive, defaultScopeLabel, onContextChipChange]);
  const [statusBanner, setStatusBanner] = React.useState<{
    tone: NoticeTone;
    text: string;
  } | null>(null);
  const [pendingConsent, setPendingConsent] = React.useState<{
    providerId: string;
    providerName: string;
    endpoint: string;
    queuedText: string;
    queuedCommandId: string;
    queuedContext: string | null;
  } | null>(null);

  // Scroll & follow state
  const transcriptRef = React.useRef<HTMLDivElement | null>(null);
  const [userPausedFollow, setUserPausedFollow] = React.useState(false);
  const userPausedRef = React.useRef(false);
  const programmaticScrollRef = React.useRef(false);
  const [highlightedItemId, setHighlightedItemId] = React.useState<string | null>(null);

  // IME state
  const composingRef = React.useRef(false);
  const historyComposingRef = React.useRef(false);

  // History view state
  const [historyQuery, setHistoryQuery] = React.useState('');
  const [historyOverview, setHistoryOverview] = React.useState<HistoryOverview>({
    groups: [],
  });
  const [searchResult, setSearchResult] = React.useState<HistorySearchResult | null>(null);

  // Settings view state
  const [selectedSettingsId, setSelectedSettingsId] = React.useState<string>('openai');
  const [isCreatingProvider, setIsCreatingProvider] = React.useState(false);
  const [formName, setFormName] = React.useState('');
  const [formProtocol, setFormProtocol] =
    React.useState<WireProtocol>('openAiResponses');
  const [formEndpoint, setFormEndpoint] = React.useState('');
  const [formApiKey, setFormApiKey] = React.useState('');
  const [formClearKey, setFormClearKey] = React.useState(false);
  const [formModels, setFormModels] = React.useState<
    Array<{ id: string; label: string }>
  >([]);
  const [formDefaultModel, setFormDefaultModel] = React.useState('');
  const [newModelId, setNewModelId] = React.useState('');
  const [newModelLabel, setNewModelLabel] = React.useState('');
  const [settingsFeedback, setSettingsFeedback] = React.useState<{
    tone: NoticeTone;
    text: string;
  } | null>(null);
  const [savingProvider, setSavingProvider] = React.useState(false);
  const [testingProvider, setTestingProvider] = React.useState(false);
  const [fetchingModels, setFetchingModels] = React.useState(false);
  const [importingCodex, setImportingCodex] = React.useState(false);
  const [fetchedModels, setFetchedModels] = React.useState<ModelOption[] | null>(null);
  const [fetchedModelsUrl, setFetchedModelsUrl] = React.useState<string | null>(null);
  const [fetchedModelsFilter, setFetchedModelsFilter] = React.useState('');
  const [reasoningEffort, setReasoningEffort] = React.useState<ReasoningEffort>('auto');
  const [approvalMode, setApprovalMode] = React.useState<ApprovalMode>('confirmWrites');
  const [approvingId, setApprovingId] = React.useState<string | null>(null);
  const approvingLockRef = React.useRef<string | null>(null);

  const latestSeqRef = React.useRef<number>(0);
  const activeThreadIdRef = React.useRef<string | null>(null);
  const onThreadsChangedRef = React.useRef(onThreadsChanged);

  React.useEffect(() => {
    onThreadsChangedRef.current = onThreadsChanged;
  }, [onThreadsChanged]);

  React.useEffect(() => {
    if (!snapshot) return;
    setReasoningEffort(snapshot.reasoningEffort ?? 'auto');
    setApprovalMode(snapshot.approvalMode ?? 'confirmWrites');
  }, [snapshot?.id, snapshot?.reasoningEffort, snapshot?.approvalMode]);

  const refreshProvidersFromHost = React.useCallback(async (): Promise<ProviderProfile[] | null> => {
    try {
      const fresh = await client.listProviders();
      setProviders(fresh);
      return fresh;
    } catch {
      return null;
    }
  }, [client]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFocus = () => {
      void refreshProvidersFromHost();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshProvidersFromHost]);

  const syncSettingsDraftFromProvider = React.useCallback((p: ProviderProfile) => {
    setIsCreatingProvider(false);
    setSelectedSettingsId(p.id);
    setFormName(p.name);
    setFormProtocol(p.protocol);
    setFormEndpoint(p.endpoint);
    setFormApiKey('');
    setFormClearKey(false);
    setFormModels(p.models.map((m) => ({ ...m })));
    setFormDefaultModel(p.defaultModel);
    setNewModelId('');
    setNewModelLabel('');
    setFetchedModels(null);
    setFetchedModelsUrl(null);
    setFetchedModelsFilter('');
    setSettingsFeedback(null);
  }, []);

  // Initial bootstrap
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loadedProviders = await client.listProviders();
        if (cancelled) return;
        setProviders(loadedProviders);
        if (loadedProviders.length > 0) {
          syncSettingsDraftFromProvider(loadedProviders[0]);
        }

        const threads = await client.listThreads();
        if (cancelled) return;

        const preferredId =
          controlledThreadId && threads.some((t) => t.id === controlledThreadId)
            ? controlledThreadId
            : threads[0]?.id;

        if (preferredId) {
          const snap = await client.openThread(preferredId);
          if (cancelled) return;
          activeThreadIdRef.current = snap.id;
          latestSeqRef.current = snap.latestSeq;
          setSnapshot(snap);
          onActiveThreadChange?.(snap.id);
        } else {
          const created = await client.createThread({
            scopeLabel: defaultScopeLabel || null,
          });
          if (cancelled) return;
          activeThreadIdRef.current = created.id;
          latestSeqRef.current = created.latestSeq;
          setSnapshot(created);
          onActiveThreadChange?.(created.id);
          onThreadsChanged?.();
        }
      } catch (err) {
        if (!cancelled) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client]);

  // Respond to external controlledThreadId switches (e.g. left rail in workspace mode)
  React.useEffect(() => {
    if (!controlledThreadId || controlledThreadId === activeThreadIdRef.current) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const snap = await client.openThread(controlledThreadId);
        if (cancelled) return;
        activeThreadIdRef.current = snap.id;
        latestSeqRef.current = Math.max(latestSeqRef.current, snap.latestSeq);
        setSnapshot(snap);
        setPendingConsent(null);
        setUserPausedFollow(false);
        userPausedRef.current = false;
        setView('chat');
      } catch (err) {
        if (!cancelled) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, controlledThreadId]);

  const scrollToBottomImmediate = React.useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  // Subscribe to runtime streaming events
  React.useEffect(() => {
    const unsubscribe = client.subscribe({
      afterSeq: latestSeqRef.current,
      onEvent: (ev: RuntimeEvent) => {
        if (ev.seq > latestSeqRef.current) {
          latestSeqRef.current = ev.seq;
        }
        if (ev.payload.type === 'threadSummaryUpdated') {
          onThreadsChangedRef.current?.();
        }
        if (ev.threadId !== activeThreadIdRef.current) {
          return;
        }

        const payload = ev.payload;
        if (payload.type === 'assistantDelta') {
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            const nextItems = prev.items.map((item) => {
              if (item.kind === 'assistantMessage' && item.id === payload.itemId) {
                return {
                  ...item,
                  text: payload.text,
                  streaming: true,
                };
              }
              return item;
            });
            return { ...prev, items: nextItems, latestSeq: ev.seq };
          });
          if (!userPausedRef.current) {
            requestAnimationFrame(() => {
              if (!userPausedRef.current) {
                scrollToBottomImmediate();
              }
            });
          }
        } else if (payload.type === 'assistantReasoningDelta') {
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            const nextItems = prev.items.map((item) => {
              if (item.kind === 'assistantMessage' && item.id === payload.itemId) {
                return {
                  ...item,
                  reasoningText: payload.text,
                  streaming: true,
                };
              }
              return item;
            });
            return { ...prev, items: nextItems, latestSeq: ev.seq };
          });
          if (!userPausedRef.current) {
            requestAnimationFrame(() => {
              if (!userPausedRef.current) {
                scrollToBottomImmediate();
              }
            });
          }
        } else if (payload.type === 'itemUpserted') {
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            const idx = prev.items.findIndex((it) => it.id === payload.item.id);
            const nextItems =
              idx >= 0
                ? prev.items.map((it, i) => (i === idx ? payload.item : it))
                : [...prev.items, payload.item];
            return { ...prev, items: nextItems, latestSeq: ev.seq };
          });
          if (!userPausedRef.current) {
            requestAnimationFrame(() => {
              if (!userPausedRef.current) {
                scrollToBottomImmediate();
              }
            });
          }
        } else if (payload.type === 'turnUpdated') {
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            const idx = prev.turns.findIndex((tr) => tr.id === payload.turn.id);
            const nextTurns =
              idx >= 0
                ? prev.turns.map((tr, i) => (i === idx ? payload.turn : tr))
                : [...prev.turns, payload.turn];
            return { ...prev, turns: nextTurns, latestSeq: ev.seq };
          });
        } else if (payload.type === 'threadSummaryUpdated') {
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            return {
              ...prev,
              title: payload.summary.title,
              activeProviderId: payload.summary.activeProviderId,
              activeModelId: payload.summary.activeModelId,
              pendingModelSwitch: payload.summary.pendingModelSwitch,
              hasLocalHistory: payload.summary.hasLocalHistory,
              updatedAt: payload.summary.updatedAt,
              reasoningEffort: payload.summary.reasoningEffort ?? prev.reasoningEffort,
              approvalMode: payload.summary.approvalMode ?? prev.approvalMode,
            };
          });
        }
      },
    });
    return unsubscribe;
  }, [client, scrollToBottomImmediate]);

  // Jump & highlight item when opening from History Search
  React.useEffect(() => {
    if (view !== 'chat' || !highlightedItemId) return;
    const container = transcriptRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-sudex-item-id="${CSS.escape(highlightedItemId)}"]`,
    );
    if (target) {
      programmaticScrollRef.current = true;
      target.scrollIntoView({ block: 'center' });
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    }
    const timer = setTimeout(() => {
      setHighlightedItemId(null);
    }, 2600);
    return () => clearTimeout(timer);
  }, [view, highlightedItemId, snapshot?.id]);

  // Load history overview & debounced search when in history view
  React.useEffect(() => {
    if (view !== 'history') return;
    let cancelled = false;
    const trimmed = historyQuery.trim();

    if (!trimmed) {
      setSearchResult(null);
      void client.historyOverview().then((ov) => {
        if (!cancelled) setHistoryOverview(ov);
      });
      return () => {
        cancelled = true;
      };
    }

    const timer = setTimeout(() => {
      void client.searchHistory(trimmed).then((res) => {
        if (!cancelled) setSearchResult(res);
      });
    }, 60);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, view, historyQuery]);

  const openHistoryView = React.useCallback(() => {
    setHistoryQuery('');
    setSearchResult(null);
    setView((cur) => (cur === 'history' ? 'chat' : 'history'));
  }, []);

  const handlePanelKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        setHistoryQuery('');
        setSearchResult(null);
        setView('history');
      }
    },
    [],
  );

  const runningTurnIds = React.useMemo(() => {
    if (!snapshot) return new Set<string>();
    return new Set(
      snapshot.turns.filter((t) => t.status === 'running').map((t) => t.id),
    );
  }, [snapshot]);

  const isAwaitingApproval = React.useMemo(() => {
    if (!snapshot || runningTurnIds.size === 0) return false;
    return snapshot.items.some(
      (it) =>
        Boolean(it.turnId && runningTurnIds.has(it.turnId)) &&
        ((it.kind === 'approval' && it.decision === null && !it.cancelled) ||
          (it.kind === 'action' && it.state === 'awaitingApproval')),
    );
  }, [runningTurnIds, snapshot]);

  const isStreaming = React.useMemo(() => {
    if (!snapshot) return false;
    return (
      snapshot.turns.some((t) => t.status === 'running') ||
      snapshot.items.some((it) => it.kind === 'assistantMessage' && it.streaming)
    );
  }, [snapshot]);

  const activeProvider = React.useMemo(
    () => providers.find((p) => p.id === snapshot?.activeProviderId) ?? providers[0] ?? null,
    [providers, snapshot?.activeProviderId],
  );

  const currentModelDisplay = React.useMemo(() => {
    if (!activeProvider) return '选择模型';
    const modelId = snapshot?.activeModelId ?? activeProvider.defaultModel;
    const found = activeProvider.models.find((m) => m.id === modelId);
    const label = found ? found.label : modelId;
    if (presentation === 'sidebar') {
      return label.length > 16 ? `${label.slice(0, 15)}…` : label;
    }
    return `${activeProvider.name} · ${label}`;
  }, [activeProvider, presentation, snapshot?.activeModelId]);

  const handleNewThread = React.useCallback(async () => {
    try {
      const created = await client.createThread({
        scopeLabel: defaultScopeLabel || null,
        providerId: snapshot?.activeProviderId ?? null,
        modelId: snapshot?.activeModelId ?? null,
        reasoningEffort,
        approvalMode,
      });
      activeThreadIdRef.current = created.id;
      latestSeqRef.current = Math.max(latestSeqRef.current, created.latestSeq);
      setSnapshot(created);
      setPendingConsent(null);
      setStatusBanner(null);
      setUserPausedFollow(false);
      userPausedRef.current = false;
      setView('chat');
      onActiveThreadChange?.(created.id);
      onThreadsChanged?.();
    } catch (err) {
      setStatusBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [
    approvalMode,
    client,
    defaultScopeLabel,
    onActiveThreadChange,
    onThreadsChanged,
    reasoningEffort,
    snapshot?.activeModelId,
    snapshot?.activeProviderId,
  ]);

  const submitPrompt = React.useCallback(
    async (
      textToSend: string,
      existingCommandId?: string,
      options?: {
        clearDraft?: boolean;
        contextLabelOverride?: string | null;
      },
    ) => {
      const trimmed = textToSend.trim();
      if (!trimmed || !snapshot) return;
      const targetThreadId = snapshot.id;
      setStatusBanner(null);

      const commandId =
        existingCommandId ??
        `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const contextLabel =
        options && 'contextLabelOverride' in options
          ? (options.contextLabelOverride ?? null)
          : contextChipActive && defaultScopeLabel
            ? defaultScopeLabel
            : null;
      const shouldClearDraft = options?.clearDraft ?? true;

      try {
        const outcome = await client.startTurn({
          threadId: targetThreadId,
          clientCommandId: commandId,
          text: trimmed,
          contextLabel,
          reasoningEffort,
          approvalMode,
        });

        onThreadsChangedRef.current?.();
        if (activeThreadIdRef.current !== targetThreadId) {
          return;
        }

        if (outcome.status === 'destinationConsentRequired') {
          setPendingConsent({
            providerId: outcome.providerId,
            providerName: outcome.providerName,
            endpoint: outcome.endpoint,
            queuedText: trimmed,
            queuedCommandId: commandId,
            queuedContext: contextLabel,
          });
          return;
        }

        setPendingConsent(null);
        if (shouldClearDraft) {
          setDraft('');
        }
        setUserPausedFollow(false);
        userPausedRef.current = false;
        latestSeqRef.current = Math.max(latestSeqRef.current, outcome.snapshot.latestSeq);
        setSnapshot(outcome.snapshot);
        requestAnimationFrame(() => {
          if (activeThreadIdRef.current === targetThreadId) {
            scrollToBottomImmediate();
          }
        });
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [
      approvalMode,
      client,
      contextChipActive,
      defaultScopeLabel,
      reasoningEffort,
      scrollToBottomImmediate,
      snapshot,
    ],
  );

  const handleConfirmExternalConsent = React.useCallback(async () => {
    if (!pendingConsent) return;
    try {
      const updatedProvider = await client.grantExternalDestination(
        pendingConsent.providerId,
      );
      setProviders((prev) =>
        prev.map((p) => (p.id === updatedProvider.id ? updatedProvider : p)),
      );
      const queued = pendingConsent;
      setPendingConsent(null);
      await submitPrompt(queued.queuedText, queued.queuedCommandId, {
        clearDraft: true,
        contextLabelOverride: queued.queuedContext,
      });
    } catch (err) {
      setStatusBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [client, pendingConsent, submitPrompt]);

  const handleInterrupt = React.useCallback(async () => {
    if (!snapshot) return;
    const targetThreadId = snapshot.id;
    try {
      const next = await client.interruptTurn(targetThreadId);
      if (activeThreadIdRef.current !== targetThreadId) {
        return;
      }
      latestSeqRef.current = Math.max(latestSeqRef.current, next.latestSeq);
      setSnapshot(next);
    } catch (err) {
      if (activeThreadIdRef.current === targetThreadId) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }, [client, snapshot]);

  const handleRespondApproval = React.useCallback(
    async (approvalId: string, decision: ApprovalChoice, planDigest: string) => {
      if (!snapshot || approvingLockRef.current !== null) return;
      approvingLockRef.current = approvalId;
      const targetThreadId = snapshot.id;
      setApprovingId(approvalId);
      setStatusBanner(null);
      try {
        if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        const next = await client.respondApproval({
          threadId: targetThreadId,
          approvalId,
          decision,
          expectedPlanDigest: planDigest,
        });
        if (activeThreadIdRef.current === targetThreadId) {
          latestSeqRef.current = Math.max(latestSeqRef.current, next.latestSeq);
          setSnapshot(next);
        }
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        approvingLockRef.current = null;
        setApprovingId((cur) => (cur === approvalId ? null : cur));
      }
    },
    [client, snapshot],
  );

  const handleSelectModel = React.useCallback(
    async (providerId: string, modelId: string) => {
      if (!snapshot) return;
      const targetThreadId = snapshot.id;
      try {
        const res = await client.selectModel({
          threadId: targetThreadId,
          providerId,
          modelId,
        });
        onThreadsChangedRef.current?.();
        if (activeThreadIdRef.current !== targetThreadId) {
          return;
        }
        latestSeqRef.current = Math.max(latestSeqRef.current, res.snapshot.latestSeq);
        setSnapshot(res.snapshot);
        setPendingConsent(null);
        toast(res.note, { tone: res.appliedImmediately ? 'positive' : 'neutral' });
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [client, snapshot, toast],
  );

  const isOpenAiResponses = activeProvider?.protocol === 'openAiResponses';

  const handleSelectReasoningEffort = React.useCallback(
    async (nextEffort: ReasoningEffort) => {
      const prevEffort = reasoningEffort;
      setReasoningEffort(nextEffort);
      if (snapshot && client.updateThreadSettings) {
        try {
          const updated = await client.updateThreadSettings({
            threadId: snapshot.id,
            reasoningEffort: nextEffort,
          });
          if (activeThreadIdRef.current === snapshot.id) {
            latestSeqRef.current = Math.max(latestSeqRef.current, updated.latestSeq);
            setSnapshot(updated);
          }
        } catch (err) {
          setReasoningEffort(prevEffort);
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
          return;
        }
      }
      const label =
        REASONING_EFFORT_OPTIONS.find((o) => o.value === nextEffort)?.label ?? nextEffort;
      const protoNote =
        !isOpenAiResponses && nextEffort !== 'auto'
          ? '（思考强度在 OpenAI Responses 协议生效）'
          : '';
      toast(`思考强度已设为「${label}」${protoNote}`, { tone: 'neutral' });
    },
    [client, isOpenAiResponses, reasoningEffort, snapshot, toast],
  );

  const handleSelectApprovalMode = React.useCallback(
    async (nextMode: ApprovalMode) => {
      const prevMode = approvalMode;
      setApprovalMode(nextMode);
      if (snapshot && client.updateThreadSettings) {
        try {
          const updated = await client.updateThreadSettings({
            threadId: snapshot.id,
            approvalMode: nextMode,
          });
          if (activeThreadIdRef.current === snapshot.id) {
            latestSeqRef.current = Math.max(latestSeqRef.current, updated.latestSeq);
            setSnapshot(updated);
          }
        } catch (err) {
          setApprovalMode(prevMode);
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
          return;
        }
      }
      const label =
        APPROVAL_MODE_OPTIONS.find((o) => o.value === nextMode)?.label ?? nextMode;
      toast(`审批策略已切换为「${label}」`, { tone: 'neutral' });
    },
    [approvalMode, client, snapshot, toast],
  );

  const reasoningMenuItems = React.useMemo<DropdownMenuItem[]>(() => {
    const items: DropdownMenuItem[] = REASONING_EFFORT_OPTIONS.map((opt) => ({
      id: `effort:${opt.value}`,
      label: `思考强度：${opt.label}`,
      icon: reasoningEffort === opt.value ? 'check' : undefined,
      onSelect: () => {
        void handleSelectReasoningEffort(opt.value);
      },
    }));
    if (!isOpenAiResponses) {
      items.push(
        { id: 'effort-proto-sep', type: 'separator' },
        {
          id: 'effort-proto-hint',
          label: '注：思考强度在 OpenAI Responses 协议生效',
          disabled: true,
          onSelect: () => {},
        },
      );
    }
    return items;
  }, [handleSelectReasoningEffort, isOpenAiResponses, reasoningEffort]);

  const approvalModeMenuItems = React.useMemo<DropdownMenuItem[]>(
    () =>
      APPROVAL_MODE_OPTIONS.map((opt) => ({
        id: `approval-mode:${opt.value}`,
        label: opt.label,
        icon: approvalMode === opt.value ? 'check' : undefined,
        onSelect: () => {
          void handleSelectApprovalMode(opt.value);
        },
      })),
    [approvalMode, handleSelectApprovalMode],
  );

  const supportsApprovalModeToggle =
    allowApprovalModeToggle ?? presentation === 'workspace';

  const reasoningButtonLabel = React.useMemo(() => {
    const found = REASONING_EFFORT_OPTIONS.find((o) => o.value === reasoningEffort);
    if (!found) return '思考 · 自动';
    return presentation === 'sidebar'
      ? `推理:${found.shortLabel}`
      : `思考 · ${found.label}`;
  }, [presentation, reasoningEffort]);

  const approvalButtonLabel = React.useMemo(() => {
    const found = APPROVAL_MODE_OPTIONS.find((o) => o.value === approvalMode);
    if (!found) return '写操作确认';
    return presentation === 'sidebar' ? found.shortLabel : found.buttonLabel;
  }, [approvalMode, presentation]);

  const failedTurnIds = React.useMemo(() => {
    const set = new Set<string>();
    if (!snapshot) return set;
    for (const turn of snapshot.turns) {
      if (turn.status === 'failed') {
        set.add(turn.id);
      }
    }
    return set;
  }, [snapshot]);

  const failedTurnRetryMap = React.useMemo(() => {
    const map = new Map<
      string,
      {
        promptText: string;
        contextLabel: string | null;
        providerId: string;
        canShowRetry: boolean;
      }
    >();
    if (!snapshot) return map;
    for (let idx = 0; idx < snapshot.turns.length; idx += 1) {
      const turn = snapshot.turns[idx]!;
      if (turn.status !== 'failed') continue;
      const hasNewerNonFailedTurn = snapshot.turns
        .slice(idx + 1)
        .some((later) => later.status !== 'failed');
      let lastPrompt: string | null = null;
      let lastContextLabel: string | null = null;
      for (const it of snapshot.items) {
        if (it.kind === 'userMessage' && it.turnId === turn.id && it.text.trim()) {
          lastPrompt = it.text;
          lastContextLabel = it.contextLabel ?? null;
        }
      }
      if (lastPrompt) {
        map.set(turn.id, {
          promptText: lastPrompt,
          contextLabel: lastContextLabel,
          providerId: turn.providerId,
          canShowRetry: !hasNewerNonFailedTurn,
        });
      }
    }
    return map;
  }, [snapshot]);

  const handleOpenSettingsForProvider = React.useCallback(
    async (providerId?: string | null) => {
      const fresh = (await refreshProvidersFromHost()) ?? providers;
      const target =
        (providerId ? fresh.find((p) => p.id === providerId) : null) ??
        fresh.find((p) => p.id === snapshot?.activeProviderId) ??
        fresh[0] ??
        null;
      if (target) {
        syncSettingsDraftFromProvider(target);
      }
      setView('settings');
    },
    [providers, refreshProvidersFromHost, snapshot?.activeProviderId, syncSettingsDraftFromProvider],
  );

  const handleRetryFailedTurn = React.useCallback(
    async (promptText: string, contextLabel: string | null) => {
      if (isStreaming || isAwaitingApproval) return;
      await submitPrompt(promptText, undefined, {
        clearDraft: false,
        contextLabelOverride: contextLabel,
      });
    },
    [isAwaitingApproval, isStreaming, submitPrompt],
  );

  const modelMenuItems = React.useMemo<DropdownMenuItem[]>(() => {
    const items: DropdownMenuItem[] = [];
    for (const p of providers) {
      for (const m of p.models) {
        const isCurrent =
          snapshot?.activeProviderId === p.id && snapshot?.activeModelId === m.id;
        items.push({
          id: `model:${p.id}:${m.id}`,
          label: `${p.name} · ${m.label}`,
          icon: isCurrent ? 'check' : undefined,
          onSelect: () => {
            void handleSelectModel(p.id, m.id);
          },
        });
      }
    }
    if (items.length > 0) {
      items.push({ id: 'sep-settings', type: 'separator' });
    }
    items.push({
      id: 'open-settings',
      label: 'API 与模型设置…',
      icon: 'settings',
      onSelect: () => {
        void handleOpenSettingsForProvider(activeProvider?.id);
      },
    });
    return items;
  }, [
    activeProvider?.id,
    handleOpenSettingsForProvider,
    handleSelectModel,
    providers,
    snapshot?.activeModelId,
    snapshot?.activeProviderId,
  ]);

  const handleTranscriptScroll = React.useCallback(() => {
    if (programmaticScrollRef.current) return;
    const el = transcriptRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > 40) {
      if (!userPausedRef.current) {
        userPausedRef.current = true;
        setUserPausedFollow(true);
      }
    } else if (distanceFromBottom <= 8 && userPausedRef.current) {
      userPausedRef.current = false;
      setUserPausedFollow(false);
    }
  }, []);

  const handleResumeFollow = React.useCallback(() => {
    userPausedRef.current = false;
    setUserPausedFollow(false);
    scrollToBottomImmediate();
  }, [scrollToBottomImmediate]);

  const handleComposerKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const legacyKeyCode = (e.nativeEvent as KeyboardEvent & { keyCode?: number }).keyCode;
      if (
        shouldSubmitComposerKey({
          key: e.key,
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          isComposing: e.nativeEvent.isComposing,
          keyCode: legacyKeyCode,
          composingTracked: composingRef.current,
        })
      ) {
        e.preventDefault();
        if (!isStreaming && !isAwaitingApproval && draft.trim()) {
          void submitPrompt(draft);
        }
      }
    },
    [draft, isAwaitingApproval, isStreaming, submitPrompt],
  );

  const handleHistorySearchKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      const legacyKeyCode = (e.nativeEvent as KeyboardEvent & { keyCode?: number }).keyCode;
      if (
        isImeComposing({
          isComposing: e.nativeEvent.isComposing,
          keyCode: legacyKeyCode,
          composingTracked: historyComposingRef.current,
        })
      ) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (historyQuery.length > 0) {
          setHistoryQuery('');
        } else {
          setView('chat');
        }
      }
    },
    [historyQuery],
  );

  const handleOpenHistoryHit = React.useCallback(
    async (threadId: string, itemId: string | null) => {
      try {
        const opened = await client.openThread(threadId);
        activeThreadIdRef.current = opened.id;
        latestSeqRef.current = Math.max(latestSeqRef.current, opened.latestSeq);
        setSnapshot(opened);
        setHighlightedItemId(itemId);
        setUserPausedFollow(Boolean(itemId));
        userPausedRef.current = Boolean(itemId);
        setView('chat');
        onActiveThreadChange?.(opened.id);
      } catch (err) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [client, onActiveThreadChange],
  );

  const handleDeleteHistoryThread = React.useCallback(
    async (threadId: string) => {
      try {
        await client.deleteThread(threadId);
        onThreadsChanged?.();
        const ov = await client.historyOverview();
        setHistoryOverview(ov);
        if (historyQuery.trim()) {
          const sr = await client.searchHistory(historyQuery.trim());
          setSearchResult(sr);
        }
        if (activeThreadIdRef.current === threadId) {
          const remaining = await client.listThreads();
          if (remaining.length > 0) {
            const next = await client.openThread(remaining[0].id);
            activeThreadIdRef.current = next.id;
            latestSeqRef.current = Math.max(latestSeqRef.current, next.latestSeq);
            setSnapshot(next);
            onActiveThreadChange?.(next.id);
          } else {
            const created = await client.createThread({
              scopeLabel: defaultScopeLabel || null,
            });
            activeThreadIdRef.current = created.id;
            latestSeqRef.current = Math.max(latestSeqRef.current, created.latestSeq);
            setSnapshot(created);
            onActiveThreadChange?.(created.id);
          }
        }
      } catch (err) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [
      client,
      defaultScopeLabel,
      historyQuery,
      onActiveThreadChange,
      onThreadsChanged,
      snapshot?.id,
    ],
  );

  const handleCopyCode = React.useCallback(
    (code: string) => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(code);
      }
      toast('代码已复制到剪贴板', { tone: 'positive' });
    },
    [toast],
  );

  // Settings view handlers
  const selectedSavedProvider = React.useMemo(
    () =>
      isCreatingProvider
        ? null
        : providers.find((p) => p.id === selectedSettingsId) ?? null,
    [isCreatingProvider, providers, selectedSettingsId],
  );

  const handleStartCreateProvider = React.useCallback(
    (preset?: ProviderPreset) => {
      const chosen = preset ?? PROVIDER_PRESETS[0];
      setIsCreatingProvider(true);
      setFormName(chosen.name);
      setFormProtocol(chosen.protocol);
      setFormEndpoint(chosen.endpoint);
      setFormApiKey('');
      setFormClearKey(false);
      setFormModels(chosen.models.map((m) => ({ ...m })));
      setFormDefaultModel(chosen.defaultModel);
      setNewModelId('');
      setNewModelLabel('');
      setFetchedModels(null);
      setFetchedModelsUrl(null);
      setFetchedModelsFilter('');
      setSettingsFeedback(null);
    },
    [],
  );

  const endpointPreview = React.useMemo(
    () => resolveEndpointPreview(formEndpoint, formProtocol),
    [formEndpoint, formProtocol],
  );

  const filteredFetchedModels = React.useMemo(() => {
    if (!fetchedModels) return [];
    const needle = fetchedModelsFilter.trim().toLowerCase();
    if (!needle) return fetchedModels;
    return fetchedModels.filter(
      (m) =>
        m.id.toLowerCase().includes(needle) ||
        m.label.toLowerCase().includes(needle),
    );
  }, [fetchedModels, fetchedModelsFilter]);

  const handleToggleFetchedModel = React.useCallback(
    (model: ModelOption, checked: boolean) => {
      if (checked) {
        if (formModels.some((m) => m.id === model.id)) return;
        const next = [...formModels, { id: model.id, label: model.label }];
        setFormModels(next);
        if (!formDefaultModel) {
          setFormDefaultModel(model.id);
        }
      } else {
        if (formModels.length <= 1) {
          setSettingsFeedback({ tone: 'warning', text: '至少保留一个模型条目' });
          return;
        }
        const next = formModels.filter((m) => m.id !== model.id);
        setFormModels(next);
        if (formDefaultModel === model.id) {
          setFormDefaultModel(next[0]?.id ?? '');
        }
      }
    },
    [formDefaultModel, formModels],
  );

  const handleFetchProviderModels = React.useCallback(async () => {
    if (!client.fetchProviderModels) return;
    setFetchingModels(true);
    setSettingsFeedback(null);
    try {
      const res = await client.fetchProviderModels({
        providerId: isCreatingProvider ? null : selectedSettingsId,
        protocol: formProtocol,
        endpoint: formEndpoint,
        apiKey: formApiKey.trim() ? formApiKey.trim() : null,
        clearApiKey: formClearKey,
      });
      setFetchedModels(res.models);
      setFetchedModelsUrl(res.resolvedUrl);
      setFetchedModelsFilter('');
      setSettingsFeedback({
        tone: 'positive',
        text: res.message ?? `已拉取 ${res.models.length} 个模型`,
      });
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFetchingModels(false);
    }
  }, [
    client,
    formApiKey,
    formClearKey,
    formEndpoint,
    formProtocol,
    isCreatingProvider,
    selectedSettingsId,
  ]);

  const handleImportCodexConfig = React.useCallback(async () => {
    if (!client.importCodexConfig) return;
    setImportingCodex(true);
    setSettingsFeedback(null);
    try {
      const res = await client.importCodexConfig();
      const nextList = await client.listProviders();
      setProviders(nextList);
      const preferred =
        (res.activeProviderId
          ? nextList.find((p) => p.id === res.activeProviderId)
          : null) ??
        (res.importedProviderIds[0]
          ? nextList.find((p) => p.id === res.importedProviderIds[0])
          : null);
      if (preferred) {
        syncSettingsDraftFromProvider(preferred);
      }
      if (res.reasoningEffort && snapshot && client.updateThreadSettings) {
        setReasoningEffort(res.reasoningEffort);
        void client.updateThreadSettings({
          threadId: snapshot.id,
          reasoningEffort: res.reasoningEffort,
        });
      }
      setSettingsFeedback({
        tone: 'positive',
        text: res.message,
      });
      toast(`已导入 ${res.importedCount} 个 Codex 服务商配置`, { tone: 'positive' });
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImportingCodex(false);
    }
  }, [client, snapshot, syncSettingsDraftFromProvider, toast]);

  const handleAddModelOption = React.useCallback(() => {
    const id = newModelId.trim();
    if (!id) return;
    const label = newModelLabel.trim() || id;
    if (formModels.some((m) => m.id === id)) {
      setSettingsFeedback({ tone: 'warning', text: `模型 ${id} 已存在` });
      return;
    }
    const next = [...formModels, { id, label }];
    setFormModels(next);
    if (!formDefaultModel) {
      setFormDefaultModel(id);
    }
    setNewModelId('');
    setNewModelLabel('');
  }, [formDefaultModel, formModels, newModelId, newModelLabel]);

  const handleRemoveModelOption = React.useCallback(
    (id: string) => {
      if (formModels.length <= 1) {
        setSettingsFeedback({ tone: 'warning', text: '至少保留一个模型条目' });
        return;
      }
      const next = formModels.filter((m) => m.id !== id);
      setFormModels(next);
      if (formDefaultModel === id) {
        setFormDefaultModel(next[0]?.id ?? '');
      }
    },
    [formDefaultModel, formModels],
  );

  const handleSaveProvider = React.useCallback(async () => {
    setSavingProvider(true);
    setSettingsFeedback(null);
    try {
      const saved = await client.saveProvider({
        id: isCreatingProvider ? null : selectedSettingsId,
        name: formName,
        protocol: formProtocol,
        endpoint: formEndpoint,
        apiKey: formApiKey.trim() ? formApiKey.trim() : null,
        clearApiKey: formClearKey,
        models: formModels,
        defaultModel: formDefaultModel,
      });
      const nextList = await client.listProviders();
      setProviders(nextList);
      syncSettingsDraftFromProvider(saved);
      setSettingsFeedback({
        tone: 'positive',
        text: `已保存服务商「${saved.name}」配置`,
      });
      toast(`已保存 ${saved.name}`, { tone: 'positive' });
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingProvider(false);
    }
  }, [
    client,
    formApiKey,
    formClearKey,
    formDefaultModel,
    formEndpoint,
    formModels,
    formName,
    formProtocol,
    isCreatingProvider,
    selectedSettingsId,
    syncSettingsDraftFromProvider,
    toast,
  ]);

  const handleTestProvider = React.useCallback(async () => {
    setTestingProvider(true);
    setSettingsFeedback(null);
    try {
      let res;
      if (client.testProviderDraft) {
        res = await client.testProviderDraft({
          providerId: isCreatingProvider ? null : selectedSettingsId,
          protocol: formProtocol,
          endpoint: formEndpoint,
          apiKey: formApiKey.trim() ? formApiKey.trim() : null,
          clearApiKey: formClearKey,
          modelId: formDefaultModel || formModels[0]?.id || null,
        });
      } else {
        if (isCreatingProvider) {
          setSettingsFeedback({
            tone: 'info',
            text: '当前宿主未启用草稿直测，请先保存新增服务商后再执行连接测试',
          });
          return;
        }
        res = await client.testProvider(selectedSettingsId);
      }
      const nextList = await client.listProviders();
      setProviders(nextList);
      setSettingsFeedback({
        tone: res.ok ? 'positive' : 'danger',
        text: res.message,
      });
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingProvider(false);
    }
  }, [
    client,
    formApiKey,
    formClearKey,
    formDefaultModel,
    formEndpoint,
    formModels,
    formProtocol,
    isCreatingProvider,
    selectedSettingsId,
  ]);

  const handleDeleteCurrentProvider = React.useCallback(async () => {
    if (isCreatingProvider || providers.length <= 1) return;
    const removedId = selectedSettingsId;
    try {
      await client.deleteProvider(removedId);
      const nextList = await client.listProviders();
      setProviders(nextList);
      if (nextList.length > 0) {
        syncSettingsDraftFromProvider(nextList[0]);
      }
      if (
        snapshot &&
        (snapshot.activeProviderId === removedId ||
          snapshot.pendingModelSwitch?.providerId === removedId)
      ) {
        const refreshedSnap = await client.openThread(snapshot.id);
        if (activeThreadIdRef.current === snapshot.id) {
          latestSeqRef.current = Math.max(latestSeqRef.current, refreshedSnap.latestSeq);
          setSnapshot(refreshedSnap);
        }
      }
      onThreadsChangedRef.current?.();
      toast('已移除服务商配置', { tone: 'neutral' });
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [
    client,
    isCreatingProvider,
    providers.length,
    selectedSettingsId,
    snapshot,
    syncSettingsDraftFromProvider,
    toast,
  ]);

  const needsApiKeySetup = Boolean(
    activeProvider && !activeProvider.isLocalLoopback && !activeProvider.hasApiKey,
  );

  const headerTitle =
    view === 'history'
      ? '历史对话与搜索'
      : view === 'settings'
        ? '模型与 API 设置'
        : snapshot?.title || '新对话';

  return (
    <section
      className="sudex-panel"
      data-presentation={presentation}
      aria-label="SuDex 智能助手面板"
      onKeyDown={handlePanelKeyDown}
    >
      <header className="sudex-panel-header">
        <div className="sudex-panel-header-main">
          {view !== 'chat' ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setView('chat')}
              data-testid="sudex-back-to-chat"
            >
              返回对话
            </Button>
          ) : null}
          <div className="sudex-header-title" title={headerTitle}>
            {headerTitle}
          </div>
          {view === 'chat' && isAwaitingApproval ? (
            <Badge tone="accent">等待审批确认</Badge>
          ) : view === 'chat' && isStreaming ? (
            <Spinner size="sm" decorative />
          ) : null}
        </div>
        <div className="sudex-panel-header-actions">
          <Tooltip content="新建对话">
            <IconButton
              icon="plus"
              label="新建对话"
              variant="ghost"
              size="sm"
              onClick={() => void handleNewThread()}
              data-testid="sudex-new-thread-btn"
            />
          </Tooltip>
          <Tooltip content="历史对话与搜索 (Ctrl+H)">
            <IconButton
              icon="clock"
              label="历史对话与搜索"
              variant={view === 'history' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={openHistoryView}
              data-testid="sudex-history-btn"
            />
          </Tooltip>
          <Tooltip content="模型与 API 设置">
            <IconButton
              icon="settings"
              label="模型与 API 设置"
              variant={view === 'settings' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => {
                if (view === 'settings') {
                  setView('chat');
                } else {
                  void handleOpenSettingsForProvider(activeProvider?.id);
                }
              }}
              data-testid="sudex-settings-btn"
            />
          </Tooltip>
          {onClose ? (
            <Tooltip content="收起 SuDex 助手 (Ctrl+Shift+I)">
              <IconButton
                icon="close"
                label="收起 SuDex 助手"
                variant="ghost"
                size="sm"
                onClick={onClose}
                data-testid="sudex-close-btn"
              />
            </Tooltip>
          ) : null}
        </div>
      </header>

      {view === 'chat' ? (
        <div className="sudex-chat-stage">
          <div
            ref={transcriptRef}
            className="sudex-transcript ui-scroll-area"
            onScroll={handleTranscriptScroll}
            data-testid="sudex-transcript"
          >
            <div className="sudex-transcript-inner">
              {statusBanner ? (
                <Notice
                  tone={statusBanner.tone}
                  onDismiss={() => setStatusBanner(null)}
                >
                  {statusBanner.text}
                </Notice>
              ) : null}

              {!snapshot || snapshot.items.length === 0 ? (
                <div className="sudex-empty-welcome">
                  <Stack gap={4}>
                    <Stack gap={2}>
                      <Inline gap={2} wrap>
                        <Text size="label">SuDex</Text>
                        <Badge tone="neutral">{currentModelDisplay}</Badge>
                      </Inline>
                      <Text tone="secondary">
                        安静、克制的双协议原生工作台助手。支持同会话无缝切换 Claude、OpenAI 与本地模型，历史对话毫秒级中文检索。
                      </Text>
                    </Stack>

                    {needsApiKeySetup ? (
                      <Notice tone="info" title="当前服务商尚未填写 API 密钥">
                        <Stack gap={2}>
                          <Text size="small" tone="secondary">
                            可前往设置将密钥安全存入系统凭据箱，或直接切换至本地免密钥 Ollama 模型。
                          </Text>
                          <Inline gap={2} wrap>
                            <Button
                              variant="secondary"
                              size="sm"
                              icon="settings"
                              onClick={() => void handleOpenSettingsForProvider(activeProvider?.id)}
                            >
                              配置 API 密钥
                            </Button>
                          </Inline>
                        </Stack>
                      </Notice>
                    ) : null}

                    <div className="sudex-starter-grid">
                      {STARTER_PROMPTS.map((prompt) => (
                        <Button
                          key={prompt}
                          variant="secondary"
                          size="sm"
                          onClick={() => setDraft(prompt)}
                        >
                          {prompt}
                        </Button>
                      ))}
                    </div>
                  </Stack>
                </div>
              ) : (
                <div className="sudex-message-list">
                  {snapshot.items.map((item) => {
                    const failedRetryInfo =
                      item.kind === 'systemNotice' &&
                      item.tone === 'danger' &&
                      item.turnId
                        ? failedTurnRetryMap.get(item.turnId) ?? null
                        : null;
                    return (
                      <ConversationItemRow
                        key={item.id}
                        item={item}
                        highlighted={highlightedItemId === item.id}
                        isTurnRunning={Boolean(item.turnId && runningTurnIds.has(item.turnId))}
                        isFailedTurn={Boolean(item.turnId && failedTurnIds.has(item.turnId))}
                        approvingId={approvingId}
                        canRetry={!isStreaming && !isAwaitingApproval}
                        failedRetryInfo={failedRetryInfo}
                        onCopyCode={handleCopyCode}
                        onRespondApproval={handleRespondApproval}
                        onRetryTurn={handleRetryFailedTurn}
                        onOpenProviderSettings={(pid) => void handleOpenSettingsForProvider(pid)}
                      />
                    );
                  })}
                </div>
              )}

              {pendingConsent ? (
                <div
                  className="sudex-consent-box"
                  data-testid="sudex-destination-consent"
                >
                  <Notice
                    tone="warning"
                    title={`确认向公网服务商「${pendingConsent.providerName}」发送本地历史上下文？`}
                  >
                    <Stack gap={3}>
                      <Text size="small" tone="secondary">
                        当前会话包含本地回环模型对话记录。确认后将向目标接口{' '}
                        {sanitizeUrlForDisplay(pendingConsent.endpoint)} 发送可移植上下文，并记住该服务商授权。
                      </Text>
                      <Inline gap={2} wrap>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => void handleConfirmExternalConsent()}
                          data-testid="sudex-consent-confirm"
                        >
                          确认并继续发送
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setPendingConsent(null)}
                        >
                          取消
                        </Button>
                      </Inline>
                    </Stack>
                  </Notice>
                </div>
              ) : null}
            </div>
          </div>

          {userPausedFollow ? (
            <div className="sudex-follow-pill" data-testid="sudex-JumpToLatest">
              <Button
                variant="secondary"
                size="sm"
                icon="arrow-down"
                onClick={handleResumeFollow}
              >
                回到最新
              </Button>
            </div>
          ) : null}

          <footer className="sudex-composer">
            {defaultScopeLabel ? (
              <div className="sudex-composer-context">
                {contextChipActive ? (
                  <Inline gap={1} wrap>
                    <Badge tone="neutral">{defaultScopeLabel}</Badge>
                    <Tooltip content="移除本轮上下文标签">
                      <IconButton
                        icon="close"
                        label="移除上下文标签"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          userDismissedContextRef.current = true;
                          setContextChipActive(false);
                        }}
                      />
                    </Tooltip>
                  </Inline>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="plus"
                    onClick={() => {
                      userDismissedContextRef.current = false;
                      setContextChipActive(true);
                    }}
                  >
                    附加上下文 {defaultScopeLabel}
                  </Button>
                )}
              </div>
            ) : null}

            <TextArea
              hideLabel
              label="输入对话消息"
              placeholder="输入问题，Enter 发送，Shift+Enter 换行…"
              rows={presentation === 'sidebar' ? 2 : 3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              onKeyDown={handleComposerKeyDown}
              data-testid="sudex-composer-input"
            />

            <div className="sudex-composer-bar">
              <div className="sudex-composer-bar-left">
                <div className="sudex-model-selector-wrap">
                  <DropdownMenu
                    side="top"
                    align="start"
                    tooltip="切换模型或配置 API"
                    onOpenChange={(open) => {
                      if (open) {
                        void refreshProvidersFromHost();
                      }
                    }}
                    trigger={
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="layers"
                        data-testid="sudex-model-selector"
                      >
                        {currentModelDisplay}
                      </Button>
                    }
                    items={modelMenuItems}
                  />
                </div>
                <DropdownMenu
                  side="top"
                  align="start"
                  tooltip={
                    isOpenAiResponses
                      ? '调整模型思考强度'
                      : '思考强度在 OpenAI Responses 协议生效（当前协议将保持默认）'
                  }
                  trigger={
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="sliders"
                      data-testid="sudex-reasoning-selector"
                    >
                      {reasoningButtonLabel}
                    </Button>
                  }
                  items={reasoningMenuItems}
                />
                {supportsApprovalModeToggle ? (
                  <DropdownMenu
                    side="top"
                    align="start"
                    tooltip="写操作确认 / 工作区改文件自动批准（受保护路径与运行命令始终需确认）"
                    trigger={
                      <Button
                        variant={approvalMode === 'workspaceAuto' ? 'secondary' : 'ghost'}
                        size="sm"
                        icon="check"
                        data-testid="sudex-approval-mode-selector"
                      >
                        {approvalButtonLabel}
                      </Button>
                    }
                    items={approvalModeMenuItems}
                  />
                ) : null}
                {isAwaitingApproval ? (
                  <Badge tone="accent">等待审批确认</Badge>
                ) : snapshot?.pendingModelSwitch ? (
                  <Badge tone="accent">下轮生效</Badge>
                ) : null}
              </div>

              <div className="sudex-composer-bar-right">
                {isStreaming || isAwaitingApproval ? (
                  <Tooltip content="停止生成">
                    <IconButton
                      icon="pause"
                      label="停止生成"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleInterrupt()}
                      data-testid="sudex-stop-btn"
                    />
                  </Tooltip>
                ) : (
                  <Tooltip content="发送消息 (Enter)">
                    <IconButton
                      icon="arrow"
                      label="发送消息"
                      variant="primary"
                      size="sm"
                      disabled={!draft.trim() || isAwaitingApproval}
                      onClick={() => void submitPrompt(draft)}
                      data-testid="sudex-send-btn"
                    />
                  </Tooltip>
                )}
              </div>
            </div>
          </footer>
        </div>
      ) : null}

      {view === 'history' ? (
        <div className="sudex-subview" data-testid="sudex-history-view">
          <div className="sudex-history-searchbar">
            <TextField
              hideLabel
              label="搜索历史对话"
              icon="search"
              type="search"
              autoFocus
              placeholder="输入中文短词（如 证书、端口）或片段秒搜…"
              value={historyQuery}
              onChange={(e) => setHistoryQuery(e.target.value)}
              onCompositionStart={() => {
                historyComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                historyComposingRef.current = false;
              }}
              onKeyDown={handleHistorySearchKeyDown}
              data-testid="sudex-history-search-input"
              trailing={
                historyQuery ? (
                  <IconButton
                    icon="close"
                    label="清空搜索词"
                    variant="ghost"
                    size="sm"
                    onClick={() => setHistoryQuery('')}
                  />
                ) : undefined
              }
            />
          </div>

          <div className="sudex-history-body ui-scroll-area">
            {historyQuery.trim() ? (
              searchResult && searchResult.hits.length > 0 ? (
                <Stack gap={2}>
                  <Text size="small" tone="muted">
                    找到 {searchResult.hits.length} 条匹配（
                    {searchResult.matchStrategy === 'fts5Trigram'
                      ? 'FTS5 全文索引'
                      : '中文短词精准匹配'}
                    ）
                  </Text>
                  {searchResult.hits.map((hit, idx) => (
                    <div
                      key={`${hit.threadId}-${hit.itemId ?? idx}`}
                      className="sudex-history-card"
                    >
                      <div className="sudex-history-card-top">
                        <Button
                          variant="ghost"
                          treatment="text"
                          onClick={() => void handleOpenHistoryHit(hit.threadId, hit.itemId)}
                          data-testid={`sudex-search-hit-${idx}`}
                        >
                          {hit.threadTitle}
                        </Button>
                        <Text size="small" tone="muted">
                          {formatRelativeTime(hit.updatedAt)}
                        </Text>
                      </div>
                      <Text size="small" tone="secondary">
                        {hit.snippet}
                      </Text>
                    </div>
                  ))}
                </Stack>
              ) : (
                <EmptyState
                  icon="search"
                  title="未找到匹配的历史记录"
                  description="可尝试更短的关键词（支持 1～2 字中文短词检索）或清空搜索词浏览全部会话。"
                />
              )
            ) : historyOverview.groups.length > 0 ? (
              <Stack gap={4}>
                {historyOverview.groups.map((group) => (
                  <div key={group.bucket} className="sudex-history-group">
                    <div className="sudex-history-group-title">
                      <Text size="small" tone="muted">
                        {group.label}
                      </Text>
                    </div>
                    <Stack gap={2}>
                      {group.threads.map((th) => (
                        <div key={th.id} className="sudex-history-row">
                          <div className="sudex-history-row-main">
                            <Button
                              variant="ghost"
                              treatment="text"
                              onClick={() => void handleOpenHistoryHit(th.id, null)}
                            >
                              {th.title}
                            </Button>
                            <Text size="small" tone="muted">
                              {formatRelativeTime(th.updatedAt)}
                            </Text>
                          </div>
                          <Tooltip content="删除此会话">
                            <IconButton
                              icon="trash"
                              label={`删除会话 ${th.title}`}
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleDeleteHistoryThread(th.id)}
                            />
                          </Tooltip>
                        </div>
                      ))}
                    </Stack>
                  </div>
                ))}
              </Stack>
            ) : (
              <EmptyState
                icon="clock"
                title="暂无历史会话"
                description="发起提问后，所有对话会自动保存在本地 SQLite 数据库中。"
              />
            )}
          </div>
        </div>
      ) : null}

      {view === 'settings' ? (
        <div className="sudex-subview" data-testid="sudex-settings-view">
          <div className="sudex-settings-body ui-scroll-area">
            <Stack gap={4}>
              <div className="sudex-settings-provider-bar">
                <TabBar
                  label="选择模型服务商"
                  value={isCreatingProvider ? '__new__' : selectedSettingsId}
                  onValueChange={(val) => {
                    if (val === '__new__') {
                      handleStartCreateProvider();
                      return;
                    }
                    const found = providers.find((p) => p.id === val);
                    if (found) {
                      syncSettingsDraftFromProvider(found);
                    }
                  }}
                  items={[
                    ...providers.map((p) => ({
                      value: p.id,
                      label: p.name,
                    })),
                    ...(isCreatingProvider
                      ? [{ value: '__new__', label: '新增服务商' }]
                      : []),
                  ]}
                />
                <Inline gap={2} wrap>
                  {PROVIDER_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      variant="secondary"
                      size="sm"
                      icon="plus"
                      onClick={() => handleStartCreateProvider(preset)}
                      data-testid={`sudex-preset-${preset.id}`}
                    >
                      {preset.buttonLabel}
                    </Button>
                  ))}
                  {client.importCodexConfig ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="download"
                      loading={importingCodex}
                      onClick={() => void handleImportCodexConfig()}
                      data-testid="sudex-import-codex-btn"
                    >
                      导入本机 Codex 配置
                    </Button>
                  ) : null}
                </Inline>
              </div>

              {settingsFeedback ? (
                <div data-testid="sudex-settings-feedback">
                  <Notice
                    tone={settingsFeedback.tone}
                    onDismiss={() => setSettingsFeedback(null)}
                  >
                    {settingsFeedback.text}
                  </Notice>
                </div>
              ) : null}

              <Panel
                title={isCreatingProvider ? '新增自定义服务商' : `配置 ${formName}`}
                description="支持直接填写 Base URL（如 https://host/v1），API 密钥仅保存在操作系统凭据箱。"
              >
                <Stack gap={4}>
                  <TextField
                    label="服务商名称"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    data-testid="sudex-provider-name-input"
                  />

                  <SelectField
                    label="通信协议"
                    value={formProtocol}
                    onValueChange={(val) => {
                      setFormProtocol(val as WireProtocol);
                      setFetchedModels(null);
                      setFetchedModelsUrl(null);
                      setFetchedModelsFilter('');
                    }}
                    options={PROTOCOL_OPTIONS}
                  />

                  <Stack gap={2}>
                    <TextField
                      label="Base URL / 接口地址"
                      description="可直接填写 Base URL（自动按协议补全路径）；公网强制 https://，http:// 仅允许本地回环"
                      value={formEndpoint}
                      onChange={(e) => {
                        setFormEndpoint(e.target.value);
                        setFetchedModels(null);
                        setFetchedModelsUrl(null);
                        setFetchedModelsFilter('');
                      }}
                      data-testid="sudex-provider-endpoint-input"
                    />
                    <div
                      className="sudex-endpoint-preview"
                      data-testid="sudex-resolved-endpoint-preview"
                      data-valid={endpointPreview.ok ? 'true' : 'false'}
                    >
                      {endpointPreview.ok ? (
                        <Stack gap={2}>
                          <Text size="small" tone="secondary">
                            实际请求地址：{endpointPreview.requestUrl}
                          </Text>
                        </Stack>
                      ) : (
                        <Text size="small" tone="muted">
                          地址校验提示：{endpointPreview.error}
                        </Text>
                      )}
                    </div>
                  </Stack>

                  <Stack gap={2}>
                    <Inline justify="between" wrap>
                      <Text size="small" tone="secondary">
                        密钥保管状态
                      </Text>
                      {selectedSavedProvider?.hasApiKey && !formClearKey ? (
                        <Badge tone="positive">密钥已存入系统凭据箱</Badge>
                      ) : endpointPreview.ok && endpointPreview.isLocalLoopback ? (
                        <Badge tone="neutral">本地回环免密钥</Badge>
                      ) : (
                        <Badge tone="neutral">尚未存入密钥</Badge>
                      )}
                    </Inline>

                    <TextField
                      label="API 密钥"
                      type="password"
                      placeholder={
                        selectedSavedProvider?.hasApiKey && !formClearKey
                          ? '留空保存不覆盖原密钥；输入新密钥将更新'
                          : '输入 API Key（本地回环可留空）'
                      }
                      value={formApiKey}
                      onChange={(e) => {
                        setFormApiKey(e.target.value);
                        if (e.target.value.trim()) {
                          setFormClearKey(false);
                        }
                      }}
                      data-testid="sudex-provider-apikey-input"
                    />

                    {selectedSavedProvider?.hasApiKey && !formClearKey ? (
                      <Inline gap={2}>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => {
                            setFormClearKey(true);
                            setFormApiKey('');
                          }}
                        >
                          清除已存密钥
                        </Button>
                      </Inline>
                    ) : null}
                  </Stack>

                  <Divider />

                  <Stack gap={3}>
                    <Inline justify="between" wrap>
                      <Text size="label">可用模型列表</Text>
                      {client.fetchProviderModels ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon="download"
                          loading={fetchingModels}
                          disabled={!endpointPreview.ok}
                          onClick={() => void handleFetchProviderModels()}
                          data-testid="sudex-fetch-models-btn"
                        >
                          拉取模型
                        </Button>
                      ) : null}
                    </Inline>

                    {fetchedModels ? (
                      <div
                        className="sudex-fetched-models-box"
                        data-testid="sudex-fetched-models-panel"
                      >
                        <Stack gap={2}>
                          <Inline justify="between" wrap>
                            <Text size="small" tone="secondary">
                              远端返回 {fetchedModels.length} 个模型
                              {fetchedModelsUrl ? `（${fetchedModelsUrl}）` : ''}
                            </Text>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setFetchedModels(null)}
                            >
                              收起
                            </Button>
                          </Inline>
                          <TextField
                            hideLabel
                            label="筛选拉取的模型"
                            icon="search"
                            placeholder="输入关键词筛选远端模型…"
                            value={fetchedModelsFilter}
                            onChange={(e) => setFetchedModelsFilter(e.target.value)}
                            data-testid="sudex-fetched-models-filter"
                          />
                          <div className="sudex-fetched-model-list ui-scroll-area">
                            {filteredFetchedModels.length > 0 ? (
                              filteredFetchedModels.map((m) => {
                                const selected = formModels.some((x) => x.id === m.id);
                                return (
                                  <div
                                    key={m.id}
                                    className="sudex-fetched-model-row"
                                    data-testid={`sudex-fetched-model-${m.id}`}
                                  >
                                    <Checkbox
                                      label={
                                        m.label !== m.id ? `${m.label} (${m.id})` : m.id
                                      }
                                      checked={selected}
                                      onCheckedChange={(next) =>
                                        handleToggleFetchedModel(m, next === true)
                                      }
                                    />
                                  </div>
                                );
                              })
                            ) : (
                              <Text size="small" tone="muted">
                                无匹配模型，可清空筛选词或手动添加。
                              </Text>
                            )}
                          </div>
                        </Stack>
                      </div>
                    ) : null}

                    <Stack gap={2}>
                      {formModels.map((m) => (
                        <div key={m.id} className="sudex-model-item-row">
                          <div className="sudex-model-item-meta">
                            <Text size="small">{m.label}</Text>
                            <Text size="mono" tone="muted">
                              {m.id}
                            </Text>
                          </div>
                          <Tooltip content="移除此模型">
                            <IconButton
                              icon="trash"
                              label={`移除模型 ${m.id}`}
                              variant="ghost"
                              size="sm"
                              onClick={() => handleRemoveModelOption(m.id)}
                            />
                          </Tooltip>
                        </div>
                      ))}
                    </Stack>

                    <div className="sudex-add-model-grid">
                      <TextField
                        label="新增模型 ID"
                        placeholder="如 gpt-5.4-mini"
                        value={newModelId}
                        onChange={(e) => setNewModelId(e.target.value)}
                      />
                      <TextField
                        label="显示名称（可选）"
                        placeholder="如 GPT-5.4 Mini"
                        value={newModelLabel}
                        onChange={(e) => setNewModelLabel(e.target.value)}
                      />
                      <div className="sudex-add-model-action">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon="plus"
                          disabled={!newModelId.trim()}
                          onClick={handleAddModelOption}
                        >
                          添加模型
                        </Button>
                      </div>
                    </div>

                    <SelectField
                      label="默认模型"
                      value={formDefaultModel}
                      onValueChange={setFormDefaultModel}
                      options={formModels.map((m) => ({
                        value: m.id,
                        label: `${m.label} (${m.id})`,
                      }))}
                    />
                  </Stack>

                  <Inline justify="between" wrap>
                    <Inline gap={2} wrap>
                      <ActionButton
                        action="save"
                        label="保存配置"
                        loading={savingProvider}
                        onClick={() => void handleSaveProvider()}
                        data-testid="sudex-save-provider-btn"
                      />
                      <Button
                        variant="secondary"
                        icon="refresh"
                        loading={testingProvider}
                        onClick={() => void handleTestProvider()}
                        data-testid="sudex-test-provider-btn"
                      >
                        测试连接
                      </Button>
                    </Inline>
                    {!isCreatingProvider && providers.length > 1 ? (
                      <ActionButton
                        action="delete"
                        label="删除服务商"
                        emphasis="subtle"
                        onClick={() => void handleDeleteCurrentProvider()}
                      />
                    ) : null}
                  </Inline>
                </Stack>
              </Panel>
            </Stack>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function classifyDiffLine(
  line: string,
): 'meta' | 'hunk' | 'add' | 'del' | 'ctx' {
  if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('# ')) {
    return 'meta';
  }
  if (line.startsWith('@@')) {
    return 'hunk';
  }
  if (line.startsWith('+')) {
    return 'add';
  }
  if (line.startsWith('-')) {
    return 'del';
  }
  return 'ctx';
}

function DiffPreviewView({ diff }: { diff: string }) {
  const lines = React.useMemo(() => {
    const split = diff.replace(/\r\n/g, '\n').split('\n');
    if (split.length > 1 && split[split.length - 1] === '') {
      split.pop();
    }
    return split;
  }, [diff]);

  return (
    <div className="sudex-diff-card" data-testid="sudex-diff-preview">
      <div className="sudex-diff-scroll ui-scroll-area">
        <div className="sudex-diff-lines">
          {lines.map((line, idx) => (
            <div
              key={idx}
              className="sudex-diff-line"
              data-diff-kind={classifyDiffLine(line)}
            >
              {line || ' '}
            </div>
          ))}
        </div>
      </div>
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
    case 'reject':
      return { label: '已拒绝', tone: 'neutral' };
  }
}

function ConversationItemRow({
  item,
  highlighted,
  isTurnRunning,
  isFailedTurn,
  approvingId,
  canRetry,
  failedRetryInfo,
  onCopyCode,
  onRespondApproval,
  onRetryTurn,
  onOpenProviderSettings,
}: {
  item: ConversationItem;
  highlighted: boolean;
  isTurnRunning: boolean;
  isFailedTurn: boolean;
  approvingId: string | null;
  canRetry: boolean;
  failedRetryInfo: {
    promptText: string;
    contextLabel: string | null;
    providerId: string;
    canShowRetry: boolean;
  } | null;
  onCopyCode: (code: string) => void;
  onRespondApproval: (
    approvalId: string,
    decision: ApprovalChoice,
    planDigest: string,
  ) => Promise<void>;
  onRetryTurn: (promptText: string, contextLabel: string | null) => Promise<void>;
  onOpenProviderSettings: (providerId?: string | null) => void;
}) {
  if (item.kind === 'userMessage') {
    return (
      <div
        className="sudex-item-wrap sudex-item-user"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
      >
        <div className="sudex-user-bubble">
          {item.contextLabel ? (
            <div className="sudex-user-context">
              <Badge tone="neutral">{item.contextLabel}</Badge>
            </div>
          ) : null}
          <div className="sudex-user-text">{item.text}</div>
        </div>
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
      item.streaming && !item.text.trim() ? '正在思考…' : '思考过程';
    return (
      <div
        className="sudex-item-wrap sudex-item-assistant"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
      >
        {hasReasoning ? (
          <div className="sudex-reasoning-wrap" data-testid="sudex-reasoning-block">
            <Collapsible title={reasoningTitle} defaultOpen={false}>
              <div className="sudex-reasoning-text">{item.reasoningText}</div>
            </Collapsible>
          </div>
        ) : null}
        {item.text ? (
          <MarkdownContent text={item.text} onCopyCode={onCopyCode} />
        ) : item.streaming ? (
          <div className="sudex-thinking-placeholder">
            <Spinner size="sm" label="正在生成回复" />
            <Text size="small" tone="muted">
              {hasReasoning ? '正在整理最终回复…' : '正在生成…'}
            </Text>
          </div>
        ) : null}
        {item.interrupted ? (
          <div className="sudex-assistant-meta">
            <Badge tone="neutral">已中断</Badge>
          </div>
        ) : null}
      </div>
    );
  }

  if (item.kind === 'action') {
    const stateLabel = formatActionStateLabel(item.state);
    const checkSuffix =
      item.toolName === 'sukit_check' &&
      typeof item.exitCode === 'number' &&
      !item.targetLabel.includes('违例')
        ? item.exitCode === 0
          ? ' (0 违例)'
          : ' (检出违例)'
        : '';
    const actionTitle = `${stateLabel} · ${item.verb} ${item.targetLabel}${checkSuffix}`;

    return (
      <div
        className="sudex-item-wrap sudex-item-action"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
        data-testid="sudex-action-row"
      >
        <Collapsible title={actionTitle}>
          <Stack gap={2}>
            <Inline gap={2} wrap>
              <Badge tone={actionBadgeTone(item.state)}>{stateLabel}</Badge>
              {typeof item.exitCode === 'number' ? (
                <Badge tone={item.exitCode === 0 ? 'positive' : 'danger'}>
                  {`退出码 ${item.exitCode}`}
                </Badge>
              ) : null}
              {item.operationId ? (
                <Text size="mono" tone="muted">
                  ID: {item.operationId}
                </Text>
              ) : null}
            </Inline>
            {item.detail ? (
              <Text size="small" tone="secondary">
                {item.detail}
              </Text>
            ) : null}
            {item.diffPreview ? <DiffPreviewView diff={item.diffPreview} /> : null}
            {!item.diffPreview && item.outputText ? (
              <pre
                className="sudex-cmd-output ui-scroll-area"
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
          <span
            className="sudex-approval-receipt-text"
            title={`${item.title} · ${item.scopeLabel}`}
          >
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
          <span
            className="sudex-approval-receipt-text"
            title={`${item.title} · ${item.scopeLabel}`}
          >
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
        <Panel title={item.title} description={`影响范围：${item.scopeLabel}`}>
          <Stack gap={3}>
            {item.steps.length > 0 ? (
              <ul className="sudex-md-list">
                {item.steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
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
        </Panel>
      </div>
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
      <Notice tone={item.tone} announce={false}>
        <Stack gap={2}>
          <div className="sudex-notice-text">{item.text}</div>
          {failedRetryInfo ? (
            <div data-testid="sudex-failed-turn-actions">
              <Inline gap={2} wrap>
                {failedRetryInfo.canShowRetry ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon="refresh"
                    disabled={!canRetry}
                    onClick={() =>
                      void onRetryTurn(
                        failedRetryInfo.promptText,
                        failedRetryInfo.contextLabel,
                      )
                    }
                    data-testid="sudex-retry-turn-btn"
                  >
                    重试
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  icon="settings"
                  onClick={() => onOpenProviderSettings(failedRetryInfo.providerId)}
                  data-testid="sudex-check-api-settings-btn"
                >
                  检查 API 设置
                </Button>
              </Inline>
            </div>
          ) : null}
        </Stack>
      </Notice>
    </div>
  );
}
