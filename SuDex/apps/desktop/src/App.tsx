import React from 'react';
import {
  Badge,
  Button,
  Divider,
  IconButton,
  Inline,
  Notice,
  Popover,
  Stack,
  Text,
  TextField,
  ThemeProvider,
  ThemeToggle,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  useToast,
} from '@sukit/core';
import {
  formatWorkspaceShortLabel,
  normalizeWorkspaceDisplayPath,
  normalizeWorkspaceKey,
  SuDexPanel,
  type SuDexClient,
  type SuDexView,
  type ThreadSummary,
  type WorkspaceInfo,
} from '@sudex/ui';
import { createDefaultDesktopClient } from './tauriClient.ts';

type LayoutPreviewMode = 'workspace' | 'sidebar';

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
  rootPath: string | null;
  isGeneral: boolean;
  isActiveWorkspace: boolean;
  latestUpdatedAt: number;
  threads: ThreadSummary[];
}

function DesktopShell({ client }: { client: SuDexClient }) {
  const { toast } = useToast();
  const layoutMode: LayoutPreviewMode = React.useMemo(() => {
    if (typeof window !== 'undefined') {
      const mode = new URLSearchParams(window.location.search).get('mode');
      if (mode === 'sidebar') return 'sidebar';
    }
    return 'workspace';
  }, []);

  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(null);
  const [activeView, setActiveView] = React.useState<SuDexView>('chat');
  const [railCollapsed, setRailCollapsed] = React.useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 800 : false,
  );
  const [extensionsCount, setExtensionsCount] = React.useState<number>(0);
  const [workspace, setWorkspace] = React.useState<WorkspaceInfo>(EMPTY_WORKSPACE);
  const [wsPopoverOpen, setWsPopoverOpen] = React.useState(false);
  const [wsDraftPath, setWsDraftPath] = React.useState('');
  const [wsError, setWsError] = React.useState<string | null>(null);
  const [savingWs, setSavingWs] = React.useState(false);
  const [pickingWs, setPickingWs] = React.useState(false);
  const suppressTriggerFocusRef = React.useRef(false);
  const selectSeqRef = React.useRef(0);
  const viewSeqRef = React.useRef(0);
  const userCollapsedRef = React.useRef<boolean | null>(null);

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
        toast(`已绑定工作区 ${next.displayName ?? trimmed}`, { tone: 'positive' });
      } catch (err) {
        setWsError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingWs(false);
      }
    },
    [client, releaseWorkspacePopoverFocus, toast],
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
      toast('已解除工作区绑定', { tone: 'neutral' });
    } catch (err) {
      setWsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWs(false);
    }
  }, [client, releaseWorkspacePopoverFocus, toast]);

  const scopeLabel = workspace.displayName ? `@${workspace.displayName}` : '@工作区';
  const recentWorkspaces = workspace.recentWorkspaces ?? [];
  const activeWorkspaceKey = React.useMemo(
    () => normalizeWorkspaceKey(workspace.rootPath),
    [workspace.rootPath],
  );

  const railGroups = React.useMemo<WorkspaceThreadGroup[]>(() => {
    const map = new Map<string, WorkspaceThreadGroup>();

    if (workspace.rootPath && activeWorkspaceKey) {
      const normalizedActiveRoot = normalizeWorkspaceDisplayPath(workspace.rootPath);
      map.set(activeWorkspaceKey, {
        key: activeWorkspaceKey,
        label: workspace.displayName || formatWorkspaceShortLabel(normalizedActiveRoot),
        rootPath: normalizedActiveRoot,
        isGeneral: false,
        isActiveWorkspace: true,
        latestUpdatedAt: 0,
        threads: [],
      });
    }

    for (const th of threads) {
      const wsKey = normalizeWorkspaceKey(th.workspaceRoot);
      const groupKey = wsKey ?? '__general__';
      const existing = map.get(groupKey);
      if (existing) {
        existing.threads.push(th);
        if (th.updatedAt > existing.latestUpdatedAt) {
          existing.latestUpdatedAt = th.updatedAt;
        }
      } else {
        const isGeneral = wsKey === null;
        const rootPath = isGeneral
          ? null
          : normalizeWorkspaceDisplayPath(th.workspaceRoot) || null;
        map.set(groupKey, {
          key: groupKey,
          label: rootPath ? formatWorkspaceShortLabel(rootPath) : '通用对话',
          rootPath,
          isGeneral,
          isActiveWorkspace: Boolean(wsKey && activeWorkspaceKey && wsKey === activeWorkspaceKey),
          latestUpdatedAt: th.updatedAt,
          threads: [th],
        });
      }
    }

    const groups = [...map.values()];
    for (const g of groups) {
      g.threads.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    groups.sort((a, b) => {
      if (a.isActiveWorkspace !== b.isActiveWorkspace) {
        return a.isActiveWorkspace ? -1 : 1;
      }
      if (a.latestUpdatedAt !== b.latestUpdatedAt) {
        return b.latestUpdatedAt - a.latestUpdatedAt;
      }
      if (a.isGeneral !== b.isGeneral) {
        return a.isGeneral ? 1 : -1;
      }
      return a.label.localeCompare(b.label);
    });
    return groups;
  }, [activeWorkspaceKey, threads, workspace.displayName, workspace.rootPath]);

  const handleRailNewThread = React.useCallback(async () => {
    try {
      const created = await client.createThread({
        scopeLabel,
        workspaceRoot: workspace.rootPath ?? null,
      });
      setActiveThreadId(created.id);
      navigateView('chat');
      await refreshThreads();
    } catch (err) {
      toast(
        `新建对话失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: 'neutral' },
      );
    }
  }, [client, navigateView, refreshThreads, scopeLabel, toast, workspace.rootPath]);

  const handleGroupNewThread = React.useCallback(
    async (groupRootPath: string | null) => {
      try {
        let effectiveRoot = groupRootPath ? normalizeWorkspaceDisplayPath(groupRootPath) : null;
        const targetKey = normalizeWorkspaceKey(effectiveRoot);
        if (effectiveRoot && targetKey !== activeWorkspaceKey && client.setWorkspace) {
          try {
            const next = await client.setWorkspace({ rootPath: effectiveRoot });
            setWorkspace(next);
            setWsDraftPath(next.rootPath ?? '');
            effectiveRoot = next.rootPath
              ? normalizeWorkspaceDisplayPath(next.rootPath)
              : effectiveRoot;
          } catch (err) {
            toast(
              `无法切换至工作区目录：${err instanceof Error ? err.message : String(err)}`,
              { tone: 'neutral' },
            );
            return;
          }
        }
        const targetScope = effectiveRoot
          ? `@${formatWorkspaceShortLabel(effectiveRoot)}`
          : '@工作区';
        const created = await client.createThread({
          scopeLabel: targetScope,
          workspaceRoot: effectiveRoot ?? '',
        });
        setActiveThreadId(created.id);
        navigateView('chat');
        await refreshThreads();
      } catch (err) {
        toast(
          `新建对话失败：${err instanceof Error ? err.message : String(err)}`,
          { tone: 'neutral' },
        );
      }
    },
    [activeWorkspaceKey, client, navigateView, refreshThreads, toast],
  );

  const syncWorkspaceForThread = React.useCallback(
    async (threadWorkspaceRoot: string | null | undefined, reqSeq: number) => {
      const targetRoot = normalizeWorkspaceDisplayPath(threadWorkspaceRoot) || null;
      const targetKey = normalizeWorkspaceKey(targetRoot);
      if (!targetRoot || !targetKey || targetKey === activeWorkspaceKey || !client.setWorkspace) {
        return;
      }
      const hasRunning = threads.some((item) => Boolean(item.runningTurnId));
      if (hasRunning) {
        toast('当前有运行中对话，已保持原工作区并以只读方式浏览该会话', {
          tone: 'neutral',
        });
        return;
      }
      try {
        const next = await client.setWorkspace({ rootPath: targetRoot });
        if (selectSeqRef.current !== reqSeq) return;
        setWorkspace(next);
        setWsDraftPath(next.rootPath ?? '');
        toast(
          `已自动切换工作区至 ${next.displayName ?? formatWorkspaceShortLabel(targetRoot)}`,
          { tone: 'positive' },
        );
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
            ? `${msg}，已保持原工作区并以只读方式打开该会话`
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
    const triggerLabel = workspace.displayName
      ? `工作区 · ${workspace.displayName}`
      : '绑定工作区';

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

    const triggerNode = (
      <Button
        variant={workspace.rootPath ? 'secondary' : 'ghost'}
        size="sm"
        icon="folder"
        data-testid="sudex-workspace-trigger"
        title={workspace.rootPath ?? '绑定本地编码工作区'}
        onFocus={handleTriggerFocus}
      >
        {triggerLabel}
      </Button>
    );

    const popoverEl = (
      <Popover
        open={wsPopoverOpen}
        onOpenChange={(nextOpen) => {
          setWsPopoverOpen(nextOpen);
          if (nextOpen) {
            setWsError(null);
            setWsDraftPath(workspace.rootPath ?? '');
          }
        }}
        title="本地编码工作区"
        description="绑定本地工程目录后，SuDex 可检索代码、查阅 SuKit 规范并在审批后原子修改文件。"
        side={isRail ? 'top' : 'bottom'}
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
                <Badge tone="positive">已绑定</Badge>
                {workspace.isGitRepo ? <Badge tone="neutral">Git</Badge> : null}
                {workspace.hasSukitSkill ? (
                  <Badge tone="accent">SuKit Skill</Badge>
                ) : null}
                {workspace.hasSukitChecker ? (
                  <Badge tone="accent">UI 门禁</Badge>
                ) : null}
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
              label="本地工程目录路径"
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
                  icon="folder"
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
                绑定目录
              </Button>
              {workspace.rootPath ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={savingWs || pickingWs}
                  onClick={() => void handleClearWorkspace()}
                  data-testid="sudex-workspace-clear-btn"
                >
                  解除绑定
                </Button>
              ) : null}
            </Inline>

            {recentWorkspaces.length > 0 ? (
              <>
                <Divider />
                <Stack gap={2}>
                  <Text size="small" tone="muted">
                    最近打开
                  </Text>
                  <div
                    className="sudex-recent-ws-list ui-scroll-area"
                    data-testid="sudex-recent-workspaces"
                  >
                    {recentWorkspaces.map((recentPath, idx) => {
                      const isCurrent =
                        activeWorkspaceKey !== null &&
                        activeWorkspaceKey === normalizeWorkspaceKey(recentPath);
                      return (
                        <div
                          key={recentPath}
                          className="sudex-recent-ws-item"
                          data-active={isCurrent ? 'true' : undefined}
                        >
                          <Button
                            variant="ghost"
                            treatment="text"
                            icon="folder"
                            fullWidth
                            disabled={savingWs || pickingWs}
                            title={recentPath}
                            onClick={() => void bindWorkspacePath(recentPath)}
                            data-testid={`sudex-recent-ws-${idx}`}
                          >
                            {formatWorkspaceShortLabel(recentPath)}
                          </Button>
                        </div>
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

    if (!isRail) {
      return popoverEl;
    }

    return (
      <div className="sudex-rail-workspace-row">
        <div className="sudex-rail-workspace-main">{popoverEl}</div>
        {workspace.isGitRepo ? <Badge tone="neutral">Git</Badge> : null}
      </div>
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
            <ThemeToggle />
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
    >
      <main className="sudex-workspace-layout">
        {!railCollapsed ? (
          <aside className="sudex-thread-rail" aria-label="侧栏导航">
            <div className="sudex-rail-header">
              <div className="sudex-rail-brand">
                <img
                  src="/sudex.png"
                  alt=""
                  width={20}
                  height={20}
                  className="sudex-app-logo"
                />
                <span className="sudex-rail-brand-name">SuDex</span>
              </div>
              <Tooltip content="收起侧栏" side="right">
                <IconButton
                  icon="columns"
                  size="sm"
                  variant="ghost"
                  label="收起侧栏"
                  onClick={() => handleToggleRail(true)}
                  data-testid="sudex-sidebar-toggle"
                />
              </Tooltip>
            </div>

            <nav className="sudex-rail-actions" aria-label="主导航">
              <div className="sudex-rail-nav-row">
                <Button
                  variant="ghost"
                  size="sm"
                  icon="plus"
                  onClick={() => void handleRailNewThread()}
                  data-testid="sudex-new-thread-btn"
                >
                  新建对话
                </Button>
              </div>
              <div className="sudex-rail-nav-row">
                <Button
                  variant={activeView === 'history' ? 'secondary' : 'ghost'}
                  size="sm"
                  icon="search"
                  onClick={() =>
                    navigateView((cur) => (cur === 'history' ? 'chat' : 'history'))
                  }
                  data-testid="sudex-history-btn"
                >
                  历史与搜索
                </Button>
              </div>
            </nav>

            <div className="sudex-rail-list ui-scroll-area" data-testid="sudex-rail-list">
              {railGroups.map((group) => (
                <section
                  key={group.key}
                  className="sudex-rail-group"
                  data-active-workspace={group.isActiveWorkspace ? 'true' : undefined}
                  data-workspace-label={group.label}
                  data-testid={
                    group.isGeneral ? 'sudex-rail-group-general' : 'sudex-rail-group-project'
                  }
                >
                  <div className="sudex-rail-group-header">
                    <Tooltip
                      content={
                        group.rootPath
                          ? `${group.isActiveWorkspace ? '当前工作区 · ' : ''}${group.rootPath}`
                          : '未绑定工作区的通用对话'
                      }
                      side="right"
                    >
                      <span
                        className="sudex-rail-group-label-wrap"
                        title={group.rootPath ?? '通用对话'}
                      >
                        {group.isActiveWorkspace ? (
                          <span className="sudex-rail-active-dot" aria-hidden="true" />
                        ) : null}
                        <span className="sudex-rail-group-title">{group.label}</span>
                      </span>
                    </Tooltip>
                    <span className="sudex-rail-group-add">
                      <Tooltip
                        content={
                          group.rootPath ? `在 ${group.label} 中新建对话` : '新建通用对话'
                        }
                        side="right"
                      >
                        <IconButton
                          icon="plus"
                          size="sm"
                          variant="ghost"
                          label={
                            group.rootPath ? `在 ${group.label} 中新建对话` : '新建通用对话'
                          }
                          onClick={() => void handleGroupNewThread(group.rootPath)}
                          data-testid={`sudex-rail-group-new-${group.isGeneral ? 'general' : group.label}`}
                        />
                      </Tooltip>
                    </span>
                  </div>
                  <div className="sudex-rail-group-items">
                    {group.threads.length === 0 ? (
                      <div className="sudex-rail-empty">
                        <Text size="small" tone="muted">
                          暂无会话
                        </Text>
                      </div>
                    ) : (
                      group.threads.map((th) => {
                        const isActive = activeView === 'chat' && th.id === activeThreadId;
                        return (
                          <div
                            key={th.id}
                            className="sudex-rail-item"
                            data-active={isActive ? 'true' : undefined}
                          >
                            <Button
                              variant="ghost"
                              treatment="text"
                              fullWidth
                              title={th.title}
                              onClick={() => void handleSelectRailThread(th)}
                              data-testid={`sudex-rail-thread-${th.id}`}
                            >
                              {th.title}
                            </Button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              ))}
            </div>

            <footer className="sudex-rail-footer">
              {renderWorkspacePopover('rail')}
              <div className="sudex-rail-footer-tools">
                <div className="sudex-rail-settings-main">
                  <Button
                    variant={activeView === 'settings' ? 'secondary' : 'ghost'}
                    size="sm"
                    icon="settings"
                    onClick={() =>
                      navigateView((cur) => (cur === 'settings' ? 'chat' : 'settings'))
                    }
                    data-testid="sudex-settings-btn"
                  >
                    设置
                  </Button>
                  {extensionsCount > 0 ? (
                    <Badge tone="neutral">{extensionsCount}</Badge>
                  ) : null}
                </div>
                <div className="sudex-rail-theme-wrap" data-testid="sudex-theme-toggle">
                  <ThemeToggle />
                </div>
              </div>
            </footer>
          </aside>
        ) : null}

        <div className="sudex-workspace-stage" data-testid="sudex-workspace-frame">
          <SuDexPanel
            client={client}
            presentation="workspace"
            view={activeView}
            onViewChange={navigateView}
            hideHeaderNavigation={!railCollapsed}
            headerLeading={
              railCollapsed ? (
                <Tooltip content="展开侧栏" side="bottom">
                  <IconButton
                    icon="columns"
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
                  <div className="sudex-collapsed-ws-wrap">
                    {renderWorkspacePopover('topbar')}
                  </div>
                  <div className="sudex-rail-theme-wrap" data-testid="sudex-theme-toggle">
                    <ThemeToggle />
                  </div>
                </div>
              ) : undefined
            }
            activeThreadId={activeThreadId}
            onActiveThreadChange={setActiveThreadId}
            onSelectThreadWorkspace={handleSelectThreadWorkspaceFromPanel}
            onThreadsChanged={handleThreadsChanged}
            onExtensionsSummaryChange={handleExtensionsSummaryChange}
            defaultScopeLabel={scopeLabel}
            defaultWorkspaceRoot={workspace.rootPath}
          />
        </div>
      </main>
    </div>
  );
}

export function App() {
  const client = React.useMemo(() => createDefaultDesktopClient(), []);

  return (
    <ThemeProvider>
      <TooltipProvider>
        <ToastProvider>
          <DesktopShell client={client} />
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
