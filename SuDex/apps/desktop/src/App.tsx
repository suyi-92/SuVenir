import React from 'react';
import {
  Badge,
  Button,
  SegmentedControl,
  Text,
  ThemeProvider,
  ThemeToggle,
  ToastProvider,
  TooltipProvider,
} from '@sukit/core';
import { SuDexPanel, type SuDexClient, type ThreadSummary } from '@sudex/ui';
import { createDefaultDesktopClient } from './tauriClient.ts';

type LayoutPreviewMode = 'workspace' | 'sidebar';

function DesktopShell({ client }: { client: SuDexClient }) {
  const [layoutMode, setLayoutMode] = React.useState<LayoutPreviewMode>(() => {
    if (typeof window !== 'undefined') {
      const mode = new URLSearchParams(window.location.search).get('mode');
      if (mode === 'sidebar') return 'sidebar';
    }
    return 'workspace';
  });
  const [threads, setThreads] = React.useState<ThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(null);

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
  }, [refreshThreads]);

  const handleRailNewThread = React.useCallback(async () => {
    const created = await client.createThread({ scopeLabel: '@工作区' });
    setActiveThreadId(created.id);
    await refreshThreads();
  }, [client, refreshThreads]);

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
          <Badge tone="neutral">Stage 1</Badge>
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
              defaultScopeLabel="@工作区"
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
              defaultScopeLabel="@SuTerm"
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
