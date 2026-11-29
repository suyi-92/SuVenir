import type React from 'react';
import {
  Clock,
  Command,
  Download,
  FileDiff,
  Folder,
  FolderOpen,
  GitBranch,
  Layers,
  ListTodo,
  MoreHorizontal,
  PanelRight,
  Plus,
  Search,
  Settings,
  Share,
  SquarePen,
  X,
} from 'lucide-react';
import { Badge, Button, DropdownMenu, IconButton, Spinner, Tooltip } from '@sukit/primitives';
import type { ChangesDrawerTab } from './ChangesDrawer.tsx';
import type { ProviderProfile, SuDexClient, ThreadSnapshot } from '../types.ts';
import type { SettingsTabKey, SuDexView } from '../SuDexPanel.tsx';

interface PanelHeaderProps {
  view: SuDexView;
  isSubViewChromeless: boolean;
  isEmptyHero: boolean;
  windowControls: React.ReactNode;
  onHeaderMouseDown?: (e: React.MouseEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: (e: React.MouseEvent<HTMLElement>) => void;
  headerLeading: React.ReactNode;
  setView: (next: SuDexView | ((prev: SuDexView) => SuDexView)) => void;
  onRequestWorkspacePicker?: () => void;
  threadWorkspaceRoot: string;
  threadWorkspaceTag: string | null;
  presentation: 'sidebar' | 'workspace';
  snapshot: ThreadSnapshot | null;
  editingHeaderTitle: boolean;
  headerTitleInputRef: React.RefObject<HTMLInputElement | null>;
  headerTitleDraft: string;
  setHeaderTitleDraft: React.Dispatch<React.SetStateAction<string>>;
  commitHeaderTitleRename: (rawDraft: string) => Promise<void>;
  setEditingHeaderTitle: React.Dispatch<React.SetStateAction<boolean>>;
  headerRenameOpenedAtRef: React.RefObject<number>;
  client: SuDexClient;
  startEditingHeaderTitle: () => void;
  headerTitle: string;
  setChangesDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setChangesDrawerTab: React.Dispatch<React.SetStateAction<ChangesDrawerTab>>;
  isAwaitingApproval: boolean;
  isStreaming: boolean;
  isEmptyThread: boolean;
  gitFileCount: number;
  setCommandPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  openThreadFindBar: () => void;
  compacting: boolean;
  handleCompactThread: (focusNote?: string | null) => Promise<void>;
  handleExportMarkdownFile: () => Promise<void>;
  handleExportThreadMarkdown: () => void;
  handleOpenSettingsForProvider: (providerId?: string | null, initialTab?: SettingsTabKey) => Promise<void>;
  activeProvider: ProviderProfile | null;
  inspectorCardOpen: boolean;
  changesDrawerOpen: boolean;
  userToggledInspectorRef: React.RefObject<boolean | null>;
  setInspectorCardOpen: React.Dispatch<React.SetStateAction<boolean>>;
  totalChangesBadgeCount: number;
  changesCount: number;
  changesDrawerTab: ChangesDrawerTab;
  headerExtra: React.ReactNode;
  commandPaletteOpen: boolean;
  hideHeaderNavigation: boolean;
  handleNewThread: () => Promise<void>;
  openHistoryView: () => void;
  settingsTooltip: string;
  hasExtensionsTabs: boolean;
  onClose?: () => void;
}

export function PanelHeader({
  view,
  isSubViewChromeless,
  isEmptyHero,
  windowControls,
  onHeaderMouseDown,
  onHeaderDoubleClick,
  headerLeading,
  setView,
  onRequestWorkspacePicker,
  threadWorkspaceRoot,
  threadWorkspaceTag,
  presentation,
  snapshot,
  editingHeaderTitle,
  headerTitleInputRef,
  headerTitleDraft,
  setHeaderTitleDraft,
  commitHeaderTitleRename,
  setEditingHeaderTitle,
  headerRenameOpenedAtRef,
  client,
  startEditingHeaderTitle,
  headerTitle,
  setChangesDrawerOpen,
  setChangesDrawerTab,
  isAwaitingApproval,
  isStreaming,
  isEmptyThread,
  gitFileCount,
  setCommandPaletteOpen,
  openThreadFindBar,
  compacting,
  handleCompactThread,
  handleExportMarkdownFile,
  handleExportThreadMarkdown,
  handleOpenSettingsForProvider,
  activeProvider,
  inspectorCardOpen,
  changesDrawerOpen,
  userToggledInspectorRef,
  setInspectorCardOpen,
  totalChangesBadgeCount,
  changesCount,
  changesDrawerTab,
  headerExtra,
  commandPaletteOpen,
  hideHeaderNavigation,
  handleNewThread,
  openHistoryView,
  settingsTooltip,
  hasExtensionsTabs,
  onClose,
}: PanelHeaderProps) {
  return (
    <header
      className="sudex-panel-header"
      data-view={view}
      data-chromeless={isSubViewChromeless ? 'true' : undefined}
      data-empty-hero={view === 'chat' && isEmptyHero ? 'true' : undefined}
      data-has-window-controls={windowControls ? 'true' : undefined}
      onMouseDown={onHeaderMouseDown}
      onDoubleClick={onHeaderDoubleClick}
    >
      <div className="sudex-panel-header-main">
        {headerLeading ? (
          <div className="sudex-panel-header-leading">{headerLeading}</div>
        ) : null}
        {isSubViewChromeless ? null : view !== 'chat' ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setView('chat')}
            data-testid="sudex-back-to-chat"
          >
            返回对话
          </Button>
        ) : onRequestWorkspacePicker ? (
          <Tooltip
            content={
              threadWorkspaceRoot
                ? `工作区：${threadWorkspaceRoot}（点击切换）`
                : '关联本地项目文件夹'
            }
            side="bottom"
          >
            <button
              type="button"
              className="sudex-header-folder-btn"
              aria-label={
                threadWorkspaceRoot
                  ? `当前项目 ${threadWorkspaceTag ?? ''}，点击切换`
                  : '关联本地项目文件夹'
              }
              onClick={onRequestWorkspacePicker}
              data-testid="sudex-header-folder-btn"
            >
              {threadWorkspaceTag ? (
                <FolderOpen size={16} strokeWidth={1.75} />
              ) : (
                <Folder size={16} strokeWidth={1.75} />
              )}
            </button>
          </Tooltip>
        ) : (
          <span
            className="sudex-header-folder-icon"
            aria-hidden="true"
          >
            {threadWorkspaceTag ? (
              <FolderOpen size={16} strokeWidth={1.75} />
            ) : (
              <Folder size={16} strokeWidth={1.75} />
            )}
          </span>
        )}
        {isSubViewChromeless ? null : (
          <>
            {view === 'chat' && presentation === 'workspace' && threadWorkspaceTag ? (
              <>
                <span className="sudex-header-breadcrumb-ws">{threadWorkspaceTag}</span>
                <span className="sudex-header-breadcrumb-sep" aria-hidden="true">
                  /
                </span>
              </>
            ) : null}
            {view === 'chat' && snapshot && editingHeaderTitle ? (
              <input
                ref={headerTitleInputRef}
                type="text"
                className="sudex-header-title-input"
                aria-label="编辑当前会话标题"
                value={headerTitleDraft}
                autoFocus
                maxLength={80}
                onMouseDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onChange={(e) => setHeaderTitleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    void commitHeaderTitleRename(headerTitleDraft);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setEditingHeaderTitle(false);
                  }
                }}
                onBlur={() => {
                  if (performance.now() - headerRenameOpenedAtRef.current < 220) {
                    requestAnimationFrame(() => {
                      headerTitleInputRef.current?.focus();
                    });
                    return;
                  }
                  void commitHeaderTitleRename(headerTitleDraft);
                }}
                data-testid="sudex-header-title-input"
              />
            ) : (
              <div
                className="sudex-header-title"
                data-muted={view === 'chat' && isEmptyHero ? 'true' : undefined}
                data-editable={
                  view === 'chat' && snapshot && client.renameThread ? 'true' : undefined
                }
                title={
                  view === 'chat' && snapshot && client.renameThread
                    ? '双击重命名当前会话'
                    : undefined
                }
                onDoubleClick={
                  view === 'chat' && snapshot && client.renameThread
                    ? (e) => {
                        e.stopPropagation();
                        startEditingHeaderTitle();
                      }
                    : undefined
                }
                data-testid="sudex-header-title"
              >
                {headerTitle}
              </div>
            )}
            {view === 'chat' && snapshot?.worktreeBranch ? (
              <Tooltip
                content={`独立 Git Worktree 分支：${snapshot.worktreeBranch}（点击审阅与合入主分支）`}
                side="bottom"
              >
                <button
                  type="button"
                  className="sudex-header-wt-badge sudex-header-wt-btn"
                  onClick={() => {
                    setChangesDrawerOpen(true);
                    setChangesDrawerTab('git');
                  }}
                  data-testid="sudex-worktree-badge"
                >
                  <GitBranch size={11.5} strokeWidth={1.85} aria-hidden="true" />
                  <span>{snapshot.worktreeBranch}</span>
                </button>
              </Tooltip>
            ) : null}
          </>
        )}
        {view === 'chat' && isAwaitingApproval ? (
          <Badge tone="accent">等待审批确认</Badge>
        ) : view === 'chat' && isStreaming ? (
          <Spinner size={14} />
        ) : null}
      </div>
      <div className="sudex-panel-header-actions">
        {view === 'chat' &&
        presentation === 'workspace' &&
        (!isEmptyThread || gitFileCount > 0 || Boolean(snapshot?.worktreeBranch)) ? (
          <div className="sudex-header-tool-strip">
            <DropdownMenu
              side="bottom"
              align="end"
              tooltip="更多会话操作"
              trigger={
                <IconButton
                  icon={<MoreHorizontal size={16} strokeWidth={1.75} />}
                  label="更多会话操作"
                  variant="ghost"
                  size="sm"
                  data-testid="sudex-header-more-btn"
                />
              }
              items={[
                {
                  id: 'header-cmd-palette',
                  label: '全局命令面板 (Ctrl+K)',
                  icon: <Command size={14} strokeWidth={1.7} />,
                  onSelect: () => {
                    setCommandPaletteOpen(true);
                  },
                },
                {
                  id: 'header-find-in-thread',
                  label: '在当前会话中查找 (Ctrl+F)',
                  icon: <Search size={14} strokeWidth={1.7} />,
                  onSelect: openThreadFindBar,
                },
                ...(snapshot && client.renameThread
                  ? [
                      {
                        id: 'header-rename-thread',
                        label: '重命名当前会话…',
                        icon: <SquarePen size={14} strokeWidth={1.7} />,
                        onSelect: startEditingHeaderTitle,
                      },
                    ]
                  : []),
                ...(client.compactThread
                  ? [
                      {
                        id: 'header-compact',
                        label: '压缩历史上下文 (/compact)',
                        icon: <Layers size={14} strokeWidth={1.7} />,
                        disabled: isStreaming || isAwaitingApproval || compacting,
                        onSelect: () => {
                          void handleCompactThread();
                        },
                      },
                    ]
                  : []),
                {
                  id: 'header-export-md-file',
                  label: '导出会话为 Markdown 文件…',
                  icon: <Download size={14} strokeWidth={1.7} />,
                  onSelect: () => {
                    void handleExportMarkdownFile();
                  },
                },
                {
                  id: 'header-export-md',
                  label: '复制会话 Markdown',
                  icon: <Share size={14} strokeWidth={1.7} />,
                  onSelect: handleExportThreadMarkdown,
                },
                {
                  id: 'header-api-settings',
                  label: '模型与 API 设置…',
                  icon: <Settings size={14} strokeWidth={1.7} />,
                  onSelect: () => {
                    void handleOpenSettingsForProvider(activeProvider?.id, 'models');
                  },
                },
              ]}
            />
            <Tooltip content="导出会话 Markdown" side="bottom">
              <IconButton
                icon={<Share size={15} strokeWidth={1.75} />}
                label="导出会话 Markdown"
                variant="ghost"
                size="sm"
                onClick={handleExportThreadMarkdown}
                data-testid="sudex-header-export-btn"
              />
            </Tooltip>
            <Tooltip content="切换输出内容、后台进程与子智能体概览" side="bottom">
              <IconButton
                icon={<ListTodo size={16} strokeWidth={1.75} />}
                label="输出内容与后台进程概览"
                variant="ghost"
                size="sm"
                active={inspectorCardOpen && !changesDrawerOpen}
                className="sudex-header-pill-toggle"
                onClick={() => {
                  if (changesDrawerOpen) {
                    setChangesDrawerOpen(false);
                    userToggledInspectorRef.current = true;
                    setInspectorCardOpen(true);
                  } else {
                    setInspectorCardOpen((v) => {
                      const next = !v;
                      userToggledInspectorRef.current = next;
                      return next;
                    });
                  }
                }}
                data-testid="sudex-inspector-card-toggle"
              />
            </Tooltip>
            <Tooltip
              content={
                totalChangesBadgeCount > 0
                  ? `变更与 Git 工作树 (${totalChangesBadgeCount})`
                  : '展开/收起变更与 Git 侧栏'
              }
              side="bottom"
            >
              <IconButton
                icon={<PanelRight size={16} strokeWidth={1.75} />}
                label={
                  totalChangesBadgeCount > 0
                    ? `本会话变更与工作树 (${totalChangesBadgeCount})`
                    : '展开变更与 Git 侧栏'
                }
                variant="ghost"
                size="sm"
                active={changesDrawerOpen}
                className="sudex-header-pill-toggle"
                onClick={() => {
                  setChangesDrawerOpen((v) => {
                    const next = !v;
                    if (next) {
                      if (
                        changesCount === 0 &&
                        (gitFileCount > 0 || Boolean(snapshot?.worktreeBranch)) &&
                        client.inspectGitWorkingTree
                      ) {
                        setChangesDrawerTab('git');
                      } else if (changesCount > 0 && changesDrawerTab === 'preview') {
                        setChangesDrawerTab('net');
                      }
                    }
                    return next;
                  });
                }}
                data-testid="sudex-changes-drawer-toggle"
              />
            </Tooltip>
          </div>
        ) : view === 'chat' && presentation === 'sidebar' && totalChangesBadgeCount > 0 ? (
          <Button
            variant={changesDrawerOpen ? 'secondary' : 'ghost'}
            size="xs"
            icon={<FileDiff size={13} strokeWidth={1.7} />}
            aria-label={`本会话变更 (${totalChangesBadgeCount})`}
            onClick={() => setChangesDrawerOpen((v) => !v)}
            data-testid="sudex-changes-drawer-toggle"
          >
            {`${totalChangesBadgeCount}`}
          </Button>
        ) : null}
        {headerExtra ? (
          <div className="sudex-panel-header-extra">{headerExtra}</div>
        ) : null}
        {!isSubViewChromeless ? (
          <Tooltip content="全局命令面板 (Ctrl+K)" side="bottom">
            <IconButton
              icon={<Command size={14.5} strokeWidth={1.8} />}
              label="全局命令面板 (Ctrl+K)"
              variant={commandPaletteOpen ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setCommandPaletteOpen((v) => !v)}
              data-testid="sudex-command-palette-trigger"
            />
          </Tooltip>
        ) : null}
        {hideHeaderNavigation ? null : (
          <>
            <Tooltip content="新建对话">
              <IconButton
                icon={<Plus size={15} strokeWidth={1.8} />}
                label="新建对话"
                variant="ghost"
                size="sm"
                onClick={() => void handleNewThread()}
                data-testid="sudex-new-thread-btn"
              />
            </Tooltip>
            <Tooltip content="历史对话与搜索 (Ctrl+H)">
              <IconButton
                icon={<Clock size={15} strokeWidth={1.7} />}
                label="历史对话与搜索"
                variant={view === 'history' ? 'secondary' : 'ghost'}
                size="sm"
                onClick={openHistoryView}
                data-testid="sudex-history-btn"
              />
            </Tooltip>
            <Tooltip content={settingsTooltip}>
              <IconButton
                icon={<Settings size={15} strokeWidth={1.7} />}
                label={hasExtensionsTabs ? '设置' : '模型与 API 设置'}
                variant={view === 'settings' ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() =>
                  setView((cur) => (cur === 'settings' ? 'chat' : 'settings'))
                }
                data-testid="sudex-settings-btn"
              />
            </Tooltip>
          </>
        )}
        {onClose ? (
          <Tooltip content="收起 SuDex 助手 (Ctrl+Shift+I)">
            <IconButton
              icon={<X size={15} strokeWidth={1.8} />}
              label="收起 SuDex 助手"
              variant="ghost"
              size="sm"
              onClick={onClose}
              data-testid="sudex-close-btn"
            />
          </Tooltip>
        ) : null}
        {windowControls}
      </div>
    </header>
  );
}
