import React from 'react';
import {
  Badge,
  Button,
  Inline,
  Notice,
  Popover,
  SegmentedControl,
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
};

function DesktopShell({ client }: { client: SuDexClient }) {
  const { toast } = useToast();
  const [layoutMode, setLayoutMode] = React.useState<LayoutPreviewMode>(() => {
    if (typeof window !== 'undefined') {
      const mode = new URLSearchParams(window.location.search).get('mode');
      if (mode === 'sidebar') return 'sidebar';
    }
    return 'workspace';
  });
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(null);
  const [workspace, setWorkspace] = React.useState<WorkspaceInfo>(EMPTY_WORKSPACE);
  const [wsPopoverOpen, setWsPopoverOpen] = React.useState(false);
  const [wsDraftPath, setWsDraftPath] = React.useState('');
  const [wsError, setWsError] = React.useState<string | null>(null);
  const [savingWs, setSavingWs] = React.useState(false);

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

  const handleSaveWorkspace = React.useCallback(async () => {
    if (!client.setWorkspace) return;
    const trimmed = wsDraftPath.trim();
    if (!trimmed) return;
    setSavingWs(true);
    setWsError(null);
    try {
      const next = await client.setWorkspace({ rootPath: trimmed });
      setWorkspace(next);
      setWsDraftPath(next.rootPath ?? '');
      setWsPopoverOpen(false);
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      toast(`已绑定工作区 ${next.displayName ?? trimmed}`, { tone: 'positive' });
    } catch (err) {
      setWsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWs(false);
    }
  }, [client, toast, wsDraftPath]);

  const handleClearWorkspace = React.useCallback(async () => {
    if (!client.setWorkspace) return;
    setSavingWs(true);
    setWsError(null);
    try {
      const next = await client.setWorkspace({ rootPath: null });
      setWorkspace(next);
      setWsDraftPath('');
      setWsPopoverOpen(false);
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      toast('已解除工作区绑定', { tone: 'neutral' });
    } catch (err) {
      setWsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWs(false);
    }
  }, [client, toast]);

  const scopeLabel = workspace.displayName ? `@${workspace.displayName}` : '@工作区';

  const handleRailNewThread = React.useCallback(async () => {
    const created = await client.createThread({ scopeLabel });
    setActiveThreadId(created.id);
    await refreshThreads();
  }, [client, refreshThreads, scopeLabel]);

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
          <Badge tone="neutral">Stage 2</Badge>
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
                    <Button
                      variant="primary"
                      size="sm"
                      loading={savingWs}
                      disabled={!wsDraftPath.trim()}
                      onClick={() => void handleSaveWorkspace()}
                      data-testid="sudex-workspace-save-btn"
                    >
                      绑定目录
                    </Button>
                    {workspace.rootPath ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={savingWs}
                        onClick={() => void handleClearWorkspace()}
                        data-testid="sudex-workspace-clear-btn"
                      >
                        解除绑定
                      </Button>
                    ) : null}
                  </Inline>
                </Stack>
              </div>
            </Popover>
          ) : null}
        </div>

        <div className="sudex-app-controls">
          <SegmentedControl
            label="桌面形态切换"
            value={layoutMode}
            onValueChange={setLayoutMode}
            options={[
              { value: 'workspace', label: '工作区宽屏', icon: 'layout' },
              { value: 'sidebar', label: '360px 侧栏预览', icon: 'columns' },
            ]}
          />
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
