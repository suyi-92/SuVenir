import React from 'react';
import {
  ArrowLeft,
  AtSign,
  Blocks,
  Check,
  CheckSquare,
  ChevronDown,
  Clock,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  House,
  Keyboard,
  LayoutGrid,
  ListFilter,
  MessageSquareQuote,
  MoreHorizontal,
  PanelLeft,
  Pin,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Sun,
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
  type CustomizeTabKey,
  type ExtensionsCatalogSummary,
  type SettingsTabKey,
  type SuDexClient,
  type SuDexView,
  type ThreadSummary,
  type WorkspaceInfo,
} from '@sudex/ui';
import { createDefaultDesktopClient } from './tauriClient.ts';

type LayoutPreviewMode = 'workspace' | 'sidebar';

function isWorkspaceBusy(message: string) {
  return message.includes('正在运行或等待审批') || message.includes('正在执行上下文压缩或撤销修改');
}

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
  const [unreadThreadIds, setUnreadThreadIds] = React.useState<string[]>([]);
  const prevRunningTurnMapRef = React.useRef<Map<string, string | null>>(new Map());
  const [draftSessionSeq, setDraftSessionSeq] = React.useState<number>(0);
  const activeThreadIdRef = React.useRef<string | null>(activeThreadId);
  activeThreadIdRef.current = activeThreadId;
  const [activeView, setActiveView] = React.useState<SuDexView>('chat');
  const activeViewRef = React.useRef<SuDexView>(activeView);
  activeViewRef.current = activeView;
  const [activeSettingsTab, setActiveSettingsTab] = React.useState<SettingsTabKey>('models');
  const [activeCustomizeTab, setActiveCustomizeTab] = React.useState<CustomizeTabKey>('mcp');
  const [settingsSearchQuery, setSettingsSearchQuery] = React.useState('');
  const [customizeFilterOpen, setCustomizeFilterOpen] = React.useState(false);
  const [customizeSearchQuery, setCustomizeSearchQuery] = React.useState('');
  const [externalSelectedMcpId, setExternalSelectedMcpId] = React.useState<string | null>(null);
  const [extensionsCatalog, setExtensionsCatalog] = React.useState<ExtensionsCatalogSummary>({
    mcpServers: [],
    skills: [],
  });
  const [avatarPopoverOpen, setAvatarPopoverOpen] = React.useState(false);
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
  const [renamingRailThreadId, setRenamingRailThreadId] = React.useState<string | null>(null);
  const [renamingRailDraft, setRenamingRailDraft] = React.useState('');
  const [extensionsCount, setExtensionsCount] = React.useState<number>(0);
  const [workspace, setWorkspace] = React.useState<WorkspaceInfo>(EMPTY_WORKSPACE);
  const [draftWorkspaceOverride, setDraftWorkspaceOverride] = React.useState<string | null>();
  const draftRoot = draftWorkspaceOverride === undefined ? workspace.rootPath : draftWorkspaceOverride;
  const activeThread = threads.find((thread) => thread.id === activeThreadId);
  const pickerRoot = activeThread
    ? activeThread.worktreeBaseRoot ?? activeThread.workspaceRoot ?? null
    : activeThreadId ? workspace.rootPath : draftRoot;
  const activeWorkspaceKey = normalizeWorkspaceKey(pickerRoot);
  const pickerLabel = pickerRoot ? formatWorkspaceShortLabel(pickerRoot) : null;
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
    setAvatarPopoverOpen(false);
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

  const syncThreadCompletionTransitions = React.useCallback((list: ThreadSummary[]) => {
    const newlyCompletedIds: string[] = [];
    for (const th of list) {
      const hadPrev = prevRunningTurnMapRef.current.has(th.id);
      const prevRunning = prevRunningTurnMapRef.current.get(th.id) ?? null;
      const nextRunning = th.runningTurnId ?? null;
      prevRunningTurnMapRef.current.set(th.id, nextRunning);
      const isViewingNow =
        activeViewRef.current === 'chat' && activeThreadIdRef.current === th.id;
      if (
        hadPrev &&
        prevRunning !== null &&
        nextRunning === null &&
        !isViewingNow &&
        th.lastTurnStatus === 'completed'
      ) {
        newlyCompletedIds.push(th.id);
      }
    }
    if (newlyCompletedIds.length > 0) {
      setUnreadThreadIds((prev) => {
        const merged = new Set(prev);
        for (const id of newlyCompletedIds) merged.add(id);
        return [...merged];
      });
    }
  }, []);

  React.useEffect(() => {
    if (activeView === 'chat' && activeThreadId) {
      setUnreadThreadIds((prev) =>
        prev.includes(activeThreadId) ? prev.filter((id) => id !== activeThreadId) : prev,
      );
    }
  }, [activeThreadId, activeView]);

  const refreshThreads = React.useCallback(async () => {
    try {
      const list = await client.listThreads();
      syncThreadCompletionTransitions(list);
      setThreads(list);
    } catch {
      // Handled inside SuDexPanel notice
    }
  }, [client, syncThreadCompletionTransitions]);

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
        } else if (ev.payload.type === 'threadSummaryUpdated') {
          const updatedSummary = ev.payload.summary;
          syncThreadCompletionTransitions([updatedSummary]);
          setThreads((prev) => {
            const idx = prev.findIndex((t) => t.id === updatedSummary.id);
            if (idx >= 0) {
              return prev.map((t, i) => (i === idx ? updatedSummary : t));
            }
            return [updatedSummary, ...prev];
          });
        }
      },
    });
    return unsub;
  }, [client, refreshThreads]);

  const focusComposerInput = React.useCallback(() => {
    if (typeof document === 'undefined') return;
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="sudex-composer-input"]',
      );
      input?.focus();
    });
  }, []);

  const handleActiveThreadChange = React.useCallback(
    (nextId: string | null, target = activeThread ? pickerRoot : undefined) => {
      if (nextId === null && target !== undefined) setDraftWorkspaceOverride(target);
      setActiveThreadId(nextId);
    },
    [activeThread, pickerRoot],
  );

  const openDraft = React.useCallback((target?: string | null) => {
    handleActiveThreadChange(null, target);
    setDraftSessionSeq((seq) => seq + 1);
    navigateView('chat');
    focusComposerInput();
  }, [handleActiveThreadChange, navigateView, focusComposerInput]);

  const handleRailNewThread = () => openDraft();

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        openDraft();
      } else if (layoutMode === 'workspace' && e.key === ',') {
        e.preventDefault();
        setActiveSettingsTab('models');
        navigateView('settings');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [layoutMode, navigateView, openDraft]);

  const selectWorkspace = React.useCallback(async (root: string | null, newDraft = false) => {
    if (!client.setWorkspace) return;
    let targetRoot = root;
    try {
      const next = await client.setWorkspace({ rootPath: root });
      targetRoot = next.rootPath;
      setWorkspace(next);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isWorkspaceBusy(msg)) throw err;
      newDraft ||= activeThreadIdRef.current !== null;
      toast(root ? `草稿已关联 ${formatWorkspaceShortLabel(root)}，可并发发送` : '已切换为通用草稿，可并发发送', { tone: 'neutral' });
    }
    setWsDraftPath(targetRoot ?? '');
    if (newDraft || (activeThreadIdRef.current && normalizeWorkspaceKey(targetRoot) !== activeWorkspaceKey)) {
      openDraft(targetRoot);
    } else {
      setDraftWorkspaceOverride(targetRoot);
    }
  }, [client, activeWorkspaceKey, openDraft, toast]);

  const bindWorkspacePath = React.useCallback(
    async (targetPath: string | null) => {
      const root = targetPath?.trim() ?? null;
      if (root === '') return;
      setSavingWs(true);
      setWsError(null);
      try {
        await selectWorkspace(root);
        setWsPopoverOpen(false);
        releaseWorkspacePopoverFocus();
        focusComposerInput();
      } catch (err) {
        setWsDraftPath(root ?? '');
        setWsPopoverOpen(true);
        setWsError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingWs(false);
      }
    },
    [selectWorkspace, releaseWorkspacePopoverFocus, focusComposerInput],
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

  const handleClearWorkspace = React.useCallback(() => bindWorkspacePath(null), [bindWorkspacePath]);

  const recentWorkspaces = workspace.recentWorkspaces ?? [];
  const groupOrderRef = React.useRef<string[]>([]);
  const migratedLegacyPinsRef = React.useRef(false);

  React.useEffect(() => {
    if (migratedLegacyPinsRef.current || !client.setThreadPinned || threads.length === 0) {
      return;
    }
    migratedLegacyPinsRef.current = true;
    for (const legacyId of pinnedIds) {
      const target = threads.find((t) => t.id === legacyId);
      if (target && !target.pinned) {
        void client.setThreadPinned({ threadId: legacyId, pinned: true }).catch(() => {});
      }
    }
  }, [client, pinnedIds, threads]);

  const togglePinThread = React.useCallback(
    async (th: ThreadSummary) => {
      const currentlyPinned = Boolean(th.pinned) || pinnedIds.includes(th.id);
      const nextPinned = !currentlyPinned;
      setThreads((prev) =>
        prev.map((item) => (item.id === th.id ? { ...item, pinned: nextPinned } : item)),
      );
      setPinnedIds((prev) => {
        const next = nextPinned
          ? prev.includes(th.id)
            ? prev
            : [th.id, ...prev]
          : prev.filter((id) => id !== th.id);
        try {
          window.localStorage.setItem('sudex-pinned-threads-v1', JSON.stringify(next));
        } catch {
          // Ignore storage quota
        }
        return next;
      });
      if (client.setThreadPinned) {
        try {
          await client.setThreadPinned({ threadId: th.id, pinned: nextPinned });
          await refreshThreads();
        } catch (err) {
          toast(`置顶状态保存失败：${err instanceof Error ? err.message : String(err)}`, {
            tone: 'danger',
          });
          await refreshThreads();
        }
      }
    },
    [client, pinnedIds, refreshThreads, toast],
  );

  const visibleThreads = React.useMemo(() => {
    const base = threads.filter(
      (th) => Boolean(th.runningTurnId) || th.title.trim() !== '新对话',
    );
    const q = railFilterQuery.trim().toLowerCase();
    return base.filter((th) => {
      if (th.id === activeThreadId) return true;
      if (railProjectOnlyFilter) {
        const projectRoot = th.worktreeBaseRoot ?? th.workspaceRoot;
        if (normalizeWorkspaceKey(projectRoot) !== activeWorkspaceKey) {
          return false;
        }
      }
      if (q && !th.title.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [activeThreadId, activeWorkspaceKey, railFilterQuery, railProjectOnlyFilter, threads]);

  const pinnedSet = React.useMemo(() => {
    const next = new Set(pinnedIds);
    for (const th of threads) {
      if (th.pinned) {
        next.add(th.id);
      }
    }
    return next;
  }, [pinnedIds, threads]);
  const pinnedThreads = React.useMemo(
    () =>
      visibleThreads
        .filter((th) => Boolean(th.pinned) || pinnedSet.has(th.id))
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
    if (draftRoot) ensureProjectEntry(draftRoot);
    for (const recent of recentWorkspaces) {
      ensureProjectEntry(recent);
    }

    const generalList: ThreadSummary[] = [];
    for (const th of visibleThreads) {
      const isPinned = pinnedSet.has(th.id);
      const projectRoot = th.worktreeBaseRoot ?? th.workspaceRoot;
      const wsKey = normalizeWorkspaceKey(projectRoot);
      if (!wsKey || !projectRoot) {
        if (!isPinned) {
          generalList.push(th);
        }
        continue;
      }
      const entry = ensureProjectEntry(projectRoot);
      if (entry) {
        if (!isPinned) {
          entry.threads.push(th);
        }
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
    draftRoot,
    pinnedSet,
    recentWorkspaces,
    visibleThreads,
    workspace.displayName,
    workspace.rootPath,
  ]);

  const handleGroupNewThread = React.useCallback(
    async (groupRootPath: string | null) => {
      try {
        const effectiveRoot = normalizeWorkspaceDisplayPath(groupRootPath) || null;
        const targetKey = normalizeWorkspaceKey(effectiveRoot);
        await selectWorkspace(effectiveRoot, true);
        if (effectiveRoot && targetKey) {
          setCollapsedGroups((prev) => ({ ...prev, [targetKey]: false }));
        }
      } catch (err) {
        toast(
          `新建对话失败：${err instanceof Error ? err.message : String(err)}`,
          { tone: 'neutral' },
        );
      }
    },
    [selectWorkspace, toast],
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
      } catch (err) {
        toast(`删除会话失败：${err instanceof Error ? err.message : String(err)}`, {
          tone: 'danger',
        });
      }
    },
    [activeThreadId, client, refreshThreads, toast],
  );

  const railRenameOpenedAtRef = React.useRef(0);
  const railRenameInputRef = React.useRef<HTMLInputElement | null>(null);

  const commitRailRename = React.useCallback(
    async (th: ThreadSummary, rawDraft: string) => {
      const clean = rawDraft.trim().replace(/\s+/g, ' ');
      setRenamingRailThreadId(null);
      if (!clean || clean === th.title || !client.renameThread) {
        return;
      }
      try {
        const updated = await client.renameThread({ threadId: th.id, title: clean });
        setThreads((prev) => prev.map((item) => (item.id === th.id ? updated : item)));
        await refreshThreads();
      } catch (err) {
        toast(`重命名会话失败：${err instanceof Error ? err.message : String(err)}`, {
          tone: 'danger',
        });
      }
    },
    [client, refreshThreads, toast],
  );

  const syncWorkspaceForThread = React.useCallback(
    async (threadWorkspaceRoot: string | null | undefined, reqSeq: number) => {
      const targetRoot = normalizeWorkspaceDisplayPath(threadWorkspaceRoot) || null;
      const targetKey = normalizeWorkspaceKey(targetRoot);
      if (targetKey === normalizeWorkspaceKey(workspace.rootPath) || !client.setWorkspace) {
        return;
      }
      const hasRunning = threads.some((item) => Boolean(item.runningTurnId));
      if (hasRunning) {
        if (targetRoot) {
          toast('已按会话工作区打开，可与后台对话并发操作', {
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
        toast(
          isWorkspaceBusy(msg)
            ? '已按会话工作区打开，可与后台对话并发操作'
            : `目录不可用，已以只读方式打开历史会话（${msg}）`,
          { tone: 'neutral' },
        );
      }
    },
    [workspace.rootPath, client, threads, toast],
  );

  const handleSelectRailThread = React.useCallback(
    async (th: ThreadSummary) => {
      const reqSeq = ++selectSeqRef.current;
      const capturedViewSeq = viewSeqRef.current;
      await syncWorkspaceForThread(th.worktreeBaseRoot ?? th.workspaceRoot, reqSeq);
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

  const renderRailThreadTrailing = React.useCallback((th: ThreadSummary) => {
    const qCount = th.queuedCount ?? 0;
    if (th.hasPendingApproval) {
      return (
        <span
          className="sudex-rail-status-pill"
          data-status="approval"
          title="等待人工审批确认"
          data-testid="sudex-rail-status-approval"
        >
          <span className="sudex-rail-status-dot" data-status="approval" aria-hidden="true" />
          <span>{qCount > 0 ? `待批 +${qCount}` : '待批'}</span>
        </span>
      );
    }
    if (th.runningTurnId) {
      return (
        <span
          className="sudex-rail-status-inline"
          title={qCount > 0 ? `运行中（排队 ${qCount} 条）` : '运行中'}
          data-testid="sudex-rail-status-running"
        >
          <span className="sudex-rail-spinner" aria-hidden="true" />
          {qCount > 0 ? (
            <span className="sudex-rail-queue-badge" data-testid="sudex-rail-status-queued">
              {`+${qCount}`}
            </span>
          ) : null}
        </span>
      );
    }
    if (th.lastTurnStatus === 'failed') {
      return (
        <span className="sudex-rail-status-inline" title="上一轮执行失败">
          <span
            className="sudex-rail-status-dot"
            data-status="failed"
            data-testid="sudex-rail-status-failed"
            aria-label="上一轮失败"
          />
          <span className="sudex-rail-time">{formatCompactTime(th.updatedAt)}</span>
        </span>
      );
    }
    const isUnread = unreadThreadIds.includes(th.id);
    if (th.worktreeBranch) {
      return (
        <span
          className="sudex-rail-status-inline"
          title={`独立 Worktree 分支：${th.worktreeBranch}`}
        >
          {isUnread ? (
            <span
              className="sudex-rail-status-dot"
              data-status="unread"
              data-testid="sudex-rail-unread-dot"
              aria-label="后台已完成未读"
            />
          ) : null}
          <span className="sudex-rail-wt-pill" data-testid="sudex-rail-worktree-pill">
            WT
          </span>
          <span className="sudex-rail-time">{formatCompactTime(th.updatedAt)}</span>
        </span>
      );
    }
    if (isUnread) {
      return (
        <span className="sudex-rail-status-inline" title="后台执行已完成">
          <span
            className="sudex-rail-status-dot"
            data-status="unread"
            data-testid="sudex-rail-unread-dot"
            aria-label="后台已完成未读"
          />
          <span className="sudex-rail-time">{formatCompactTime(th.updatedAt)}</span>
        </span>
      );
    }
    return <span className="sudex-rail-time">{formatCompactTime(th.updatedAt)}</span>;
  }, [unreadThreadIds]);

  const pendingCrossApprovalThreads = React.useMemo(
    () =>
      threads.filter(
        (th) =>
          Boolean(th.hasPendingApproval) &&
          (activeView !== 'chat' || th.id !== activeThreadId),
      ),
    [activeThreadId, activeView, threads],
  );

  const renderWorkspacePopover = (placement: 'rail' | 'topbar') => {
    if (!client.setWorkspace) return null;
    const isRail = placement === 'rail';
    const topbarLabel = pickerLabel
      ? `项目 · ${pickerLabel}`
      : '选择项目';

    const handleTriggerFocus = (e: React.FocusEvent<HTMLButtonElement>) => {
      if (suppressTriggerFocusRef.current) {
        suppressTriggerFocusRef.current = false;
        const el = e.currentTarget;
        queueMicrotask(() => {
          if (document.activeElement === el) {
            focusComposerInput();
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
          pickerLabel
            ? `添加或切换项目（当前：${pickerLabel}）`
            : '添加项目文件夹'
        }
        title={
          pickerRoot
            ? `当前项目：${pickerRoot}（点击添加或切换项目）`
            : '添加本地项目文件夹'
        }
        onFocus={handleTriggerFocus}
        data-testid="sudex-workspace-trigger"
      />
    ) : (
      <Button
        variant={pickerRoot ? 'secondary' : 'ghost'}
        size="sm"
        icon={<Folder size={14} strokeWidth={1.7} />}
        data-testid="sudex-workspace-trigger"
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
            setWsDraftPath(pickerRoot ?? '');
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
            {pickerRoot ? (
              <Inline gap={1} wrap>
                <Badge tone="positive">{`当前：${pickerLabel ?? '已关联'}`}</Badge>
                {pickerRoot === workspace.rootPath && workspace.isGitRepo ? (
                  <Badge tone="neutral">
                    <span className="sudex-rail-git-chip">
                      <GitBranch size={11} strokeWidth={1.7} aria-hidden="true" />
                      <span>Git</span>
                    </span>
                  </Badge>
                ) : null}
                {pickerRoot === workspace.rootPath && workspace.hasSukitSkill ? <Badge tone="accent">SuKit</Badge> : null}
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
              {pickerRoot ? (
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
                        normalizeWorkspaceKey(pickerRoot) === normalizeWorkspaceKey(recentPath);
                      return (
                        <NavItem
                          key={recentPath}
                          compact
                          active={isCurrent}
                          leading={<Folder size={13} strokeWidth={1.7} />}
                          label={formatWorkspaceShortLabel(recentPath)}
                          disabled={savingWs || pickingWs}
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
        icon: grp.key === normalizeWorkspaceKey(pickerRoot) ? (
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
    if (pickerRoot) {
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
    pickerRoot,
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
            pickerRoot ? (
              <FolderOpen size={14} strokeWidth={1.7} />
            ) : (
              <Folder size={14} strokeWidth={1.7} />
            )
          }
          trailingIcon={<ChevronDown size={13} strokeWidth={1.75} />}
          data-active={pickerRoot ? 'true' : undefined}
          data-testid="sudex-hero-project-selector"
        >
          {pickerLabel ?? '选择项目目录'}
        </Button>
      }
    />
  ) : null;

  const windowControlsNode = showFramelessWindowControls ? (
    <div
      className="sudex-win-controls"
      aria-label="窗口控制"
      data-no-drag="true"
      data-testid="sudex-win-controls"
    >
      <button
        type="button"
        className="sudex-win-btn"
        aria-label="最小化"
        onClick={handleMinimize}
        data-testid="sudex-win-minimize"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M1 5h8" stroke="currentColor" strokeWidth="1" shapeRendering="crispEdges" />
        </svg>
      </button>
      <button
        type="button"
        className="sudex-win-btn"
        aria-label={isMaximized ? '还原窗口' : '最大化'}
        onClick={handleToggleMaximize}
        data-testid="sudex-win-maximize"
      >
        {isMaximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path
              d="M3.5 3.5V1.5h5v5h-2"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
            <rect
              x="1.5"
              y="3.5"
              width="5"
              height="5"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <rect
              x="1.5"
              y="1.5"
              width="7"
              height="7"
              stroke="currentColor"
              strokeWidth="1"
              shapeRendering="crispEdges"
            />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="sudex-win-btn sudex-win-btn-close"
        aria-label="关闭窗口"
        onClick={handleCloseWindow}
        data-testid="sudex-win-close"
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path
            d="M1.5 1.5l7 7M8.5 1.5l-7 7"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  ) : undefined;

  const renderRailThreadItem = (th: ThreadSummary, inPinnedGroup = false) => {
    const isActive = activeView === 'chat' && th.id === activeThreadId;
    const isPinned = Boolean(th.pinned) || pinnedSet.has(th.id);
    const isRenaming = renamingRailThreadId === th.id;
    return (
      <ContextMenu
        key={inPinnedGroup ? `pin-${th.id}` : th.id}
        items={[
          ...(client.renameThread
            ? [
                {
                  id: 'rename-thread',
                  label: '重命名对话',
                  icon: <SquarePen size={13} strokeWidth={1.7} />,
                  onSelect: () => {
                    railRenameOpenedAtRef.current = performance.now();
                    setRenamingRailDraft(th.title);
                    setRenamingRailThreadId(th.id);
                    window.setTimeout(() => {
                      const el = railRenameInputRef.current;
                      if (el && document.activeElement !== el) {
                        el.focus();
                      }
                    }, 35);
                  },
                },
              ]
            : []),
          {
            id: 'pin-thread',
            label: isPinned ? '取消置顶' : '置顶对话',
            icon: <Pin size={13} strokeWidth={1.7} />,
            onSelect: () => void togglePinThread(th),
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
          data-pinned={isPinned ? 'true' : undefined}
        >
          {isRenaming ? (
            <div className="sudex-rail-rename-wrap">
              <input
                ref={railRenameInputRef}
                type="text"
                className="sudex-rail-rename-input"
                aria-label="重命名对话标题"
                value={renamingRailDraft}
                autoFocus
                maxLength={80}
                onChange={(e) => setRenamingRailDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    void commitRailRename(th, renamingRailDraft);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setRenamingRailThreadId(null);
                  }
                }}
                onBlur={() => {
                  if (performance.now() - railRenameOpenedAtRef.current < 220) {
                    requestAnimationFrame(() => {
                      railRenameInputRef.current?.focus();
                    });
                    return;
                  }
                  void commitRailRename(th, renamingRailDraft);
                }}
                data-testid="sudex-rail-rename-input"
              />
            </div>
          ) : (
            <>
              <NavItem
                compact
                active={isActive}
                label={th.title}
                trailing={renderRailThreadTrailing(th)}
                onClick={() => void handleSelectRailThread(th)}
                data-testid={
                  inPinnedGroup ? `sudex-rail-pinned-thread-${th.id}` : `sudex-rail-thread-${th.id}`
                }
              />
              <Tooltip content={isPinned ? '取消置顶' : '置顶对话'} side="top">
                <button
                  type="button"
                  className="sudex-rail-pin-btn"
                  data-pinned={isPinned ? 'true' : undefined}
                  aria-label={isPinned ? `取消置顶 ${th.title}` : `置顶对话 ${th.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void togglePinThread(th);
                  }}
                  data-testid={inPinnedGroup ? `sudex-rail-unpin-${th.id}` : `sudex-rail-pin-${th.id}`}
                >
                  <Pin size={12} strokeWidth={1.85} />
                </button>
              </Tooltip>
            </>
          )}
        </div>
      </ContextMenu>
    );
  };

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
              draftSessionSeq={draftSessionSeq}
              onActiveThreadChange={handleActiveThreadChange}
              onSelectThreadWorkspace={handleSelectThreadWorkspaceFromPanel}
              onThreadsChanged={handleThreadsChanged}
              defaultScopeLabel={pickerLabel ? `@${pickerLabel}` : ''}
              defaultWorkspaceRoot={pickerRoot}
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
                    icon={<PanelLeft size={17.5} strokeWidth={1.75} />}
                    size="sm"
                    variant="ghost"
                    className="sudex-activity-btn"
                    label="收起侧栏"
                    onClick={() => handleToggleRail(true)}
                    data-testid="sudex-sidebar-toggle"
                  />
                </Tooltip>
              </div>

              <div className="sudex-activity-stack">
                <Tooltip content="对话工作台" side="right">
                  <IconButton
                    icon={<House size={18} strokeWidth={1.8} />}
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
                    icon={<Clock size={18} strokeWidth={1.75} />}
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
                <Tooltip content="技能 (Skills)" side="right">
                  <IconButton
                    icon={<CheckSquare size={18} strokeWidth={1.75} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'customize' && activeCustomizeTab === 'skills'}
                    className="sudex-activity-btn"
                    label="技能 (Skills)"
                    onClick={() => {
                      setActiveCustomizeTab('skills');
                      navigateView('customize');
                    }}
                    data-testid="sudex-activity-skills"
                  />
                </Tooltip>
                <Tooltip content="插件 (MCP)" side="right">
                  <IconButton
                    icon={<Blocks size={18} strokeWidth={1.75} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'customize' && activeCustomizeTab === 'mcp'}
                    className="sudex-activity-btn"
                    label="插件 (MCP)"
                    onClick={() => {
                      setActiveCustomizeTab('mcp');
                      navigateView('customize');
                    }}
                    data-testid="sudex-activity-mcp"
                  />
                </Tooltip>
                <DropdownMenu
                  side="right"
                  align="start"
                  tooltip="更多快捷操作"
                  trigger={
                    <IconButton
                      icon={<MoreHorizontal size={18} strokeWidth={1.8} />}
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
                      icon: <SquarePen size={14} strokeWidth={1.75} />,
                      onSelect: () => void handleRailNewThread(),
                    },
                    {
                      id: 'act-add-ws',
                      label: '添加或切换项目…',
                      icon: <Folder size={14} strokeWidth={1.75} />,
                      onSelect: () => setWsPopoverOpen(true),
                    },
                    {
                      id: 'act-prompts',
                      label: '个性化与提示词…',
                      icon: <MessageSquareQuote size={14} strokeWidth={1.75} />,
                      onSelect: () => {
                        setActiveSettingsTab('prompts');
                        navigateView('settings');
                      },
                    },
                    {
                      id: 'act-appearance',
                      label: '外观与主题…',
                      icon: <Sun size={14} strokeWidth={1.75} />,
                      onSelect: () => {
                        setActiveSettingsTab('appearance');
                        navigateView('settings');
                      },
                    },
                  ]}
                />
                <Tooltip content="切换项目目录" side="right">
                  <IconButton
                    icon={<GitBranch size={18} strokeWidth={1.75} />}
                    size="sm"
                    variant="ghost"
                    active={wsPopoverOpen}
                    className="sudex-activity-btn"
                    label="切换项目目录"
                    onClick={() => setWsPopoverOpen((v) => !v)}
                    data-testid="sudex-activity-projects"
                  />
                </Tooltip>
                <Tooltip content="自定义插件与技能" side="right">
                  <IconButton
                    icon={<LayoutGrid size={18} strokeWidth={1.75} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'customize'}
                    className="sudex-activity-btn"
                    label="自定义插件与技能"
                    onClick={() => {
                      setActiveCustomizeTab('mcp');
                      navigateView('customize');
                    }}
                    data-testid="sudex-activity-customize"
                  />
                </Tooltip>
              </div>

              <div className="sudex-activity-bottom">
                <div className="sudex-rail-theme-wrap" data-testid="sudex-theme-toggle">
                  <ThemeModeToggle size="sm" />
                </div>
                <Tooltip
                  content={
                    extensionsCount > 0 ? `设置 (Ctrl+, · 已启用 ${extensionsCount} 项扩展)` : '设置 (Ctrl+,)'
                  }
                  side="right"
                >
                  <IconButton
                    icon={<Settings size={18.5} strokeWidth={1.75} />}
                    size="sm"
                    variant="ghost"
                    active={activeView === 'settings'}
                    className="sudex-activity-btn"
                    label="设置"
                    onClick={() => {
                      if (activeView === 'settings') {
                        navigateView('chat');
                      } else {
                        if (activeSettingsTab === 'skills' || activeSettingsTab === 'mcp') {
                          setActiveSettingsTab('models');
                        }
                        navigateView('settings');
                      }
                    }}
                    data-testid="sudex-settings-btn"
                  />
                </Tooltip>
                <Popover
                  open={avatarPopoverOpen}
                  onOpenChange={setAvatarPopoverOpen}
                  side="top"
                  align="start"
                  trigger={
                    <button
                      type="button"
                      className="sudex-activity-avatar"
                      aria-label="工作台与偏好菜单"
                      data-testid="sudex-activity-appearance"
                    >
                      <img src="/sudex.png" alt="" width={20} height={20} />
                    </button>
                  }
                >
                  <div className="sudex-avatar-menu" data-testid="sudex-avatar-menu">
                    <div className="sudex-avatar-menu-head">
                      <img src="/sudex.png" alt="" width={26} height={26} />
                      <div className="sudex-avatar-menu-id">
                        <span className="sudex-avatar-menu-name">SuDex</span>
                        <span className="sudex-avatar-menu-sub">
                          {workspace.displayName ? `工作区 · ${workspace.displayName}` : '本地桌面智能工作台'}
                        </span>
                      </div>
                    </div>
                    <div className="sudex-avatar-menu-sep" role="separator" />
                    <button
                      type="button"
                      className="sudex-avatar-menu-item"
                      onClick={() => {
                        setAvatarPopoverOpen(false);
                        setActiveSettingsTab('appearance');
                        navigateView('settings');
                      }}
                    >
                      <Sun size={15} strokeWidth={1.75} />
                      <span>外观</span>
                    </button>
                    <button
                      type="button"
                      className="sudex-avatar-menu-item"
                      onClick={() => {
                        setAvatarPopoverOpen(false);
                        setActiveSettingsTab('prompts');
                        navigateView('settings');
                      }}
                    >
                      <MessageSquareQuote size={15} strokeWidth={1.75} />
                      <span>个性化</span>
                    </button>
                    <button
                      type="button"
                      className="sudex-avatar-menu-item"
                      onClick={() => {
                        setAvatarPopoverOpen(false);
                        setActiveCustomizeTab('mcp');
                        navigateView('customize');
                      }}
                    >
                      <Blocks size={15} strokeWidth={1.75} />
                      <span>插件与技能</span>
                    </button>
                    <button
                      type="button"
                      className="sudex-avatar-menu-item"
                      onClick={() => {
                        setAvatarPopoverOpen(false);
                        setActiveSettingsTab('shortcuts');
                        navigateView('settings');
                      }}
                    >
                      <Keyboard size={15} strokeWidth={1.75} />
                      <span>键盘快捷键</span>
                    </button>
                    <div className="sudex-avatar-menu-sep" role="separator" />
                    <button
                      type="button"
                      className="sudex-avatar-menu-item"
                      onClick={() => {
                        setAvatarPopoverOpen(false);
                        setActiveSettingsTab('models');
                        navigateView('settings');
                      }}
                    >
                      <Settings size={15} strokeWidth={1.75} />
                      <span>设置</span>
                      <span className="sudex-avatar-menu-kbd">Ctrl+,</span>
                    </button>
                  </div>
                </Popover>
              </div>
            </nav>

            {activeView === 'settings' ? (
              <aside
                className="sudex-thread-rail sudex-settings-rail"
                aria-label="设置导航"
                data-testid="sudex-settings-rail"
              >
                <div
                  className="sudex-rail-header"
                  onMouseDown={inTauri ? handleChromeMouseDown : undefined}
                >
                  <div className="sudex-rail-brand">
                    <span className="sudex-rail-brand-name">设置</span>
                  </div>
                  <div className="sudex-rail-header-tools">
                    <Tooltip content="返回对话" side="bottom">
                      <IconButton
                        icon={<ArrowLeft size={16} strokeWidth={1.8} />}
                        size="sm"
                        variant="ghost"
                        label="返回对话"
                        onClick={() => navigateView('chat')}
                        data-testid="sudex-back-to-chat"
                      />
                    </Tooltip>
                  </div>
                </div>

                <div className="sudex-rail-search-pill-wrap">
                  <div className="sudex-rail-search-pill">
                    <Search size={14} strokeWidth={1.75} aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="搜索设置"
                      placeholder="搜索"
                      value={settingsSearchQuery}
                      onChange={(e) => setSettingsSearchQuery(e.target.value)}
                    />
                    {settingsSearchQuery ? (
                      <button
                        type="button"
                        aria-label="清空设置搜索"
                        onClick={() => setSettingsSearchQuery('')}
                      >
                        <X size={12} strokeWidth={1.8} />
                      </button>
                    ) : null}
                  </div>
                </div>

                <div
                  className="sudex-rail-list sk-scroll"
                  role="tablist"
                  aria-label="设置分类"
                  data-testid="sudex-settings-tabs"
                >
                  {[
                    {
                      groupLabel: '连接与模型',
                      items: [
                        {
                          key: 'models' as SettingsTabKey,
                          label: '模型与 API',
                          keywords: 'api key baseurl openai claude ollama codex 模型 密钥 服务商',
                          icon: <SlidersHorizontal size={16} strokeWidth={1.75} />,
                        },
                      ],
                    },
                    {
                      groupLabel: '应用',
                      items: [
                        {
                          key: 'general' as SettingsTabKey,
                          label: '常规',
                          keywords: '常规 审批 思考 强度 工作区 目录 general',
                          icon: <Settings size={16} strokeWidth={1.75} />,
                        },
                        {
                          key: 'appearance' as SettingsTabKey,
                          label: '外观',
                          keywords: '外观 主题 浅色 深色 纯白 纸墨 theme dark light',
                          icon: <Sun size={16} strokeWidth={1.75} />,
                        },
                        {
                          key: 'prompts' as SettingsTabKey,
                          label: '个性化',
                          keywords: '个性化 提示词 预设 系统角色 prompts',
                          icon: <MessageSquareQuote size={16} strokeWidth={1.75} />,
                        },
                        {
                          key: 'shortcuts' as SettingsTabKey,
                          label: '键盘快捷键',
                          keywords: '快捷键 键盘 enter ctrl esc shortcuts',
                          icon: <Keyboard size={16} strokeWidth={1.75} />,
                        },
                      ],
                    },
                  ].map((group) => {
                    const q = settingsSearchQuery.trim().toLowerCase();
                    const matched = q
                      ? group.items.filter(
                          (it) =>
                            it.label.toLowerCase().includes(q) ||
                            it.keywords.toLowerCase().includes(q),
                        )
                      : group.items;
                    if (matched.length === 0) return null;
                    return (
                      <section key={group.groupLabel} className="sudex-rail-section">
                        <div className="sudex-rail-section-row">
                          <span className="sudex-rail-section-label">{group.groupLabel}</span>
                        </div>
                        <div className="sudex-rail-recent-items">
                          {matched.map((item) => {
                            const isActive = activeSettingsTab === item.key;
                            return (
                              <button
                                key={item.key}
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                className="sudex-rail-nav-pill"
                                data-active={isActive ? 'true' : undefined}
                                onClick={() => setActiveSettingsTab(item.key)}
                                data-testid={`sudex-settings-nav-${item.key}`}
                              >
                                <span className="sudex-rail-nav-pill-icon" aria-hidden="true">
                                  {item.icon}
                                </span>
                                <span className="sudex-rail-nav-pill-label">{item.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}

                  {!settingsSearchQuery.trim() ||
                  '历史对话与搜索归档记录'.includes(settingsSearchQuery.trim().toLowerCase()) ? (
                    <section className="sudex-rail-section">
                      <div className="sudex-rail-section-row">
                        <span className="sudex-rail-section-label">数据与历史</span>
                      </div>
                      <div className="sudex-rail-recent-items">
                        <button
                          type="button"
                          className="sudex-rail-nav-pill"
                          onClick={() => navigateView('history')}
                        >
                          <span className="sudex-rail-nav-pill-icon" aria-hidden="true">
                            <Clock size={16} strokeWidth={1.75} />
                          </span>
                          <span className="sudex-rail-nav-pill-label">历史对话管理</span>
                        </button>
                      </div>
                    </section>
                  ) : null}
                </div>
              </aside>
            ) : activeView === 'customize' ? (
              <aside
                className="sudex-thread-rail sudex-customize-rail"
                aria-label="自定义导航"
                data-testid="sudex-customize-rail"
              >
                <div
                  className="sudex-rail-header"
                  onMouseDown={inTauri ? handleChromeMouseDown : undefined}
                >
                  <div className="sudex-rail-brand">
                    <span className="sudex-rail-brand-name">自定义</span>
                  </div>
                  <div className="sudex-rail-header-tools">
                    <Tooltip content="筛选已安装项" side="bottom">
                      <IconButton
                        icon={<Search size={15.5} strokeWidth={1.75} />}
                        size="sm"
                        variant="ghost"
                        active={customizeFilterOpen}
                        label="筛选已安装项"
                        onClick={() => {
                          setCustomizeFilterOpen((v) => {
                            if (v) setCustomizeSearchQuery('');
                            return !v;
                          });
                        }}
                      />
                    </Tooltip>
                    <Tooltip content="返回对话" side="bottom">
                      <IconButton
                        icon={<ArrowLeft size={16} strokeWidth={1.8} />}
                        size="sm"
                        variant="ghost"
                        label="返回对话"
                        onClick={() => navigateView('chat')}
                        data-testid="sudex-back-to-chat"
                      />
                    </Tooltip>
                  </div>
                </div>

                {customizeFilterOpen ? (
                  <div className="sudex-rail-search-pill-wrap">
                    <div className="sudex-rail-search-pill">
                      <Search size={14} strokeWidth={1.75} aria-hidden="true" />
                      <input
                        type="search"
                        aria-label="筛选已安装扩展"
                        placeholder="筛选已安装…"
                        value={customizeSearchQuery}
                        autoFocus
                        onChange={(e) => setCustomizeSearchQuery(e.target.value)}
                      />
                      {customizeSearchQuery ? (
                        <button
                          type="button"
                          aria-label="清空筛选"
                          onClick={() => setCustomizeSearchQuery('')}
                        >
                          <X size={12} strokeWidth={1.8} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <div
                  className="sudex-rail-actions"
                  role="tablist"
                  aria-label="自定义扩展分类"
                  data-testid="sudex-customize-tabs"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeCustomizeTab === 'mcp'}
                    className="sudex-rail-nav-pill"
                    data-active={activeCustomizeTab === 'mcp' ? 'true' : undefined}
                    onClick={() => setActiveCustomizeTab('mcp')}
                    data-testid="sudex-customize-tab-mcp"
                  >
                    <span className="sudex-rail-nav-pill-icon" aria-hidden="true">
                      <AtSign size={16} strokeWidth={1.75} />
                    </span>
                    <span className="sudex-rail-nav-pill-label">插件</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeCustomizeTab === 'skills'}
                    className="sudex-rail-nav-pill"
                    data-active={activeCustomizeTab === 'skills' ? 'true' : undefined}
                    onClick={() => setActiveCustomizeTab('skills')}
                    data-testid="sudex-customize-tab-skills"
                  >
                    <span className="sudex-rail-nav-pill-icon" aria-hidden="true">
                      <Sparkles size={16} strokeWidth={1.75} />
                    </span>
                    <span className="sudex-rail-nav-pill-label">技能</span>
                  </button>
                </div>

                <div className="sudex-rail-list sk-scroll">
                  <section className="sudex-rail-section">
                    <div className="sudex-rail-section-row">
                      <span className="sudex-rail-section-label">已安装</span>
                    </div>
                    <div className="sudex-rail-recent-items">
                      {activeCustomizeTab === 'mcp' ? (
                        extensionsCatalog.mcpServers.filter((s) =>
                          s.name.toLowerCase().includes(customizeSearchQuery.trim().toLowerCase()),
                        ).length > 0 ? (
                          extensionsCatalog.mcpServers
                            .filter((s) =>
                              s.name
                                .toLowerCase()
                                .includes(customizeSearchQuery.trim().toLowerCase()),
                            )
                            .map((srv) => (
                              <button
                                key={srv.id}
                                type="button"
                                className="sudex-rail-nav-pill"
                                onClick={() => setExternalSelectedMcpId(srv.id)}
                                data-testid={`sudex-customize-installed-mcp-${srv.id}`}
                              >
                                <span className="sudex-rail-nav-pill-icon" aria-hidden="true">
                                  <Blocks size={15.5} strokeWidth={1.75} />
                                </span>
                                <span className="sudex-rail-nav-pill-label">{srv.name}</span>
                              </button>
                            ))
                        ) : (
                          <div className="sudex-rail-installed-empty">暂无已配置插件</div>
                        )
                      ) : extensionsCatalog.skills.filter(
                          (s) =>
                            s.enabled &&
                            s.name
                              .toLowerCase()
                              .includes(customizeSearchQuery.trim().toLowerCase()),
                        ).length > 0 ? (
                        extensionsCatalog.skills
                          .filter(
                            (s) =>
                              s.enabled &&
                              s.name
                                .toLowerCase()
                                .includes(customizeSearchQuery.trim().toLowerCase()),
                          )
                          .map((sk) => (
                            <button
                              key={sk.id}
                              type="button"
                              className="sudex-rail-nav-pill"
                              onClick={() => {
                                const row = document.querySelector<HTMLElement>(
                                  `[data-testid="sudex-skill-row-${CSS.escape(sk.id)}"]`,
                                );
                                row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              }}
                            >
                              <span className="sudex-rail-nav-pill-icon" aria-hidden="true">
                                <Sparkles size={15.5} strokeWidth={1.75} />
                              </span>
                              <span className="sudex-rail-nav-pill-label">{sk.name}</span>
                            </button>
                          ))
                      ) : (
                        <div className="sudex-rail-installed-empty">暂无已启用技能</div>
                      )}
                    </div>
                  </section>
                </div>
              </aside>
            ) : (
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
                          icon={<ChevronDown size={13.5} strokeWidth={1.85} />}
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
                          icon: <SquarePen size={14} strokeWidth={1.75} />,
                          onSelect: () => void handleRailNewThread(),
                        },
                        {
                          id: 'brand-open-ws',
                          label: '添加或切换项目…',
                          icon: <Folder size={14} strokeWidth={1.75} />,
                          onSelect: () => setWsPopoverOpen(true),
                        },
                        {
                          id: 'brand-customize',
                          label: '自定义插件与技能…',
                          icon: <Blocks size={14} strokeWidth={1.75} />,
                          onSelect: () => {
                            setActiveCustomizeTab('mcp');
                            navigateView('customize');
                          },
                        },
                        {
                          id: 'brand-appearance',
                          label: '外观与主题…',
                          icon: <Sun size={14} strokeWidth={1.75} />,
                          onSelect: () => {
                            setActiveSettingsTab('appearance');
                            navigateView('settings');
                          },
                        },
                        {
                          id: 'brand-settings',
                          label: '模型与 API 设置…',
                          icon: <Settings size={14} strokeWidth={1.75} />,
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
                        icon={<ListFilter size={15.5} strokeWidth={1.75} />}
                        size="sm"
                        variant="ghost"
                        active={railProjectOnlyFilter}
                        label={railProjectOnlyFilter ? '显示全部会话' : '仅看当前项目会话'}
                        onClick={() => setRailProjectOnlyFilter((v) => !v)}
                        data-testid="sudex-rail-filter-btn"
                      />
                    </Tooltip>
                    <Tooltip content="筛选侧栏会话" side="bottom">
                      <IconButton
                        icon={<Search size={15.5} strokeWidth={1.75} />}
                        size="sm"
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
                    active={activeView === 'chat' && activeThreadId === null}
                    leading={<SquarePen size={16} strokeWidth={1.75} />}
                    label="新建对话"
                    onClick={handleRailNewThread}
                    data-testid="sudex-new-thread-btn"
                  />
                  <NavItem
                    compact
                    leading={<Sparkles size={16} strokeWidth={1.75} />}
                    label="插件与技能"
                    trailing={extensionsCount > 0 ? `${extensionsCount}` : undefined}
                    onClick={() => {
                      setActiveCustomizeTab('skills');
                      navigateView('customize');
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
                      {pinnedThreads.map((th) => renderRailThreadItem(th, true))}
                    </div>
                  </section>
                ) : null}

                <div className="sudex-rail-section">
                  <div className="sudex-rail-section-row">
                    <span className="sudex-rail-section-label">项目</span>
                    {renderWorkspacePopover('rail')}
                  </div>

                  {projectGroups.length === 0 ? (
                    <div
                      className="sudex-rail-installed-empty"
                      data-testid="sudex-rail-empty-projects"
                    >
                      空
                    </div>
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
                                  icon: <Plus size={14} strokeWidth={1.8} />,
                                  onSelect: () => void handleGroupNewThread(group.rootPath),
                                },
                                ...(group.isActiveWorkspace
                                  ? [
                                      {
                                        id: 'unlink-project',
                                        label: '不关联当前项目',
                                        icon: <X size={14} strokeWidth={1.75} />,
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
                                      <FolderOpen size={16} strokeWidth={1.75} />
                                    ) : (
                                      <Folder size={16} strokeWidth={1.75} />
                                    )}
                                  </span>
                                  <span className="sudex-rail-group-title">{group.label}</span>
                                </button>
                                <span className="sudex-rail-group-add">
                                  <Tooltip content={`在 ${group.label} 中新建对话`} side="right">
                                    <IconButton
                                      icon={<Plus size={14} strokeWidth={1.8} />}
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
                                {displayedThreads.map((th) => renderRailThreadItem(th))}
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
                    {recentGeneralThreads.map((th) => renderRailThreadItem(th))}
                  </div>
                </section>
              </div>
              </aside>
            )}
          </div>
        ) : null}

        <div className="sudex-workspace-stage" data-testid="sudex-workspace-frame">
          {pendingCrossApprovalThreads.length > 0 ? (
            <div
              className="sudex-cross-approval-banner"
              role="status"
              data-testid="sudex-cross-thread-approval-banner"
            >
              <div className="sudex-cross-approval-copy">
                <span
                  className="sudex-rail-status-dot"
                  data-status="approval"
                  aria-hidden="true"
                />
                <span className="sudex-cross-approval-text">
                  {pendingCrossApprovalThreads.length === 1
                    ? `后台对话「${pendingCrossApprovalThreads[0]!.title}」正在等待审批确认`
                    : `有 ${pendingCrossApprovalThreads.length} 个后台对话等待审批确认（含「${pendingCrossApprovalThreads[0]!.title}」）`}
                </span>
              </div>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => void handleSelectRailThread(pendingCrossApprovalThreads[0]!)}
                data-testid="sudex-cross-thread-approval-jump"
              >
                前往处理
              </Button>
            </div>
          ) : null}
          <SuDexPanel
            client={client}
            presentation="workspace"
            view={activeView}
            onViewChange={navigateView}
            settingsTab={activeSettingsTab}
            onSettingsTabChange={setActiveSettingsTab}
            customizeTab={activeCustomizeTab}
            onCustomizeTabChange={setActiveCustomizeTab}
            externalSelectedMcpId={externalSelectedMcpId}
            onExternalSelectMcpHandled={() => setExternalSelectedMcpId(null)}
            hideSubViewChrome={!railCollapsed}
            onExtensionsCatalogChange={setExtensionsCatalog}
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
                    icon={<PanelLeft size={17} strokeWidth={1.75} />}
                    size="sm"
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
            draftSessionSeq={draftSessionSeq}
            onActiveThreadChange={handleActiveThreadChange}
            onSelectThreadWorkspace={handleSelectThreadWorkspaceFromPanel}
            onThreadsChanged={handleThreadsChanged}
            onExtensionsSummaryChange={handleExtensionsSummaryChange}
            defaultScopeLabel=""
            defaultWorkspaceRoot={pickerRoot}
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
