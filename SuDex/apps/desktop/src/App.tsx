import React from 'react';
import {
  Badge,
  Button,
  Divider,
  Inline,
  Notice,
  Popover,
  Stack,
  Text,
  TextField,
  ThemeProvider,
  ThemeToggle,
  ToastProvider,
  TooltipProvider,
  useToast,
} from '@sukit/core';
import {
  SuDexPanel,
  type SuDexClient,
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

function formatWorkspaceShortLabel(rawPath: string): string {
  const parts = rawPath.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? rawPath;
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
  const [workspace, setWorkspace] = React.useState<WorkspaceInfo>(EMPTY_WORKSPACE);
  const [wsPopoverOpen, setWsPopoverOpen] = React.useState(false);
  const [wsDraftPath, setWsDraftPath] = React.useState('');
  const [wsError, setWsError] = React.useState<string | null>(null);
  const [savingWs, setSavingWs] = React.useState(false);
  const [pickingWs, setPickingWs] = React.useState(false);
  const suppressTriggerFocusRef = React.useRef(false);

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

  const handleRailNewThread = React.useCallback(async () => {
    try {
      const created = await client.createThread({ scopeLabel });
      setActiveThreadId(created.id);
      await refreshThreads();
    } catch (err) {
      toast(
        `新建对话失败：${err instanceof Error ? err.message : String(err)}`,
        { tone: 'neutral' },
      );
    }
  }, [client, refreshThreads, scopeLabel, toast]);

  return (
    <div className="sudex-app-shell" data-layout-mode={layoutMode}>
      <header className="sudex-app-topbar">
        <div className="sudex-app-brand">
          <img
            src="/sudex.png"
            alt=""
            width={22}
            height={22}
            className="sudex-app-logo"
          />
          <Text size="label">SuDex</Text>
          {client.setWorkspace ? (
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
              side="bottom"
              align="start"
              trigger={
                <Button
                  variant={workspace.rootPath ? 'secondary' : 'ghost'}
                  size="sm"
                  icon="folder"
                  data-testid="sudex-workspace-trigger"
                  onFocus={(e) => {
                    if (suppressTriggerFocusRef.current) {
                      suppressTriggerFocusRef.current = false;
                      const el = e.currentTarget;
                      queueMicrotask(() => {
                        if (document.activeElement === el) {
                          el.blur();
                        }
                      });
                    }
                  }}
                >
                  {workspace.displayName
                    ? `工作区 · ${workspace.displayName}`
                    : '绑定工作区'}
                </Button>
              }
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
                              workspace.rootPath?.toLowerCase() === recentPath.toLowerCase();
                            return (
                              <div key={recentPath} className="sudex-recent-ws-item">
                                <Button
                                  variant={isCurrent ? 'secondary' : 'ghost'}
                                  size="sm"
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
          ) : null}
        </div>

        <div className="sudex-app-controls">
          <ThemeToggle />
        </div>
      </header>

      {layoutMode === 'workspace' ? (
        <main className="sudex-workspace-layout">
          <aside className="sudex-thread-rail" aria-label="最近会话">
            <div className="sudex-thread-rail-top">
              <Button
                variant="secondary"
                size="sm"
                icon="plus"
                fullWidth
                onClick={() => void handleRailNewThread()}
              >
                新建对话
              </Button>
            </div>
            <div className="sudex-rail-list ui-scroll-area">
              {threads.map((th) => {
                const isActive = th.id === activeThreadId;
                return (
                  <div
                    key={th.id}
                    className="sudex-rail-item"
                    data-active={isActive ? 'true' : undefined}
                  >
                    <Button
                      variant={isActive ? 'secondary' : 'ghost'}
                      size="sm"
                      fullWidth
                      onClick={() => setActiveThreadId(th.id)}
                    >
                      {th.title}
                    </Button>
                  </div>
                );
              })}
            </div>
          </aside>

          <div className="sudex-workspace-stage" data-testid="sudex-workspace-frame">
            <SuDexPanel
              client={client}
              presentation="workspace"
              activeThreadId={activeThreadId}
              onActiveThreadChange={setActiveThreadId}
              onThreadsChanged={handleThreadsChanged}
              defaultScopeLabel={scopeLabel}
            />
          </div>
        </main>
      ) : (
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
              onThreadsChanged={handleThreadsChanged}
              defaultScopeLabel={workspace.displayName ? `@${workspace.displayName}` : '@SuTerm'}
            />
          </div>
        </main>
      )}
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
