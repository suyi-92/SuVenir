import React from 'react';
import {
  ArrowLeft,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Folder,
  Grid2x2,
  Hash,
  Layers,
  Lock,
  Pin,
  Plus,
  SlidersHorizontal,
  StickyNote,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import {
  Button,
  Checkbox,
  Divider,
  IconButton,
  Inline,
  Popover,
  SegmentedControl,
  Stack,
  Text,
  ThemeProvider,
  ToastProvider,
  Toggle,
  Tooltip,
  TooltipProvider,
  isImeComposingEvent,
  useTheme,
} from '@sukit/primitives';
import { getSuMemoClient, isTauriRuntime } from '../lib/client.ts';
import {
  buildMonthGrid,
  filterItems,
  formatDueLabel,
  getQuadrant,
  isSameLocalDay,
  parseQuickCapture,
  type NavSection,
} from '../lib/memoLogic.ts';
import {
  MAIN_BOARD_ID,
  makeFolderTab,
  makeItemTab,
  makeTagTab,
  parseBoardState,
  removeBoardTab,
  serializeBoardState,
  upsertBoardTab,
  type StickyBoardState,
  type StickyBoardTab,
} from '../lib/stickyBoard.ts';
import {
  QUADRANT_META,
  type Item,
  type NoteColor,
  type PinLayer,
  type StickyWindowConfig,
  type WorkspaceSnapshot,
} from '../types.ts';
import { ColorPickerRow } from './ColorPickerRow.tsx';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const OPACITY_PRESETS = [0.45, 0.65, 0.85, 1.0] as const;

function tabToSection(tab: StickyBoardTab): NavSection | null {
  switch (tab.kind) {
    case 'today':
      return 'today';
    case 'notes':
      return 'notes';
    case 'todos':
      return 'todos';
    case 'quadrant':
      return 'quadrant';
    case 'calendar':
      return 'calendar';
    case 'folder':
      return tab.refId ? `folder:${tab.refId}` : 'inbox';
    case 'tag':
      return tab.refId ? `tag:${tab.refId}` : 'today';
    default:
      return null;
  }
}

function StickyBoardInner() {
  const client = React.useMemo(() => getSuMemoClient(), []);
  const inTauri = React.useMemo(() => isTauriRuntime(), []);
  const { setPreset, setMode } = useTheme();

  const windowId = React.useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('windowId') ?? MAIN_BOARD_ID;
  }, []);
  const originId = `sticky-${windowId}`;

  const [snapshot, setSnapshot] = React.useState<WorkspaceSnapshot | null>(null);
  const [quickInput, setQuickInput] = React.useState('');
  const [focusedItemId, setFocusedItemId] = React.useState<string | null>(null);
  const [addTabOpen, setAddTabOpen] = React.useState(false);
  const tabsTrackRef = React.useRef<HTMLDivElement | null>(null);
  const tabItemRefs = React.useRef<Record<string, HTMLDivElement | null>>({});

  // Calendar tab state
  const [calMonth, setCalMonth] = React.useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedCalDayMs, setSelectedCalDayMs] = React.useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  });

  // Inline note draft (IME-safe + instant flush on switch)
  const [draftTitle, setDraftTitle] = React.useState('');
  const [draftBody, setDraftBody] = React.useState('');
  const editingRef = React.useRef<{ id: string; title: string; body: string; dirty: boolean } | null>(null);
  const saveTimerRef = React.useRef<number | null>(null);

  const loadSnapshot = React.useCallback(async () => {
    const snap = await client.snapshot();
    setSnapshot(snap);
    setPreset(snap.settings.themePreset);
    setMode(snap.settings.themeMode);
  }, [client, setMode, setPreset]);

  React.useEffect(() => {
    void loadSnapshot().finally(() => {
      if (inTauri) void client.windowReady().catch(() => {});
    });
    let unState: (() => void) | undefined;
    let unTheme: (() => void) | undefined;
    void client.onStateChanged((ev) => {
      if (ev.originWindowId === originId && ev.reason === 'item_updated') return;
      void loadSnapshot();
    }).then((fn) => {
      unState = fn;
    });
    void client.onThemeChanged((ev) => {
      setPreset(ev.themePreset);
      setMode(ev.themeMode);
    }).then((fn) => {
      unTheme = fn;
    });
    return () => {
      unState?.();
      unTheme?.();
    };
  }, [client, inTauri, loadSnapshot, originId, setMode, setPreset]);

  const stickyCfg = React.useMemo<StickyWindowConfig | null>(() => {
    if (!snapshot) return null;
    return (
      snapshot.stickyWindows.find((w) => w.id === windowId) ??
      snapshot.stickyWindows.find((w) => w.id === MAIN_BOARD_ID) ??
      snapshot.stickyWindows[0] ??
      null
    );
  }, [snapshot, windowId]);

  const boardState = React.useMemo<StickyBoardState>(() => {
    if (stickyCfg?.tabsJson) {
      return parseBoardState(stickyCfg.tabsJson);
    }
    if (stickyCfg?.widgetType === 'note' && stickyCfg.targetItemId) {
      const target = snapshot?.items.find((i) => i.id === stickyCfg.targetItemId);
      const tab = target ? makeItemTab(target) : { id: `item:${stickyCfg.targetItemId}`, kind: 'item' as const, label: stickyCfg.title, refId: stickyCfg.targetItemId };
      return { activeTabId: tab.id, tabs: [tab] };
    }
    return parseBoardState(stickyCfg?.tabsJson);
  }, [stickyCfg, snapshot?.items]);

  const activeTab = React.useMemo(
    () => boardState.tabs.find((t) => t.id === boardState.activeTabId) ?? boardState.tabs[0]!,
    [boardState],
  );

  React.useEffect(() => {
    const el = tabItemRefs.current[activeTab.id];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
  }, [activeTab.id, boardState.tabs.length]);

  const activeItemId = activeTab.kind === 'item' ? (activeTab.refId ?? null) : focusedItemId;
  const activeItem = React.useMemo<Item | null>(() => {
    if (!snapshot || !activeItemId) return null;
    return snapshot.items.find((it) => it.id === activeItemId && it.trashedAt === null) ?? null;
  }, [snapshot, activeItemId]);

  const flushPendingDraft = React.useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const cur = editingRef.current;
    if (cur && cur.dirty) {
      cur.dirty = false;
      try {
        await client.updateItem({
          id: cur.id,
          title: cur.title,
          contentMd: cur.body,
          originWindowId: originId,
        });
      } catch {
        // Ignore transient write error
      }
    }
  }, [client, originId]);

  React.useEffect(() => {
    if (editingRef.current && editingRef.current.id !== (activeItem?.id ?? null) && editingRef.current.dirty) {
      void flushPendingDraft();
    }
    if (!activeItem) {
      editingRef.current = null;
      setDraftTitle('');
      setDraftBody('');
      return;
    }
    if (editingRef.current?.id !== activeItem.id) {
      editingRef.current = {
        id: activeItem.id,
        title: activeItem.title,
        body: activeItem.contentMd,
        dirty: false,
      };
      setDraftTitle(activeItem.title);
      setDraftBody(activeItem.contentMd);
    }
  }, [activeItem, flushPendingDraft]);

  React.useEffect(() => {
    return () => {
      void flushPendingDraft();
    };
  }, [flushPendingDraft]);

  const scheduleNoteSave = (itemId: string, nextTitle: string, nextBody: string) => {
    editingRef.current = { id: itemId, title: nextTitle, body: nextBody, dirty: true };
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void flushPendingDraft();
    }, 220);
  };

  const patchSelf = React.useCallback(
    async (patch: Partial<StickyWindowConfig>) => {
      const targetId = stickyCfg?.id ?? windowId;
      if (!stickyCfg) {
        await client.openSticky({
          id: targetId,
          widgetType: 'board',
          title: 'SuMemo 贴条',
          colorToken: patch.colorToken ?? 'default',
          pinLayer: patch.pinLayer ?? 'normal',
          opacity: patch.opacity ?? 0.94,
          tabsJson: patch.tabsJson ?? serializeBoardState(boardState),
          originWindowId: originId,
        });
      } else {
        await client.patchSticky({
          id: targetId,
          title: patch.title,
          colorToken: patch.colorToken,
          pinLayer: patch.pinLayer,
          clickThrough: patch.clickThrough,
          opacity: patch.opacity,
          collapsed: patch.collapsed,
          visible: patch.visible,
          tabsJson: patch.tabsJson,
          originWindowId: originId,
        });
      }
      await loadSnapshot();
    },
    [boardState, client, loadSnapshot, originId, stickyCfg, windowId],
  );

  const commitBoardState = React.useCallback(
    async (next: StickyBoardState) => {
      await flushPendingDraft();
      setFocusedItemId(null);
      await patchSelf({ tabsJson: serializeBoardState(next) });
    },
    [flushPendingDraft, patchSelf],
  );

  const handleSelectTab = (tabId: string) => {
    if (tabId === boardState.activeTabId) {
      if (focusedItemId) {
        void flushPendingDraft().then(() => setFocusedItemId(null));
      }
      return;
    }
    void commitBoardState({ ...boardState, activeTabId: tabId });
  };

  const handleAddTab = (tab: StickyBoardTab) => {
    setAddTabOpen(false);
    void commitBoardState(upsertBoardTab(boardState, tab));
  };

  const handleRemoveTab = (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    void commitBoardState(removeBoardTab(boardState, tabId));
  };

  const activeColor: NoteColor = stickyCfg?.colorToken ?? 'default';
  const pinLayer: PinLayer = stickyCfg?.pinLayer ?? 'normal';
  const collapsed = stickyCfg?.collapsed ?? false;
  const opacity = stickyCfg?.opacity ?? 0.94;
  const clickThrough = stickyCfg?.clickThrough ?? false;

  const items = snapshot?.items ?? [];
  const folders = snapshot?.folders ?? [];
  const allTags = snapshot?.tags ?? [];

  const activeSection = tabToSection(activeTab);
  const tabItems = React.useMemo(
    () => (activeSection ? filterItems(items, activeSection) : []),
    [items, activeSection],
  );

  const monthCells = React.useMemo(
    () => buildMonthGrid(calMonth.year, calMonth.month),
    [calMonth.year, calMonth.month],
  );

  const selectedDayItems = React.useMemo(
    () =>
      items.filter(
        (it) => it.trashedAt === null && it.dueAt !== null && isSameLocalDay(it.dueAt, selectedCalDayMs),
      ),
    [items, selectedCalDayMs],
  );

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, [data-no-drag="true"]')) return;
    if (e.detail >= 2) {
      e.preventDefault();
      void patchSelf({ collapsed: !collapsed });
      return;
    }
    if (!inTauri) return;
    e.preventDefault();
    void client.startDragging().catch(() => {});
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = quickInput.trim();
    if (!clean) return;
    const isTodo = activeTab.kind === 'todos' || activeTab.kind === 'today' || activeTab.kind === 'calendar';
    const folderId = activeTab.kind === 'folder' && activeTab.refId ? activeTab.refId : 'inbox';
    const baseTags = activeTab.kind === 'tag' && activeTab.refId ? [activeTab.refId] : [];
    const { title, tags } = parseQuickCapture(clean, baseTags);
    const dueAt =
      activeTab.kind === 'calendar'
        ? selectedCalDayMs + 18 * 3600_000
        : activeTab.kind === 'today'
          ? Date.now() + 2 * 3600_000
          : null;

    await client.createItem({
      kind: isTodo ? 'todo' : 'note',
      title,
      folderId,
      tags,
      dueAt,
      originWindowId: originId,
    });
    setQuickInput('');
    await loadSnapshot();
  };

  const handleToggleDone = async (item: Item) => {
    await client.updateItem({
      id: item.id,
      kind: item.kind === 'note' ? 'todo' : item.kind,
      status: item.status === 'done' ? 'open' : 'done',
      originWindowId: originId,
    });
    await loadSnapshot();
  };

  const builtinAddOptions: StickyBoardTab[] = [
    { id: 'today', kind: 'today', label: '今日' },
    { id: 'notes', kind: 'notes', label: '便签' },
    { id: 'todos', kind: 'todos', label: '待办' },
    { id: 'quadrant', kind: 'quadrant', label: '四象限' },
    { id: 'calendar', kind: 'calendar', label: '日历' },
  ];

  const recentNotes = React.useMemo(
    () => items.filter((it) => it.trashedAt === null).slice(0, 6),
    [items],
  );

  return (
    <div
      className="sm-board-root"
      data-sumemo-tint={activeColor}
      data-collapsed={collapsed ? 'true' : undefined}
      style={!inTauri ? { opacity } : undefined}
    >
      {/* Ultra-clean 34px draggable top bar (double-click to fold/unfold) */}
      <header className="sm-board-header" onMouseDown={handleHeaderMouseDown}>
        <div className="sm-board-brand">
          <img src="/sumemo-32.png" alt="SuMemo" className="sm-board-icon" />
          <span className="sm-board-name">SuMemo</span>
          {pinLayer === 'always_on_top' ? (
            <Pin size={11} className="sm-board-pin-indicator" aria-label="已置顶" />
          ) : pinLayer === 'desktop_embed' ? (
            <Layers size={11} className="sm-board-pin-indicator" aria-label="贴在桌面" />
          ) : null}
          {clickThrough ? <Lock size={11} className="sm-board-pin-indicator" aria-label="鼠标穿透" /> : null}
        </div>

        <div className="sm-board-controls" data-no-drag="true">
          <Popover
            title="贴条设置"
            align="end"
            trigger={
              <IconButton
                size="xs"
                variant="ghost"
                label="透明度与贴条设置"
                icon={<SlidersHorizontal size={13} />}
              />
            }
          >
            <div className="sm-board-popover">
              <Stack gap={2}>
                <div className="sm-popover-row">
                  <span>透明度</span>
                  <span className="sm-nav-count">{Math.round(opacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  aria-label="贴条透明度"
                  min={25}
                  max={100}
                  value={Math.round(opacity * 100)}
                  className="sm-opacity-slider-full"
                  onChange={(e) => void patchSelf({ opacity: Number(e.target.value) / 100 })}
                />
                <div className="sm-opacity-presets">
                  {OPACITY_PRESETS.map((val) => (
                    <button
                      key={val}
                      type="button"
                      className="sm-opacity-chip"
                      data-active={Math.abs(opacity - val) < 0.03 ? 'true' : undefined}
                      onClick={() => void patchSelf({ opacity: val })}
                    >
                      {Math.round(val * 100)}%
                    </button>
                  ))}
                </div>
              </Stack>

              <Divider />

              <Stack gap={2}>
                <span className="sm-board-pop-label">窗口层级</span>
                <SegmentedControl<PinLayer>
                  size="sm"
                  fullWidth
                  aria-label="窗口层级"
                  value={pinLayer}
                  onValueChange={(nextLayer) => void patchSelf({ pinLayer: nextLayer })}
                  options={[
                    { value: 'desktop_embed', label: '贴桌面' },
                    { value: 'normal', label: '普通' },
                    { value: 'always_on_top', label: '置顶' },
                  ]}
                />
              </Stack>

              <div className="sm-popover-row">
                <span>纸张色调</span>
                <ColorPickerRow
                  value={activeColor}
                  onChange={(colorToken) => void patchSelf({ colorToken })}
                />
              </div>

              <div className="sm-popover-row">
                <span>鼠标穿透锁定</span>
                <Toggle
                  size="sm"
                  checked={clickThrough}
                  aria-label="鼠标穿透锁定"
                  onCheckedChange={(next) => void patchSelf({ clickThrough: next })}
                />
              </div>

              <Divider />

              <Button
                size="xs"
                variant="ghost"
                fullWidth
                icon={<ExternalLink size={12} />}
                onClick={() => void client.showMainWindow()}
              >
                打开 SuMemo 主工作台
              </Button>
            </div>
          </Popover>

          <Tooltip content={collapsed ? '展开贴条' : '收起为细条（双击顶栏）'}>
            <IconButton
              size="xs"
              variant="ghost"
              label={collapsed ? '展开贴条' : '收起贴条'}
              icon={collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              onClick={() => void patchSelf({ collapsed: !collapsed })}
            />
          </Tooltip>

          <Tooltip content="关闭贴条">
            <IconButton
              size="xs"
              variant="ghost"
              label="关闭贴条"
              icon={<X size={13} />}
              onClick={() => {
                void flushPendingDraft().finally(() => {
                  if (stickyCfg) {
                    void client.closeSticky(stickyCfg.id, false, originId).catch(() => {
                      if (inTauri) void client.closeWindow().catch(() => {});
                    });
                  } else if (inTauri) {
                    void client.closeWindow().catch(() => {});
                  }
                });
              }}
            />
          </Tooltip>
        </div>
      </header>

      {!collapsed ? (
        <>
          {/* Multi-tab strip — pin any view, #tag, folder, or note */}
          <div className="sm-board-tabs-wrap">
            <div
              ref={tabsTrackRef}
              className="sm-board-tabs"
              role="tablist"
              aria-label="贴条标签页"
              onWheel={(e) => {
                const track = tabsTrackRef.current;
                if (!track || track.scrollWidth <= track.clientWidth) return;
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  e.preventDefault();
                  track.scrollLeft += e.deltaY;
                }
              }}
            >
              {boardState.tabs.map((tab) => {
                const isActive = tab.id === activeTab.id;
                return (
                  <div
                    key={tab.id}
                    ref={(node) => {
                      tabItemRefs.current[tab.id] = node;
                    }}
                    role="tab"
                    tabIndex={isActive ? 0 : -1}
                    aria-selected={isActive}
                    data-active={isActive ? 'true' : undefined}
                    className="sm-board-tab"
                    onClick={() => handleSelectTab(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectTab(tab.id);
                      }
                    }}
                  >
                    <span className="sm-board-tab-label">{tab.label}</span>
                    {boardState.tabs.length > 1 ? (
                      <button
                        type="button"
                        className="sm-board-tab-close"
                        aria-label={`移出标签 ${tab.label}`}
                        title="从贴条移出"
                        onClick={(e) => handleRemoveTab(e, tab.id)}
                      >
                        <X size={10} />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <Popover
              open={addTabOpen}
              onOpenChange={setAddTabOpen}
              title="添加到贴条"
              align="end"
              trigger={
                <IconButton
                  size="xs"
                  variant="ghost"
                  label="添加标签页到贴条"
                  icon={<Plus size={13} />}
                />
              }
            >
              <div className="sm-add-tab-pop">
                <div className="sm-board-pop-label">视图</div>
                <div className="sm-add-tab-grid">
                  {builtinAddOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="sm-add-tab-chip"
                      onClick={() => handleAddTab(opt)}
                    >
                      {opt.kind === 'today' ? (
                        <Sun size={11} />
                      ) : opt.kind === 'notes' ? (
                        <StickyNote size={11} />
                      ) : opt.kind === 'todos' ? (
                        <CheckSquare size={11} />
                      ) : opt.kind === 'quadrant' ? (
                        <Grid2x2 size={11} />
                      ) : (
                        <Calendar size={11} />
                      )}
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>

                {allTags.length > 0 ? (
                  <>
                    <div className="sm-board-pop-label">标签</div>
                    <div className="sm-add-tab-grid">
                      {allTags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className="sm-add-tab-chip"
                          onClick={() => handleAddTab(makeTagTab(tag))}
                        >
                          <Hash size={10} />
                          <span>{tag}</span>
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}

                {folders.length > 0 ? (
                  <>
                    <div className="sm-board-pop-label">清单</div>
                    <div className="sm-add-tab-grid">
                      {folders.map((folder) => (
                        <button
                          key={folder.id}
                          type="button"
                          className="sm-add-tab-chip"
                          onClick={() => handleAddTab(makeFolderTab(folder))}
                        >
                          <Folder size={10} />
                          <span>{folder.name}</span>
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}

                {recentNotes.length > 0 ? (
                  <>
                    <div className="sm-board-pop-label">单条便签 / 待办</div>
                    <Stack gap={1}>
                      {recentNotes.map((it) => (
                        <button
                          key={it.id}
                          type="button"
                          className="sm-add-tab-row"
                          onClick={() => handleAddTab(makeItemTab(it))}
                        >
                          <StickyNote size={11} />
                          <span>{it.title || '无标题'}</span>
                        </button>
                      ))}
                    </Stack>
                  </>
                ) : null}
              </div>
            </Popover>
          </div>

          {/* Main scrollable body of the desktop strip */}
          <div className="sm-board-body">
            {activeItem ? (
              <div className="sm-board-editor">
                {activeTab.kind !== 'item' ? (
                  <div className="sm-board-editor-bar">
                    <button
                      type="button"
                      className="sm-meta-trigger"
                      onClick={() => void flushPendingDraft().then(() => setFocusedItemId(null))}
                    >
                      <ArrowLeft size={12} />
                      <span>返回</span>
                    </button>
                    <Inline gap={1}>
                      {activeItem.kind === 'todo' ? (
                        <Checkbox
                          checked={activeItem.status === 'done'}
                          aria-label="完成待办"
                          onCheckedChange={() => void handleToggleDone(activeItem)}
                        />
                      ) : null}
                      <IconButton
                        size="xs"
                        variant="ghost"
                        label="移入回收站"
                        icon={<Trash2 size={12} />}
                        onClick={() => {
                          const id = activeItem.id;
                          setFocusedItemId(null);
                          void client.trashItem(id, originId).then(() => loadSnapshot());
                        }}
                      />
                    </Inline>
                  </div>
                ) : null}

                <div className="sm-board-title-row">
                  {activeTab.kind === 'item' && activeItem.kind === 'todo' ? (
                    <Checkbox
                      checked={activeItem.status === 'done'}
                      aria-label={`完成 ${activeItem.title}`}
                      onCheckedChange={() => void handleToggleDone(activeItem)}
                    />
                  ) : null}
                  <input
                    className="sm-board-note-title"
                    aria-label="便签标题"
                    placeholder="无标题"
                    autoFocus={!draftTitle}
                    value={draftTitle}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDraftTitle(next);
                      scheduleNoteSave(activeItem.id, next, draftBody);
                    }}
                    onBlur={() => void flushPendingDraft()}
                  />
                </div>

                <textarea
                  className="sm-board-note-body"
                  aria-label="便签正文"
                  placeholder="开始书写…"
                  value={draftBody}
                  onChange={(e) => {
                    const next = e.target.value;
                    setDraftBody(next);
                    scheduleNoteSave(activeItem.id, draftTitle, next);
                  }}
                  onBlur={() => void flushPendingDraft()}
                />
              </div>
            ) : activeTab.kind === 'item' ? (
              <div className="sm-board-empty">
                <Text size="xs" tone="muted">
                  该便签已被移入回收站或删除。
                </Text>
              </div>
            ) : activeTab.kind === 'quadrant' ? (
              <div className="sm-board-quadrants">
                {QUADRANT_META.map((q) => {
                  const list = tabItems.filter((it) => getQuadrant(it) === q.key && it.status === 'open');
                  return (
                    <div key={q.key} className="sm-board-q-group">
                      <div className="sm-board-q-head">
                        <span className="sm-quadrant-title">
                          <span className="sm-q-dot" data-q={q.key} />
                          <span>{q.title}</span>
                          <span className="sm-nav-count">{list.length}</span>
                        </span>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          label={`在${q.title}新建`}
                          icon={<Plus size={12} />}
                          onClick={async () => {
                            const created = await client.createItem({
                              kind: 'todo',
                              title: '',
                              importance: q.importance,
                              urgency: q.urgency,
                              originWindowId: originId,
                            });
                            await loadSnapshot();
                            setFocusedItemId(created.id);
                          }}
                        />
                      </div>
                      {list.length === 0 ? (
                        <div className="sm-board-q-empty">暂无</div>
                      ) : (
                        <Stack gap={1}>
                          {list.map((it) => (
                            <div
                              key={it.id}
                              className="sm-board-row"
                              onClick={() => setFocusedItemId(it.id)}
                            >
                              <Checkbox
                                checked={false}
                                aria-label={`完成 ${it.title}`}
                                onClick={(e) => e.stopPropagation()}
                                onCheckedChange={() => void handleToggleDone(it)}
                              />
                              <span className="sm-board-row-title">{it.title || '无标题'}</span>
                            </div>
                          ))}
                        </Stack>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : activeTab.kind === 'calendar' ? (
              <div className="sm-board-cal">
                <div className="sm-cal-head" style={{ marginBottom: 8 }}>
                  <Inline gap={1} align="center">
                    <IconButton
                      size="xs"
                      variant="ghost"
                      label="上个月"
                      icon={<ChevronLeft size={13} />}
                      onClick={() =>
                        setCalMonth((prev) =>
                          prev.month === 0
                            ? { year: prev.year - 1, month: 11 }
                            : { year: prev.year, month: prev.month - 1 },
                        )
                      }
                    />
                    <Text size="xs" weight="semibold">
                      {calMonth.year}年{calMonth.month + 1}月
                    </Text>
                    <IconButton
                      size="xs"
                      variant="ghost"
                      label="下个月"
                      icon={<ChevronRight size={13} />}
                      onClick={() =>
                        setCalMonth((prev) =>
                          prev.month === 11
                            ? { year: prev.year + 1, month: 0 }
                            : { year: prev.year, month: prev.month + 1 },
                        )
                      }
                    />
                  </Inline>
                  <button
                    type="button"
                    className="sm-meta-trigger"
                    onClick={() => {
                      const now = new Date();
                      setCalMonth({ year: now.getFullYear(), month: now.getMonth() });
                      now.setHours(0, 0, 0, 0);
                      setSelectedCalDayMs(now.getTime());
                    }}
                  >
                    今天
                  </button>
                </div>

                <div className="sm-mini-cal-grid">
                  {WEEKDAYS.map((w) => (
                    <div key={w} className="sm-cal-weekday">
                      {w}
                    </div>
                  ))}
                  {monthCells.map((cell) => {
                    const hasItems = items.some(
                      (it) => it.trashedAt === null && it.dueAt !== null && isSameLocalDay(it.dueAt, cell.dayStartMs),
                    );
                    const isToday = isSameLocalDay(cell.dayStartMs, Date.now());
                    const isSelected = isSameLocalDay(cell.dayStartMs, selectedCalDayMs);
                    return (
                      <button
                        key={cell.dayStartMs}
                        type="button"
                        className="sm-mini-cal-day"
                        data-muted={!cell.inCurrentMonth ? 'true' : undefined}
                        data-today={isToday ? 'true' : undefined}
                        data-selected={isSelected ? 'true' : undefined}
                        onClick={() => setSelectedCalDayMs(cell.dayStartMs)}
                      >
                        <span>{cell.date.getDate()}</span>
                        {hasItems ? <span className="sm-mini-cal-dot" /> : null}
                      </button>
                    );
                  })}
                </div>

                <Divider />

                <form className="sm-board-quick" onSubmit={(e) => void handleQuickAdd(e)}>
                  <Plus size={13} style={{ color: 'var(--sk-fg-subtle)', flexShrink: 0 }} />
                  <input
                    className="sm-quick-input"
                    placeholder="为选中日期添加待办，回车保存…"
                    value={quickInput}
                    onChange={(e) => setQuickInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e)) e.stopPropagation();
                    }}
                  />
                </form>

                <Stack gap={1}>
                  {selectedDayItems.length === 0 ? (
                    <div className="sm-board-q-empty">当日暂无排期</div>
                  ) : (
                    selectedDayItems.map((it) => (
                      <div key={it.id} className="sm-board-row" onClick={() => setFocusedItemId(it.id)}>
                        <Checkbox
                          checked={it.status === 'done'}
                          aria-label={`完成 ${it.title}`}
                          onClick={(e) => e.stopPropagation()}
                          onCheckedChange={() => void handleToggleDone(it)}
                        />
                        <span
                          className="sm-board-row-title"
                          data-done={it.status === 'done' ? 'true' : undefined}
                        >
                          {it.title || '无标题'}
                        </span>
                      </div>
                    ))
                  )}
                </Stack>
              </div>
            ) : (
              <>
                <form className="sm-board-quick" onSubmit={(e) => void handleQuickAdd(e)}>
                  <Plus size={13} style={{ color: 'var(--sk-fg-subtle)', flexShrink: 0 }} />
                  <input
                    className="sm-quick-input"
                    placeholder={
                      activeTab.kind === 'tag'
                        ? `在 ${activeTab.label} 下记一笔…`
                        : activeTab.kind === 'folder'
                          ? `在「${activeTab.label}」下记一笔…`
                          : activeTab.kind === 'todos'
                            ? '添加待办，回车保存…'
                            : '随手记一笔，回车保存…'
                    }
                    value={quickInput}
                    onChange={(e) => setQuickInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e)) e.stopPropagation();
                    }}
                  />
                </form>

                {tabItems.length === 0 ? (
                  <div className="sm-board-empty">
                    <Text size="xs" tone="muted">
                      暂无内容，在上方输入回车即可记录
                    </Text>
                  </div>
                ) : (
                  <div className="sm-board-list">
                    {tabItems.map((item) => {
                      const due = formatDueLabel(item.dueAt);
                      const excerpt = item.contentMd.trim().split('\n')[0] ?? '';
                      return (
                        <div
                          key={item.id}
                          className="sm-board-row"
                          onClick={() => setFocusedItemId(item.id)}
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
                          <div className="sm-board-row-copy">
                            <div
                              className="sm-board-row-title"
                              data-done={item.status === 'done' ? 'true' : undefined}
                            >
                              {item.title || '无标题'}
                            </div>
                            {excerpt ? <div className="sm-board-row-sub">{excerpt}</div> : null}
                          </div>
                          {due ? (
                            <span
                              className={
                                due.overdue ? 'sm-board-due sm-item-sub-overdue' : 'sm-board-due'
                              }
                            >
                              {due.text}
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

export function StickyApp() {
  return (
    <ThemeProvider defaultPreset="pure" defaultMode="light" storageKey="sumemo-theme-v2">
      <TooltipProvider>
        <ToastProvider>
          <StickyBoardInner />
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
