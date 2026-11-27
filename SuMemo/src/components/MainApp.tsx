import React from 'react';
import {
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Folder,
  FolderPlus,
  Grid2x2,
  Hash,
  Layers,
  LockOpen,
  PanelLeft,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  StickyNote,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import {
  Button,
  Checkbox,
  Dialog,
  Divider,
  DropdownMenu,
  EmptyState,
  IconButton,
  Inline,
  Kbd,
  NavItem,
  Notice,
  Popover,
  SegmentedControl,
  SettingRow,
  Stack,
  Text,
  TextField,
  ThemeModeToggle,
  ThemePicker,
  ThemeProvider,
  ToastProvider,
  Toggle,
  Tooltip,
  TooltipProvider,
  isImeComposingEvent,
  useTheme,
  useToast,
  type MenuItemEntry,
  type ThemeMode,
  type ThemePreset,
} from '@sukit/primitives';
import { CommandPalette, WindowTitlebar, WorkbenchShell, type CommandPaletteItem } from '@sukit/workbench';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getSuMemoClient, isTauriRuntime } from '../lib/client.ts';
import {
  buildMonthGrid,
  computeStats,
  filterItems,
  formatDueLabel,
  getQuadrant,
  isSameLocalDay,
  parseQuickCapture,
  quadrantFlags,
  type NavSection,
} from '../lib/memoLogic.ts';
import {
  MAIN_BOARD_ID,
  makeFolderTab,
  makeItemTab,
  makeTagTab,
  parseBoardState,
  serializeBoardState,
  upsertBoardTab,
  type StickyBoardTab,
} from '../lib/stickyBoard.ts';
import {
  PIN_LAYER_LABELS,
  QUADRANT_META,
  type AppSettings,
  type Item,
  type PinLayer,
  type QuadrantKey,
  type WorkspaceSnapshot,
} from '../types.ts';
import { ColorPickerRow } from './ColorPickerRow.tsx';

const ORIGIN_MAIN = 'main';
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const SIDEBAR_WIDTH_KEY = 'sumemo.sidebarWidth.v1';
const INSPECTOR_WIDTH_KEY = 'sumemo.inspectorWidth.v1';
const DEFAULT_SIDEBAR_WIDTH = 224;
const DEFAULT_INSPECTOR_WIDTH = 500;

function readSavedWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    const num = raw ? Number(raw) : NaN;
    if (Number.isFinite(num)) return Math.round(Math.max(min, Math.min(max, num)));
  } catch {
    // Ignore storage read failure
  }
  return fallback;
}

function ThemeBridge({
  settings,
  onPersistTheme,
}: {
  settings: AppSettings | null;
  onPersistTheme: (preset: ThemePreset, mode: ThemeMode) => void;
}) {
  const { preset, mode, setPreset, setMode } = useTheme();
  const initializedRef = React.useRef(false);

  React.useEffect(() => {
    if (!settings || initializedRef.current) return;
    initializedRef.current = true;
    if (settings.themePreset !== preset) {
      setPreset(settings.themePreset);
    }
    if (settings.themeMode !== mode) {
      setMode(settings.themeMode);
    }
  }, [settings, preset, mode, setPreset, setMode]);

  React.useEffect(() => {
    if (!initializedRef.current || !settings) return;
    if (settings.themePreset !== preset || settings.themeMode !== mode) {
      onPersistTheme(preset, mode);
    }
  }, [preset, mode, settings, onPersistTheme]);

  return null;
}

function WorkbenchInner() {
  const client = React.useMemo(() => getSuMemoClient(), []);
  const inTauri = React.useMemo(() => isTauriRuntime(), []);
  const { toast } = useToast();
  const { setPreset, setMode } = useTheme();

  const [snapshot, setSnapshot] = React.useState<WorkspaceSnapshot | null>(null);
  const [section, setSection] = React.useState<NavSection>('today');
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [sidebarWidth, setSidebarWidth] = React.useState(() =>
    readSavedWidth(SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH, 176, 380),
  );
  const [inspectorWidth, setInspectorWidth] = React.useState(() =>
    readSavedWidth(INSPECTOR_WIDTH_KEY, DEFAULT_INSPECTOR_WIDTH, 320, 820),
  );
  const [tagsExpanded, setTagsExpanded] = React.useState(false);
  const [isMaximized, setIsMaximized] = React.useState(false);

  const handleSidebarWidthChange = React.useCallback((next: number) => {
    setSidebarWidth(next);
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next));
    } catch {
      // Ignore storage write failure
    }
  }, []);

  const handleInspectorWidthChange = React.useCallback((next: number) => {
    setInspectorWidth(next);
    try {
      window.localStorage.setItem(INSPECTOR_WIDTH_KEY, String(next));
    } catch {
      // Ignore storage write failure
    }
  }, []);

  // Single-line quick capture
  const [captureKind, setCaptureKind] = React.useState<'note' | 'todo'>('note');
  const [captureTitle, setCaptureTitle] = React.useState('');

  // Editor draft (IME-safe + guaranteed flush on switch/unmount)
  const [draftTitle, setDraftTitle] = React.useState('');
  const [draftContent, setDraftContent] = React.useState('');
  const [draftTagInput, setDraftTagInput] = React.useState('');
  const editorTitleRef = React.useRef<HTMLInputElement | null>(null);
  const editingDraftRef = React.useRef<{ id: string; title: string; content: string; dirty: boolean } | null>(null);
  const saveTimerRef = React.useRef<number | null>(null);

  // Overlays
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState('');
  const [pendingDeleteFolder, setPendingDeleteFolder] = React.useState<{ id: string; name: string } | null>(null);
  const [confirmEmptyTrashOpen, setConfirmEmptyTrashOpen] = React.useState(false);
  const [dragOverQuadrant, setDragOverQuadrant] = React.useState<QuadrantKey | null>(null);

  const [calMonth, setCalMonth] = React.useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedCalDayMs, setSelectedCalDayMs] = React.useState(() => {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    return now.getTime();
  });

  // Auto-align capture kind with current section
  React.useEffect(() => {
    if (section === 'todos' || section === 'quadrant' || section === 'calendar') {
      setCaptureKind('todo');
    } else if (section === 'notes') {
      setCaptureKind('note');
    }
  }, [section]);

  const refreshSnapshot = React.useCallback(async () => {
    try {
      const next = await client.snapshot();
      setSnapshot(next);
      setSelectedId((prev) => {
        if (prev && next.items.some((it) => it.id === prev)) return prev;
        const todayFirst = filterItems(next.items, 'today')[0];
        return todayFirst?.id ?? next.items.find((it) => it.trashedAt === null)?.id ?? null;
      });
    } catch (err) {
      toast(`加载数据失败：${err instanceof Error ? err.message : String(err)}`, { tone: 'danger' });
    }
  }, [client, toast]);

  React.useEffect(() => {
    void refreshSnapshot();
    let unlistenState: (() => void) | undefined;
    let unlistenTheme: (() => void) | undefined;
    void client.onStateChanged(() => {
      void refreshSnapshot();
    }).then((fn) => {
      unlistenState = fn;
    });
    void client.onThemeChanged((ev) => {
      if (ev.originWindowId === ORIGIN_MAIN) return;
      setPreset(ev.themePreset);
      setMode(ev.themeMode);
    }).then((fn) => {
      unlistenTheme = fn;
    });
    return () => {
      unlistenState?.();
      unlistenTheme?.();
    };
  }, [client, refreshSnapshot, setMode, setPreset]);

  React.useEffect(() => {
    if (!inTauri) return;
    const win = getCurrentWindow();
    void win.isMaximized().then(setIsMaximized).catch(() => {});
    void client.windowReady().catch(() => {});
  }, [client, inTauri]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const items = snapshot?.items ?? [];
  const folders = snapshot?.folders ?? [];
  const allTags = snapshot?.tags ?? [];
  const stickyWindows = snapshot?.stickyWindows ?? [];
  const settings = snapshot?.settings ?? null;

  const stats = React.useMemo(() => computeStats(items), [items]);
  const visibleItems = React.useMemo(() => filterItems(items, section), [items, section]);
  const selectedItem = React.useMemo(
    () => items.find((it) => it.id === selectedId) ?? null,
    [items, selectedId],
  );

  // Leave trashed item cleanly when navigating back to active sections
  React.useEffect(() => {
    if (section !== 'trash' && selectedItem?.trashedAt !== null && selectedItem !== null) {
      setSelectedId(visibleItems[0]?.id ?? null);
    }
  }, [section, selectedItem, visibleItems]);

  const flushPendingDraft = React.useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const cur = editingDraftRef.current;
    if (cur && cur.dirty) {
      cur.dirty = false;
      try {
        await client.updateItem({
          id: cur.id,
          title: cur.title,
          contentMd: cur.content,
          originWindowId: ORIGIN_MAIN,
        });
      } catch {
        // Ignore transient write errors
      }
    }
  }, [client]);

  React.useEffect(() => {
    if (editingDraftRef.current && editingDraftRef.current.id !== (selectedItem?.id ?? null) && editingDraftRef.current.dirty) {
      void flushPendingDraft();
    }
    if (!selectedItem) {
      editingDraftRef.current = null;
      setDraftTitle('');
      setDraftContent('');
      return;
    }
    if (editingDraftRef.current?.id !== selectedItem.id) {
      editingDraftRef.current = {
        id: selectedItem.id,
        title: selectedItem.title,
        content: selectedItem.contentMd,
        dirty: false,
      };
      setDraftTitle(selectedItem.title);
      setDraftContent(selectedItem.contentMd);
    }
  }, [selectedItem, flushPendingDraft]);

  React.useEffect(() => {
    return () => {
      void flushPendingDraft();
    };
  }, [flushPendingDraft]);

  const flushDraft = React.useCallback(
    async (itemId: string, title: string, contentMd: string) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      editingDraftRef.current = { id: itemId, title, content: contentMd, dirty: false };
      try {
        await client.updateItem({ id: itemId, title, contentMd, originWindowId: ORIGIN_MAIN });
      } catch {
        // Ignore transient write errors
      }
    },
    [client],
  );

  const scheduleDraftSave = (itemId: string, nextTitle: string, nextContent: string) => {
    editingDraftRef.current = { id: itemId, title: nextTitle, content: nextContent, dirty: true };
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void flushPendingDraft();
    }, 240);
  };

  const handlePersistTheme = React.useCallback(
    (nextPreset: ThemePreset, nextMode: ThemeMode) => {
      if (!settings) return;
      void client.updateSettings(
        { ...settings, themePreset: nextPreset, themeMode: nextMode },
        ORIGIN_MAIN,
      );
    },
    [client, settings],
  );

  const handleQuickCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const raw = captureTitle.trim();
    if (!raw) return;
    const folderId = section.startsWith('folder:') ? section.slice('folder:'.length) : 'inbox';
    const baseTags = section.startsWith('tag:') ? [section.slice('tag:'.length)] : [];
    const { title, tags } = parseQuickCapture(raw, baseTags);
    const dueAt = section === 'today' ? Date.now() + 2 * 3600_000 : null;
    try {
      const created = await client.createItem({
        kind: captureKind,
        title,
        contentMd: '',
        folderId,
        tags,
        dueAt,
        originWindowId: ORIGIN_MAIN,
      });
      setCaptureTitle('');
      setSelectedId(created.id);
      if (section === 'trash') setSection('today');
    } catch (err) {
      toast(`新建失败：${err instanceof Error ? err.message : String(err)}`, { tone: 'danger' });
    }
  };

  const handleCreateBlank = async () => {
    await flushPendingDraft();
    const folderId = section.startsWith('folder:') ? section.slice('folder:'.length) : 'inbox';
    const tags = section.startsWith('tag:') ? [section.slice('tag:'.length)] : [];
    const dueAt = section === 'today' ? Date.now() + 2 * 3600_000 : null;
    const created = await client.createItem({
      kind: captureKind,
      title: '',
      contentMd: '',
      folderId,
      tags,
      dueAt,
      originWindowId: ORIGIN_MAIN,
    });
    setSelectedId(created.id);
    if (section === 'trash') setSection('today');
    requestAnimationFrame(() => editorTitleRef.current?.focus());
  };

  const handleToggleDone = async (item: Item) => {
    await client.updateItem({
      id: item.id,
      kind: item.kind === 'note' ? 'todo' : item.kind,
      status: item.status === 'done' ? 'open' : 'done',
      originWindowId: ORIGIN_MAIN,
    });
  };

  const handleOpenDesktopBoard = async (tabToActivate?: StickyBoardTab) => {
    try {
      const existingBoard = stickyWindows.find((w) => w.id === MAIN_BOARD_ID);
      const currentBoardState = parseBoardState(existingBoard?.tabsJson);
      const nextBoardState = tabToActivate
        ? upsertBoardTab(currentBoardState, tabToActivate)
        : currentBoardState;
      await client.openSticky({
        id: MAIN_BOARD_ID,
        widgetType: 'board',
        title: 'SuMemo 贴条',
        colorToken: existingBoard?.colorToken ?? 'default',
        tabsJson: serializeBoardState(nextBoardState),
        originWindowId: ORIGIN_MAIN,
      });
      toast(
        tabToActivate ? `已将「${tabToActivate.label}」贴入桌面大贴条` : '已打开桌面大贴条',
        { tone: 'positive' },
      );
    } catch (err) {
      toast(`打开桌面大贴条失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: 'danger',
      });
    }
  };

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    try {
      const created = await client.createFolder({ name, originWindowId: ORIGIN_MAIN });
      setNewFolderName('');
      setFolderDialogOpen(false);
      setSection(`folder:${created.id}`);
    } catch (err) {
      toast(`创建清单失败：${err instanceof Error ? err.message : String(err)}`, { tone: 'danger' });
    }
  };

  const handleAddTag = async (item: Item) => {
    const clean = draftTagInput.trim().replace(/^#/, '');
    if (!clean) return;
    if (item.tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setDraftTagInput('');
      return;
    }
    await client.updateItem({ id: item.id, tags: [...item.tags, clean], originWindowId: ORIGIN_MAIN });
    setDraftTagInput('');
  };

  const handleRemoveTag = async (item: Item, tagToRemove: string) => {
    await client.updateItem({
      id: item.id,
      tags: item.tags.filter((t) => t !== tagToRemove),
      originWindowId: ORIGIN_MAIN,
    });
  };

  const handleDropToQuadrant = async (itemId: string, target: QuadrantKey) => {
    const flags = quadrantFlags(target);
    setDragOverQuadrant(null);
    await client.updateItem({
      id: itemId,
      kind: 'todo',
      importance: flags.importance,
      urgency: flags.urgency,
      originWindowId: ORIGIN_MAIN,
    });
  };

  const sectionTitle = React.useMemo(() => {
    if (section === 'today') return '今日';
    if (section === 'notes') return '便签';
    if (section === 'todos') return '待办';
    if (section === 'quadrant') return '四象限';
    if (section === 'calendar') return '日历';
    if (section === 'trash') return '回收站';
    if (section === 'inbox') return '收集箱';
    if (section.startsWith('folder:')) {
      return folders.find((f) => f.id === section.slice('folder:'.length))?.name ?? '清单';
    }
    if (section.startsWith('tag:')) return `# ${section.slice('tag:'.length)}`;
    return 'SuMemo';
  }, [section, folders]);

  const stickyMenuItems: MenuItemEntry[] = [
    {
      id: 'open-desktop-board',
      label: '打开桌面大贴条',
      icon: <Layers size={14} />,
      shortcut: 'Alt+N',
      onSelect: () => void handleOpenDesktopBoard(),
    },
    {
      id: 'pin-today-board',
      label: '大贴条 · 今日',
      icon: <Sun size={14} />,
      onSelect: () => void handleOpenDesktopBoard({ id: 'today', kind: 'today', label: '今日' }),
    },
    {
      id: 'pin-quadrant-board',
      label: '大贴条 · 四象限',
      icon: <Grid2x2 size={14} />,
      onSelect: () => void handleOpenDesktopBoard({ id: 'quadrant', kind: 'quadrant', label: '四象限' }),
    },
    {
      id: 'pin-calendar-board',
      label: '大贴条 · 日历',
      icon: <Calendar size={14} />,
      onSelect: () => void handleOpenDesktopBoard({ id: 'calendar', kind: 'calendar', label: '日历' }),
    },
    { type: 'separator', id: 'sep-sticky' },
    {
      id: 'unlock-click-through',
      label: '解除全部鼠标穿透',
      icon: <LockOpen size={14} />,
      onSelect: () =>
        void client.unlockAllClickThrough().then(() => toast('已解除全部鼠标穿透', { tone: 'positive' })),
    },
  ];

  const commandItems = React.useMemo<CommandPaletteItem[]>(() => {
    const actions: CommandPaletteItem[] = [
      {
        id: 'cmd-open-board',
        label: '打开桌面大贴条',
        group: '动作',
        icon: <Layers size={14} />,
        shortcut: 'Alt+N',
        keywords: ['贴条', '便签', '贴桌面', 'board'],
        onSelect: () => void handleOpenDesktopBoard(),
      },
      {
        id: 'cmd-quadrant',
        label: '四象限',
        group: '视图',
        icon: <Grid2x2 size={14} />,
        keywords: ['四象限', 'quadrant'],
        onSelect: () => setSection('quadrant'),
      },
      {
        id: 'cmd-calendar',
        label: '日历',
        group: '视图',
        icon: <Calendar size={14} />,
        keywords: ['日历', 'calendar'],
        onSelect: () => setSection('calendar'),
      },
      {
        id: 'cmd-settings',
        label: '外观与设置',
        group: '设置',
        icon: <Settings size={14} />,
        keywords: ['主题', '设置', '纯白', 'theme'],
        onSelect: () => setSettingsOpen(true),
      },
    ];

    const itemEntries: CommandPaletteItem[] = items
      .filter((it) => it.trashedAt === null)
      .map((it) => ({
        id: `jump-${it.id}`,
        label: it.title || '无标题便签',
        group: it.kind === 'todo' ? '待办' : '便签',
        description: it.contentMd.replace(/\s+/g, ' ').slice(0, 52) || undefined,
        icon: it.kind === 'todo' ? <CheckSquare size={14} /> : <StickyNote size={14} />,
        keywords: [...it.tags, it.contentMd],
        onSelect: () => {
          setSelectedId(it.id);
          if (section === 'trash') setSection('today');
        },
      }));

    return [...itemEntries, ...actions];
  }, [items, client, section]);

  const monthCells = React.useMemo(
    () => buildMonthGrid(calMonth.year, calMonth.month),
    [calMonth.year, calMonth.month],
  );

  const selectedFolderName = selectedItem
    ? folders.find((f) => f.id === selectedItem.folderId)?.name ?? '收集箱'
    : '';
  const selectedDue = selectedItem ? formatDueLabel(selectedItem.dueAt) : null;
  const selectedQuadrant =
    selectedItem && (selectedItem.importance || selectedItem.urgency)
      ? QUADRANT_META.find((m) => m.key === getQuadrant(selectedItem))?.title
      : null;

  const handleWindowMinimize = () => {
    if (inTauri) void client.minimizeWindow().catch(() => {});
  };
  const handleWindowMaximize = async () => {
    if (!inTauri) return;
    const next = await client.toggleMaximize().catch(() => isMaximized);
    setIsMaximized(next);
  };
  const handleWindowClose = () => {
    if (inTauri) void client.closeWindow().catch(() => {});
  };
  const handleStartDrag = () => {
    if (inTauri) void client.startDragging().catch(() => {});
  };

  return (
    <>
      <ThemeBridge settings={settings} onPersistTheme={handlePersistTheme} />
      <WorkbenchShell
        className="sm-shell"
        sidebarWidth={sidebarWidth}
        sidebarOpen={sidebarOpen}
        sidebarResizable
        sidebarMinWidth={176}
        sidebarMaxWidth={380}
        defaultSidebarWidth={DEFAULT_SIDEBAR_WIDTH}
        onSidebarWidthChange={handleSidebarWidthChange}
        inspectorWidth={inspectorWidth}
        inspectorOpen={Boolean(selectedItem)}
        inspectorResizable
        inspectorMinWidth={320}
        inspectorMaxWidth={820}
        defaultInspectorWidth={DEFAULT_INSPECTOR_WIDTH}
        onInspectorWidthChange={handleInspectorWidthChange}
        titlebar={
          <WindowTitlebar
            showWindowControls={inTauri}
            isMaximized={isMaximized}
            onMinimize={handleWindowMinimize}
            onToggleMaximize={() => void handleWindowMaximize()}
            onClose={handleWindowClose}
            onStartDrag={inTauri ? handleStartDrag : undefined}
            leading={
              <Inline gap={1} align="center">
                <IconButton
                  size="xs"
                  variant="ghost"
                  label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
                  icon={<PanelLeft size={15} />}
                  onClick={() => setSidebarOpen((v) => !v)}
                />
                <span className="sm-brand">
                  <img src="/sumemo-32.png" alt="SuMemo" className="sm-brand-icon" />
                  <span>SuMemo</span>
                </span>
              </Inline>
            }
            center={
              <button
                type="button"
                className="sm-search-btn"
                data-no-drag="true"
                onClick={() => setCmdOpen(true)}
              >
                <Search size={13} strokeWidth={1.7} />
                <span className="sm-search-btn-text">搜索…</span>
                <Kbd>Ctrl+K</Kbd>
              </button>
            }
            trailing={
              <Inline gap={1} align="center" data-no-drag="true">
                <DropdownMenu
                  align="end"
                  tooltip="贴到桌面"
                  items={stickyMenuItems}
                  trigger={
                    <IconButton size="xs" variant="ghost" label="贴到桌面" icon={<Pin size={15} />} />
                  }
                />
                <ThemeModeToggle size="xs" />
                <Tooltip content="设置与主题" side="bottom">
                  <IconButton
                    size="xs"
                    variant="ghost"
                    label="设置与主题"
                    icon={<Settings size={15} />}
                    onClick={() => setSettingsOpen(true)}
                  />
                </Tooltip>
              </Inline>
            }
          />
        }
        sidebar={
          <div className="sm-sidebar">
            <Stack gap={1}>
              <NavItem
                compact
                label="今日"
                leading={<Sun size={15} />}
                trailing={stats.todayCount > 0 ? <span className="sm-nav-count">{stats.todayCount}</span> : undefined}
                active={section === 'today'}
                onClick={() => setSection('today')}
              />
              <NavItem
                compact
                label="便签"
                leading={<StickyNote size={15} />}
                trailing={stats.notesCount > 0 ? <span className="sm-nav-count">{stats.notesCount}</span> : undefined}
                active={section === 'notes'}
                onClick={() => setSection('notes')}
              />
              <NavItem
                compact
                label="待办"
                leading={<CheckSquare size={15} />}
                trailing={stats.openTodosCount > 0 ? <span className="sm-nav-count">{stats.openTodosCount}</span> : undefined}
                active={section === 'todos'}
                onClick={() => setSection('todos')}
              />
              <NavItem
                compact
                label="四象限"
                leading={<Grid2x2 size={15} />}
                active={section === 'quadrant'}
                onClick={() => setSection('quadrant')}
              />
              <NavItem
                compact
                label="日历"
                leading={<Calendar size={15} />}
                active={section === 'calendar'}
                onClick={() => setSection('calendar')}
              />
            </Stack>

            <div>
              <div className="sm-group-header">
                <span>清单</span>
                <IconButton
                  size="xs"
                  variant="ghost"
                  label="新建清单"
                  icon={<FolderPlus size={12} />}
                  onClick={() => setFolderDialogOpen(true)}
                />
              </div>
              <Stack gap={1}>
                {folders.map((folder) => {
                  const count = items.filter(
                    (it) => it.trashedAt === null && it.folderId === folder.id,
                  ).length;
                  return (
                    <NavItem
                      key={folder.id}
                      compact
                      label={folder.name}
                      leading={<Folder size={14} />}
                      trailing={count > 0 ? <span className="sm-nav-count">{count}</span> : undefined}
                      active={section === `folder:${folder.id}`}
                      onClick={() => setSection(`folder:${folder.id}`)}
                      hoverActions={
                        folder.id !== 'inbox' ? (
                          <IconButton
                            size="xs"
                            variant="ghost"
                            label={`删除清单 ${folder.name}`}
                            icon={<Trash2 size={12} />}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingDeleteFolder({ id: folder.id, name: folder.name });
                            }}
                          />
                        ) : undefined
                      }
                    />
                  );
                })}
              </Stack>
            </div>

            {allTags.length > 0 ? (
              <div>
                <div className="sm-group-header">
                  <button
                    type="button"
                    className="sm-group-toggle"
                    onClick={() => setTagsExpanded((v) => !v)}
                  >
                    {tagsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span>标签 ({allTags.length})</span>
                  </button>
                </div>
                {tagsExpanded ? (
                  <Stack gap={1}>
                    {allTags.map((tag) => (
                      <NavItem
                        key={tag}
                        compact
                        label={tag}
                        leading={<Hash size={13} />}
                        active={section === `tag:${tag}`}
                        onClick={() => setSection(section === `tag:${tag}` ? 'today' : `tag:${tag}`)}
                        hoverActions={
                          <IconButton
                            size="xs"
                            variant="ghost"
                            label={`把 #${tag} 贴入桌面大贴条`}
                            icon={<Pin size={11} />}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleOpenDesktopBoard(makeTagTab(tag));
                            }}
                          />
                        }
                      />
                    ))}
                  </Stack>
                ) : null}
              </div>
            ) : null}

            <div className="sm-sidebar-footer">
              <NavItem
                compact
                label="桌面大贴条"
                leading={<Layers size={14} />}
                onClick={() => {
                  if (inTauri) {
                    void handleOpenDesktopBoard();
                  } else {
                    window.open(`/sticky.html?windowId=${encodeURIComponent(MAIN_BOARD_ID)}`, '_blank');
                  }
                }}
              />

              <NavItem
                compact
                label="回收站"
                leading={<Trash2 size={14} />}
                trailing={stats.trashCount > 0 ? <span className="sm-nav-count">{stats.trashCount}</span> : undefined}
                active={section === 'trash'}
                onClick={() => setSection('trash')}
              />
            </div>
          </div>
        }
        inspector={
          selectedItem ? (
            <div className="sm-editor">
              <div className="sm-editor-head">
                <Inline gap={2} align="center">
                  {selectedItem.kind === 'todo' ? (
                    <Checkbox
                      checked={selectedItem.status === 'done'}
                      label={selectedItem.status === 'done' ? '已完成' : '待办'}
                      onCheckedChange={() => void handleToggleDone(selectedItem)}
                    />
                  ) : (
                    <button
                      type="button"
                      className="sm-meta-trigger"
                      title="转为待办"
                      onClick={() =>
                        void client.updateItem({
                          id: selectedItem.id,
                          kind: 'todo',
                          originWindowId: ORIGIN_MAIN,
                        })
                      }
                    >
                      <StickyNote size={13} />
                      <span>便签</span>
                    </button>
                  )}
                </Inline>

                <Inline gap={1} align="center">
                  {selectedItem.trashedAt !== null ? (
                    <>
                      <Tooltip content="从回收站还原">
                        <IconButton
                          size="xs"
                          variant="ghost"
                          label="还原"
                          icon={<RotateCcw size={14} />}
                          onClick={() => {
                            void client.restoreItem(selectedItem.id, ORIGIN_MAIN).then(() => {
                              toast('已还原条目', { tone: 'positive' });
                            });
                          }}
                        />
                      </Tooltip>
                      <Tooltip content="彻底删除">
                        <IconButton
                          size="xs"
                          variant="ghost"
                          label="彻底删除"
                          icon={<Trash2 size={14} />}
                          onClick={() => {
                            void client.purgeItem(selectedItem.id, ORIGIN_MAIN).then(() => {
                              setSelectedId(null);
                              toast('已彻底删除', { tone: 'info' });
                            });
                          }}
                        />
                      </Tooltip>
                    </>
                  ) : (
                    <>
                      <Tooltip content="贴入桌面大贴条">
                        <IconButton
                          size="xs"
                          variant="ghost"
                          label="贴入桌面大贴条"
                          icon={<ExternalLink size={14} />}
                          onClick={() => void handleOpenDesktopBoard(makeItemTab(selectedItem))}
                        />
                      </Tooltip>

                      <Tooltip content={selectedItem.pinned ? '取消置顶' : '置顶'}>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          label={selectedItem.pinned ? '取消置顶' : '置顶'}
                          icon={selectedItem.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                          onClick={() =>
                            void client.updateItem({
                              id: selectedItem.id,
                              pinned: !selectedItem.pinned,
                              originWindowId: ORIGIN_MAIN,
                            })
                          }
                        />
                      </Tooltip>

                      <Popover
                        title="条目属性"
                        align="end"
                        trigger={
                          <IconButton
                            size="xs"
                            variant="ghost"
                            label="条目属性"
                            icon={<SlidersHorizontal size={14} />}
                          />
                        }
                      >
                        <div className="sm-popover-panel">
                          <div className="sm-popover-row">
                            <span>类型</span>
                            <SegmentedControl<'note' | 'todo'>
                              size="sm"
                              value={selectedItem.kind === 'note' ? 'note' : 'todo'}
                              onValueChange={(kind) =>
                                void client.updateItem({
                                  id: selectedItem.id,
                                  kind,
                                  originWindowId: ORIGIN_MAIN,
                                })
                              }
                              options={[
                                { value: 'note', label: '便签' },
                                { value: 'todo', label: '待办' },
                              ]}
                            />
                          </div>

                          <div className="sm-popover-row">
                            <span>贴片纸色</span>
                            <ColorPickerRow
                              value={selectedItem.colorToken}
                              onChange={(colorToken) =>
                                void client.updateItem({
                                  id: selectedItem.id,
                                  colorToken,
                                  originWindowId: ORIGIN_MAIN,
                                })
                              }
                            />
                          </div>

                          <div className="sm-popover-row">
                            <span>重要</span>
                            <Toggle
                              size="sm"
                              checked={selectedItem.importance}
                              aria-label="标记重要"
                              onCheckedChange={(importance) =>
                                void client.updateItem({
                                  id: selectedItem.id,
                                  importance,
                                  originWindowId: ORIGIN_MAIN,
                                })
                              }
                            />
                          </div>

                          <div className="sm-popover-row">
                            <span>紧急</span>
                            <Toggle
                              size="sm"
                              checked={selectedItem.urgency}
                              aria-label="标记紧急"
                              onCheckedChange={(urgency) =>
                                void client.updateItem({
                                  id: selectedItem.id,
                                  urgency,
                                  originWindowId: ORIGIN_MAIN,
                                })
                              }
                            />
                          </div>

                          <div className="sm-popover-row">
                            <span>截止</span>
                            <Inline gap={1}>
                              <Button
                                size="xs"
                                variant={selectedItem.dueAt && isSameLocalDay(selectedItem.dueAt, Date.now()) ? 'accent' : 'secondary'}
                                onClick={() => {
                                  const d = new Date();
                                  d.setHours(18, 0, 0, 0);
                                  void client.updateItem({
                                    id: selectedItem.id,
                                    dueAt: d.getTime(),
                                    originWindowId: ORIGIN_MAIN,
                                  });
                                }}
                              >
                                今天
                              </Button>
                              <Button
                                size="xs"
                                variant="secondary"
                                onClick={() => {
                                  const d = new Date();
                                  d.setDate(d.getDate() + 1);
                                  d.setHours(18, 0, 0, 0);
                                  void client.updateItem({
                                    id: selectedItem.id,
                                    dueAt: d.getTime(),
                                    originWindowId: ORIGIN_MAIN,
                                  });
                                }}
                              >
                                明天
                              </Button>
                              {selectedItem.dueAt !== null ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() =>
                                    void client.updateItem({
                                      id: selectedItem.id,
                                      dueAt: null,
                                      originWindowId: ORIGIN_MAIN,
                                    })
                                  }
                                >
                                  清除
                                </Button>
                              ) : null}
                            </Inline>
                          </div>

                          <div className="sm-popover-row">
                            <span>清单</span>
                            <Inline gap={1} wrap>
                              {folders.map((f) => (
                                <Button
                                  key={f.id}
                                  size="xs"
                                  variant={selectedItem.folderId === f.id ? 'accent' : 'ghost'}
                                  onClick={() =>
                                    void client.updateItem({
                                      id: selectedItem.id,
                                      folderId: f.id,
                                      originWindowId: ORIGIN_MAIN,
                                    })
                                  }
                                >
                                  {f.name}
                                </Button>
                              ))}
                            </Inline>
                          </div>

                          <Divider />

                          <Stack gap={2}>
                            <Inline gap={1} wrap>
                              {selectedItem.tags.map((t) => (
                                <button
                                  key={t}
                                  type="button"
                                  className="sm-tag-inline"
                                  onClick={() => void handleRemoveTag(selectedItem, t)}
                                >
                                  #{t}
                                  <X size={10} />
                                </button>
                              ))}
                            </Inline>
                            <div className="sm-tag-add-row">
                              <div className="sm-tag-add-input">
                                <TextField
                                  size="sm"
                                  placeholder="新标签，回车添加…"
                                  value={draftTagInput}
                                  onChange={(e) => setDraftTagInput(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (isImeComposingEvent(e)) return;
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleAddTag(selectedItem);
                                    }
                                  }}
                                />
                              </div>
                              <Button size="sm" variant="secondary" onClick={() => void handleAddTag(selectedItem)}>
                                添加
                              </Button>
                            </div>
                          </Stack>
                        </div>
                      </Popover>

                      <Tooltip content="移入回收站">
                        <IconButton
                          size="xs"
                          variant="ghost"
                          label="移入回收站"
                          icon={<Trash2 size={14} />}
                          onClick={() => {
                            void client.trashItem(selectedItem.id, ORIGIN_MAIN).then(() => {
                              setSelectedId(null);
                              toast('已移入回收站', { tone: 'info' });
                            });
                          }}
                        />
                      </Tooltip>
                    </>
                  )}

                  <IconButton
                    size="xs"
                    variant="ghost"
                    label="收起编辑区"
                    icon={<X size={14} />}
                    onClick={() => setSelectedId(null)}
                  />
                </Inline>
              </div>

              <div className="sm-editor-canvas">
                <input
                  ref={editorTitleRef}
                  className="sm-editor-title"
                  aria-label="标题"
                  placeholder="无标题"
                  value={draftTitle}
                  onChange={(e) => {
                    const next = e.target.value;
                    setDraftTitle(next);
                    scheduleDraftSave(selectedItem.id, next, draftContent);
                  }}
                  onBlur={() => void flushDraft(selectedItem.id, draftTitle, draftContent)}
                />

                <textarea
                  className="sm-editor-body"
                  aria-label="正文内容"
                  placeholder="开始书写…"
                  value={draftContent}
                  onChange={(e) => {
                    const next = e.target.value;
                    setDraftContent(next);
                    scheduleDraftSave(selectedItem.id, draftTitle, next);
                  }}
                  onBlur={() => void flushDraft(selectedItem.id, draftTitle, draftContent)}
                />
              </div>

              <div className="sm-editor-foot">
                <div className="sm-meta-summary">
                  <span
                    className="sm-item-dot"
                    data-sumemo-tint={selectedItem.colorToken}
                    style={{ marginTop: 0 }}
                  />
                  <span>{selectedFolderName}</span>
                  {selectedQuadrant ? <span>· {selectedQuadrant}</span> : null}
                  {selectedDue ? (
                    <span className={selectedDue.overdue ? 'sm-item-sub-overdue' : undefined}>
                      · {selectedDue.text}
                    </span>
                  ) : null}
                  {selectedItem.tags.map((t) => (
                    <span key={t}>#{t}</span>
                  ))}
                </div>
                <button
                  type="button"
                  className="sm-meta-trigger"
                  onClick={() => {
                    const next = draftContent ? `${draftContent}\n- [ ] ` : '- [ ] ';
                    setDraftContent(next);
                    void flushDraft(selectedItem.id, draftTitle, next);
                  }}
                >
                  <CheckSquare size={12} />
                  <span>勾选行</span>
                </button>
              </div>
            </div>
          ) : undefined
        }
      >
        <div className="sm-center">
          <div className="sm-center-head">
            <h1 className="sm-center-title">{sectionTitle}</h1>
            <Inline gap={1}>
              {section !== 'trash' ? (
                <Tooltip content={`将「${sectionTitle}」贴入桌面大贴条`}>
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label={`将${sectionTitle}贴入桌面大贴条`}
                    icon={<Pin size={14} />}
                    onClick={() => {
                      if (section === 'today') void handleOpenDesktopBoard({ id: 'today', kind: 'today', label: '今日' });
                      else if (section === 'notes') void handleOpenDesktopBoard({ id: 'notes', kind: 'notes', label: '便签' });
                      else if (section === 'todos') void handleOpenDesktopBoard({ id: 'todos', kind: 'todos', label: '待办' });
                      else if (section === 'quadrant') void handleOpenDesktopBoard({ id: 'quadrant', kind: 'quadrant', label: '四象限' });
                      else if (section === 'calendar') void handleOpenDesktopBoard({ id: 'calendar', kind: 'calendar', label: '日历' });
                      else if (section.startsWith('tag:')) void handleOpenDesktopBoard(makeTagTab(section.slice('tag:'.length)));
                      else if (section.startsWith('folder:')) {
                        const f = folders.find((it) => it.id === section.slice('folder:'.length));
                        if (f) void handleOpenDesktopBoard(makeFolderTab(f));
                      } else {
                        void handleOpenDesktopBoard();
                      }
                    }}
                  />
                </Tooltip>
              ) : null}
              {section === 'trash' && stats.trashCount > 0 ? (
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => setConfirmEmptyTrashOpen(true)}
                >
                  清空回收站
                </Button>
              ) : null}
              {section !== 'trash' ? (
                <Tooltip content="新建空白条目">
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label="新建"
                    icon={<Plus size={16} />}
                    onClick={() => void handleCreateBlank()}
                  />
                </Tooltip>
              ) : null}
            </Inline>
          </div>

          {section !== 'trash' ? (
            <form className="sm-quick-bar" onSubmit={(e) => void handleQuickCreate(e)}>
              <Plus size={14} style={{ color: 'var(--sk-fg-subtle)', flexShrink: 0 }} />
              <input
                className="sm-quick-input"
                placeholder={captureKind === 'todo' ? '添加待办，回车保存…' : '记一条便签，回车保存…'}
                value={captureTitle}
                onChange={(e) => setCaptureTitle(e.target.value)}
              />
              <button
                type="button"
                className="sm-kind-pill"
                title="点击切换新建类型"
                onClick={() => setCaptureKind((k) => (k === 'note' ? 'todo' : 'note'))}
              >
                {captureKind === 'note' ? '便签' : '待办'}
              </button>
            </form>
          ) : null}

          <div className="sm-center-scroll">
            {section === 'quadrant' ? (
              <div className="sm-quadrant-grid">
                {QUADRANT_META.map((q) => {
                  const qItems = visibleItems.filter((it) => getQuadrant(it) === q.key);
                  return (
                    <section
                      key={q.key}
                      className="sm-quadrant-card"
                      data-drag-over={dragOverQuadrant === q.key ? 'true' : undefined}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverQuadrant(q.key);
                      }}
                      onDragLeave={() => setDragOverQuadrant(null)}
                      onDrop={(e) => {
                        e.preventDefault();
                        const droppedId = e.dataTransfer.getData('text/plain');
                        if (droppedId) void handleDropToQuadrant(droppedId, q.key);
                      }}
                    >
                      <div className="sm-quadrant-head">
                        <span className="sm-quadrant-title">
                          <span className="sm-q-dot" data-q={q.key} />
                          <span>{q.title}</span>
                          <span className="sm-nav-count">
                            {qItems.filter((i) => i.status === 'open').length}
                          </span>
                        </span>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          label={`在${q.title}新增`}
                          icon={<Plus size={13} />}
                          onClick={async (e) => {
                            e.currentTarget.blur();
                            await flushPendingDraft();
                            const created = await client.createItem({
                              kind: 'todo',
                              title: '',
                              importance: q.importance,
                              urgency: q.urgency,
                              originWindowId: ORIGIN_MAIN,
                            });
                            setSelectedId(created.id);
                            requestAnimationFrame(() => editorTitleRef.current?.focus());
                          }}
                        />
                      </div>
                      <Stack gap={1}>
                        {qItems.length === 0 ? (
                          <Text size="xs" tone="subtle" style={{ padding: '10px 4px' }}>
                            拖入任务或点 + 新增
                          </Text>
                        ) : (
                          qItems.map((it) => (
                            <div
                              key={it.id}
                              draggable
                              className="sm-quadrant-row"
                              data-selected={selectedId === it.id ? 'true' : undefined}
                              onDragStart={(e) => e.dataTransfer.setData('text/plain', it.id)}
                              onClick={() => setSelectedId(it.id)}
                            >
                              {it.kind === 'todo' ? (
                                <Checkbox
                                  checked={it.status === 'done'}
                                  aria-label={`完成 ${it.title}`}
                                  onClick={(e) => e.stopPropagation()}
                                  onCheckedChange={() => void handleToggleDone(it)}
                                />
                              ) : (
                                <span className="sm-item-dot-slot">
                                  <span className="sm-item-dot" data-sumemo-tint={it.colorToken} />
                                </span>
                              )}
                              <span
                                className="sm-quadrant-row-title"
                                data-done={it.status === 'done' ? 'true' : undefined}
                              >
                                {it.title || '无标题'}
                              </span>
                            </div>
                          ))
                        )}
                      </Stack>
                    </section>
                  );
                })}
              </div>
            ) : section === 'calendar' ? (
              <div>
                <div className="sm-cal-head">
                  <Inline gap={1} align="center">
                    <IconButton
                      size="xs"
                      variant="ghost"
                      label="上个月"
                      icon={<ChevronLeft size={14} />}
                      onClick={() =>
                        setCalMonth((prev) =>
                          prev.month === 0
                            ? { year: prev.year - 1, month: 11 }
                            : { year: prev.year, month: prev.month - 1 },
                        )
                      }
                    />
                    <Text size="sm" weight="semibold">
                      {calMonth.year} 年 {calMonth.month + 1} 月
                    </Text>
                    <IconButton
                      size="xs"
                      variant="ghost"
                      label="下个月"
                      icon={<ChevronRight size={14} />}
                      onClick={() =>
                        setCalMonth((prev) =>
                          prev.month === 11
                            ? { year: prev.year + 1, month: 0 }
                            : { year: prev.year, month: prev.month + 1 },
                        )
                      }
                    />
                  </Inline>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      const now = new Date();
                      setCalMonth({ year: now.getFullYear(), month: now.getMonth() });
                    }}
                  >
                    今天
                  </Button>
                </div>
                <div className="sm-cal-grid">
                  {WEEKDAYS.map((w) => (
                    <div key={w} className="sm-cal-weekday">
                      {w}
                    </div>
                  ))}
                  {monthCells.map((cell) => {
                    const dayItems = visibleItems.filter(
                      (it) => it.dueAt !== null && isSameLocalDay(it.dueAt, cell.dayStartMs),
                    );
                    const isToday = isSameLocalDay(cell.dayStartMs, Date.now());
                    const isSelectedDay = isSameLocalDay(cell.dayStartMs, selectedCalDayMs);
                    const createOnDay = async () => {
                      await flushPendingDraft();
                      const d = new Date(cell.dayStartMs);
                      d.setHours(18, 0, 0, 0);
                      const created = await client.createItem({
                        kind: 'todo',
                        title: '',
                        dueAt: d.getTime(),
                        originWindowId: ORIGIN_MAIN,
                      });
                      setSelectedId(created.id);
                      requestAnimationFrame(() => editorTitleRef.current?.focus());
                    };
                    return (
                      <div
                        key={cell.dayStartMs}
                        className="sm-cal-cell"
                        data-muted={!cell.inCurrentMonth ? 'true' : undefined}
                        data-today={isToday ? 'true' : undefined}
                        data-selected={isSelectedDay ? 'true' : undefined}
                        onClick={() => {
                          setSelectedCalDayMs(cell.dayStartMs);
                          if (dayItems[0]) {
                            setSelectedId(dayItems[0].id);
                          }
                        }}
                        onDoubleClick={() => void createOnDay()}
                      >
                        <div className="sm-cal-cell-head">
                          <span className="sm-cal-day">{cell.date.getDate()}</span>
                          <button
                            type="button"
                            className="sm-cal-add-btn"
                            aria-label={`在 ${cell.date.getMonth() + 1}月${cell.date.getDate()}日 新增待办`}
                            title="新增当日待办"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCalDayMs(cell.dayStartMs);
                              void createOnDay();
                            }}
                          >
                            <Plus size={11} />
                          </button>
                        </div>
                        {dayItems.slice(0, 2).map((it) => (
                          <div
                            key={it.id}
                            className="sm-cal-entry"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCalDayMs(cell.dayStartMs);
                              setSelectedId(it.id);
                            }}
                          >
                            {it.title || '无标题'}
                          </div>
                        ))}
                        {dayItems.length > 2 ? (
                          <span className="sm-nav-count">+{dayItems.length - 2}</span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : visibleItems.length === 0 ? (
              <EmptyState
                title={section === 'trash' ? '回收站为空' : '暂无内容'}
                description={section === 'trash' ? '已删除的条目会暂存于此。' : '在上方输入回车即可记录。'}
              />
            ) : (
              <div className="sm-list">
                {visibleItems.map((item) => {
                  const due = formatDueLabel(item.dueAt);
                  const firstLine = item.contentMd.trim().split('\n')[0] ?? '';
                  return (
                    <div
                      key={item.id}
                      className="sm-item-row"
                      data-selected={selectedId === item.id ? 'true' : undefined}
                      onClick={() => setSelectedId(item.id)}
                    >
                      {item.kind === 'todo' ? (
                        <Checkbox
                          checked={item.status === 'done'}
                          aria-label={`勾选 ${item.title}`}
                          onClick={(e) => e.stopPropagation()}
                          onCheckedChange={() => void handleToggleDone(item)}
                        />
                      ) : (
                        <span className="sm-item-dot-slot">
                          <span className="sm-item-dot" data-sumemo-tint={item.colorToken} />
                        </span>
                      )}

                      <div className="sm-item-main">
                        <div className="sm-item-title-line">
                          <span
                            className="sm-item-title"
                            data-done={item.status === 'done' ? 'true' : undefined}
                          >
                            {item.title || '无标题'}
                          </span>
                          {item.pinned ? <Pin size={11} style={{ color: 'var(--sk-fg-subtle)' }} /> : null}
                        </div>
                        {firstLine ? <div className="sm-item-excerpt">{firstLine}</div> : null}
                        {due || item.tags.length > 0 ? (
                          <div className="sm-item-sub">
                            {due ? (
                              <span className={due.overdue ? 'sm-item-sub-overdue' : undefined}>
                                {due.text}
                              </span>
                            ) : null}
                            {item.tags.slice(0, 2).map((t) => (
                              <span key={t}>#{t}</span>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <div
                        className="sm-item-hover-action"
                        data-always-visible={section === 'trash' ? 'true' : undefined}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {section === 'trash' ? (
                          <Inline gap={1}>
                            <Tooltip content="还原">
                              <IconButton
                                size="xs"
                                variant="ghost"
                                label="还原"
                                icon={<RotateCcw size={13} />}
                                onClick={() => void client.restoreItem(item.id, ORIGIN_MAIN)}
                              />
                            </Tooltip>
                            <Tooltip content="彻底删除">
                              <IconButton
                                size="xs"
                                variant="ghost"
                                label="彻底删除"
                                icon={<Trash2 size={13} />}
                                onClick={() => void client.purgeItem(item.id, ORIGIN_MAIN)}
                              />
                            </Tooltip>
                          </Inline>
                        ) : (
                          <Tooltip content="贴入桌面大贴条">
                            <IconButton
                              size="xs"
                              variant="ghost"
                              label={`贴入桌面大贴条 ${item.title}`}
                              icon={<ExternalLink size={13} />}
                              onClick={() => void handleOpenDesktopBoard(makeItemTab(item))}
                            />
                          </Tooltip>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </WorkbenchShell>

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        items={commandItems}
        placeholder="搜索便签、待办或命令…"
        emptyText="没有匹配项"
      />

      <Dialog
        open={folderDialogOpen}
        onOpenChange={setFolderDialogOpen}
        title="新建清单"
        size="sm"
        footer={
          <Inline gap={2} justify="end">
            <Button variant="secondary" onClick={() => setFolderDialogOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void handleCreateFolder()}>
              创建
            </Button>
          </Inline>
        }
      >
        <TextField
          label="清单名称"
          placeholder="输入清单名称…"
          autoFocus
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleCreateFolder();
            }
          }}
        />
      </Dialog>

      <Dialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        title="设置"
        size="md"
      >
        <Stack gap={4}>
          <ThemePicker showModeSwitch />
          <Divider />
          {settings ? (
            <Stack gap={3}>
              <SettingRow
                title="关闭主窗最小化至托盘"
                description="保持桌面贴片运行，点击托盘图标可随时唤出。"
                control={
                  <Toggle
                    checked={settings.closeToTray}
                    aria-label="关闭主窗最小化至托盘"
                    onCheckedChange={(closeToTray) =>
                      void client.updateSettings({ ...settings, closeToTray }, ORIGIN_MAIN)
                    }
                  />
                }
              />
              <SettingRow
                title="默认贴片层级"
                control={
                  <SegmentedControl<PinLayer>
                    size="sm"
                    aria-label="默认贴片层级"
                    value={settings.defaultPinLayer}
                    onValueChange={(defaultPinLayer) =>
                      void client.updateSettings({ ...settings, defaultPinLayer }, ORIGIN_MAIN)
                    }
                    options={[
                      { value: 'desktop_embed', label: PIN_LAYER_LABELS.desktop_embed },
                      { value: 'normal', label: PIN_LAYER_LABELS.normal },
                      { value: 'always_on_top', label: PIN_LAYER_LABELS.always_on_top },
                    ]}
                  />
                }
              />
              <Notice tone="info">
                <span className="sm-hotkey-list">
                  <span>全局热键：</span>
                  <span className="sm-hotkey-item">
                    <Kbd>Alt+N</Kbd>
                    <span>桌面大贴条</span>
                  </span>
                  <span className="sm-hotkey-item">
                    <Kbd>Ctrl+Shift+M</Kbd>
                    <span>显隐主窗</span>
                  </span>
                  <span className="sm-hotkey-item">
                    <Kbd>Ctrl+K</Kbd>
                    <span>快速搜索</span>
                  </span>
                </span>
              </Notice>
            </Stack>
          ) : null}
        </Stack>
      </Dialog>

      <Dialog
        open={Boolean(pendingDeleteFolder)}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteFolder(null);
        }}
        title="删除清单"
        size="sm"
        footer={
          <Inline gap={2} justify="end">
            <Button variant="secondary" onClick={() => setPendingDeleteFolder(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const target = pendingDeleteFolder;
                if (!target) return;
                setPendingDeleteFolder(null);
                void client.deleteFolder(target.id, ORIGIN_MAIN).then(() => {
                  if (section === `folder:${target.id}`) setSection('today');
                  toast(`已删除清单「${target.name}」，条目已移回收集箱`, { tone: 'info' });
                });
              }}
            >
              确认删除
            </Button>
          </Inline>
        }
      >
        <Text size="sm" tone="secondary">
          删除清单「{pendingDeleteFolder?.name}」后，清单内的便签与待办会自动保留并移回「收集箱」。
        </Text>
      </Dialog>

      <Dialog
        open={confirmEmptyTrashOpen}
        onOpenChange={setConfirmEmptyTrashOpen}
        title="清空回收站"
        size="sm"
        footer={
          <Inline gap={2} justify="end">
            <Button variant="secondary" onClick={() => setConfirmEmptyTrashOpen(false)}>
              取消
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmEmptyTrashOpen(false);
                void client.emptyTrash(ORIGIN_MAIN).then(() => {
                  setSelectedId(null);
                  toast('已清空回收站', { tone: 'info' });
                });
              }}
            >
              彻底清空
            </Button>
          </Inline>
        }
      >
        <Text size="sm" tone="secondary">
          确定彻底删除回收站中的 {stats.trashCount} 个条目吗？此操作无法撤销。
        </Text>
      </Dialog>
    </>
  );
}

export function MainApp() {
  return (
    <ThemeProvider defaultPreset="pure" defaultMode="light" storageKey="sumemo-theme-v2">
      <TooltipProvider>
        <ToastProvider>
          <WorkbenchInner />
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
