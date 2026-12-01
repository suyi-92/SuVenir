import React from 'react';
import {
  ArrowLeft,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Droplet,
  ExternalLink,
  Folder,
  Grid2x2,
  Hash,
  Layers,
  Lock,
  MousePointerClick,
  Pencil,
  Pin,
  PinOff,
  Plus,
  SlidersHorizontal,
  Sparkles,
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
  type MenuItemEntry,
} from '@sukit/primitives';
import { getSuMemoClient, isTauriRuntime } from '../lib/client.ts';
import {
  buildMonthGrid,
  filterItems,
  formatDueLabel,
  formatFullDateSummary,
  getQuadrant,
  isSameLocalDay,
  parseQuickCapture,
  quadrantFlags,
  startOfLocalDay,
  type NavSection,
} from '../lib/memoLogic.ts';
import { stripInlineMarkdown } from '../lib/markdownCodec.ts';
import {
  MAIN_BOARD_ID,
  buildSingleCategoryStickyInput,
  buildSingleFolderStickyInput,
  buildSingleItemStickyInput,
  buildSingleTagStickyInput,
  createSingleStickyState,
  makeFolderTab,
  makeItemTab,
  makeTagTab,
  parseBoardState,
  removeBoardTab,
  serializeBoardState,
  upsertBoardTab,
  type SingleCategoryKind,
  type StickyBoardState,
  type StickyBoardTab,
} from '../lib/stickyBoard.ts';
import {
  PIN_LAYER_LABELS,
  QUADRANT_META,
  type Item,
  type NoteColor,
  type PinLayer,
  type QuadrantKey,
  type StickyWindowConfig,
  type WorkspaceSnapshot,
} from '../types.ts';
import { ColorPickerRow } from './ColorPickerRow.tsx';
import { MarkdownEditor, type MarkdownEditorHandle } from './MarkdownEditor.tsx';
import { MemoContextMenu } from './MemoContextMenu.tsx';
import { MemoDatePicker } from './MemoDatePicker.tsx';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const BG_ALPHA_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: '全透' },
  { value: 0.45, label: '45%' },
  { value: 0.75, label: '75%' },
  { value: 1.0, label: '实底' },
];

type ClearTextTone = 'light' | 'dark';

function readClearTextTone(windowId: string): ClearTextTone {
  try {
    const raw = window.localStorage.getItem(`sumemo.clearTone.${windowId}`);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // Ignore storage read failure
  }
  return 'light';
}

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

function inferSyntheticStickyConfig(
  windowId: string,
  snapshot: WorkspaceSnapshot,
): StickyWindowConfig | null {
  const singleKindMap: Record<string, SingleCategoryKind> = {
    sticky_single_today: 'today',
    sticky_single_todos: 'todos',
    sticky_single_notes: 'notes',
    sticky_single_quadrant: 'quadrant',
    sticky_single_calendar: 'calendar',
  };
  const presetKind = singleKindMap[windowId];
  if (presetKind) {
    const built = buildSingleCategoryStickyInput(presetKind);
    return {
      id: windowId,
      widgetType: built.widgetType,
      targetItemId: null,
      targetFolderId: null,
      title: built.title ?? '桌面贴片',
      colorToken: built.colorToken ?? 'default',
      x: 160,
      y: 120,
      width: built.width ?? 336,
      height: built.height ?? 430,
      monitorId: null,
      pinLayer: snapshot.settings.defaultPinLayer,
      clickThrough: false,
      edgeDock: 'none',
      opacity: 0.9,
      collapsed: false,
      visible: true,
      tabsJson: built.tabsJson ?? null,
      updatedAt: Date.now(),
    };
  }
  if (windowId.startsWith('sticky_folder_')) {
    const folderId = windowId.slice('sticky_folder_'.length);
    const folder = snapshot.folders.find((f) => f.id === folderId);
    if (folder) {
      const built = buildSingleFolderStickyInput(folder);
      return {
        id: windowId,
        widgetType: 'todo_view',
        targetItemId: null,
        targetFolderId: folder.id,
        title: folder.name,
        colorToken: 'default',
        x: 160,
        y: 120,
        width: 336,
        height: 430,
        monitorId: null,
        pinLayer: snapshot.settings.defaultPinLayer,
        clickThrough: false,
        edgeDock: 'none',
        opacity: 0.9,
        collapsed: false,
        visible: true,
        tabsJson: built.tabsJson ?? null,
        updatedAt: Date.now(),
      };
    }
  }
  if (windowId.startsWith('sticky_tag_')) {
    const tag = decodeURIComponent(windowId.slice('sticky_tag_'.length));
    if (tag) {
      const built = buildSingleTagStickyInput(tag);
      return {
        id: windowId,
        widgetType: 'todo_view',
        targetItemId: null,
        targetFolderId: null,
        title: `#${tag}`,
        colorToken: 'lavender',
        x: 160,
        y: 120,
        width: 336,
        height: 420,
        monitorId: null,
        pinLayer: snapshot.settings.defaultPinLayer,
        clickThrough: false,
        edgeDock: 'none',
        opacity: 0.9,
        collapsed: false,
        visible: true,
        tabsJson: built.tabsJson ?? null,
        updatedAt: Date.now(),
      };
    }
  }
  return null;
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
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [addTabOpen, setAddTabOpen] = React.useState(false);
  const [stickyDateOpen, setStickyDateOpen] = React.useState(false);
  const [doneGroupOpen, setDoneGroupOpen] = React.useState(true);
  const [dragOverQuadrant, setDragOverQuadrant] = React.useState<QuadrantKey | null>(null);
  const [tabFade, setTabFade] = React.useState<'none' | 'left' | 'right' | 'both'>('none');
  const [clearTone, setClearToneState] = React.useState<ClearTextTone>(() =>
    readClearTextTone(windowId),
  );
  const lastNonZeroOpacityRef = React.useRef<number>(0.9);

  const setClearTone = React.useCallback(
    (next: ClearTextTone) => {
      setClearToneState(next);
      try {
        window.localStorage.setItem(`sumemo.clearTone.${windowId}`, next);
      } catch {
        // Ignore storage write failure
      }
    },
    [windowId],
  );

  const tabsTrackRef = React.useRef<HTMLDivElement | null>(null);
  const tabItemRefs = React.useRef<Record<string, HTMLDivElement | null>>({});
  const noteTitleRef = React.useRef<HTMLInputElement | null>(null);
  const noteMdRef = React.useRef<MarkdownEditorHandle | null>(null);
  const passthroughBtnRef = React.useRef<HTMLButtonElement | null>(null);

  const [calMonth, setCalMonth] = React.useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedCalDayMs, setSelectedCalDayMs] = React.useState(() => startOfLocalDay(Date.now()));

  // Atomic inline note draft: { id, title, body } so initial mount frame never flashes ""
  const [draftState, setDraftState] = React.useState<{
    id: string;
    title: string;
    body: string;
  } | null>(null);
  const editingRef = React.useRef<{ id: string; title: string; body: string; dirty: boolean } | null>(null);
  const inFlightSaveCountRef = React.useRef(0);
  const latestLoadReqRef = React.useRef(0);
  const ephemeralIdsRef = React.useRef<Set<string>>(new Set());
  const prevActiveItemIdRef = React.useRef<string | null>(null);
  const saveTimerRef = React.useRef<number | null>(null);

  const loadSnapshot = React.useCallback(async () => {
    const reqId = ++latestLoadReqRef.current;
    const snap = await client.snapshot();
    if (reqId !== latestLoadReqRef.current) return;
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
    const exact = snapshot.stickyWindows.find((w) => w.id === windowId);
    if (exact) return exact;
    const synthetic = inferSyntheticStickyConfig(windowId, snapshot);
    if (synthetic) return synthetic;
    return (
      snapshot.stickyWindows.find((w) => w.id === MAIN_BOARD_ID) ??
      snapshot.stickyWindows[0] ??
      null
    );
  }, [snapshot, windowId]);

  const boardState = React.useMemo<StickyBoardState>(() => {
    if (stickyCfg?.widgetType === 'note' && stickyCfg.targetItemId) {
      const target = snapshot?.items.find((i) => i.id === stickyCfg.targetItemId);
      const tab = target
        ? makeItemTab(target)
        : {
            id: `item:${stickyCfg.targetItemId}`,
            kind: 'item' as const,
            label: stickyCfg.title || '便签贴',
            refId: stickyCfg.targetItemId,
          };
      return createSingleStickyState(tab);
    }
    if (stickyCfg?.tabsJson) {
      return parseBoardState(stickyCfg.tabsJson);
    }
    if (stickyCfg?.widgetType === 'quadrant') {
      return createSingleStickyState({ id: 'quadrant', kind: 'quadrant', label: '四象限' });
    }
    if (stickyCfg?.widgetType === 'calendar') {
      return createSingleStickyState({ id: 'calendar', kind: 'calendar', label: '日程月历' });
    }
    if (stickyCfg?.widgetType === 'todo_view') {
      if (stickyCfg.targetFolderId) {
        const folder = snapshot?.folders.find((f) => f.id === stickyCfg.targetFolderId);
        return createSingleStickyState(
          folder
            ? makeFolderTab(folder)
            : {
                id: `folder:${stickyCfg.targetFolderId}`,
                kind: 'folder',
                label: stickyCfg.title,
                refId: stickyCfg.targetFolderId,
              },
        );
      }
      return createSingleStickyState({ id: 'todos', kind: 'todos', label: '待办清单' });
    }
    return parseBoardState(stickyCfg?.tabsJson);
  }, [stickyCfg, snapshot?.items, snapshot?.folders]);

  const isSingleMode = Boolean(
    stickyCfg ? stickyCfg.widgetType !== 'board' || boardState.mode === 'single' : boardState.mode === 'single',
  );
  const activeTab = React.useMemo(
    () => boardState.tabs.find((t) => t.id === boardState.activeTabId) ?? boardState.tabs[0]!,
    [boardState],
  );
  const isSingleNoteSticky = isSingleMode && activeTab.kind === 'item';

  const opacity = stickyCfg?.opacity ?? 0.9;
  const isFullClear = opacity <= 0.03;

  React.useEffect(() => {
    if (opacity > 0.12) {
      lastNonZeroOpacityRef.current = opacity;
    }
  }, [opacity]);

  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!inTauri && opacity < 0.98) {
      document.documentElement.dataset.previewWallpaper = 'true';
      document.documentElement.dataset.previewClearTone = opacity < 0.18 ? clearTone : '';
    } else {
      delete document.documentElement.dataset.previewWallpaper;
      delete document.documentElement.dataset.previewClearTone;
    }
    return () => {
      delete document.documentElement.dataset.previewWallpaper;
      delete document.documentElement.dataset.previewClearTone;
    };
  }, [clearTone, inTauri, opacity]);

  const updateTabScrollMask = React.useCallback(() => {
    const el = tabsTrackRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setTabFade(left && right ? 'both' : left ? 'left' : right ? 'right' : 'none');
  }, []);

  React.useLayoutEffect(() => {
    if (isSingleMode) return;
    updateTabScrollMask();
    const el = tabsTrackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateTabScrollMask);
    ro.observe(el);
    return () => ro.disconnect();
  }, [boardState.tabs.length, isSingleMode, stickyCfg?.collapsed, updateTabScrollMask]);

  React.useEffect(() => {
    if (isSingleMode) return;
    const el = tabItemRefs.current[activeTab.id];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }
    const timer = window.setTimeout(updateTabScrollMask, 200);
    return () => window.clearTimeout(timer);
  }, [activeTab.id, boardState.tabs.length, isSingleMode, updateTabScrollMask]);

  const activeItemId = activeTab.kind === 'item' ? (activeTab.refId ?? null) : focusedItemId;
  const activeItem = React.useMemo<Item | null>(() => {
    if (!snapshot || !activeItemId) return null;
    return snapshot.items.find((it) => it.id === activeItemId && it.trashedAt === null) ?? null;
  }, [snapshot, activeItemId]);
  const activeDraftTitle = activeItem
    ? draftState?.id === activeItem.id
      ? draftState.title
      : activeItem.title
    : '';
  const activeDraftBody = activeItem
    ? draftState?.id === activeItem.id
      ? draftState.body
      : activeItem.contentMd
    : '';

  const discardIfBlankEphemeral = React.useCallback(
    async (itemId: string | null): Promise<boolean> => {
      if (!itemId || !ephemeralIdsRef.current.has(itemId)) return false;
      const draft = editingRef.current;
      const source =
        draft && draft.id === itemId
          ? { title: draft.title, body: draft.body }
          : (() => {
              const found = snapshot?.items.find((it) => it.id === itemId);
              return found ? { title: found.title, body: found.contentMd } : null;
            })();
      if (source && !source.title.trim() && !source.body.trim()) {
        ephemeralIdsRef.current.delete(itemId);
        if (draft?.id === itemId) {
          draft.dirty = false;
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
        }
        await client.purgeItem(itemId, originId).catch(() => {});
        await loadSnapshot();
        return true;
      }
      ephemeralIdsRef.current.delete(itemId);
      return false;
    },
    [client, loadSnapshot, originId, snapshot?.items],
  );

  const flushPendingDraft = React.useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const cur = editingRef.current;
    if (cur && cur.dirty) {
      if (ephemeralIdsRef.current.has(cur.id) && !cur.title.trim() && !cur.body.trim()) {
        cur.dirty = false;
        return;
      }
      const targetId = cur.id;
      const sentTitle = cur.title;
      const sentBody = cur.body;
      cur.dirty = false;
      inFlightSaveCountRef.current += 1;
      try {
        const saved = await client.updateItem({
          id: targetId,
          title: sentTitle,
          contentMd: sentBody,
          originWindowId: originId,
        });
        // Invalidate any older in-flight snapshot reads and merge saved item immediately
        // so task checkbox toggles never snap back to stale pre-save contentMd.
        latestLoadReqRef.current += 1;
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((it) => (it.id === saved.id ? saved : it)),
              }
            : prev,
        );
      } catch {
        // Ignore transient write error
      } finally {
        inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1);
      }
    }
  }, [client, originId]);

  React.useEffect(() => {
    const prevId = prevActiveItemIdRef.current;
    if (prevId && prevId !== (activeItem?.id ?? null)) {
      void discardIfBlankEphemeral(prevId).then((discarded) => {
        if (!discarded && editingRef.current?.id === prevId && editingRef.current.dirty) {
          void flushPendingDraft();
        }
      });
    }
    prevActiveItemIdRef.current = activeItem?.id ?? null;

    if (!activeItem) {
      editingRef.current = null;
      setDraftState(null);
      return;
    }
    if (editingRef.current?.id !== activeItem.id) {
      editingRef.current = {
        id: activeItem.id,
        title: activeItem.title,
        body: activeItem.contentMd,
        dirty: false,
      };
      setDraftState({
        id: activeItem.id,
        title: activeItem.title,
        body: activeItem.contentMd,
      });
    } else if (!editingRef.current.dirty && inFlightSaveCountRef.current === 0) {
      if (
        editingRef.current.title !== activeItem.title ||
        editingRef.current.body !== activeItem.contentMd
      ) {
        editingRef.current.title = activeItem.title;
        editingRef.current.body = activeItem.contentMd;
        setDraftState({
          id: activeItem.id,
          title: activeItem.title,
          body: activeItem.contentMd,
        });
      }
    }
  }, [activeItem, discardIfBlankEphemeral, flushPendingDraft]);

  React.useEffect(() => {
    return () => {
      void flushPendingDraft();
    };
  }, [flushPendingDraft]);

  const scheduleNoteSave = (
    itemId: string,
    nextTitle: string,
    nextBody: string,
    immediate = false,
  ) => {
    if (nextTitle.trim() || nextBody.trim()) {
      ephemeralIdsRef.current.delete(itemId);
    }
    editingRef.current = { id: itemId, title: nextTitle, body: nextBody, dirty: true };
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (immediate) {
      void flushPendingDraft();
      return;
    }
    saveTimerRef.current = window.setTimeout(() => {
      void flushPendingDraft();
    }, 220);
  };

  const patchSelf = React.useCallback(
    async (patch: Partial<StickyWindowConfig>) => {
      const targetId = stickyCfg?.id ?? windowId;
      const existsInDb = Boolean(snapshot?.stickyWindows.some((w) => w.id === targetId));
      if (!stickyCfg || !existsInDb) {
        await client.openSticky({
          id: targetId,
          widgetType: stickyCfg?.widgetType ?? 'board',
          targetItemId: stickyCfg?.targetItemId ?? null,
          targetFolderId: stickyCfg?.targetFolderId ?? null,
          title: patch.title ?? stickyCfg?.title ?? 'SuMemo 贴片',
          colorToken: patch.colorToken ?? stickyCfg?.colorToken ?? 'default',
          pinLayer: patch.pinLayer ?? stickyCfg?.pinLayer ?? 'normal',
          opacity: patch.opacity ?? stickyCfg?.opacity ?? 0.9,
          tabsJson: patch.tabsJson ?? stickyCfg?.tabsJson ?? serializeBoardState(boardState),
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
    [boardState, client, loadSnapshot, originId, snapshot?.stickyWindows, stickyCfg, windowId],
  );

  const commitBoardState = React.useCallback(
    async (next: StickyBoardState) => {
      const curFocused = focusedItemId;
      if (curFocused) {
        const discarded = await discardIfBlankEphemeral(curFocused);
        if (!discarded) await flushPendingDraft();
      } else {
        await flushPendingDraft();
      }
      setFocusedItemId(null);
      await patchSelf({ tabsJson: serializeBoardState(next) });
    },
    [discardIfBlankEphemeral, flushPendingDraft, focusedItemId, patchSelf],
  );

  const leaveInlineEditor = React.useCallback(async () => {
    const curId = focusedItemId;
    setFocusedItemId(null);
    if (curId) {
      const discarded = await discardIfBlankEphemeral(curId);
      if (!discarded) {
        await flushPendingDraft();
        await loadSnapshot();
      }
    }
  }, [discardIfBlankEphemeral, flushPendingDraft, focusedItemId, loadSnapshot]);

  const handleSelectTab = (tabId: string) => {
    if (tabId === boardState.activeTabId) {
      if (focusedItemId) {
        void leaveInlineEditor();
      }
      return;
    }
    void commitBoardState({ ...boardState, mode: 'board', activeTabId: tabId });
  };

  const handleToggleOrPinTab = (tab: StickyBoardTab) => {
    const alreadyExists = boardState.tabs.some((t) => t.id === tab.id);
    const nextState = upsertBoardTab(boardState, tab);
    if (alreadyExists) {
      setAddTabOpen(false);
    }
    void commitBoardState(nextState);
  };

  const handleRemoveTab = (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    void commitBoardState(removeBoardTab(boardState, tabId));
  };

  const handleToggleFullClear = () => {
    if (isFullClear) {
      const restored = Math.max(0.45, Math.min(1, lastNonZeroOpacityRef.current || 0.9));
      void patchSelf({ opacity: restored });
    } else {
      lastNonZeroOpacityRef.current = opacity;
      void patchSelf({ opacity: 0 });
    }
  };

  const handleSpawnFreshSingleNote = async () => {
    await flushPendingDraft();
    const created = await client.createItem({
      kind: 'note',
      title: '',
      contentMd: '',
      colorToken: activeColor === 'default' ? 'amber' : activeColor,
      originWindowId: originId,
    });
    const opened = await client.openSticky(buildSingleItemStickyInput(created, originId));
    if (!inTauri) {
      window.location.assign(`/sticky.html?windowId=${encodeURIComponent(opened.id)}`);
    }
  };

  const handleOpenMultiTabBoard = async () => {
    await flushPendingDraft();
    setSettingsOpen(false);
    const existingBoard = snapshot?.stickyWindows.find((w) => w.id === MAIN_BOARD_ID);
    const opened = await client.openSticky({
      id: MAIN_BOARD_ID,
      widgetType: 'board',
      title: 'SuMemo 多标签大贴条',
      colorToken: existingBoard?.colorToken ?? 'default',
      tabsJson: existingBoard?.tabsJson ?? null,
      originWindowId: originId,
    });
    if (!inTauri) {
      window.location.assign(`/sticky.html?windowId=${encodeURIComponent(opened.id)}`);
    }
  };

  const handleDetachTabAsSingle = async (tabToDetach: StickyBoardTab = activeTab) => {
    await flushPendingDraft();
    setSettingsOpen(false);
    let opened: StickyWindowConfig;
    if (tabToDetach.kind === 'item' && tabToDetach.refId) {
      const target =
        items.find((it) => it.id === tabToDetach.refId) ??
        ({ id: tabToDetach.refId, title: tabToDetach.label, colorToken: activeColor } as const);
      opened = await client.openSticky(buildSingleItemStickyInput(target, originId));
    } else if (tabToDetach.kind === 'folder' && tabToDetach.refId) {
      const f = folders.find((it) => it.id === tabToDetach.refId) ?? {
        id: tabToDetach.refId,
        name: tabToDetach.label,
      };
      opened = await client.openSticky(buildSingleFolderStickyInput(f, originId));
    } else if (tabToDetach.kind === 'tag' && tabToDetach.refId) {
      opened = await client.openSticky(buildSingleTagStickyInput(tabToDetach.refId, originId));
    } else {
      const kind = (
        tabToDetach.kind === 'today' ||
        tabToDetach.kind === 'todos' ||
        tabToDetach.kind === 'notes' ||
        tabToDetach.kind === 'quadrant' ||
        tabToDetach.kind === 'calendar'
          ? tabToDetach.kind
          : 'today'
      ) as SingleCategoryKind;
      opened = await client.openSticky(buildSingleCategoryStickyInput(kind, originId));
    }
    if (!inTauri) {
      window.location.assign(`/sticky.html?windowId=${encodeURIComponent(opened.id)}`);
    }
  };

  const handleDetachCurrentTabAsSingle = () => handleDetachTabAsSingle(activeTab);

  const activeColor: NoteColor =
    isSingleNoteSticky && activeItem
      ? activeItem.colorToken
      : (stickyCfg?.colorToken ?? 'default');
  const pinLayer: PinLayer = stickyCfg?.pinLayer ?? 'normal';
  const collapsed = stickyCfg?.collapsed ?? false;
  const clickThrough = stickyCfg?.clickThrough ?? false;
  const targetStickyId = stickyCfg?.id ?? windowId;

  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    if (opacity < 0.18) {
      document.documentElement.dataset.stickyClearTone = clearTone;
      delete document.documentElement.dataset.stickyTint;
    } else {
      delete document.documentElement.dataset.stickyClearTone;
      document.documentElement.dataset.stickyTint = activeColor;
    }
    return () => {
      delete document.documentElement.dataset.stickyClearTone;
      delete document.documentElement.dataset.stickyTint;
    };
  }, [activeColor, clearTone, opacity]);

  const syncPassthroughHotspot = React.useCallback(() => {
    if (!inTauri) return;
    const btn = passthroughBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      void client
        .setPassthroughHotspot(targetStickyId, rect.left, rect.top, rect.width, rect.height)
        .catch(() => {});
    }
  }, [client, inTauri, targetStickyId]);

  React.useLayoutEffect(() => {
    syncPassthroughHotspot();
    if (!inTauri || typeof window === 'undefined') return;
    const onResize = () => syncPassthroughHotspot();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [clickThrough, collapsed, inTauri, isSingleMode, syncPassthroughHotspot]);

  const handleChangeStickyColor = async (colorToken: NoteColor) => {
    if (activeItem) {
      await client.updateItem({
        id: activeItem.id,
        colorToken,
        originWindowId: originId,
      });
    }
    await patchSelf({ colorToken });
  };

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
      colorToken: activeColor === 'default' ? undefined : activeColor,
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

  const handleDropToQuadrant = async (itemId: string, target: QuadrantKey) => {
    const flags = quadrantFlags(target);
    setDragOverQuadrant(null);
    await client.updateItem({
      id: itemId,
      kind: 'todo',
      importance: flags.importance,
      urgency: flags.urgency,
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
    () =>
      items
        .filter((it) => it.trashedAt === null && (it.title.trim().length > 0 || it.contentMd.trim().length > 0))
        .slice(0, 6),
    [items],
  );

  const pinnedTabIds = React.useMemo(() => new Set(boardState.tabs.map((t) => t.id)), [boardState.tabs]);

  const singleHeaderMeta = React.useMemo(() => {
    if (!isSingleMode) {
      return {
        title: collapsed ? `SuMemo · ${activeTab.label}` : 'SuMemo 大贴条',
        count: null as number | null,
      };
    }
    if (activeTab.kind === 'item') {
      if (collapsed) {
        return {
          title: activeDraftTitle.trim() || activeItem?.title.trim() || '未命名便签',
          count: null,
        };
      }
      return {
        title: activeItem?.kind === 'todo' ? '待办便签贴' : '桌面便签贴',
        count: null,
      };
    }
    if (activeTab.kind === 'today') return { title: '今日待办', count: tabItems.length };
    if (activeTab.kind === 'todos') {
      return { title: '待办清单', count: tabItems.filter((i) => i.status !== 'done').length };
    }
    if (activeTab.kind === 'notes') return { title: '便签速记', count: tabItems.length };
    if (activeTab.kind === 'quadrant') return { title: '四象限', count: tabItems.filter((i) => i.status !== 'done').length };
    if (activeTab.kind === 'calendar') return { title: '日程月历', count: selectedDayItems.length };
    if (activeTab.kind === 'folder') return { title: activeTab.label, count: tabItems.length };
    if (activeTab.kind === 'tag') return { title: activeTab.label, count: tabItems.length };
    return { title: stickyCfg?.title ?? '桌面贴片', count: null };
  }, [activeDraftTitle, activeItem?.kind, activeItem?.title, activeTab, collapsed, isSingleMode, selectedDayItems.length, stickyCfg?.title, tabItems]);

  const renderSingleHeaderIcon = () => {
    if (!isSingleMode) {
      return <img src="/sumemo-32.png" alt="SuMemo" className="sm-board-icon" />;
    }
    if (activeTab.kind === 'item') {
      return <span className="sm-item-dot" data-sumemo-tint={activeColor} />;
    }
    if (activeTab.kind === 'today') return <Sun size={13} className="sm-single-head-icon" />;
    if (activeTab.kind === 'todos') return <CheckSquare size={13} className="sm-single-head-icon" />;
    if (activeTab.kind === 'notes') return <StickyNote size={13} className="sm-single-head-icon" />;
    if (activeTab.kind === 'quadrant') return <Grid2x2 size={13} className="sm-single-head-icon" />;
    if (activeTab.kind === 'calendar') return <Calendar size={13} className="sm-single-head-icon" />;
    if (activeTab.kind === 'folder') return <Folder size={13} className="sm-single-head-icon" />;
    if (activeTab.kind === 'tag') return <Hash size={13} className="sm-single-head-icon" />;
    return <Sparkles size={13} className="sm-single-head-icon" />;
  };

  const closeCurrentSticky = () => {
    void flushPendingDraft().finally(() => {
      if (stickyCfg) {
        void client.closeSticky(stickyCfg.id, false, originId).catch(() => {
          if (inTauri) void client.closeWindow().catch(() => {});
        });
      } else if (inTauri) {
        void client.closeWindow().catch(() => {});
      }
    });
  };

  const headerContextMenuItems: MenuItemEntry[] = [
    ...(isSingleMode
      ? ([
          {
            id: 'sticky-head-new',
            label: '新建独立桌面便签',
            icon: <Plus size={14} />,
            onSelect: () => void handleSpawnFreshSingleNote(),
          },
        ] satisfies MenuItemEntry[])
      : []),
    {
      id: 'sticky-head-clear',
      label: isFullClear ? '恢复纸张底色' : '一键全透背景',
      icon: <Droplet size={14} />,
      onSelect: handleToggleFullClear,
    },
    {
      id: 'sticky-head-pass',
      label: '开启鼠标穿透',
      icon: <MousePointerClick size={14} />,
      onSelect: () => void patchSelf({ clickThrough: true }),
    },
    { type: 'separator', id: 'sep-sticky-head-layer' },
    { type: 'label', id: 'lbl-sticky-head-layer', label: '窗口层级' },
    {
      id: 'sticky-layer-embed',
      label: PIN_LAYER_LABELS.desktop_embed,
      icon: pinLayer === 'desktop_embed' ? <Check size={14} /> : <span className="sm-menu-icon-blank" />,
      onSelect: () => void patchSelf({ pinLayer: 'desktop_embed' }),
    },
    {
      id: 'sticky-layer-normal',
      label: PIN_LAYER_LABELS.normal,
      icon: pinLayer === 'normal' ? <Check size={14} /> : <span className="sm-menu-icon-blank" />,
      onSelect: () => void patchSelf({ pinLayer: 'normal' }),
    },
    {
      id: 'sticky-layer-top',
      label: PIN_LAYER_LABELS.always_on_top,
      icon: pinLayer === 'always_on_top' ? <Check size={14} /> : <span className="sm-menu-icon-blank" />,
      onSelect: () => void patchSelf({ pinLayer: 'always_on_top' }),
    },
    { type: 'separator', id: 'sep-sticky-head-ops' },
    {
      id: 'sticky-head-collapse',
      label: collapsed ? '展开贴片内容' : '收起为胶囊条',
      icon: collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />,
      onSelect: () => void patchSelf({ collapsed: !collapsed }),
    },
    {
      id: 'sticky-head-switch-mode',
      label: isSingleMode ? '打开多标签大贴条' : '拆当前标签为独立贴片',
      icon: isSingleMode ? <Layers size={14} /> : <StickyNote size={14} />,
      onSelect: () =>
        void (isSingleMode ? handleOpenMultiTabBoard() : handleDetachCurrentTabAsSingle()),
    },
    {
      id: 'sticky-head-main',
      label: '打开 SuMemo 主工作台',
      icon: <ExternalLink size={14} />,
      onSelect: () => void client.showMainWindow(),
    },
    { type: 'separator', id: 'sep-sticky-head-close' },
    {
      id: 'sticky-head-close',
      label: '关闭贴片',
      icon: <X size={14} />,
      tone: 'danger',
      onSelect: closeCurrentSticky,
    },
  ];

  const buildBoardTabContextMenu = (tab: StickyBoardTab): MenuItemEntry[] => [
    {
      id: `tab-select-${tab.id}`,
      label: `切换至「${tab.label}」`,
      icon: <Check size={14} />,
      onSelect: () => handleSelectTab(tab.id),
    },
    {
      id: `tab-detach-${tab.id}`,
      label: '拆为独立桌面贴片',
      icon: <ExternalLink size={14} />,
      onSelect: () => void handleDetachTabAsSingle(tab),
    },
    { type: 'separator', id: `sep-tab-close-${tab.id}` },
    {
      id: `tab-close-${tab.id}`,
      label: '移出此标签',
      icon: <X size={14} />,
      disabled: boardState.tabs.length <= 1,
      onSelect: () => void commitBoardState(removeBoardTab(boardState, tab.id)),
    },
    {
      id: `tab-close-others-${tab.id}`,
      label: '移出其他标签',
      disabled: boardState.tabs.length <= 1,
      onSelect: () =>
        void commitBoardState({
          mode: 'board',
          activeTabId: tab.id,
          tabs: [tab],
        }),
    },
  ];

  const buildStickyItemContextMenu = (item: Item): MenuItemEntry[] => [
    {
      id: `sitem-edit-${item.id}`,
      label: '编辑内容',
      icon: <Pencil size={14} />,
      onSelect: () => setFocusedItemId(item.id),
    },
    {
      id: `sitem-done-${item.id}`,
      label:
        item.kind === 'todo'
          ? item.status === 'done'
            ? '重新打开待办'
            : '标记为已完成'
          : '转为待办事项',
      icon: <CheckSquare size={14} />,
      onSelect: () => {
        if (item.kind === 'todo') {
          void handleToggleDone(item);
        } else {
          void client
            .updateItem({ id: item.id, kind: 'todo', originWindowId: originId })
            .then(() => loadSnapshot());
        }
      },
    },
    {
      id: `sitem-pin-${item.id}`,
      label: item.pinned ? '取消置顶' : '置顶',
      icon: item.pinned ? <PinOff size={14} /> : <Pin size={14} />,
      onSelect: () =>
        void client
          .updateItem({ id: item.id, pinned: !item.pinned, originWindowId: originId })
          .then(() => loadSnapshot()),
    },
    {
      id: `sitem-pop-${item.id}`,
      label: '弹出为独立桌面便签',
      icon: <ExternalLink size={14} />,
      onSelect: () => void client.openSticky(buildSingleItemStickyInput(item, originId)),
    },
    {
      id: `sitem-copy-${item.id}`,
      label: '复制内容',
      icon: <Copy size={14} />,
      onSelect: () => {
        const text = item.title.trim()
          ? item.contentMd.trim()
            ? `# ${item.title.trim()}\n\n${item.contentMd}`
            : item.title.trim()
          : item.contentMd;
        void navigator.clipboard.writeText(text).catch(() => {});
      },
    },
    { type: 'separator', id: `sep-sitem-trash-${item.id}` },
    {
      id: `sitem-trash-${item.id}`,
      label: '移入回收站',
      icon: <Trash2 size={14} />,
      tone: 'danger',
      onSelect: () => {
        ephemeralIdsRef.current.delete(item.id);
        void client.trashItem(item.id, originId).then(() => loadSnapshot());
      },
    },
  ];

  const renderBoardItemRow = (item: Item) => {
    const due = formatDueLabel(item.dueAt);
    const excerpt =
      item.contentMd
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('```') && !/^(?:---+|\*\*\*+|___+)$/.test(l))
        .map((l) =>
          stripInlineMarkdown(
            l.replace(/^-\s*\[[ xX]\]\s*/, '').replace(/^(?:[-*]\s+|#{1,6}\s+|>\s*|\d+\.\s+)+/, ''),
          ),
        )
        .find((l) => l.length > 0) ?? '';
    return (
      <MemoContextMenu
        key={item.id}
        label={`${item.title || '无标题'} 操作菜单`}
        disabled={clickThrough}
        items={buildStickyItemContextMenu(item)}
      >
        <div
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
              className="sm-board-due"
              data-overdue={due.overdue && item.status !== 'done' ? 'true' : undefined}
            >
              {due.text}
            </span>
          ) : null}
        </div>
      </MemoContextMenu>
    );
  };

  const openTodoRows = React.useMemo(
    () => (activeTab.kind === 'todos' ? tabItems.filter((it) => it.status !== 'done') : []),
    [activeTab.kind, tabItems],
  );
  const doneTodoRows = React.useMemo(
    () => (activeTab.kind === 'todos' ? tabItems.filter((it) => it.status === 'done') : []),
    [activeTab.kind, tabItems],
  );

  return (
    <div
      className="sm-board-root"
      data-sumemo-tint={activeColor}
      data-sticky-mode={isSingleMode ? 'single' : 'board'}
      data-note-sticky={isSingleNoteSticky ? 'true' : undefined}
      data-ultra-clear={opacity < 0.18 ? 'true' : undefined}
      data-clear-tone={opacity < 0.18 ? clearTone : undefined}
      data-click-through={clickThrough ? 'true' : undefined}
      data-collapsed={collapsed ? 'true' : undefined}
      style={{ '--sm-bg-alpha': String(opacity) } as React.CSSProperties}
    >
      {/* Sleek draggable top bar (becomes a 40px rounded pill capsule when collapsed) */}
      <MemoContextMenu
        label="贴片顶栏菜单"
        disabled={clickThrough}
        items={headerContextMenuItems}
      >
      <header className="sm-board-header" onMouseDown={handleHeaderMouseDown}>
        <div className="sm-board-brand">
          {renderSingleHeaderIcon()}
          <span className="sm-board-name">{singleHeaderMeta.title}</span>
          {singleHeaderMeta.count !== null ? (
            <span className="sm-single-count-pill">{singleHeaderMeta.count}</span>
          ) : null}
          {!collapsed && pinLayer === 'always_on_top' ? (
            <Pin size={11} className="sm-board-pin-indicator" aria-label="已置顶" />
          ) : !collapsed && pinLayer === 'desktop_embed' ? (
            <Layers size={11} className="sm-board-pin-indicator" aria-label="贴在桌面" />
          ) : null}
        </div>

        <div className="sm-board-controls" data-no-drag="true">
          {!collapsed && isSingleMode ? (
            <Tooltip content="新建独立便签">
              <IconButton
                size="xs"
                variant="ghost"
                label="新建单张便签贴"
                icon={<Plus size={13} />}
                onClick={() => void handleSpawnFreshSingleNote()}
              />
            </Tooltip>
          ) : null}

          {!collapsed ? (
            <Tooltip content={isFullClear ? '恢复纸张底色' : '一键全透背景'}>
              <IconButton
                size="xs"
                variant="ghost"
                active={isFullClear}
                label={isFullClear ? '恢复纸张底色' : '一键全透背景'}
                icon={<Droplet size={13} />}
                onClick={handleToggleFullClear}
              />
            </Tooltip>
          ) : null}

          {!collapsed || clickThrough ? (
            <Tooltip content={clickThrough ? '关闭鼠标穿透' : '开启鼠标穿透'}>
              <IconButton
                ref={passthroughBtnRef}
                size="xs"
                variant="ghost"
                active={clickThrough}
                className="sm-passthrough-btn"
                data-passthrough-toggle="true"
                label={clickThrough ? '关闭鼠标穿透' : '开启鼠标穿透'}
                icon={clickThrough ? <Lock size={12} /> : <MousePointerClick size={13} />}
                onContextMenu={(e) => {
                  if (clickThrough) {
                    e.preventDefault();
                    e.stopPropagation();
                    void patchSelf({ clickThrough: false });
                  }
                }}
                onClick={() => {
                  if (settingsOpen && !clickThrough) setSettingsOpen(false);
                  void patchSelf({ clickThrough: !clickThrough });
                }}
              />
            </Tooltip>
          ) : null}

          {!collapsed ? (
            <Popover
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
              align="end"
              tooltip="贴片设置"
              className="sm-sticky-popover"
              trigger={
                <IconButton
                  size="xs"
                  variant="ghost"
                  label="背景透明与贴片设置"
                  icon={<SlidersHorizontal size={13} />}
                />
              }
            >
                <div className="sm-board-popover">
                  <div className="sm-sticky-pop-head">
                    <span className="sm-sticky-pop-title">
                      {isSingleMode ? '贴片设置' : '大贴条设置'}
                    </span>
                    <Tooltip content="关闭">
                      <IconButton
                        size="xs"
                        variant="ghost"
                        label="关闭设置面板"
                        icon={<X size={13} />}
                        onClick={() => setSettingsOpen(false)}
                      />
                    </Tooltip>
                  </div>

                  <Stack gap={1}>
                    <div className="sm-popover-row">
                      <span className="sm-popover-field-label">背景不透明度</span>
                      <span className="sm-nav-count">
                        {Math.round(opacity * 100) === 0 ? '全透悬浮' : `${Math.round(opacity * 100)}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="背景不透明度"
                      min={0}
                      max={100}
                      value={Math.round(opacity * 100)}
                      className="sm-opacity-slider-full"
                      onChange={(e) => void patchSelf({ opacity: Number(e.target.value) / 100 })}
                    />
                    <div className="sm-opacity-presets">
                      {BG_ALPHA_PRESETS.map((preset) => (
                        <button
                          key={preset.value}
                          type="button"
                          className="sm-opacity-chip"
                          data-active={Math.abs(opacity - preset.value) < 0.03 ? 'true' : undefined}
                          onClick={() => void patchSelf({ opacity: preset.value })}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </Stack>

                  {opacity < 0.18 ? (
                    <div className="sm-popover-row">
                      <span className="sm-popover-field-label">全透字色</span>
                      <SegmentedControl<ClearTextTone>
                        size="sm"
                        aria-label="全透字色"
                        value={clearTone}
                        onValueChange={setClearTone}
                        options={[
                          { value: 'light', label: '浅色白字' },
                          { value: 'dark', label: '深色墨字' },
                        ]}
                      />
                    </div>
                  ) : null}

                  <div className="sm-popover-block">
                    <span className="sm-board-pop-label">纸张底色（12 色）</span>
                    <ColorPickerRow
                      value={activeColor}
                      onChange={(colorToken) => void handleChangeStickyColor(colorToken)}
                    />
                  </div>

                  <div className="sm-popover-block">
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
                  </div>

                  <div className="sm-popover-row">
                    <span className="sm-popover-field-label">鼠标穿透锁定</span>
                    <Toggle
                      size="sm"
                      checked={clickThrough}
                      aria-label="鼠标穿透锁定"
                      onCheckedChange={(next) => void patchSelf({ clickThrough: next })}
                    />
                  </div>

                  <Divider />

                  <div className="sm-pop-actions-grid">
                    {isSingleMode ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        fullWidth
                        icon={<Layers size={12} />}
                        onClick={() => void handleOpenMultiTabBoard()}
                      >
                        多标签大贴条
                      </Button>
                    ) : (
                      <Button
                        size="xs"
                        variant="secondary"
                        fullWidth
                        icon={<StickyNote size={12} />}
                        onClick={() => void handleDetachCurrentTabAsSingle()}
                      >
                        拆为独立贴片
                      </Button>
                    )}

                    <Button
                      size="xs"
                      variant="ghost"
                      fullWidth
                      icon={<ExternalLink size={12} />}
                      onClick={() => {
                        setSettingsOpen(false);
                        void client.showMainWindow();
                      }}
                    >
                      打开主工作台
                    </Button>
                  </div>
                </div>
            </Popover>
          ) : null}

          <Tooltip content={collapsed ? '展开贴片' : '收起贴片'}>
            <IconButton
              size="xs"
              variant="ghost"
              label={collapsed ? '展开贴片' : '收起贴片'}
              icon={collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
              onClick={() => void patchSelf({ collapsed: !collapsed })}
            />
          </Tooltip>

          <Tooltip content="关闭贴片">
            <IconButton
              size="xs"
              variant="ghost"
              label="关闭贴片"
              icon={<X size={13} />}
              onClick={closeCurrentSticky}
            />
          </Tooltip>
        </div>
      </header>
      </MemoContextMenu>

      {!collapsed ? (
        <>
          {/* Multi-tab strip ONLY rendered in Complex All-in-One Board mode */}
          {!isSingleMode ? (
            <div className="sm-board-tabs-wrap">
              <div
                ref={tabsTrackRef}
                className="sm-board-tabs"
                data-fade={tabFade}
                role="tablist"
                aria-label="贴条标签页"
                onScroll={updateTabScrollMask}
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
                    <MemoContextMenu
                      key={tab.id}
                      label={`标签页 ${tab.label} 菜单`}
                      disabled={clickThrough}
                      items={buildBoardTabContextMenu(tab)}
                    >
                      <div
                        ref={(node) => {
                          tabItemRefs.current[tab.id] = node;
                        }}
                        role="tab"
                        tabIndex={isActive ? 0 : -1}
                        aria-selected={isActive}
                        data-active={isActive ? 'true' : undefined}
                        className="sm-board-tab"
                        onClick={() => handleSelectTab(tab.id)}
                        onAuxClick={(e) => {
                          if (e.button === 1 && boardState.tabs.length > 1) {
                            e.preventDefault();
                            handleRemoveTab(e, tab.id);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectTab(tab.id);
                          }
                        }}
                      >
                        <span className="sm-board-tab-label">{tab.label}</span>
                        {boardState.tabs.length > 1 ? (
                          <Tooltip content="移出标签（中键关闭）">
                            <button
                              type="button"
                              className="sm-board-tab-close"
                              aria-label={`移出标签 ${tab.label}`}
                              onClick={(e) => handleRemoveTab(e, tab.id)}
                            >
                              <X size={9} strokeWidth={2.2} />
                            </button>
                          </Tooltip>
                        ) : null}
                      </div>
                    </MemoContextMenu>
                  );
                })}
              </div>

              <Popover
                open={addTabOpen}
                onOpenChange={setAddTabOpen}
                align="end"
                tooltip="添加标签页"
                className="sm-sticky-popover"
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
                  <div className="sm-sticky-pop-head">
                    <span className="sm-sticky-pop-title">添加到大贴条</span>
                    <Tooltip content="关闭">
                      <IconButton
                        size="xs"
                        variant="ghost"
                        label="关闭添加面板"
                        icon={<X size={13} />}
                        onClick={() => setAddTabOpen(false)}
                      />
                    </Tooltip>
                  </div>

                  <div className="sm-board-pop-label">视图</div>
                  <div className="sm-add-tab-grid">
                    {builtinAddOptions.map((opt) => {
                      const pinned = pinnedTabIds.has(opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className="sm-add-tab-chip"
                          data-pinned={pinned ? 'true' : undefined}
                          onClick={() => handleToggleOrPinTab(opt)}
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
                          {pinned ? <Check size={10} /> : null}
                        </button>
                      );
                    })}
                  </div>

                  {allTags.length > 0 ? (
                    <>
                      <div className="sm-board-pop-label">标签</div>
                      <div className="sm-add-tab-grid">
                        {allTags.map((tag) => {
                          const tab = makeTagTab(tag);
                          const pinned = pinnedTabIds.has(tab.id);
                          return (
                            <button
                              key={tag}
                              type="button"
                              className="sm-add-tab-chip"
                              data-pinned={pinned ? 'true' : undefined}
                              onClick={() => handleToggleOrPinTab(tab)}
                            >
                              <Hash size={10} />
                              <span>{tag}</span>
                              {pinned ? <Check size={10} /> : null}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : null}

                  {folders.length > 0 ? (
                    <>
                      <div className="sm-board-pop-label">清单</div>
                      <div className="sm-add-tab-grid">
                        {folders.map((folder) => {
                          const tab = makeFolderTab(folder);
                          const pinned = pinnedTabIds.has(tab.id);
                          return (
                            <button
                              key={folder.id}
                              type="button"
                              className="sm-add-tab-chip"
                              data-pinned={pinned ? 'true' : undefined}
                              onClick={() => handleToggleOrPinTab(tab)}
                            >
                              <Folder size={10} />
                              <span>{folder.name}</span>
                              {pinned ? <Check size={10} /> : null}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : null}

                  {recentNotes.length > 0 ? (
                    <>
                      <div className="sm-board-pop-label">单条便签 / 待办</div>
                      <Stack gap={1}>
                        {recentNotes.map((it) => {
                          const tab = makeItemTab(it);
                          const pinned = pinnedTabIds.has(tab.id);
                          return (
                            <button
                              key={it.id}
                              type="button"
                              className="sm-add-tab-row"
                              data-pinned={pinned ? 'true' : undefined}
                              onClick={() => handleToggleOrPinTab(tab)}
                            >
                              {it.kind === 'todo' ? <CheckSquare size={11} /> : <StickyNote size={11} />}
                              <span>{it.title || '无标题'}</span>
                              {pinned ? <Check size={11} style={{ marginLeft: 'auto', flexShrink: 0 }} /> : null}
                            </button>
                          );
                        })}
                      </Stack>
                    </>
                  ) : null}
                </div>
              </Popover>
            </div>
          ) : null}

          {/* Main scrollable body */}
          <MemoContextMenu
            label="贴片内容区菜单"
            disabled={clickThrough || Boolean(activeItem)}
            items={headerContextMenuItems}
          >
          <div className="sm-board-body">
            {activeItem ? (
              <div className="sm-board-editor">
                {!isSingleNoteSticky ? (
                  <div className="sm-board-editor-bar">
                    <Inline gap={1} align="center">
                      {activeTab.kind !== 'item' ? (
                        <button
                          type="button"
                          className="sm-meta-trigger"
                          onClick={() => void leaveInlineEditor()}
                        >
                          <ArrowLeft size={12} />
                          <span>返回</span>
                        </button>
                      ) : null}

                      {activeItem.kind === 'todo' ? (
                        <>
                          <Checkbox
                            checked={activeItem.status === 'done'}
                            label={activeItem.status === 'done' ? '已完成' : '待办'}
                            onCheckedChange={() => void handleToggleDone(activeItem)}
                          />
                          <Tooltip content="转为普通便签">
                            <button
                              type="button"
                              className="sm-meta-trigger"
                              onClick={() =>
                                void client
                                  .updateItem({
                                    id: activeItem.id,
                                    kind: 'note',
                                    status: 'open',
                                    originWindowId: originId,
                                  })
                                  .then(() => loadSnapshot())
                              }
                            >
                              转为便签
                            </button>
                          </Tooltip>
                        </>
                      ) : (
                        <Tooltip content="转为待办事项">
                          <button
                            type="button"
                            className="sm-meta-trigger"
                            onClick={() =>
                              void client
                                .updateItem({
                                  id: activeItem.id,
                                  kind: 'todo',
                                  originWindowId: originId,
                                })
                                .then(() => loadSnapshot())
                            }
                          >
                            <CheckSquare size={11} />
                            <span>转为待办</span>
                          </button>
                        </Tooltip>
                      )}
                    </Inline>

                    <Inline gap={1} align="center">
                      <div className="sm-board-q-dots" role="group" aria-label="调整四象限优先级">
                        {QUADRANT_META.map((q) => {
                          const currentQ = getQuadrant(activeItem);
                          const isQ =
                            currentQ === q.key &&
                            (activeItem.kind === 'todo' || activeItem.importance || activeItem.urgency);
                          return (
                            <Tooltip key={q.key} content={`设为「${q.title}」`}>
                              <button
                                type="button"
                                className="sm-board-q-pick"
                                data-active={isQ ? 'true' : undefined}
                                aria-label={`设为${q.title}`}
                                onClick={() => void handleDropToQuadrant(activeItem.id, q.key)}
                              >
                                <span className="sm-q-dot" data-q={q.key} />
                              </button>
                            </Tooltip>
                          );
                        })}
                      </div>

                      <Popover
                        open={stickyDateOpen}
                        onOpenChange={setStickyDateOpen}
                        align="end"
                        tooltip={
                          activeItem.dueAt !== null
                            ? `截止：${formatFullDateSummary(activeItem.dueAt)}`
                            : '设置截止日期'
                        }
                        className="sm-sticky-popover"
                        trigger={
                          <button
                            type="button"
                            className="sm-meta-trigger"
                            data-active={activeItem.dueAt !== null ? 'true' : undefined}
                          >
                            <Calendar size={11} />
                            <span>
                              {activeItem.dueAt
                                ? formatDueLabel(activeItem.dueAt)?.text ?? '设日期'
                                : '设日期'}
                            </span>
                          </button>
                        }
                      >
                        <MemoDatePicker
                          value={activeItem.dueAt}
                          onChange={(dueAt) => {
                            setStickyDateOpen(false);
                            void client
                              .updateItem({
                                id: activeItem.id,
                                dueAt,
                                allDay: dueAt !== null,
                                originWindowId: originId,
                              })
                              .then(() => loadSnapshot());
                          }}
                        />
                      </Popover>

                      <Tooltip content="移入回收站">
                        <IconButton
                          size="xs"
                          variant="ghost"
                          label="移入回收站"
                          icon={<Trash2 size={12} />}
                          onClick={() => {
                            const id = activeItem.id;
                            ephemeralIdsRef.current.delete(id);
                            setFocusedItemId(null);
                            void client.trashItem(id, originId).then(async () => {
                              if (activeTab.kind === 'item' && boardState.tabs.length > 1) {
                                await commitBoardState(removeBoardTab(boardState, activeTab.id));
                              } else {
                                await loadSnapshot();
                              }
                            });
                          }}
                        />
                      </Tooltip>
                    </Inline>
                  </div>
                ) : null}

                <div className="sm-board-title-row">
                  {isSingleNoteSticky && activeItem.kind === 'todo' ? (
                    <Checkbox
                      checked={activeItem.status === 'done'}
                      aria-label={`完成 ${activeItem.title || '待办'}`}
                      onCheckedChange={() => void handleToggleDone(activeItem)}
                    />
                  ) : null}
                  <input
                    ref={noteTitleRef}
                    className="sm-board-note-title"
                    data-done={isSingleNoteSticky && activeItem.status === 'done' ? 'true' : undefined}
                    aria-label="便签标题"
                    placeholder="无标题"
                    autoFocus={!activeDraftTitle}
                    value={activeDraftTitle}
                    onChange={(e) => {
                      const next = e.target.value;
                      setDraftState({
                        id: activeItem.id,
                        title: next,
                        body: activeDraftBody,
                      });
                      scheduleNoteSave(activeItem.id, next, activeDraftBody);
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e)) return;
                      if (e.key === 'Escape' && activeTab.kind !== 'item') {
                        e.preventDefault();
                        void leaveInlineEditor();
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                        noteMdRef.current?.focusStart();
                      }
                    }}
                    onBlur={() => void flushPendingDraft()}
                  />
                </div>

                <MarkdownEditor
                  key={activeItem.id}
                  ref={noteMdRef}
                  itemId={activeItem.id}
                  value={activeDraftBody}
                  compact
                  ariaLabel="便签正文"
                  placeholder="随手记下想法（支持 - 列表、[] 待办、粘贴截图）…"
                  onChange={(next, immediate) => {
                    const curTitle =
                      editingRef.current?.id === activeItem.id
                        ? editingRef.current.title
                        : activeItem.title;
                    setDraftState({
                      id: activeItem.id,
                      title: curTitle,
                      body: next,
                    });
                    scheduleNoteSave(activeItem.id, curTitle, next, immediate);
                  }}
                  onBlur={() => void flushPendingDraft()}
                  onEscapeWhenEmpty={
                    activeTab.kind !== 'item' ? () => void leaveInlineEditor() : undefined
                  }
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
                    <div
                      key={q.key}
                      className="sm-board-q-group"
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
                      <div className="sm-board-q-head">
                        <span className="sm-quadrant-title">
                          <span className="sm-q-dot" data-q={q.key} />
                          <span>{q.title}</span>
                          <span className="sm-nav-count">{list.length}</span>
                        </span>
                        <Tooltip content={`在「${q.title}」新建`}>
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
                              ephemeralIdsRef.current.add(created.id);
                              await loadSnapshot();
                              setFocusedItemId(created.id);
                              requestAnimationFrame(() => noteTitleRef.current?.focus());
                            }}
                          />
                        </Tooltip>
                      </div>
                      {list.length === 0 ? (
                        <div className="sm-board-q-empty">拖入或点 + 添加</div>
                      ) : (
                        <Stack gap={1}>
                          {list.map((it) => (
                            <MemoContextMenu
                              key={it.id}
                              label={`${it.title || '无标题'} 操作菜单`}
                              disabled={clickThrough}
                              items={buildStickyItemContextMenu(it)}
                            >
                              <div
                                draggable
                                className="sm-board-row"
                                onDragStart={(e) => e.dataTransfer.setData('text/plain', it.id)}
                                onClick={() => setFocusedItemId(it.id)}
                              >
                                {it.kind === 'todo' ? (
                                  <Checkbox
                                    checked={false}
                                    aria-label={`完成 ${it.title}`}
                                    onClick={(e) => e.stopPropagation()}
                                    onCheckedChange={() => void handleToggleDone(it)}
                                  />
                                ) : (
                                  <span className="sm-item-dot-slot">
                                    <span className="sm-item-dot" data-sumemo-tint={it.colorToken} />
                                  </span>
                                )}
                                <span className="sm-board-row-title">{it.title || '无标题'}</span>
                              </div>
                            </MemoContextMenu>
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
                    <Tooltip content="上个月">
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
                    </Tooltip>
                    <Text size="xs" weight="semibold">
                      {calMonth.year}年{calMonth.month + 1}月
                    </Text>
                    <Tooltip content="下个月">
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
                    </Tooltip>
                  </Inline>
                  <button
                    type="button"
                    className="sm-meta-trigger"
                    onClick={() => {
                      const now = new Date();
                      setCalMonth({ year: now.getFullYear(), month: now.getMonth() });
                      setSelectedCalDayMs(startOfLocalDay(now.getTime()));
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
                        <span className="sm-mini-cal-num">{cell.date.getDate()}</span>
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
                    selectedDayItems.map((it) => renderBoardItemRow(it))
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
                ) : activeTab.kind === 'todos' ? (
                  <div className="sm-todos-sections">
                    {openTodoRows.length > 0 ? (
                      <div className="sm-board-list">{openTodoRows.map((item) => renderBoardItemRow(item))}</div>
                    ) : (
                      <div className="sm-todos-all-done">待办已全部完成</div>
                    )}
                    {doneTodoRows.length > 0 ? (
                      <div className="sm-done-group">
                        <button
                          type="button"
                          className="sm-done-toggle"
                          onClick={() => setDoneGroupOpen((v) => !v)}
                        >
                          {doneGroupOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                          <span>已完成</span>
                          <span className="sm-nav-count">{doneTodoRows.length}</span>
                        </button>
                        {doneGroupOpen ? (
                          <div className="sm-board-list">{doneTodoRows.map((item) => renderBoardItemRow(item))}</div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="sm-board-list">
                    {tabItems.map((item) => renderBoardItemRow(item))}
                  </div>
                )}
              </>
            )}
          </div>
          </MemoContextMenu>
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
