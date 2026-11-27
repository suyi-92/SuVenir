import React from 'react';
import {
  AtSign,
  Check,
  CheckSquare,
  ChevronDown,
  Clock,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  House,
  LayoutGrid,
  ListFilter,
  Minus,
  MoreHorizontal,
  PanelLeft,
  Pin,
  Plus,
  Search,
  Settings,
  Sparkles,
  Square,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  ContextMenu,
  Divider,
  DropdownMenu,
  IconButton,
  Inline,
  NavItem,
  Notice,
  Popover,
  Stack,
  Text,
  TextField,
  ThemeModeToggle,
  ThemeProvider,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  useToast,
  type MenuItemEntry,
  type ResolvedThemeMode,
} from '@sukit/primitives';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  formatWorkspaceShortLabel,
  normalizeWorkspaceDisplayPath,
  normalizeWorkspaceKey,
  SuDexPanel,
  type SettingsTabKey,
  type SuDexClient,
  type SuDexView,
  type ThreadSummary,
  type WorkspaceInfo,
} from '@sudex/ui';
import { createDefaultDesktopClient } from './tauriClient.ts';

type LayoutPreviewMode = 'workspace' | 'sidebar';

const NO_DRAG_SELECTOR =
  'button, input, select, textarea, a, [role="button"], [data-no-drag="true"]';

const PROJECT_THREAD_PREVIEW_LIMIT = 6;

const EMPTY_WORKSPACE: WorkspaceInfo = {
  rootPath: null,
  displayName: null,
  isGitRepo: false,
  hasSukitSkill: false,
  hasSukitChecker: false,
  recentWorkspaces: [],
};

interface WorkspaceThreadGroup {
  key: string;
  label: string;
  rootPath: string;
  isActiveWorkspace: boolean;
  latestUpdatedAt: number;
  threads: ThreadSummary[];
}

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

function formatCompactTime(epochMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const d = new Date(epochMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function DesktopShell({ client }: { client: SuDexClient }) {
  const { toast } = useToast();
  const inTauri = React.useMemo(() => isTauriRuntime(), []);
  const showFramelessWindowControls = React.useMemo(() => {
    if (inTauri) return true;
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('tauriPreview') === '1';
    }
    return false;
  }, [inTauri]);
  const layoutMode: LayoutPreviewMode = React.useMemo(() => {
    if (typeof window !== 'undefined') {
      const mode = new URLSearchParams(window.location.search).get('mode');
      if (mode === 'sidebar') return 'sidebar';
    }
    return 'workspace';
  }, []);

  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(null);
  const activeThreadIdRef = React.useRef<string | null>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const [activeView, setActiveView] = React.useState<SuDexView>('chat');
  const [activeSettingsTab, setActiveSettingsTab] = React.useState<SettingsTabKey>('models');
  const [railCollapsed, setRailCollapsed] = React.useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 800 : false,
  );
  const [collapsedGroups, setCollapsedGroups] = React.useState<Record<string, boolean>>({});
  const [expandedLongGroups, setExpandedLongGroups] = React.useState<Record<string, boolean>>({});
  const [pinnedIds, setPinnedIds] = React.useState<string[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem('sudex-pinned-threads-v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [railProjectOnlyFilter, setRailProjectOnlyFilter] = React.useState(false);
  const [railFilterOpen, setRailFilterOpen] = React.useState(false);
  const [railFilterQuery, setRailFilterQuery] = React.useState('');
  const [extensionsCount, setExtensionsCount] = React.useState<number>(0);
  const [workspace, setWorkspace] = React.useState<WorkspaceInfo>(EMPTY_WORKSPACE);
  const [wsPopoverOpen, setWsPopoverOpen] = React.useState(false);
  const [wsDraftPath, setWsDraftPath] = React.useState('');
  const [wsError, setWsError] = React.useState<string | null>(null);
  const [savingWs, setSavingWs] = React.useState(false);
  const [pickingWs, setPickingWs] = React.useState(false);
  const [isMaximized, setIsMaximized] = React.useState(false);
  const suppressTriggerFocusRef = React.useRef(false);
  const selectSeqRef = React.useRef(0);
  const viewSeqRef = React.useRef(0);
  const userCollapsedRef = React.useRef<boolean | null>(null);

  React.useEffect(() => {
    if (!inTauri) return;
    let active = true;
    const win = getCurrentWindow();
    void win
      .isMaximized()
      .then((max) => {
        if (active) setIsMaximized(max);
      })
      .catch(() => {});
    let unlistenResize: (() => void) | undefined;
    void win
      .onResized(async () => {
        try {
          const max = await win.isMaximized();
          if (active) setIsMaximized(max);
        } catch {
          // Ignore in non-window context
        }
      })
      .then((unlisten) => {
        if (!active) unlisten();
        else unlistenResize = unlisten;
      })
      .catch(() => {});
    return () => {
      active = false;
      unlistenResize?.();
    };
  }, [inTauri]);

  const handleMinimize = React.useCallback(() => {
    if (!inTauri) return;
    void getCurrentWindow().minimize().catch(() => {});
  }, [inTauri]);

  const handleToggleMaximize = React.useCallback(() => {
    if (!inTauri) return;
    const win = getCurrentWindow();
    void win
      .toggleMaximize()
      .then(async () => {
        setIsMaximized(await win.isMaximized());
      })
      .catch(() => {});
  }, [inTauri]);

  const handleCloseWindow = React.useCallback(() => {
    if (!inTauri) return;
    void getCurrentWindow().close().catch(() => {});
  }, [inTauri]);

  const handleStartDrag = React.useCallback(() => {
    if (!inTauri) return;
    void getCurrentWindow().startDragging().catch(() => {});
  }, [inTauri]);

  const handleChromeMouseDown = React.useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (!inTauri || e.defaultPrevented || e.button !== 0) return;
      if ((e.target as HTMLElement).closest(NO_DRAG_SELECTOR)) return;
      if (e.detail >= 2) {
        e.preventDefault();
        handleToggleMaximize();
        return;
      }
      e.preventDefault();
      handleStartDrag();
    },
    [handleStartDrag, handleToggleMaximize, inTauri],
  );

  const navigateView = React.useCallback(
    (next: SuDexView | ((prev: SuDexView) => SuDexView)) => {
      viewSeqRef.current += 1;
      setActiveView(next);
    },
    [],
  );

  const handleToggleRail = React.useCallback((nextCollapsed: boolean) => {
    userCollapsedRef.current = nextCollapsed;
    setRailCollapsed(nextCollapsed);
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined' || layoutMode !== 'workspace') return;
    const mq = window.matchMedia('(max-width: 800px)');
    const handleMediaChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setRailCollapsed(true);
      } else if (userCollapsedRef.current !== true) {
        setRailCollapsed(false);
      }
    };
    mq.addEventListener('change', handleMediaChange);
    return () => mq.removeEventListener('change', handleMediaChange);
  }, [layoutMode]);

  React.useEffect(() => {
    setWsPopoverOpen(false);
  }, [railCollapsed]);

  const releaseWorkspacePopoverFocus = React.useCallback(() => {
    suppressTriggerFocusRef.current = true;
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        suppressTriggerFocusRef.current = false;
      }, 300);
    }
  }, []);

  const refreshThreads = React.useCallback(async () => {
    try {
      const list = await client.listThreads();
      setThreads(list);
    } catch {
      // Handled inside SuDexPanel notice
    }
  }, [client]);

  const handleThreadsChanged = React.useCallback(() => {
    void refreshThreads();
  }, [refreshThreads]);

  const handleExtensionsSummaryChange = React.useCallback(
    (summary: { enabledSkillsCount: number; enabledMcpCount: number }) => {
      setExtensionsCount(summary.enabledSkillsCount + summary.enabledMcpCount);
    },
    [],
  );

  React.useEffect(() => {
    void refreshThreads();
    if (client.getWorkspace) {
      void client.getWorkspace().then((info) => {
        setWorkspace(info);
        setWsDraftPath(info.rootPath ?? '');
      });
    }
    const unsub = client.subscribe({
      onEvent: (ev) => {
        if (ev.payload.type === 'workspaceUpdated') {
          setWorkspace(ev.payload.workspace);
          setWsDraftPath(ev.payload.workspace.rootPath ?? '');
        }
      },
    });
    return unsub;
  }, [client, refreshThreads]);

  const syncEmptyActiveThreadWorkspace = React.useCallback(
    async (nextRootPath: string | null, nextDisplayName: string | null) => {
      const curId = activeThreadIdRef.current;
      if (!curId) return;
      try {
        const snap = await client.openThread(curId);
        if (activeThreadIdRef.current !== curId) return;
        const isEmptyNewStub =
          snap.items.length === 0 &&
          snap.turns.length === 0 &&
          snap.title === '新对话';
        if (!isEmptyNewStub) return;
        if (normalizeWorkspaceKey(snap.workspaceRoot) === normalizeWorkspaceKey(nextRootPath)) {
          return;
        }
        const replacement = await client.createThread({
          scopeLabel: nextDisplayName ? `@${nextDisplayName}` : null,
          workspaceRoot: nextRootPath ?? '',
          providerId: snap.activeProviderId,
          modelId: snap.activeModelId,
          reasoningEffort: snap.reasoningEffort ?? null,
          approvalMode: snap.approvalMode ?? null,
        });
        await client.deleteThread(curId).catch(() => {});
        setActiveThreadId(replacement.id);
        await refreshThreads();
      } catch {
        // Non-fatal
      }
    },
    [client, refreshThreads],
  );

  const bindWorkspacePath = React.useCallback(
    async (targetPath: string) => {
      if (!client.setWorkspace) return;
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      setSavingWs(true);
      setWsError(null);
      try {
        const next = await client.setWorkspace({ rootPath: trimmed });
        setWorkspace(next);
        setWsDraftPath(next.rootPath ?? '');
        setWsPopoverOpen(false);
        releaseWorkspacePopoverFocus();
        await syncEmptyActiveThreadWorkspace(next.rootPath, next.displayName);
        toast(`已切换至项目 ${next.displayName ?? trimmed}`, { tone: 'positive' });
      } catch (err) {
        setWsError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingWs(false);
      }
    },
    [client, releaseWorkspacePopoverFocus, syncEmptyActiveThreadWorkspace, toast],
  );

  const handleSaveWorkspace = React.useCallback(async () => {
    await bindWorkspacePath(wsDraftPath);
  }, [bindWorkspacePath, wsDraftPath]);

  const handlePickWorkspaceFolder = React.useCallback(async () => {
    if (!client.pickWorkspaceFolder) return;
    setPickingWs(true);
    setWsError(null);
    try {
      const picked = await client.pickWorkspaceFolder();
      if (picked && picked.trim()) {
        setWsDraftPath(picked);
        await bindWorkspacePath(picked);
      }
    } catch (err) {
      setWsError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingWs(false);
    }
  }, [bindWorkspacePath, client]);

  const handleClearWorkspace = React.useCallback(async () => {
    if (!client.setWorkspace) return;
    setSavingWs(true);
    setWsError(null);
    try {
      const next = await client.setWorkspace({ rootPath: null });
      setWorkspace(next);
      setWsDraftPath('');
      setWsPopoverOpen(false);
      releaseWorkspacePopoverFocus();
      await syncEmptyActiveThreadWorkspace(null, null);
      toast('已切换为不关联项目的通用对话', { tone: 'neutral' });
    } catch (err) {
      setWsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWs(false);
    }
  }, [client, releaseWorkspacePopoverFocus, syncEmptyActiveThreadWorkspace, toast]);

  const scopeLabel = workspace.displayName ? `@${workspace.displayName}` : '';
  const recentWorkspaces = workspace.recentWorkspaces ?? [];
  const activeWorkspaceKey = React.useMemo(
    () => normalizeWorkspaceKey(workspace.rootPath),
    [workspace.rootPath],
  );
  const groupOrderRef = React.useRef<string[]>([]);

  const togglePinThread = React.useCallback((threadId: string) => {
    setPinnedIds((prev) => {
      const next = prev.includes(threadId)
        ? prev.filter((id) => id !== threadId)
        : [threadId, ...prev];
      try {
        window.localStorage.setItem('sudex-pinned-threads-v1', JSON.stringify(next));
      } catch {
        // Ignore storage quota
      }
      return next;
    });
  }, []);

  const visibleThreads = React.useMemo(() => {
    const base =
      threads.length <= 1
        ? threads
        : threads.filter(
            (th) =>
              th.id === activeThreadId ||
              Boolean(th.runningTurnId) ||
              th.title.trim() !== '新对话',
          );
    const q = railFilterQuery.trim().toLowerCase();
    return base.filter((th) => {
      if (th.id === activeThreadId) return true;
      if (railProjectOnlyFilter && activeWorkspaceKey) {
        if (normalizeWorkspaceKey(th.workspaceRoot) !== activeWorkspaceKey) {
          return false;
        }
      }
      if (q && !th.title.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [activeThreadId, activeWorkspaceKey, railFilterQuery, railProjectOnlyFilter, threads]);

  const pinnedSet = React.useMemo(() => new Set(pinnedIds), [pinnedIds]);
  const pinnedThreads = React.useMemo(
    () =>
      visibleThreads
        .filter((th) => pinnedSet.has(th.id))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [pinnedSet, visibleThreads],
  );

  const { projectGroups, recentGeneralThreads } = React.useMemo(() => {
    const map = new Map<string, WorkspaceThreadGroup>();

    const ensureProjectEntry = (rawPath: string | null | undefined, explicitLabel?: string | null) => {
      const normalized = normalizeWorkspaceDisplayPath(rawPath);
      const key = normalizeWorkspaceKey(normalized);
      if (!normalized || !key) return null;
      const existing = map.get(key);
      if (existing) {
        if (activeWorkspaceKey && key === activeWorkspaceKey) {
          existing.isActiveWorkspace = true;
          if (explicitLabel) existing.label = explicitLabel;
        }
        return existing;
      }
      const created: WorkspaceThreadGroup = {
        key,
        label: explicitLabel || formatWorkspaceShortLabel(normalized),
        rootPath: normalized,
        isActiveWorkspace: Boolean(activeWorkspaceKey && key === activeWorkspaceKey),
        latestUpdatedAt: 0,
        threads: [],
      };
      map.set(key, created);
      return created;
    };

    if (workspace.rootPath) {
      ensureProjectEntry(workspace.rootPath, workspace.displayName);
    }
    for (const recent of recentWorkspaces) {
      ensureProjectEntry(recent);
    }

    const generalList: ThreadSummary[] = [];
    for (const th of visibleThreads) {
      const wsKey = normalizeWorkspaceKey(th.workspaceRoot);
      if (!wsKey || !th.workspaceRoot) {
        generalList.push(th);
        continue;
      }
      const entry = ensureProjectEntry(th.workspaceRoot);
      if (entry) {
        entry.threads.push(th);
        if (th.updatedAt > entry.latestUpdatedAt) {
          entry.latestUpdatedAt = th.updatedAt;
        }
      }
    }

    generalList.sort((a, b) => b.updatedAt - a.updatedAt);

    const groups = [...map.values()];
    for (const g of groups) {
      g.threads.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    const nextOrder = groupOrderRef.current.filter((k) => map.has(k));
    const unseen = groups
      .filter((g) => !nextOrder.includes(g.key))
      .sort((a, b) => {
        if (a.isActiveWorkspace !== b.isActiveWorkspace) {
          return a.isActiveWorkspace ? -1 : 1;
        }
        if (a.latestUpdatedAt !== b.latestUpdatedAt) {
          return b.latestUpdatedAt - a.latestUpdatedAt;
        }
        return a.label.localeCompare(b.label);
      });
    for (const g of unseen) {
      if (g.isActiveWorkspace) {
        nextOrder.unshift(g.key);
      } else {
        nextOrder.push(g.key);
      }
    }
    groupOrderRef.current = nextOrder;
    const rankMap = new Map(nextOrder.map((k, idx) => [k, idx]));

    groups.sort((a, b) => {
      const rankA = rankMap.get(a.key) ?? Number.MAX_SAFE_INTEGER;
      const rankB = rankMap.get(b.key) ?? Number.MAX_SAFE_INTEGER;
      if (rankA !== rankB) return rankA - rankB;
      return a.label.localeCompare(b.label);
    });

    return {
      projectGroups: groups,
      recentGeneralThreads: generalList,
    };
  }, [
    activeWorkspaceKey,
    recentWorkspaces,
    visibleThreads,
    workspace.displayName,
    workspace.rootPath,
  ]);

  const focusComposerInput = React.useCallback(() => {
    if (typeof document === 'undefined') return;
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="sudex-composer-input"]',
      );
      input?.focus();
    });
  }, []);

  const handleRailNewThread = React.useCallback(async () => {
    try {
      const currentActive = threads.find((item) => item.id === activeThreadId);
      if (
        currentActive &&
        currentActive.title === '新对话' &&
        !currentActive.runningTurnId &&
        normalizeWorkspaceKey(currentActive.workspaceRoot) === activeWorkspaceKey
      ) {
        const snap = await client.openThread(currentActive.id);
        if (snap.items.length === 0 && snap.turns.length === 0) {
          navigateView('chat');
          focusComposerInput();
          return;
        }
      }
      const created = await client.createThread({
        scopeLabel,
        workspaceRoot: workspace.rootPath ?? '',
      });
      setActiveThreadId(created.id);
      navigateView('chat');
      await refreshThreads();
      focusComposerInput();
    } catch (err) {
      toast(
        `新建对话失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: 'neutral' },
      );
    }
  }, [
    activeThreadId,
    activeWorkspaceKey,
    client,
    focusComposerInput,
    navigateView,
    refreshThreads,
    scopeLabel,
    threads,
    toast,
    workspace.rootPath,
  ]);

  const handleGroupNewThread = React.useCallback(
    async (groupRootPath: string | null) => {
      try {
        let effectiveRoot = groupRootPath ? normalizeWorkspaceDisplayPath(groupRootPath) : null;
        const targetKey = normalizeWorkspaceKey(effectiveRoot);
        if (targetKey !== activeWorkspaceKey && client.setWorkspace) {
          try {
            const next = await client.setWorkspace({ rootPath: effectiveRoot });
            setWorkspace(next);
            setWsDraftPath(next.rootPath ?? '');
            effectiveRoot = next.rootPath
              ? normalizeWorkspaceDisplayPath(next.rootPath)
              : null;
          } catch (err) {
            toast(
              `无法切换至项目目录：${err instanceof Error ? err.message : String(err)}`,
              { tone: 'neutral' },
            );
            return;
          }
        }
        if (effectiveRoot && targetKey) {
          setCollapsedGroups((prev) => ({ ...prev, [targetKey]: false }));
        }
        const currentActive = threads.find((item) => item.id === activeThreadId);
        if (
          currentActive &&
          currentActive.title === '新对话' &&
          !currentActive.runningTurnId
        ) {
          const snap = await client.openThread(currentActive.id);
          if (snap.items.length === 0 && snap.turns.length === 0) {
            if (
              normalizeWorkspaceKey(currentActive.workspaceRoot) ===
              normalizeWorkspaceKey(effectiveRoot)
            ) {
              navigateView('chat');
              focusComposerInput();
              return;
            }
            const targetScope = effectiveRoot
              ? `@${formatWorkspaceShortLabel(effectiveRoot)}`
              : null;
            const created = await client.createThread({
              scopeLabel: targetScope,
              workspaceRoot: effectiveRoot ?? '',
              providerId: snap.activeProviderId,
              modelId: snap.activeModelId,
              reasoningEffort: snap.reasoningEffort ?? null,
              approvalMode: snap.approvalMode ?? null,
            });
            await client.deleteThread(currentActive.id).catch(() => {});
            setActiveThreadId(created.id);
            navigateView('chat');
            await refreshThreads();
            focusComposerInput();
            return;
          }
        }
        const targetScope = effectiveRoot
          ? `@${formatWorkspaceShortLabel(effectiveRoot)}`
          : null;
        const created = await client.createThread({
          scopeLabel: targetScope,
          workspaceRoot: effectiveRoot ?? '',
        });
        setActiveThreadId(created.id);
        navigateView('chat');
        await refreshThreads();
        focusComposerInput();
      } catch (err) {
        toast(
          `新建对话失败：${err instanceof Error ? err.message : String(err)}`,
          { tone: 'neutral' },
        );
      }
    },
    [
      activeThreadId,
      activeWorkspaceKey,
      client,
      focusComposerInput,
      navigateView,
      refreshThreads,
      threads,
      toast,
    ],
  );

  const handleDeleteRailThread = React.useCallback(
    async (th: ThreadSummary) => {
      try {
        await client.deleteThread(th.id);
        await refreshThreads();
        if (activeThreadId === th.id) {
          const remaining = (await client.listThreads()).filter((item) => item.id !== th.id);
          setActiveThreadId(remaining[0]?.id ?? null);
        }
        toast('已删除会话', { tone: 'neutral' });
      } catch (err) {
        toast(`删除会话失败：${err instanceof Error ? err.message : String(err)}`, {
          tone: 'danger',
        });
      }
    },
    [activeThreadId, client, refreshThreads, toast],
  );

  const syncWorkspaceForThread = React.useCallback(
    async (threadWorkspaceRoot: string | null | undefined, reqSeq: number) => {
      const targetRoot = normalizeWorkspaceDisplayPath(threadWorkspaceRoot) || null;
      const targetKey = normalizeWorkspaceKey(targetRoot);
      if (targetKey === activeWorkspaceKey || !client.setWorkspace) {
        return;
      }
      const hasRunning = threads.some((item) => Boolean(item.runningTurnId));
      if (hasRunning) {
        if (targetRoot) {
          toast('当前有运行中对话，已保持原项目并以只读方式浏览该会话', {
            tone: 'neutral',
          });
        }
        return;
      }
      try {
        const next = await client.setWorkspace({ rootPath: targetRoot });
        if (selectSeqRef.current !== reqSeq) return;
        setWorkspace(next);
        setWsDraftPath(next.rootPath ?? '');
      } catch (err) {
        if (selectSeqRef.current !== reqSeq) return;
        const msg = err instanceof Error ? err.message : String(err);
        const isBusyErr =
          msg.includes('运行') ||
          msg.includes('审批') ||
          msg.includes('压缩') ||
          msg.includes('撤销');
        toast(
          isBusyErr
            ? `${msg}，已保持原项目并以只读方式打开该会话`
            : `目录不可用，已以只读方式打开历史会话（${msg}）`,
          { tone: 'neutral' },
        );
      }
    },
    [activeWorkspaceKey, client, threads, toast],
  );

  const handleSelectRailThread = React.useCallback(
    async (th: ThreadSummary) => {
      const reqSeq = ++selectSeqRef.current;
      const capturedViewSeq = viewSeqRef.current;
      await syncWorkspaceForThread(th.workspaceRoot, reqSeq);
      if (selectSeqRef.current !== reqSeq) return;
      setActiveThreadId(th.id);
      if (viewSeqRef.current === capturedViewSeq) {
        navigateView('chat');
      }
    },
    [navigateView, syncWorkspaceForThread],
  );

  const handleSelectThreadWorkspaceFromPanel = React.useCallback(
    async (wsRoot: string | null) => {
      const reqSeq = ++selectSeqRef.current;
      await syncWorkspaceForThread(wsRoot, reqSeq);
    },
    [syncWorkspaceForThread],
  );

  const renderWorkspacePopover = (placement: 'rail' | 'topbar') => {
    if (!client.setWorkspace) return null;
    const isRail = placement === 'rail';
    const topbarLabel = workspace.displayName
      ? `项目 · ${workspace.displayName}`
      : '选择项目';

    const handleTriggerFocus = (e: React.FocusEvent<HTMLButtonElement>) => {
      if (suppressTriggerFocusRef.current) {
        suppressTriggerFocusRef.current = false;
        const el = e.currentTarget;
        queueMicrotask(() => {
          if (document.activeElement === el) {
            el.blur();
          }
        });
      }
    };

    const triggerNode = isRail ? (
      <IconButton
        icon={<Plus size={14} strokeWidth={1.8} />}
        size="xs"
        variant="ghost"
        label={
          workspace.displayName
            ? `添加或切换项目（当前：${workspace.displayName}）`
            : '添加项目文件夹'
        }
        title={
          workspace.rootPath
            ? `当前项目：${workspace.rootPath}（点击添加或切换项目）`
            : '添加本地项目文件夹'
        }
        onFocus={handleTriggerFocus}
        data-testid="sudex-workspace-trigger"
      />
    ) : (
      <Button
        variant={workspace.rootPath ? 'secondary' : 'ghost'}
        size="sm"
        icon={<Folder size={14} strokeWidth={1.7} />}
        data-testid="sudex-workspace-trigger"
        title={workspace.rootPath ?? '选择本地项目文件夹'}
        onFocus={handleTriggerFocus}
      >
        {topbarLabel}
      </Button>
    );

    return (
      <Popover
        open={wsPopoverOpen}
        onOpenChange={(nextOpen) => {
          setWsPopoverOpen(nextOpen);
          if (nextOpen) {
            setWsError(null);
            setWsDraftPath(workspace.rootPath ?? '');
          }
        }}
        title="添加或切换项目"
        description="选择本地项目目录后，对话自动归入「项目」分组并启用代码检索、SuKit 校验与受控修改能力。"
        side="bottom"
        align={isRail ? 'start' : 'end'}
        trigger={triggerNode}
      >
        <div
          className="sudex-workspace-popover-body"
          data-testid="sudex-workspace-popover"
        >
          <Stack gap={3}>
            {workspace.rootPath ? (
              <Inline gap={1} wrap>
                <Badge tone="positive">{`当前：${workspace.displayName ?? '已关联'}`}</Badge>
                {workspace.isGitRepo ? (
                  <Badge tone="neutral">
                    <span className="sudex-rail-git-chip">
                      <GitBranch size={11} strokeWidth={1.7} aria-hidden="true" />
                      <span>Git</span>
                    </span>
                  </Badge>
                ) : null}
                {workspace.hasSukitSkill ? <Badge tone="accent">SuKit</Badge> : null}
              </Inline>
            ) : null}

            {wsError ? (
              <div data-testid="sudex-workspace-error">
                <Notice tone="danger" onDismiss={() => setWsError(null)}>
                  {wsError}
                </Notice>
              </div>
            ) : null}

            <TextField
              label="本地项目目录路径"
              placeholder="例如 D:\SuMeshing\SuVenir\SuTerm"
              value={wsDraftPath}
              onChange={(e) => setWsDraftPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSaveWorkspace();
                }
              }}
              data-testid="sudex-workspace-input"
            />

            <Inline gap={2} wrap>
              {client.pickWorkspaceFolder ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Folder size={14} strokeWidth={1.7} />}
                  loading={pickingWs}
                  disabled={savingWs}
                  onClick={() => void handlePickWorkspaceFolder()}
                  data-testid="sudex-workspace-pick-btn"
                >
                  选择文件夹…
                </Button>
              ) : null}
              <Button
                variant="primary"
                size="sm"
                loading={savingWs}
                disabled={!wsDraftPath.trim() || pickingWs}
                onClick={() => void handleSaveWorkspace()}
                data-testid="sudex-workspace-save-btn"
              >
                打开项目
              </Button>
              {workspace.rootPath ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={savingWs || pickingWs}
                  onClick={() => void handleClearWorkspace()}
                  data-testid="sudex-workspace-clear-btn"
                >
                  不关联项目
                </Button>
              ) : null}
            </Inline>

            {recentWorkspaces.length > 0 ? (
              <>
                <Divider />
                <Stack gap={2}>
                  <Text size="small" tone="muted">
                    最近项目
                  </Text>
                  <div
                    className="sudex-recent-ws-list sk-scroll"
                    data-testid="sudex-recent-workspaces"
                  >
                    {recentWorkspaces.map((recentPath, idx) => {
                      const isCurrent =
                        activeWorkspaceKey !== null &&
                        activeWorkspaceKey === normalizeWorkspaceKey(recentPath);
                      return (
                        <NavItem
                          key={recentPath}
                          compact
                          active={isCurrent}
                          leading={<Folder size={13} strokeWidth={1.7} />}
                          label={formatWorkspaceShortLabel(recentPath)}
                          disabled={savingWs || pickingWs}
                          title={recentPath}
                          onClick={() => void bindWorkspacePath(recentPath)}
                          data-testid={`sudex-recent-ws-${idx}`}
                        />
                      );
                    })}
                  </div>
                </Stack>
              </>
            ) : null}
          </Stack>
        </div>
      </Popover>
    );
  };

  const heroProjectMenuItems = React.useMemo<MenuItemEntry[]>(() => {
    const items: MenuItemEntry[] = [];
    for (const grp of projectGroups) {
      items.push({
        id: `proj:${grp.key}`,
        label: grp.label,
        icon: grp.isActiveWorkspace ? (
          <Check size={14} strokeWidth={2} />
        ) : (
          <Folder size={14} strokeWidth={1.7} />
        ),
        onSelect: () => {
          void bindWorkspacePath(grp.rootPath);
        },
      });
    }
    if (items.length > 0) {
      items.push({ id: 'proj-sep-1', type: 'separator' });
    }
    if (client.pickWorkspaceFolder) {
      items.push({
        id: 'proj-pick-folder',
        label: '选择本地项目文件夹…',
        icon: <FolderPlus size={14} strokeWidth={1.7} />,
        onSelect: () => {
          void handlePickWorkspaceFolder();
        },
      });
    }
    items.push({
      id: 'proj-open-popover',
      label: '输入项目路径…',
      icon: <Folder size={14} strokeWidth={1.7} />,
      onSelect: () => {
        if (railCollapsed) {
          setWsPopoverOpen(true);
        } else {
          setWsPopoverOpen(true);
        }
      },
    });
    if (workspace.rootPath) {
      items.push(
        { id: 'proj-sep-2', type: 'separator' },
        {
          id: 'proj-clear',
          label: '不关联项目（通用对话）',
          icon: <X size={14} strokeWidth={1.7} />,
          onSelect: () => {
            void handleClearWorkspace();
          },
        },
      );
    }
    return items;
  }, [
    bindWorkspacePath,
    client.pickWorkspaceFolder,
    handleClearWorkspace,
    handlePickWorkspaceFolder,
    projectGroups,
    railCollapsed,
    workspace.rootPath,
  ]);

  const heroProjectSelectorNode = client.setWorkspace ? (
    <DropdownMenu
      side="bottom"
      align="center"
      items={heroProjectMenuItems}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className="sudex-hero-project-pill"
          icon={
            workspace.rootPath ? (
              <FolderOpen size={14} strokeWidth={1.7} />
            ) : (
              <Folder size={14} strokeWidth={1.7} />
            )
          }
          trailingIcon={<ChevronDown size={13} strokeWidth={1.75} />}
          data-active={workspace.rootPath ? 'true' : undefined}
          data-testid="sudex-hero-project-selector"
        >
          {workspace.displayName ?? '选择项目目录'}
        </Button>
      }
    />
  ) : null;

  const windowControlsNode = showFramelessWindowControls ? (
    <div className="sudex-win-controls" aria-label="窗口控制" data-no-drag="true">
      <button
        type="button"
        className="sudex-win-btn"
        aria-label="最小化"
        title="最小化"
        onClick={handleMinimize}
      >
        <Minus size={14} strokeWidth={1.6} />
      </button>
      <button
        type="button"
        className="sudex-win-btn"
        aria-label={isMaximized ? '还原窗口' : '最大化'}
        title={isMaximized ? '还原窗口' : '最大化'}
        onClick={handleToggleMaximize}
      >
        {isMaximized ? (
          <Copy size={12} strokeWidth={1.6} />
        ) : (
          <Square size={12} strokeWidth={1.6} />
        )}
      </button>
      <button
        type="button"
        className="sudex-win-btn sudex-win-btn-close"
        aria-label="关闭窗口"
        title="关闭"
        onClick={handleCloseWindow}
      >
        <X size={14} strokeWidth={1.7} />
      </button>
    </div>
  ) : undefined;

  if (layoutMode === 'sidebar') {
    return (
      <div className="sudex-app-shell" data-layout-mode="sidebar">
        <header className="sudex-app-topbar">
          <div className="sudex-app-brand">
            <img
              src="/sudex.png"
              alt=""
              width={20}
              height={20}
              className="sudex-app-logo"
            />
            <Text size="label">SuDex</Text>
            {renderWorkspacePopover('topbar')}
          </div>
          <div className="sudex-app-controls" data-testid="sudex-theme-toggle">
            <ThemeModeToggle size="sm" />
          </div>
        </header>

        <main className="sudex-sidebar-preview-stage">
          <div className="sudex-sidebar-host-caption">
            <Text size="small" tone="muted">
              360px 窄栏嵌入同源预览（对应 SuTerm 右侧助手抽屉精确宽度）
            </Text>
          </div>
          <div className="sudex-sidebar-frame" data-testid="sudex-sidebar-frame">
            <SuDexPanel
              client={client}
              presentation="sidebar"
              activeThreadId={activeThreadId}
              onActiveThreadChange={setActiveThreadId}
              onSelectThreadWorkspace={handleSelectThreadWorkspaceFromPanel}
              onThreadsChanged={handleThreadsChanged}
              defaultScopeLabel={workspace.displayName ? `@${workspace.displayName}` : '@SuTerm'}
              defaultWorkspaceRoot={workspace.rootPath}
            />
          </div>
        </main>
      </div>
    );
  }

  return (
    <div
      className="sudex-app-shell"
      data-layout-mode="workspace"
      data-rail-collapsed={railCollapsed ? 'true' : 'false'}
      data-tauri-frame={inTauri ? 'true' : undefined}
    >
      <main className="sudex-workspace-layout">
        {!railCollapsed ? (
          <div className="sudex-left-chrome">
            <nav
              className="sudex-activity-rail"
              aria-label="工作台活动栏"
              data-testid="sudex-activity-rail"
            >
              <div
                className="sudex-activity-top"
                onMouseDown={inTauri ? handleChromeMouseDown : undefined}
              >
                <Tooltip content="收起侧栏" side="right">
                  <IconButton
                    icon={<PanelLeft size={15} strokeWidth={1.7} />}
                    size="xs"
                    variant="ghost"
                    label="收起侧栏"
                    onClick={() => handleToggleRail(true)}
                    data-testid="sudex-sidebar-toggle"
                  />
                </Tooltip>
              </div>

              <div className="sudex-activity-stack">
                <Tooltip content="对话工作台" side="right">
                  <IconButton
                    icon={<House size={15} strokeWidth={1.8} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'chat'}
                    className="sudex-activity-btn"
                    label="对话工作台"
                    onClick={() => navigateView('chat')}
                    data-testid="sudex-activity-chat"
                  />
                </Tooltip>
                <Tooltip content="历史对话与搜索 (Ctrl+H)" side="right">
                  <IconButton
                    icon={<Clock size={15} strokeWidth={1.7} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'history'}
                    className="sudex-activity-btn"
                    label="历史对话与搜索"
                    onClick={() =>
                      navigateView((cur) => (cur === 'history' ? 'chat' : 'history'))
                    }
                    data-testid="sudex-history-btn"
                  />
                </Tooltip>
                <Tooltip content="Skills 技能规则" side="right">
                  <IconButton
                    icon={<CheckSquare size={15} strokeWidth={1.7} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'settings' && activeSettingsTab === 'skills'}
                    className="sudex-activity-btn"
                    label="Skills 技能规则"
                    onClick={() => {
                      setActiveSettingsTab('skills');
                      navigateView('settings');
                    }}
                    data-testid="sudex-activity-skills"
                  />
                </Tooltip>
                <Tooltip content="提示词预设" side="right">
                  <IconButton
                    icon={<AtSign size={15} strokeWidth={1.7} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'settings' && activeSettingsTab === 'prompts'}
                    className="sudex-activity-btn"
                    label="提示词预设"
                    onClick={() => {
                      setActiveSettingsTab('prompts');
                      navigateView('settings');
                    }}
                    data-testid="sudex-activity-prompts"
                  />
                </Tooltip>
                <DropdownMenu
                  side="right"
                  align="start"
                  tooltip="更多快捷操作"
                  trigger={
                    <IconButton
                      icon={<MoreHorizontal size={15} strokeWidth={1.75} />}
                      size="sm"
                      variant="ghost"
                      className="sudex-activity-btn"
                      label="更多快捷操作"
                      data-testid="sudex-activity-more"
                    />
                  }
                  items={[
                    {
                      id: 'act-new-chat',
                      label: '新建对话',
                      icon: <SquarePen size={13} strokeWidth={1.7} />,
                      onSelect: () => void handleRailNewThread(),
                    },
                    {
                      id: 'act-add-ws',
                      label: '添加或切换项目…',
                      icon: <Folder size={13} strokeWidth={1.7} />,
                      onSelect: () => setWsPopoverOpen(true),
                    },
                    {
                      id: 'act-appearance',
                      label: '外观与主题…',
                      icon: <Sparkles size={13} strokeWidth={1.7} />,
                      onSelect: () => {
                        setActiveSettingsTab('appearance');
                        navigateView('settings');
                      },
                    },
                  ]}
                />
                <Tooltip content="切换项目目录" side="right">
                  <IconButton
                    icon={<GitBranch size={15} strokeWidth={1.7} />}
                    size="sm"
                    variant="ghost"
                    active={wsPopoverOpen}
                    className="sudex-activity-btn"
                    label="切换项目目录"
                    onClick={() => setWsPopoverOpen((v) => !v)}
                    data-testid="sudex-activity-projects"
                  />
                </Tooltip>
                <Tooltip content="MCP 工具与扩展" side="right">
                  <IconButton
                    icon={<LayoutGrid size={15} strokeWidth={1.7} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'settings' && activeSettingsTab === 'mcp'}
                    className="sudex-activity-btn"
                    label="MCP 工具与扩展"
                    onClick={() => {
                      setActiveSettingsTab('mcp');
                      navigateView('settings');
                    }}
                    data-testid="sudex-activity-mcp"
                  />
                </Tooltip>
              </div>

              <div className="sudex-activity-bottom">
                <div className="sudex-rail-theme-wrap" data-testid="sudex-theme-toggle">
                  <ThemeModeToggle size="xs" />
                </div>
                <Tooltip
                  content={
                    extensionsCount > 0 ? `设置（已启用 ${extensionsCount} 项扩展）` : '设置'
                  }
                  side="right"
                >
                  <IconButton
                    icon={<Settings size={15} strokeWidth={1.7} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'settings' && activeSettingsTab === 'models'}
                    className="sudex-activity-btn"
                    label="设置"
                    onClick={() => {
                      if (activeView === 'settings' && activeSettingsTab === 'models') {
                        navigateView('chat');
                      } else {
                        setActiveSettingsTab('models');
                        navigateView('settings');
                      }
                    }}
                    data-testid="sudex-settings-btn"
                  />
                </Tooltip>
                <Tooltip content="外观与主题" side="right">
                  <button
                    type="button"
                    className="sudex-activity-avatar"
                    aria-label="外观与主题"
                    onClick={() => {
                      setActiveSettingsTab('appearance');
                      navigateView('settings');
                    }}
                    data-testid="sudex-activity-appearance"
                  >
                    <img src="/sudex.png" alt="" width={18} height={18} />
                  </button>
                </Tooltip>
              </div>
            </nav>

            <aside className="sudex-thread-rail" aria-label="侧栏导航">
              <div
                className="sudex-rail-header"
                onMouseDown={inTauri ? handleChromeMouseDown : undefined}
              >
                <div className="sudex-rail-brand">
                  <span className="sudex-rail-brand-name">SuDex</span>
                  <DropdownMenu
                    side="bottom"
                    align="start"
                    tooltip="工作台菜单"
                    trigger={
                      <IconButton
                        icon={<ChevronDown size={12} strokeWidth={1.8} />}
                        size="xs"
                        variant="ghost"
                        label="工作台菜单"
                        className="sudex-rail-brand-chevron"
                      />
                    }
                    items={[
                      {
                        id: 'brand-new-thread',
                        label: '新建对话',
                        icon: <SquarePen size={13} strokeWidth={1.7} />,
                        onSelect: () => void handleRailNewThread(),
                      },
                      {
                        id: 'brand-open-ws',
                        label: '添加或切换项目…',
                        icon: <Folder size={13} strokeWidth={1.7} />,
                        onSelect: () => setWsPopoverOpen(true),
                      },
                      {
                        id: 'brand-appearance',
                        label: '外观与主题…',
                        icon: <Sparkles size={13} strokeWidth={1.7} />,
                        onSelect: () => {
                          setActiveSettingsTab('appearance');
                          navigateView('settings');
                        },
                      },
                      {
                        id: 'brand-settings',
                        label: '模型与 API 设置…',
                        icon: <Settings size={13} strokeWidth={1.7} />,
                        onSelect: () => {
                          setActiveSettingsTab('models');
                          navigateView('settings');
                        },
                      },
                    ]}
                  />
                </div>
                <div className="sudex-rail-header-tools">
                  <Tooltip
                    content={railProjectOnlyFilter ? '显示全部会话' : '仅看当前关联项目会话'}
                    side="bottom"
                  >
                    <IconButton
                      icon={<ListFilter size={13} strokeWidth={1.75} />}
                      size="xs"
                      variant="ghost"
                      active={railProjectOnlyFilter}
                      label={railProjectOnlyFilter ? '显示全部会话' : '仅看当前项目会话'}
                      onClick={() => setRailProjectOnlyFilter((v) => !v)}
                      data-testid="sudex-rail-filter-btn"
                    />
                  </Tooltip>
                  <Tooltip content="筛选侧栏会话" side="bottom">
                    <IconButton
                      icon={<Search size={13} strokeWidth={1.75} />}
                      size="xs"
                      variant="ghost"
                      active={railFilterOpen}
                      label="筛选侧栏会话"
                      onClick={() => {
                        setRailFilterOpen((v) => {
                          if (v) setRailFilterQuery('');
                          return !v;
                        });
                      }}
                      data-testid="sudex-rail-inline-search-btn"
                    />
                  </Tooltip>
                </div>
              </div>

              <nav className="sudex-rail-actions" aria-label="主导航">
                <NavItem
                  compact
                  leading={<SquarePen size={13} strokeWidth={1.75} />}
                  label="新建对话"
                  onClick={() => void handleRailNewThread()}
                  data-testid="sudex-new-thread-btn"
                />
                <NavItem
                  compact
                  active={activeView === 'settings' && activeSettingsTab === 'skills'}
                  leading={<Sparkles size={13} strokeWidth={1.75} />}
                  label="Skills 与自动化"
                  trailing={extensionsCount > 0 ? `${extensionsCount}` : undefined}
                  onClick={() => {
                    setActiveSettingsTab('skills');
                    navigateView('settings');
                  }}
                  data-testid="sudex-rail-skills-shortcut"
                />
              </nav>

              {railFilterOpen ? (
                <div className="sudex-rail-filter-box">
                  <TextField
                    aria-label="筛选会话标题"
                    placeholder="筛选会话标题…"
                    value={railFilterQuery}
                    autoFocus
                    onChange={(e) => setRailFilterQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setRailFilterQuery('');
                        setRailFilterOpen(false);
                      }
                    }}
                    trailing={
                      railFilterQuery ? (
                        <IconButton
                          icon={<X size={11} strokeWidth={1.8} />}
                          size="xs"
                          variant="ghost"
                          label="清空筛选"
                          onClick={() => setRailFilterQuery('')}
                        />
                      ) : undefined
                    }
                  />
                </div>
              ) : null}

              <div className="sudex-rail-list sk-scroll" data-testid="sudex-rail-list">
                {pinnedThreads.length > 0 ? (
                  <section className="sudex-rail-section" data-testid="sudex-rail-group-pinned">
                    <div className="sudex-rail-section-row">
                      <span className="sudex-rail-section-label">置顶</span>
                    </div>
                    <div className="sudex-rail-recent-items">
                      {pinnedThreads.map((th) => {
                        const isActive = activeView === 'chat' && th.id === activeThreadId;
                        return (
                          <ContextMenu
                            key={`pin-${th.id}`}
                            items={[
                              {
                                id: 'unpin-thread',
                                label: '取消置顶',
                                icon: <Pin size={13} strokeWidth={1.7} />,
                                onSelect: () => togglePinThread(th.id),
                              },
                              {
                                id: 'delete-thread',
                                label: '删除对话',
                                icon: <Trash2 size={13} strokeWidth={1.7} />,
                                tone: 'danger',
                                onSelect: () => void handleDeleteRailThread(th),
                              },
                            ]}
                          >
                            <div
                              className="sudex-rail-item"
                              data-active={isActive ? 'true' : undefined}
                            >
                              <NavItem
                                compact
                                active={isActive}
                                label={th.title}
                                trailing={
                                  <span className="sudex-rail-time">
                                    {formatCompactTime(th.updatedAt)}
                                  </span>
                                }
                                title={th.title}
                                onClick={() => void handleSelectRailThread(th)}
                              />
                            </div>
                          </ContextMenu>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                <div className="sudex-rail-section">
                  <div className="sudex-rail-section-row">
                    <span className="sudex-rail-section-label">项目</span>
                    {renderWorkspacePopover('rail')}
                  </div>

                  {projectGroups.length === 0 ? (
                    <button
                      type="button"
                      className="sudex-rail-empty-project-btn"
                      onClick={() => setWsPopoverOpen(true)}
                      data-testid="sudex-rail-empty-add-project"
                    >
                      <Folder size={13} strokeWidth={1.7} aria-hidden="true" />
                      <span>添加项目文件夹</span>
                    </button>
                  ) : (
                    <div className="sudex-rail-project-groups">
                      {projectGroups.map((group) => {
                        const isGroupCollapsed = Boolean(collapsedGroups[group.key]);
                        const isExpandedAll = Boolean(expandedLongGroups[group.key]);
                        const displayedThreads = isExpandedAll
                          ? group.threads
                          : group.threads.slice(0, PROJECT_THREAD_PREVIEW_LIMIT);
                        const hiddenCount = group.threads.length - displayedThreads.length;
                        const showOpenFolderIcon =
                          !isGroupCollapsed &&
                          (group.threads.length > 0 || group.isActiveWorkspace);

                        return (
                          <section
                            key={group.key}
                            className="sudex-rail-group"
                            data-active-workspace={group.isActiveWorkspace ? 'true' : undefined}
                            data-workspace-label={group.label}
                            data-testid="sudex-rail-group-project"
                          >
                            <ContextMenu
                              items={[
                                {
                                  id: 'new-in-project',
                                  label: `在 ${group.label} 中新建对话`,
                                  icon: <Plus size={13} strokeWidth={1.8} />,
                                  onSelect: () => void handleGroupNewThread(group.rootPath),
                                },
                                ...(group.isActiveWorkspace
                                  ? [
                                      {
                                        id: 'unlink-project',
                                        label: '不关联当前项目',
                                        icon: <X size={13} strokeWidth={1.7} />,
                                        onSelect: () => void handleClearWorkspace(),
                                      },
                                    ]
                                  : []),
                              ]}
                            >
                              <div className="sudex-rail-group-header">
                                <button
                                  type="button"
                                  className="sudex-rail-group-toggle"
                                  title={group.rootPath}
                                  aria-expanded={
                                    group.threads.length > 0 ? !isGroupCollapsed : undefined
                                  }
                                  onClick={() => {
                                    if (group.threads.length === 0) {
                                      void handleGroupNewThread(group.rootPath);
                                      return;
                                    }
                                    setCollapsedGroups((prev) => ({
                                      ...prev,
                                      [group.key]: !prev[group.key],
                                    }));
                                  }}
                                >
                                  <span className="sudex-rail-folder-icon" aria-hidden="true">
                                    {showOpenFolderIcon ? (
                                      <FolderOpen size={13} strokeWidth={1.7} />
                                    ) : (
                                      <Folder size={13} strokeWidth={1.7} />
                                    )}
                                  </span>
                                  <span className="sudex-rail-group-title">{group.label}</span>
                                </button>
                                <span className="sudex-rail-group-add">
                                  <Tooltip content={`在 ${group.label} 中新建对话`} side="right">
                                    <IconButton
                                      icon={<Plus size={13} strokeWidth={1.8} />}
                                      size="xs"
                                      variant="ghost"
                                      label={`在 ${group.label} 中新建对话`}
                                      onClick={() => void handleGroupNewThread(group.rootPath)}
                                      data-testid={`sudex-rail-group-new-${group.label}`}
                                    />
                                  </Tooltip>
                                </span>
                              </div>
                            </ContextMenu>

                            {!isGroupCollapsed && group.threads.length > 0 ? (
                              <div className="sudex-rail-group-items">
                                {displayedThreads.map((th) => {
                                  const isActive =
                                    activeView === 'chat' && th.id === activeThreadId;
                                  const isPinned = pinnedSet.has(th.id);
                                  return (
                                    <ContextMenu
                                      key={th.id}
                                      items={[
                                        {
                                          id: 'pin-thread',
                                          label: isPinned ? '取消置顶' : '置顶对话',
                                          icon: <Pin size={13} strokeWidth={1.7} />,
                                          onSelect: () => togglePinThread(th.id),
                                        },
                                        {
                                          id: 'delete-thread',
                                          label: '删除对话',
                                          icon: <Trash2 size={13} strokeWidth={1.7} />,
                                          tone: 'danger',
                                          onSelect: () => void handleDeleteRailThread(th),
                                        },
                                      ]}
                                    >
                                      <div
                                        className="sudex-rail-item"
                                        data-active={isActive ? 'true' : undefined}
                                      >
                                        <NavItem
                                          compact
                                          active={isActive}
                                          label={th.title}
                                          trailing={
                                            <span className="sudex-rail-time">
                                              {formatCompactTime(th.updatedAt)}
                                            </span>
                                          }
                                          title={th.title}
                                          onClick={() => void handleSelectRailThread(th)}
                                          data-testid={`sudex-rail-thread-${th.id}`}
                                        />
                                      </div>
                                    </ContextMenu>
                                  );
                                })}
                                {hiddenCount > 0 ? (
                                  <button
                                    type="button"
                                    className="sudex-rail-expand-more"
                                    onClick={() =>
                                      setExpandedLongGroups((prev) => ({
                                        ...prev,
                                        [group.key]: true,
                                      }))
                                    }
                                  >
                                    {`展开显示 (${hiddenCount})`}
                                  </button>
                                ) : isExpandedAll &&
                                  group.threads.length > PROJECT_THREAD_PREVIEW_LIMIT ? (
                                  <button
                                    type="button"
                                    className="sudex-rail-expand-more"
                                    onClick={() =>
                                      setExpandedLongGroups((prev) => ({
                                        ...prev,
                                        [group.key]: false,
                                      }))
                                    }
                                  >
                                    收起显示
                                  </button>
                                ) : null}
                              </div>
                            ) : null}
                          </section>
                        );
                      })}
                    </div>
                  )}
                </div>

                {recentGeneralThreads.length > 0 ? (
                  <section
                    className="sudex-rail-section"
                    data-testid="sudex-rail-group-general"
                  >
                    <div className="sudex-rail-section-row">
                      <span className="sudex-rail-section-label">最近</span>
                      <span className="sudex-rail-group-add">
                        <Tooltip content="新建通用对话" side="right">
                          <IconButton
                            icon={<Plus size={13} strokeWidth={1.8} />}
                            size="xs"
                            variant="ghost"
                            label="新建通用对话"
                            onClick={() => void handleGroupNewThread(null)}
                            data-testid="sudex-rail-group-new-general"
                          />
                        </Tooltip>
                      </span>
                    </div>
                    <div className="sudex-rail-recent-items">
                      {recentGeneralThreads.map((th) => {
                        const isActive = activeView === 'chat' && th.id === activeThreadId;
                        const isPinned = pinnedSet.has(th.id);
                        return (
                          <ContextMenu
                            key={th.id}
                            items={[
                              {
                                id: 'pin-thread',
                                label: isPinned ? '取消置顶' : '置顶对话',
                                icon: <Pin size={13} strokeWidth={1.7} />,
                                onSelect: () => togglePinThread(th.id),
                              },
                              {
                                id: 'delete-thread',
                                label: '删除对话',
                                icon: <Trash2 size={13} strokeWidth={1.7} />,
                                tone: 'danger',
                                onSelect: () => void handleDeleteRailThread(th),
                              },
                            ]}
                          >
                            <div
                              className="sudex-rail-item"
                              data-active={isActive ? 'true' : undefined}
                            >
                              <NavItem
                                compact
                                active={isActive}
                                label={th.title}
                                trailing={
                                  <span className="sudex-rail-time">
                                    {formatCompactTime(th.updatedAt)}
                                  </span>
                                }
                                title={th.title}
                                onClick={() => void handleSelectRailThread(th)}
                                data-testid={`sudex-rail-thread-${th.id}`}
                              />
                            </div>
                          </ContextMenu>
                        );
                      })}
                    </div>
                  </section>
                ) : null}
              </div>
            </aside>
          </div>
        ) : null}

        <div className="sudex-workspace-stage" data-testid="sudex-workspace-frame">
          <SuDexPanel
            client={client}
            presentation="workspace"
            view={activeView}
            onViewChange={navigateView}
            settingsTab={activeSettingsTab}
            onSettingsTabChange={setActiveSettingsTab}
            onRequestWorkspacePicker={() => {
              if (railCollapsed) {
                handleToggleRail(false);
              }
              setWsPopoverOpen(true);
            }}
            hideHeaderNavigation={!railCollapsed}
            onHeaderMouseDown={inTauri ? handleChromeMouseDown : undefined}
            windowControls={windowControlsNode}
            heroProjectSlot={heroProjectSelectorNode}
            headerLeading={
              railCollapsed ? (
                <Tooltip content="展开侧栏" side="bottom">
                  <IconButton
                    icon={<PanelLeft size={15} strokeWidth={1.7} />}
                    size="xs"
                    variant="ghost"
                    label="展开侧栏"
                    onClick={() => handleToggleRail(false)}
                    data-testid="sudex-sidebar-toggle"
                  />
                </Tooltip>
              ) : undefined
            }
            headerExtra={
              railCollapsed ? (
                <div className="sudex-collapsed-header-tools">
                  {activeView === 'chat' ? (
                    <div className="sudex-collapsed-ws-wrap">
                      {renderWorkspacePopover('topbar')}
                    </div>
                  ) : null}
                  <div className="sudex-rail-theme-wrap" data-testid="sudex-theme-toggle">
                    <ThemeModeToggle size="sm" />
                  </div>
                </div>
              ) : undefined
            }
            activeThreadId={activeThreadId}
            onActiveThreadChange={setActiveThreadId}
            onSelectThreadWorkspace={handleSelectThreadWorkspaceFromPanel}
            onThreadsChanged={handleThreadsChanged}
            onExtensionsSummaryChange={handleExtensionsSummaryChange}
            defaultScopeLabel=""
            defaultWorkspaceRoot={workspace.rootPath}
          />
        </div>
      </main>
    </div>
  );
}

export function App() {
  const client = React.useMemo(() => createDefaultDesktopClient(), []);

  const handleResolvedModeChange = React.useCallback((resolvedMode: ResolvedThemeMode) => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow()
      .setTheme(resolvedMode)
      .catch(() => {})
      .finally(() => {
        void invoke('sudex_window_ready').catch(() => {});
      });
  }, []);

  return (
    <ThemeProvider
      defaultPreset="paper"
      defaultMode="light"
      storageKey="sudex-theme-v2"
      onResolvedModeChange={handleResolvedModeChange}
    >
      <TooltipProvider>
        <ToastProvider>
          <DesktopShell client={client} />
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
