import React from 'react';
import {
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Droplet,
  ExternalLink,
  Files,
  Folder,
  FolderOpen,
  FolderPlus,
  Grid2x2,
  Hash,
  Layers,
  LayoutGrid,
  List,
  LockOpen,
  MousePointerClick,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Settings,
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
  extractChecklistProgress,
  extractNotePreviewLines,
  filterItems,
  formatDueLabel,
  formatFullDateSummary,
  getQuadrant,
  isSameLocalDay,
  parseQuickCapture,
  quadrantFlags,
  startOfLocalDay,
  toggleChecklistLineAt,
  type NavSection,
} from '../lib/memoLogic.ts';
import {
  MAIN_BOARD_ID,
  buildSingleCategoryStickyInput,
  buildSingleFolderStickyInput,
  buildSingleItemStickyInput,
  buildSingleTagStickyInput,
  makeFolderTab,
  makeItemTab,
  makeTagTab,
  parseBoardState,
  serializeBoardState,
  upsertBoardTab,
  type SingleCategoryKind,
  type StickyBoardTab,
} from '../lib/stickyBoard.ts';
import {
  PIN_LAYER_LABELS,
  QUADRANT_META,
  type AppSettings,
  type Folder as FolderModel,
  type Item,
  type PinLayer,
  type QuadrantKey,
  type StickyWindowConfig,
  type WorkspaceSnapshot,
} from '../types.ts';
import { stripInlineMarkdown } from '../lib/markdownCodec.ts';
import { ColorPickerRow } from './ColorPickerRow.tsx';
import { MarkdownEditor, type MarkdownEditorHandle } from './MarkdownEditor.tsx';
import { MemoContextMenu } from './MemoContextMenu.tsx';
import { MemoDatePicker } from './MemoDatePicker.tsx';

const ORIGIN_MAIN = 'main';
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const SIDEBAR_WIDTH_KEY = 'sumemo.sidebarWidth.v1';
const INSPECTOR_WIDTH_KEY = 'sumemo.inspectorWidth.v1';
const NOTES_VIEW_KEY = 'sumemo.notesView.v1';
const DEFAULT_SIDEBAR_WIDTH = 236;
const DEFAULT_INSPECTOR_WIDTH = 496;

type NotesViewMode = 'cards' | 'list';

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

function readSavedNotesView(): NotesViewMode {
  try {
    const v = window.localStorage.getItem(NOTES_VIEW_KEY);
    if (v === 'list' || v === 'cards') return v;
  } catch {
    // Ignore storage read failure
  }
  return 'cards';
}

function formatUpdatedStamp(ms: number): string {
  const now = Date.now();
  if (now - ms >= 0 && now - ms < 45_000) {
    return '刚刚';
  }
  const d = new Date(ms);
  const nowDate = new Date(now);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (isSameLocalDay(ms, now)) {
    return `今天 ${hh}:${mm}`;
  }
  const diffDays = Math.round((startOfLocalDay(now) - startOfLocalDay(ms)) / 86_400_000);
  if (diffDays === 1) {
    return `昨天 ${hh}:${mm}`;
  }
  if (d.getFullYear() !== nowDate.getFullYear()) {
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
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
    readSavedWidth(INSPECTOR_WIDTH_KEY, DEFAULT_INSPECTOR_WIDTH, 320, 780),
  );
  const [notesViewMode, setNotesViewMode] = React.useState<NotesViewMode>(readSavedNotesView);
  const [doneGroupOpen, setDoneGroupOpen] = React.useState(true);
  const [tagsExpanded, setTagsExpanded] = React.useState(false);
  const [isMaximized, setIsMaximized] = React.useState(false);
  const [storagePath, setStoragePath] = React.useState<string>('');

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

  const handleNotesViewChange = React.useCallback((next: NotesViewMode) => {
    setNotesViewMode(next);
    try {
      window.localStorage.setItem(NOTES_VIEW_KEY, next);
    } catch {
      // Ignore storage write failure
    }
  }, []);

  // Single-line quick capture
  const [captureKind, setCaptureKind] = React.useState<'note' | 'todo'>('note');
  const [captureTitle, setCaptureTitle] = React.useState('');

  // Editor draft: atomic { id, title, content } so first render frame NEVER flashes empty ""
  const [draftState, setDraftState] = React.useState<{
    id: string;
    title: string;
    content: string;
  } | null>(null);
  const [draftTagInput, setDraftTagInput] = React.useState('');
  const [inlineTagAdding, setInlineTagAdding] = React.useState(false);
  const [folderChipOpen, setFolderChipOpen] = React.useState(false);
  const [inlineFolderName, setInlineFolderName] = React.useState('');
  const [quadrantChipOpen, setQuadrantChipOpen] = React.useState(false);
  const [dateChipOpen, setDateChipOpen] = React.useState(false);
  const editorTitleRef = React.useRef<HTMLInputElement | null>(null);
  const editorMdRef = React.useRef<MarkdownEditorHandle | null>(null);
  const calAgendaRef = React.useRef<HTMLDivElement | null>(null);
  const editingDraftRef = React.useRef<{ id: string; title: string; content: string; dirty: boolean } | null>(null);
  const inFlightSaveCountRef = React.useRef(0);
  const latestLoadReqRef = React.useRef(0);
  const ephemeralIdsRef = React.useRef<Set<string>>(new Set());
  const prevSelectedIdRef = React.useRef<string | null>(null);
  const saveTimerRef = React.useRef<number | null>(null);

  // Overlays
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [settingsActivationKey, setSettingsActivationKey] = React.useState(0);
  const openSettingsDialog = React.useCallback(() => {
    setSettingsOpen(true);
    setSettingsActivationKey((n) => n + 1);
  }, []);
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false);
  const [newFolderName, setNewFolderName] = React.useState('');
  const [renameFolderTarget, setRenameFolderTarget] = React.useState<{ id: string; name: string } | null>(null);
  const [renameFolderInput, setRenameFolderInput] = React.useState('');
  const newFolderInputRef = React.useRef<HTMLInputElement | null>(null);
  const renameFolderInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (!folderDialogOpen) return;
    const timer = window.setTimeout(() => {
      newFolderInputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [folderDialogOpen]);

  React.useEffect(() => {
    if (!renameFolderTarget) return;
    const timer = window.setTimeout(() => {
      const input = renameFolderInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [renameFolderTarget?.id]);
  const [pendingDeleteFolder, setPendingDeleteFolder] = React.useState<{ id: string; name: string } | null>(null);
  const [confirmEmptyTrashOpen, setConfirmEmptyTrashOpen] = React.useState(false);
  const [dragOverQuadrant, setDragOverQuadrant] = React.useState<QuadrantKey | null>(null);

  const [calMonth, setCalMonth] = React.useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedCalDayMs, setSelectedCalDayMs] = React.useState(() => startOfLocalDay(Date.now()));
  const [calAgendaInput, setCalAgendaInput] = React.useState('');

  // Auto-align capture kind with current section
  React.useEffect(() => {
    if (section === 'todos' || section === 'quadrant' || section === 'calendar') {
      setCaptureKind('todo');
    } else if (section === 'notes') {
      setCaptureKind('note');
    }
  }, [section]);

  const refreshSnapshot = React.useCallback(async () => {
    const reqId = ++latestLoadReqRef.current;
    try {
      const next = await client.snapshot();
      if (reqId !== latestLoadReqRef.current) return;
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
    void client.getStoragePath().then(setStoragePath).catch(() => {});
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
  const activeDraftTitle = selectedItem
    ? draftState?.id === selectedItem.id
      ? draftState.title
      : selectedItem.title
    : '';
  const activeDraftContent = selectedItem
    ? draftState?.id === selectedItem.id
      ? draftState.content
      : selectedItem.contentMd
    : '';

  // Synchronize inspector selection cleanly when entering or leaving Trash
  React.useEffect(() => {
    if (section === 'trash') {
      if (!selectedItem || selectedItem.trashedAt === null) {
        setSelectedId(visibleItems[0]?.id ?? null);
      }
    } else if (selectedItem && selectedItem.trashedAt !== null) {
      setSelectedId(visibleItems[0]?.id ?? null);
    }
  }, [section, selectedItem, visibleItems]);

  const discardIfBlankEphemeral = React.useCallback(
    (itemId: string | null) => {
      if (!itemId || !ephemeralIdsRef.current.has(itemId)) return false;
      const draft = editingDraftRef.current;
      const source =
        draft && draft.id === itemId
          ? { title: draft.title, content: draft.content }
          : (() => {
              const found = items.find((it) => it.id === itemId);
              return found ? { title: found.title, content: found.contentMd } : null;
            })();
      if (source && !source.title.trim() && !source.content.trim()) {
        ephemeralIdsRef.current.delete(itemId);
        if (draft?.id === itemId) {
          draft.dirty = false;
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
        }
        void client.purgeItem(itemId, ORIGIN_MAIN);
        return true;
      }
      ephemeralIdsRef.current.delete(itemId);
      return false;
    },
    [client, items],
  );

  const flushPendingDraft = React.useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const cur = editingDraftRef.current;
    if (cur && cur.dirty) {
      if (ephemeralIdsRef.current.has(cur.id) && !cur.title.trim() && !cur.content.trim()) {
        cur.dirty = false;
        return;
      }
      const targetId = cur.id;
      const sentTitle = cur.title;
      const sentContent = cur.content;
      cur.dirty = false;
      inFlightSaveCountRef.current += 1;
      try {
        const saved = await client.updateItem({
          id: targetId,
          title: sentTitle,
          contentMd: sentContent,
          originWindowId: ORIGIN_MAIN,
        });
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
        // Ignore transient write errors
      } finally {
        inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1);
      }
    }
  }, [client]);

  React.useEffect(() => {
    const prevId = prevSelectedIdRef.current;
    if (prevId && prevId !== selectedId) {
      const discarded = discardIfBlankEphemeral(prevId);
      if (!discarded && editingDraftRef.current?.id === prevId && editingDraftRef.current.dirty) {
        void flushPendingDraft();
      }
    }
    prevSelectedIdRef.current = selectedId;

    if (!selectedItem) {
      editingDraftRef.current = null;
      setDraftState(null);
      return;
    }
    if (editingDraftRef.current?.id !== selectedItem.id) {
      editingDraftRef.current = {
        id: selectedItem.id,
        title: selectedItem.title,
        content: selectedItem.contentMd,
        dirty: false,
      };
      setDraftState({
        id: selectedItem.id,
        title: selectedItem.title,
        content: selectedItem.contentMd,
      });
    } else if (!editingDraftRef.current.dirty && inFlightSaveCountRef.current === 0) {
      // Keep clean local draft synced with external updates (e.g. card checkbox toggles)
      if (
        editingDraftRef.current.title !== selectedItem.title ||
        editingDraftRef.current.content !== selectedItem.contentMd
      ) {
        editingDraftRef.current.title = selectedItem.title;
        editingDraftRef.current.content = selectedItem.contentMd;
        setDraftState({
          id: selectedItem.id,
          title: selectedItem.title,
          content: selectedItem.contentMd,
        });
      }
    }
  }, [selectedId, selectedItem, discardIfBlankEphemeral, flushPendingDraft]);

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
      if (title.trim() || contentMd.trim()) {
        ephemeralIdsRef.current.delete(itemId);
      } else if (ephemeralIdsRef.current.has(itemId)) {
        return;
      }
      editingDraftRef.current = { id: itemId, title, content: contentMd, dirty: false };
      inFlightSaveCountRef.current += 1;
      try {
        const saved = await client.updateItem({ id: itemId, title, contentMd, originWindowId: ORIGIN_MAIN });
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
        // Ignore transient write errors
      } finally {
        inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1);
      }
    },
    [client],
  );

  const scheduleDraftSave = (
    itemId: string,
    nextTitle: string,
    nextContent: string,
    immediate = false,
  ) => {
    if (nextTitle.trim() || nextContent.trim()) {
      ephemeralIdsRef.current.delete(itemId);
    }
    editingDraftRef.current = { id: itemId, title: nextTitle, content: nextContent, dirty: true };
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
    const dueAt =
      section === 'calendar'
        ? selectedCalDayMs + 18 * 3600_000
        : section === 'today'
          ? Date.now() + 2 * 3600_000
          : null;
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

  const handleCreateBlank = async (override?: {
    kind?: 'note' | 'todo';
    folderId?: string;
    tags?: string[];
    sectionToEnter?: NavSection;
    dueAt?: number | null;
    importance?: boolean;
    urgency?: boolean;
  }) => {
    await flushPendingDraft();
    const targetSection = override?.sectionToEnter ?? section;
    const folderId =
      override?.folderId ??
      (targetSection.startsWith('folder:') ? targetSection.slice('folder:'.length) : 'inbox');
    const tags =
      override?.tags ??
      (targetSection.startsWith('tag:') ? [targetSection.slice('tag:'.length)] : []);
    const defaultDue =
      override?.dueAt !== undefined
        ? override.dueAt
        : targetSection === 'calendar'
          ? selectedCalDayMs + 18 * 3600_000
          : targetSection === 'today'
            ? Date.now() + 2 * 3600_000
            : null;
    const created = await client.createItem({
      kind: override?.kind ?? captureKind,
      title: '',
      contentMd: '',
      folderId,
      tags,
      dueAt: defaultDue,
      importance: override?.importance,
      urgency: override?.urgency,
      originWindowId: ORIGIN_MAIN,
    });
    ephemeralIdsRef.current.add(created.id);
    if (override?.sectionToEnter) {
      setSection(override.sectionToEnter);
    } else if (section === 'trash') {
      setSection('today');
    }
    setSelectedId(created.id);
    requestAnimationFrame(() => editorTitleRef.current?.focus());
    window.setTimeout(() => editorTitleRef.current?.focus(), 36);
  };

  const handleToggleDone = async (item: Item) => {
    await client.updateItem({
      id: item.id,
      kind: item.kind === 'note' ? 'todo' : item.kind,
      status: item.status === 'done' ? 'open' : 'done',
      originWindowId: ORIGIN_MAIN,
    });
  };

  const handleToggleChecklistLine = async (item: Item, lineIndex: number) => {
    const baseContent = selectedItem?.id === item.id ? activeDraftContent : item.contentMd;
    const next = toggleChecklistLineAt(baseContent, lineIndex);
    if (next === baseContent) return;
    if (selectedItem?.id === item.id) {
      const curTitle = activeDraftTitle;
      setDraftState({ id: item.id, title: curTitle, content: next });
      editingDraftRef.current = { id: item.id, title: curTitle, content: next, dirty: false };
    }
    await client.updateItem({
      id: item.id,
      contentMd: next,
      originWindowId: ORIGIN_MAIN,
    });
  };

  const handleOpenSingleItemSticky = async (item: Item) => {
    try {
      await flushPendingDraft();
      const cfg = await client.openSticky(buildSingleItemStickyInput(item, ORIGIN_MAIN));
      toast(`已将「${item.title.trim() || '无标题便签'}」贴为独立桌面便签`, { tone: 'positive' });
      return cfg;
    } catch (err) {
      toast(`打开桌面便签失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: 'danger',
      });
      return null;
    }
  };

  const handleCreateBlankDesktopNote = async () => {
    try {
      await flushPendingDraft();
      const created = await client.createItem({
        kind: 'note',
        title: '',
        contentMd: '',
        colorToken: 'amber',
        originWindowId: ORIGIN_MAIN,
      });
      const cfg = await client.openSticky(buildSingleItemStickyInput(created, ORIGIN_MAIN));
      setSelectedId(created.id);
      toast('已新建独立桌面便签贴', { tone: 'positive' });
      return cfg;
    } catch (err) {
      toast(`新建桌面便签失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: 'danger',
      });
      return null;
    }
  };

  const handleOpenSingleCategorySticky = async (kind: SingleCategoryKind) => {
    try {
      await flushPendingDraft();
      const input = buildSingleCategoryStickyInput(kind, ORIGIN_MAIN);
      const cfg = await client.openSticky(input);
      toast(`已贴出独立「${input.title}」贴片`, { tone: 'positive' });
      return cfg;
    } catch (err) {
      toast(`打开单类贴片失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: 'danger',
      });
      return null;
    }
  };

  const handleOpenSingleFolderSticky = async (folder: { id: string; name: string }) => {
    try {
      await flushPendingDraft();
      const cfg = await client.openSticky(buildSingleFolderStickyInput(folder, ORIGIN_MAIN));
      toast(`已贴出独立清单「${folder.name}」贴片`, { tone: 'positive' });
      return cfg;
    } catch (err) {
      toast(`打开清单贴片失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: 'danger',
      });
      return null;
    }
  };

  const handleOpenSingleTagSticky = async (tag: string) => {
    try {
      await flushPendingDraft();
      const cfg = await client.openSticky(buildSingleTagStickyInput(tag, ORIGIN_MAIN));
      toast(`已贴出独立「#${tag}」贴片`, { tone: 'positive' });
      return cfg;
    } catch (err) {
      toast(`打开标签贴片失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: 'danger',
      });
      return null;
    }
  };

  const handleOpenDesktopBoard = async (tabToActivate?: StickyBoardTab) => {
    try {
      const existingBoard = stickyWindows.find((w) => w.id === MAIN_BOARD_ID);
      const currentBoardState = parseBoardState(existingBoard?.tabsJson);
      const nextBoardState = tabToActivate
        ? upsertBoardTab(currentBoardState, tabToActivate)
        : { ...currentBoardState, mode: 'board' as const };
      await client.openSticky({
        id: MAIN_BOARD_ID,
        widgetType: 'board',
        title: 'SuMemo 多标签大贴条',
        colorToken: existingBoard?.colorToken ?? 'default',
        tabsJson: serializeBoardState(nextBoardState),
        originWindowId: ORIGIN_MAIN,
      });
      toast(
        tabToActivate ? `已将「${tabToActivate.label}」加入多标签大贴条` : '已打开多标签大贴条',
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
      await flushPendingDraft();
      const created = await client.createFolder({ name, originWindowId: ORIGIN_MAIN });
      setNewFolderName('');
      setFolderDialogOpen(false);
      setSection(`folder:${created.id}`);
      setSelectedId(null);
    } catch (err) {
      toast(`创建清单失败：${err instanceof Error ? err.message : String(err)}`, { tone: 'danger' });
    }
  };

  const handleRenameFolder = async () => {
    if (!renameFolderTarget) return;
    const name = renameFolderInput.trim();
    if (!name) return;
    try {
      await flushPendingDraft();
      const updated = await client.renameFolder({
        id: renameFolderTarget.id,
        name,
        originWindowId: ORIGIN_MAIN,
      });
      setRenameFolderTarget(null);
      setRenameFolderInput('');
      toast(`已重命名为「${updated.name}」`, { tone: 'positive' });
    } catch (err) {
      toast(`重命名失败：${err instanceof Error ? err.message : String(err)}`, { tone: 'danger' });
    }
  };

  const handleCopyItemMarkdown = async (item: Item) => {
    const liveTitle = selectedItem?.id === item.id ? activeDraftTitle : item.title;
    const liveBody = selectedItem?.id === item.id ? activeDraftContent : item.contentMd;
    const text = liveTitle.trim()
      ? liveBody.trim()
        ? `# ${liveTitle.trim()}\n\n${liveBody}`
        : liveTitle.trim()
      : liveBody;
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制内容到剪贴板', { tone: 'positive' });
    } catch {
      toast('复制失败，请检查剪贴板权限', { tone: 'warning' });
    }
  };

  const handleDuplicateItem = async (item: Item) => {
    try {
      await flushPendingDraft();
      const baseTitle = item.title.trim() || '无标题';
      const created = await client.createItem({
        kind: item.kind,
        title: `${baseTitle} (副本)`,
        contentMd: item.contentMd,
        folderId: item.folderId,
        importance: item.importance,
        urgency: item.urgency,
        startAt: item.startAt,
        dueAt: item.dueAt,
        allDay: item.allDay,
        colorToken: item.colorToken,
        pinned: false,
        tags: [...item.tags],
        originWindowId: ORIGIN_MAIN,
      });
      setSelectedId(created.id);
      toast('已创建副本', { tone: 'positive' });
    } catch (err) {
      toast(`创建副本失败：${err instanceof Error ? err.message : String(err)}`, { tone: 'danger' });
    }
  };

  const handleTrashItemWithFeedback = async (item: Item) => {
    const id = item.id;
    ephemeralIdsRef.current.delete(id);
    await flushPendingDraft();
    await client.trashItem(id, ORIGIN_MAIN);
    if (selectedId === id) setSelectedId(null);
    toast('已移入回收站', { tone: 'info' });
  };

  const handleCreateFolderAndAssign = async (item: Item) => {
    const name = inlineFolderName.trim();
    if (!name) return;
    try {
      await flushPendingDraft();
      const created = await client.createFolder({ name, originWindowId: ORIGIN_MAIN });
      await client.updateItem({
        id: item.id,
        folderId: created.id,
        originWindowId: ORIGIN_MAIN,
      });
      setInlineFolderName('');
      setFolderChipOpen(false);
      toast(`已新建清单「${created.name}」并移入`, { tone: 'positive' });
    } catch (err) {
      toast(`新建清单失败：${err instanceof Error ? err.message : String(err)}`, { tone: 'danger' });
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

  const handleCalAgendaCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = calAgendaInput.trim();
    if (!raw) return;
    const { title, tags } = parseQuickCapture(raw);
    const created = await client.createItem({
      kind: 'todo',
      title,
      tags,
      dueAt: selectedCalDayMs + 18 * 3600_000,
      originWindowId: ORIGIN_MAIN,
    });
    setCalAgendaInput('');
    setSelectedId(created.id);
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
      id: 'new-single-note-sticky',
      label: '新建单张便签贴（极简）',
      icon: <StickyNote size={14} />,
      shortcut: 'Alt+N',
      onSelect: () => void handleCreateBlankDesktopNote(),
    },
    {
      id: 'single-today-sticky',
      label: '新增「今日待办」贴片',
      icon: <Sun size={14} />,
      onSelect: () => void handleOpenSingleCategorySticky('today'),
    },
    {
      id: 'single-todos-sticky',
      label: '新增「待办清单」贴片',
      icon: <CheckSquare size={14} />,
      onSelect: () => void handleOpenSingleCategorySticky('todos'),
    },
    {
      id: 'single-quadrant-sticky',
      label: '新增「四象限」贴片',
      icon: <Grid2x2 size={14} />,
      onSelect: () => void handleOpenSingleCategorySticky('quadrant'),
    },
    {
      id: 'single-calendar-sticky',
      label: '新增「日程月历」贴片',
      icon: <Calendar size={14} />,
      onSelect: () => void handleOpenSingleCategorySticky('calendar'),
    },
    { type: 'separator', id: 'sep-sticky-board' },
    {
      id: 'open-desktop-board',
      label: '打开多标签大贴条（全部可切）',
      icon: <Layers size={14} />,
      onSelect: () => void handleOpenDesktopBoard(),
    },
    { type: 'separator', id: 'sep-sticky-ops' },
    {
      id: 'show-all-stickies',
      label: '显示全部桌面贴片',
      icon: <Sparkles size={14} />,
      onSelect: () =>
        void client.showAllStickies().then(() => toast('已唤出全部桌面贴片', { tone: 'positive' })),
    },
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
        onSelect: openSettingsDialog,
      },
    ];

    const itemEntries: CommandPaletteItem[] = items
      .filter((it) => it.trashedAt === null)
      .map((it) => ({
        id: `jump-${it.id}`,
        label: it.title || '无标题便签',
        group: it.kind === 'todo' ? '待办' : '便签',
        description: stripInlineMarkdown(it.contentMd).replace(/\s+/g, ' ').slice(0, 52) || undefined,
        icon: it.kind === 'todo' ? <CheckSquare size={14} /> : <StickyNote size={14} />,
        keywords: [...it.tags, it.contentMd],
        onSelect: () => {
          const inCurrent = filterItems(items, section).some((row) => row.id === it.id);
          if (!inCurrent) {
            if (folders.some((f) => f.id === it.folderId)) {
              setSection(`folder:${it.folderId}`);
            } else {
              setSection(it.kind === 'todo' ? 'todos' : 'notes');
            }
          }
          setSelectedId(it.id);
        },
      }));

    return [...itemEntries, ...actions];
  }, [items, folders, section]);

  const monthCells = React.useMemo(
    () => buildMonthGrid(calMonth.year, calMonth.month),
    [calMonth.year, calMonth.month],
  );

  const selectedCalDayItems = React.useMemo(
    () =>
      visibleItems.filter(
        (it) => it.dueAt !== null && isSameLocalDay(it.dueAt, selectedCalDayMs),
      ),
    [visibleItems, selectedCalDayMs],
  );

  const selectedCalDateObj = React.useMemo(() => new Date(selectedCalDayMs), [selectedCalDayMs]);

  const selectedFolderName = selectedItem
    ? folders.find((f) => f.id === selectedItem.folderId)?.name ?? '收集箱'
    : '';
  const selectedDue = selectedItem ? formatDueLabel(selectedItem.dueAt) : null;
  const selectedQuadrant =
    selectedItem && (selectedItem.importance || selectedItem.urgency)
      ? QUADRANT_META.find((m) => m.key === getQuadrant(selectedItem))?.title
      : null;
  const editorChecklistProgress = React.useMemo(
    () => extractChecklistProgress(activeDraftContent),
    [activeDraftContent],
  );
  const editorPlainCharCount = React.useMemo(
    () => stripInlineMarkdown(activeDraftContent).replace(/\s+/g, '').length,
    [activeDraftContent],
  );
  const visibleStickyWindows = React.useMemo(
    () => stickyWindows.filter((w) => w.visible),
    [stickyWindows],
  );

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

  const pinCurrentSectionAsSticky = () => {
    if (section === 'today') void handleOpenSingleCategorySticky('today');
    else if (section === 'notes') void handleOpenSingleCategorySticky('notes');
    else if (section === 'todos') void handleOpenSingleCategorySticky('todos');
    else if (section === 'quadrant') void handleOpenSingleCategorySticky('quadrant');
    else if (section === 'calendar') void handleOpenSingleCategorySticky('calendar');
    else if (section.startsWith('tag:')) void handleOpenSingleTagSticky(section.slice('tag:'.length));
    else if (section.startsWith('folder:')) {
      const f = folders.find((it) => it.id === section.slice('folder:'.length));
      if (f) void handleOpenSingleFolderSticky(f);
    } else {
      void handleOpenDesktopBoard();
    }
  };

  const buildTopViewContextMenu = (kind: SingleCategoryKind, label: string): MenuItemEntry[] => [
    {
      id: `view-open-${kind}`,
      label: `打开「${label}」`,
      icon:
        kind === 'today' ? (
          <Sun size={14} />
        ) : kind === 'notes' ? (
          <StickyNote size={14} />
        ) : kind === 'todos' ? (
          <CheckSquare size={14} />
        ) : kind === 'quadrant' ? (
          <Grid2x2 size={14} />
        ) : (
          <Calendar size={14} />
        ),
      onSelect: () => setSection(kind),
    },
    {
      id: `view-new-note-${kind}`,
      label: '新建便签',
      icon: <StickyNote size={14} />,
      onSelect: () => void handleCreateBlank({ kind: 'note', sectionToEnter: kind }),
    },
    {
      id: `view-new-todo-${kind}`,
      label: '新建待办',
      icon: <CheckSquare size={14} />,
      onSelect: () => void handleCreateBlank({ kind: 'todo', sectionToEnter: kind }),
    },
    { type: 'separator', id: `sep-view-sticky-${kind}` },
    {
      id: `view-pin-${kind}`,
      label: '贴为独立桌面贴片',
      icon: <Pin size={14} />,
      onSelect: () => void handleOpenSingleCategorySticky(kind),
    },
    {
      id: `view-board-${kind}`,
      label: '加入多标签大贴条',
      icon: <Layers size={14} />,
      onSelect: () => void handleOpenDesktopBoard({ id: kind, kind, label }),
    },
  ];

  const buildFolderContextMenu = (folder: FolderModel): MenuItemEntry[] => {
    const entries: MenuItemEntry[] = [
      {
        id: `folder-open-${folder.id}`,
        label: `查看「${folder.name}」`,
        icon: <Folder size={14} />,
        onSelect: () => setSection(`folder:${folder.id}`),
      },
      {
        id: `folder-new-note-${folder.id}`,
        label: '在此清单新建便签',
        icon: <StickyNote size={14} />,
        onSelect: () =>
          void handleCreateBlank({
            kind: 'note',
            folderId: folder.id,
            sectionToEnter: `folder:${folder.id}`,
          }),
      },
      {
        id: `folder-new-todo-${folder.id}`,
        label: '在此清单新建待办',
        icon: <CheckSquare size={14} />,
        onSelect: () =>
          void handleCreateBlank({
            kind: 'todo',
            folderId: folder.id,
            sectionToEnter: `folder:${folder.id}`,
          }),
      },
      { type: 'separator', id: `sep-folder-sticky-${folder.id}` },
      {
        id: `folder-pin-${folder.id}`,
        label: '贴为独立桌面贴片',
        icon: <Pin size={14} />,
        onSelect: () => void handleOpenSingleFolderSticky(folder),
      },
      {
        id: `folder-board-${folder.id}`,
        label: '加入多标签大贴条',
        icon: <Layers size={14} />,
        onSelect: () => void handleOpenDesktopBoard(makeFolderTab(folder)),
      },
    ];
    if (folder.id !== 'inbox') {
      entries.push(
        { type: 'separator', id: `sep-folder-manage-${folder.id}` },
        {
          id: `folder-rename-${folder.id}`,
          label: '重命名清单…',
          icon: <Pencil size={14} />,
          onSelect: () => {
            setRenameFolderTarget({ id: folder.id, name: folder.name });
            setRenameFolderInput(folder.name);
          },
        },
        {
          id: `folder-delete-${folder.id}`,
          label: '删除清单…',
          icon: <Trash2 size={14} />,
          tone: 'danger',
          onSelect: () => setPendingDeleteFolder({ id: folder.id, name: folder.name }),
        },
      );
    }
    return entries;
  };

  const buildTagContextMenu = (tag: string): MenuItemEntry[] => [
    {
      id: `tag-open-${tag}`,
      label: `筛选 #${tag}`,
      icon: <Hash size={14} />,
      onSelect: () => setSection(`tag:${tag}`),
    },
    {
      id: `tag-new-note-${tag}`,
      label: `新建带 #${tag} 的便签`,
      icon: <StickyNote size={14} />,
      onSelect: () =>
        void handleCreateBlank({
          kind: 'note',
          tags: [tag],
          sectionToEnter: `tag:${tag}`,
        }),
    },
    {
      id: `tag-new-todo-${tag}`,
      label: `新建带 #${tag} 的待办`,
      icon: <CheckSquare size={14} />,
      onSelect: () =>
        void handleCreateBlank({
          kind: 'todo',
          tags: [tag],
          sectionToEnter: `tag:${tag}`,
        }),
    },
    { type: 'separator', id: `sep-tag-sticky-${tag}` },
    {
      id: `tag-pin-${tag}`,
      label: '贴为独立桌面贴片',
      icon: <Pin size={14} />,
      onSelect: () => void handleOpenSingleTagSticky(tag),
    },
    {
      id: `tag-board-${tag}`,
      label: '加入多标签大贴条',
      icon: <Layers size={14} />,
      onSelect: () => void handleOpenDesktopBoard(makeTagTab(tag)),
    },
  ];

  const buildStickyWindowContextMenu = (
    win: StickyWindowConfig,
    displayLabel: string,
  ): MenuItemEntry[] => {
    const isClear = win.opacity <= 0.05;
    const entries: MenuItemEntry[] = [
      {
        id: `win-focus-${win.id}`,
        label: '唤起并聚焦贴片',
        icon: <ExternalLink size={14} />,
        onSelect: () => {
          if (inTauri) {
            void client.openSticky({
              id: win.id,
              widgetType: win.widgetType,
              targetItemId: win.targetItemId,
              targetFolderId: win.targetFolderId,
              title: win.title,
              colorToken: win.colorToken,
              tabsJson: win.tabsJson,
              originWindowId: ORIGIN_MAIN,
            });
          } else {
            window.open(`/sticky.html?windowId=${encodeURIComponent(win.id)}`, '_blank');
          }
        },
      },
      {
        id: `win-clear-${win.id}`,
        label: isClear ? '恢复纸张底色' : '设为全透背景',
        icon: <Droplet size={14} />,
        onSelect: () =>
          void client.patchSticky({
            id: win.id,
            opacity: isClear ? 0.9 : 0,
            originWindowId: ORIGIN_MAIN,
          }),
      },
      {
        id: `win-pass-${win.id}`,
        label: win.clickThrough ? '解除鼠标穿透' : '开启鼠标穿透',
        icon: win.clickThrough ? <LockOpen size={14} /> : <MousePointerClick size={14} />,
        onSelect: () =>
          void client
            .patchSticky({
              id: win.id,
              clickThrough: !win.clickThrough,
              originWindowId: ORIGIN_MAIN,
            })
            .then(() => {
              toast(
                win.clickThrough
                  ? `已解除「${displayLabel}」鼠标穿透`
                  : `已开启「${displayLabel}」鼠标穿透`,
                { tone: 'info' },
              );
            }),
      },
      { type: 'separator', id: `sep-win-layer-${win.id}` },
      { type: 'label', id: `lbl-win-layer-${win.id}`, label: '窗口层级' },
      {
        id: `win-layer-embed-${win.id}`,
        label: PIN_LAYER_LABELS.desktop_embed,
        icon: win.pinLayer === 'desktop_embed' ? <Check size={14} /> : <span className="sm-menu-icon-blank" />,
        onSelect: () =>
          void client.patchSticky({
            id: win.id,
            pinLayer: 'desktop_embed',
            originWindowId: ORIGIN_MAIN,
          }),
      },
      {
        id: `win-layer-normal-${win.id}`,
        label: PIN_LAYER_LABELS.normal,
        icon: win.pinLayer === 'normal' ? <Check size={14} /> : <span className="sm-menu-icon-blank" />,
        onSelect: () =>
          void client.patchSticky({
            id: win.id,
            pinLayer: 'normal',
            originWindowId: ORIGIN_MAIN,
          }),
      },
      {
        id: `win-layer-top-${win.id}`,
        label: PIN_LAYER_LABELS.always_on_top,
        icon: win.pinLayer === 'always_on_top' ? <Check size={14} /> : <span className="sm-menu-icon-blank" />,
        onSelect: () =>
          void client.patchSticky({
            id: win.id,
            pinLayer: 'always_on_top',
            originWindowId: ORIGIN_MAIN,
          }),
      },
      { type: 'separator', id: `sep-win-close-${win.id}` },
      {
        id: `win-hide-${win.id}`,
        label: '从桌面收起',
        icon: <X size={14} />,
        onSelect: () => void client.closeSticky(win.id, false, ORIGIN_MAIN),
      },
    ];
    if (win.id !== MAIN_BOARD_ID) {
      entries.push({
        id: `win-remove-${win.id}`,
        label: '移除此贴片记录',
        icon: <Trash2 size={14} />,
        tone: 'danger',
        onSelect: () =>
          void client.closeSticky(win.id, true, ORIGIN_MAIN).then(() => {
            toast(`已移除「${displayLabel}」贴片记录`, { tone: 'info' });
          }),
      });
    }
    return entries;
  };

  const buildItemContextMenu = (item: Item): MenuItemEntry[] => {
    if (item.trashedAt !== null) {
      return [
        {
          id: `trash-view-${item.id}`,
          label: '查看只读详情',
          icon: <StickyNote size={14} />,
          onSelect: () => setSelectedId(item.id),
        },
        {
          id: `trash-restore-${item.id}`,
          label: '从回收站还原',
          icon: <RotateCcw size={14} />,
          onSelect: () =>
            void client.restoreItem(item.id, ORIGIN_MAIN).then(() => {
              toast('已还原条目', { tone: 'positive' });
            }),
        },
        { type: 'separator', id: `sep-trash-${item.id}` },
        {
          id: `trash-purge-${item.id}`,
          label: '彻底删除',
          icon: <Trash2 size={14} />,
          tone: 'danger',
          onSelect: () =>
            void client.purgeItem(item.id, ORIGIN_MAIN).then(() => {
              if (selectedId === item.id) setSelectedId(null);
              toast('已彻底删除', { tone: 'info' });
            }),
        },
      ];
    }

    const activeQuadrant =
      item.kind === 'todo' || item.importance || item.urgency ? getQuadrant(item) : null;

    return [
      {
        id: `item-edit-${item.id}`,
        label: '编辑内容',
        icon: <Pencil size={14} />,
        onSelect: () => {
          setSelectedId(item.id);
          window.setTimeout(() => editorTitleRef.current?.focus(), 36);
        },
      },
      {
        id: `item-sticky-${item.id}`,
        label: '贴为独立桌面便签',
        icon: <ExternalLink size={14} />,
        onSelect: () => void handleOpenSingleItemSticky(item),
      },
      {
        id: `item-board-${item.id}`,
        label: '加入多标签大贴条',
        icon: <Layers size={14} />,
        onSelect: () => void handleOpenDesktopBoard(makeItemTab(item)),
      },
      { type: 'separator', id: `sep-item-state-${item.id}` },
      ...(item.kind === 'todo'
        ? [
            {
              id: `item-done-${item.id}`,
              label: item.status === 'done' ? '重新打开待办' : '标记为已完成',
              icon: <CheckSquare size={14} />,
              onSelect: () => void handleToggleDone(item),
            },
            {
              id: `item-to-note-${item.id}`,
              label: '转为普通便签',
              icon: <StickyNote size={14} />,
              onSelect: () =>
                void client.updateItem({
                  id: item.id,
                  kind: 'note',
                  status: 'open',
                  originWindowId: ORIGIN_MAIN,
                }),
            },
          ]
        : [
            {
              id: `item-to-todo-${item.id}`,
              label: '转为待办事项',
              icon: <CheckSquare size={14} />,
              onSelect: () =>
                void client.updateItem({
                  id: item.id,
                  kind: 'todo',
                  originWindowId: ORIGIN_MAIN,
                }),
            },
          ]),
      {
        id: `item-pin-${item.id}`,
        label: item.pinned ? '取消置顶' : '置顶条目',
        icon: item.pinned ? <PinOff size={14} /> : <Pin size={14} />,
        onSelect: () =>
          void client.updateItem({
            id: item.id,
            pinned: !item.pinned,
            originWindowId: ORIGIN_MAIN,
          }),
      },
      { type: 'separator', id: `sep-item-q-${item.id}` },
      { type: 'label', id: `lbl-item-q-${item.id}`, label: '四象限优先级' },
      ...QUADRANT_META.map<MenuItemEntry>((q) => ({
        id: `item-q-${q.key}-${item.id}`,
        label: q.title,
        icon: <span className="sm-q-dot" data-q={q.key} />,
        shortcut: activeQuadrant === q.key ? '✓' : undefined,
        onSelect: () =>
          void client.updateItem({
            id: item.id,
            importance: q.importance,
            urgency: q.urgency,
            originWindowId: ORIGIN_MAIN,
          }),
      })),
      { type: 'separator', id: `sep-item-tools-${item.id}` },
      {
        id: `item-copy-${item.id}`,
        label: '复制 Markdown 内容',
        icon: <Copy size={14} />,
        onSelect: () => void handleCopyItemMarkdown(item),
      },
      {
        id: `item-dup-${item.id}`,
        label: '创建副本',
        icon: <Files size={14} />,
        onSelect: () => void handleDuplicateItem(item),
      },
      { type: 'separator', id: `sep-item-trash-${item.id}` },
      {
        id: `item-trash-${item.id}`,
        label: '移入回收站',
        icon: <Trash2 size={14} />,
        tone: 'danger',
        onSelect: () => void handleTrashItemWithFeedback(item),
      },
    ];
  };

  const centerCanvasMenuItems: MenuItemEntry[] =
    section === 'trash'
      ? [
          {
            id: 'canvas-empty-trash',
            label: '清空回收站…',
            icon: <Trash2 size={14} />,
            tone: 'danger',
            disabled: stats.trashCount === 0,
            onSelect: () => setConfirmEmptyTrashOpen(true),
          },
        ]
      : [
          {
            id: 'canvas-new-note',
            label: '新建便签',
            icon: <StickyNote size={14} />,
            onSelect: () => void handleCreateBlank({ kind: 'note' }),
          },
          {
            id: 'canvas-new-todo',
            label: '新建待办',
            icon: <CheckSquare size={14} />,
            onSelect: () => void handleCreateBlank({ kind: 'todo' }),
          },
          { type: 'separator', id: 'sep-canvas-sticky' },
          {
            id: 'canvas-pin-section',
            label: `将「${sectionTitle}」贴为独立桌面贴片`,
            icon: <Pin size={14} />,
            onSelect: pinCurrentSectionAsSticky,
          },
          {
            id: 'canvas-open-board',
            label: '打开多标签大贴条',
            icon: <Layers size={14} />,
            onSelect: () => void handleOpenDesktopBoard(),
          },
          ...(section === 'notes'
            ? ([
                { type: 'separator', id: 'sep-canvas-layout' },
                {
                  id: 'canvas-toggle-notes-view',
                  label: notesViewMode === 'cards' ? '切换为列表视图' : '切换为卡片视图',
                  icon: notesViewMode === 'cards' ? <List size={14} /> : <LayoutGrid size={14} />,
                  onSelect: () => handleNotesViewChange(notesViewMode === 'cards' ? 'list' : 'cards'),
                },
              ] satisfies MenuItemEntry[])
            : []),
        ];

  const renderStandardRow = (item: Item) => {
    const due = formatDueLabel(item.dueAt);
    const firstLine =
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
    const checkProg = extractChecklistProgress(item.contentMd);
    return (
      <MemoContextMenu
        key={item.id}
        label={`${item.title || '无标题'} 操作菜单`}
        items={buildItemContextMenu(item)}
      >
        <div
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
            {item.pinned ? <Pin size={11} className="sm-pin-badge" /> : null}
          </div>
          {firstLine ? <div className="sm-item-excerpt">{firstLine}</div> : null}
          {due || checkProg || item.tags.length > 0 ? (
            <div className="sm-item-sub">
              {due ? (
                <span className={due.overdue && item.status !== 'done' ? 'sm-item-sub-overdue' : undefined}>
                  {due.text}
                </span>
              ) : null}
              {checkProg ? (
                <span className="sm-check-stat">
                  ✓ {checkProg.done}/{checkProg.total}
                </span>
              ) : null}
              {item.tags.slice(0, 3).map((t) => (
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
            <Tooltip content="贴为独立桌面便签">
              <IconButton
                size="xs"
                variant="ghost"
                label={`贴为独立桌面便签 ${item.title}`}
                icon={<ExternalLink size={13} />}
                onClick={() => void handleOpenSingleItemSticky(item)}
              />
            </Tooltip>
          )}
        </div>
        </div>
      </MemoContextMenu>
    );
  };

  const openTodos = React.useMemo(
    () => (section === 'todos' ? visibleItems.filter((it) => it.status !== 'done') : []),
    [section, visibleItems],
  );
  const completedTodos = React.useMemo(
    () => (section === 'todos' ? visibleItems.filter((it) => it.status === 'done') : []),
    [section, visibleItems],
  );

  const isTrashedSelected = Boolean(selectedItem && selectedItem.trashedAt !== null);

  return (
    <>
      <ThemeBridge settings={settings} onPersistTheme={handlePersistTheme} />
      <WorkbenchShell
        className="sm-shell"
        minMainWidth={310}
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
        inspectorMaxWidth={780}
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
                <Tooltip content={sidebarOpen ? '收起侧栏' : '展开侧栏'} side="bottom">
                  <IconButton
                    size="xs"
                    variant="ghost"
                    label={sidebarOpen ? '收起侧栏' : '展开侧栏'}
                    icon={<PanelLeft size={15} />}
                    onClick={() => setSidebarOpen((v) => !v)}
                  />
                </Tooltip>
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
                    onClick={openSettingsDialog}
                  />
                </Tooltip>
              </Inline>
            }
          />
        }
        sidebar={
          <div className="sm-sidebar">
            <Stack gap={1}>
              <MemoContextMenu label="今日视图菜单" items={buildTopViewContextMenu('today', '今日')}>
                <div className="sm-ctx-slot">
                  <NavItem
                    compact
                    label="今日"
                    leading={<Sun size={15} />}
                    trailing={stats.todayCount > 0 ? <span className="sm-nav-count">{stats.todayCount}</span> : undefined}
                    active={section === 'today'}
                    onClick={() => setSection('today')}
                  />
                </div>
              </MemoContextMenu>
              <MemoContextMenu label="便签视图菜单" items={buildTopViewContextMenu('notes', '便签')}>
                <div className="sm-ctx-slot">
                  <NavItem
                    compact
                    label="便签"
                    leading={<StickyNote size={15} />}
                    trailing={stats.notesCount > 0 ? <span className="sm-nav-count">{stats.notesCount}</span> : undefined}
                    active={section === 'notes'}
                    onClick={() => setSection('notes')}
                  />
                </div>
              </MemoContextMenu>
              <MemoContextMenu label="待办视图菜单" items={buildTopViewContextMenu('todos', '待办')}>
                <div className="sm-ctx-slot">
                  <NavItem
                    compact
                    label="待办"
                    leading={<CheckSquare size={15} />}
                    trailing={stats.openTodosCount > 0 ? <span className="sm-nav-count">{stats.openTodosCount}</span> : undefined}
                    active={section === 'todos'}
                    onClick={() => setSection('todos')}
                  />
                </div>
              </MemoContextMenu>
              <MemoContextMenu label="四象限视图菜单" items={buildTopViewContextMenu('quadrant', '四象限')}>
                <div className="sm-ctx-slot">
                  <NavItem
                    compact
                    label="四象限"
                    leading={<Grid2x2 size={15} />}
                    active={section === 'quadrant'}
                    onClick={() => setSection('quadrant')}
                  />
                </div>
              </MemoContextMenu>
              <MemoContextMenu label="日历视图菜单" items={buildTopViewContextMenu('calendar', '日历')}>
                <div className="sm-ctx-slot">
                  <NavItem
                    compact
                    label="日历"
                    leading={<Calendar size={15} />}
                    active={section === 'calendar'}
                    onClick={() => setSection('calendar')}
                  />
                </div>
              </MemoContextMenu>
            </Stack>

            <div>
              <MemoContextMenu
                label="清单分组菜单"
                items={[
                  {
                    id: 'group-new-folder',
                    label: '新建清单…',
                    icon: <FolderPlus size={14} />,
                    onSelect: () => {
                      setRenameFolderTarget(null);
                      setFolderDialogOpen(true);
                    },
                  },
                ]}
              >
                <div className="sm-group-header">
                  <span>清单</span>
                  <Tooltip content="新建清单">
                    <IconButton
                      size="xs"
                      variant="ghost"
                      label="新建清单"
                      icon={<FolderPlus size={12} />}
                      onClick={() => {
                        setRenameFolderTarget(null);
                        setFolderDialogOpen(true);
                      }}
                    />
                  </Tooltip>
                </div>
              </MemoContextMenu>
              <Stack gap={1}>
                {folderDialogOpen ? (
                  <form
                    className="sm-inline-folder-form sm-sidebar-folder-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleCreateFolder();
                    }}
                  >
                    <FolderPlus size={13} className="sm-sidebar-folder-icon" aria-hidden="true" />
                    <input
                      ref={newFolderInputRef}
                      className="sm-inline-folder-input"
                      aria-label="清单名称"
                      placeholder="输入清单名称…"
                      value={newFolderName}
                      onChange={(e) => setNewFolderName(e.target.value)}
                      onKeyDown={(e) => {
                        if (isImeComposingEvent(e.nativeEvent)) return;
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          setFolderDialogOpen(false);
                          setNewFolderName('');
                        }
                      }}
                    />
                    <IconButton
                      type="submit"
                      size="xs"
                      variant="primary"
                      label="确认创建清单"
                      disabled={!newFolderName.trim()}
                      icon={<Check size={12} />}
                    />
                    <IconButton
                      type="button"
                      size="xs"
                      variant="ghost"
                      label="取消新建清单"
                      icon={<X size={12} />}
                      onClick={() => {
                        setFolderDialogOpen(false);
                        setNewFolderName('');
                      }}
                    />
                  </form>
                ) : null}
                {folders.map((folder) => {
                  const count = items.filter(
                    (it) => it.trashedAt === null && it.folderId === folder.id,
                  ).length;
                  if (renameFolderTarget?.id === folder.id) {
                    return (
                      <form
                        key={folder.id}
                        className="sm-inline-folder-form sm-sidebar-folder-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleRenameFolder();
                        }}
                      >
                        <Folder size={13} className="sm-sidebar-folder-icon" aria-hidden="true" />
                        <input
                          ref={renameFolderInputRef}
                          className="sm-inline-folder-input"
                          aria-label="清单名称"
                          placeholder="输入新的清单名称…"
                          value={renameFolderInput}
                          onChange={(e) => setRenameFolderInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (isImeComposingEvent(e.nativeEvent)) return;
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              setRenameFolderTarget(null);
                              setRenameFolderInput('');
                            }
                          }}
                        />
                        <IconButton
                          type="submit"
                          size="xs"
                          variant="primary"
                          label="保存清单名称"
                          disabled={!renameFolderInput.trim()}
                          icon={<Check size={12} />}
                        />
                        <IconButton
                          type="button"
                          size="xs"
                          variant="ghost"
                          label="取消重命名清单"
                          icon={<X size={12} />}
                          onClick={() => {
                            setRenameFolderTarget(null);
                            setRenameFolderInput('');
                          }}
                        />
                      </form>
                    );
                  }
                  return (
                    <MemoContextMenu
                      key={folder.id}
                      label={`清单 ${folder.name} 菜单`}
                      items={buildFolderContextMenu(folder)}
                    >
                      <div className="sm-ctx-slot">
                        <NavItem
                          compact
                          label={folder.name}
                          leading={<Folder size={14} />}
                          trailing={count > 0 ? <span className="sm-nav-count">{count}</span> : undefined}
                          active={section === `folder:${folder.id}`}
                          onClick={() => setSection(`folder:${folder.id}`)}
                          hoverActions={
                            <>
                              <Tooltip content="贴为独立桌面贴片">
                                <IconButton
                                  size="xs"
                                  variant="ghost"
                                  label={`把清单 ${folder.name} 贴为独立桌面贴片`}
                                  icon={<Pin size={11} />}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleOpenSingleFolderSticky(folder);
                                  }}
                                />
                              </Tooltip>
                              {folder.id !== 'inbox' ? (
                                <Tooltip content="删除清单">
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
                                </Tooltip>
                              ) : null}
                            </>
                          }
                        />
                      </div>
                    </MemoContextMenu>
                  );
                })}
              </Stack>
            </div>

            {allTags.length > 0 ? (
              <div>
                <MemoContextMenu
                  label="标签分组菜单"
                  items={[
                    {
                      id: 'toggle-tags-expand',
                      label: tagsExpanded ? '收起标签列表' : '展开标签列表',
                      icon: tagsExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />,
                      onSelect: () => setTagsExpanded((v) => !v),
                    },
                  ]}
                >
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
                </MemoContextMenu>
                {tagsExpanded ? (
                  <Stack gap={1}>
                    {allTags.map((tag) => {
                      const tagCount = items.filter(
                        (it) =>
                          it.trashedAt === null &&
                          it.tags.some((t) => t.toLowerCase() === tag.toLowerCase()),
                      ).length;
                      return (
                        <MemoContextMenu
                          key={tag}
                          label={`标签 #${tag} 菜单`}
                          items={buildTagContextMenu(tag)}
                        >
                          <div className="sm-ctx-slot">
                            <NavItem
                              compact
                              label={tag}
                              leading={<Hash size={13} />}
                              trailing={tagCount > 0 ? <span className="sm-nav-count">{tagCount}</span> : undefined}
                              active={section === `tag:${tag}`}
                              onClick={() => setSection(section === `tag:${tag}` ? 'today' : `tag:${tag}`)}
                              hoverActions={
                                <Tooltip content="贴为独立桌面贴片">
                                  <IconButton
                                    size="xs"
                                    variant="ghost"
                                    label={`把 #${tag} 贴为独立桌面贴片`}
                                    icon={<Pin size={11} />}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleOpenSingleTagSticky(tag);
                                    }}
                                  />
                                </Tooltip>
                              }
                            />
                          </div>
                        </MemoContextMenu>
                      );
                    })}
                  </Stack>
                ) : null}
              </div>
            ) : null}

            {/* Dedicated Desktop Stickies hub: both lightweight single-purpose stickies & all-in-one multi-tab board */}
            <div>
              <MemoContextMenu label="桌面贴片分组菜单" items={stickyMenuItems}>
                <div className="sm-group-header">
                  <span>桌面贴片</span>
                  <DropdownMenu
                    align="start"
                    tooltip="新增单类贴片或打开大贴条"
                    items={stickyMenuItems}
                    trigger={
                      <IconButton
                        size="xs"
                        variant="ghost"
                        label="新增桌面贴片"
                        icon={<Plus size={12} />}
                      />
                    }
                  />
                </div>
              </MemoContextMenu>
              <Stack gap={1}>
                {visibleStickyWindows.map((win) => {
                  const isBoard = win.widgetType === 'board';
                  const targetItem =
                    win.widgetType === 'note' && win.targetItemId
                      ? items.find((i) => i.id === win.targetItemId)
                      : null;
                  const displayLabel = isBoard
                    ? '多标签大贴条'
                    : (targetItem?.title?.trim() || win.title || '便签贴');
                  const tint = targetItem ? targetItem.colorToken : win.colorToken;
                  return (
                    <MemoContextMenu
                      key={win.id}
                      label={`桌面贴片 ${displayLabel} 菜单`}
                      items={buildStickyWindowContextMenu(win, displayLabel)}
                    >
                      <div className="sm-ctx-slot">
                        <NavItem
                          compact
                          label={displayLabel}
                          leading={
                            isBoard ? (
                              <Layers size={13} />
                            ) : (
                              <span className="sm-item-dot" data-sumemo-tint={tint} />
                            )
                          }
                          trailing={
                            <span className="sm-sticky-mode-tag">
                              {win.clickThrough
                                ? '穿透'
                                : win.opacity <= 0.05
                                  ? '全透'
                                  : isBoard
                                    ? '全能'
                                    : '极简'}
                            </span>
                          }
                          onClick={() => {
                            if (inTauri) {
                              void client.openSticky({
                                id: win.id,
                                widgetType: win.widgetType,
                                targetItemId: win.targetItemId,
                                targetFolderId: win.targetFolderId,
                                title: win.title,
                                colorToken: win.colorToken,
                                tabsJson: win.tabsJson,
                                originWindowId: ORIGIN_MAIN,
                              });
                            } else {
                              window.open(`/sticky.html?windowId=${encodeURIComponent(win.id)}`, '_blank');
                            }
                          }}
                          hoverActions={
                            <Inline gap={1} align="center">
                              {win.clickThrough ? (
                                <Tooltip content="解除鼠标穿透">
                                  <IconButton
                                    size="xs"
                                    variant="ghost"
                                    label={`解除 ${displayLabel} 鼠标穿透`}
                                    icon={<LockOpen size={11} />}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void client
                                        .patchSticky({
                                          id: win.id,
                                          clickThrough: false,
                                          originWindowId: ORIGIN_MAIN,
                                        })
                                        .then(() => {
                                          toast(`已解除「${displayLabel}」鼠标穿透`, { tone: 'positive' });
                                        });
                                    }}
                                  />
                                </Tooltip>
                              ) : null}
                              <Tooltip content="从桌面收起">
                                <IconButton
                                  size="xs"
                                  variant="ghost"
                                  label={`从桌面收起 ${displayLabel}`}
                                  icon={<X size={11} />}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void client.closeSticky(win.id, false, ORIGIN_MAIN);
                                  }}
                                />
                              </Tooltip>
                            </Inline>
                          }
                        />
                      </div>
                    </MemoContextMenu>
                  );
                })}
              </Stack>
            </div>

            <div className="sm-sidebar-footer">
              <MemoContextMenu
                label="回收站菜单"
                items={[
                  {
                    id: 'trash-nav-open',
                    label: '打开回收站',
                    icon: <Trash2 size={14} />,
                    onSelect: () => setSection('trash'),
                  },
                  { type: 'separator', id: 'sep-trash-nav' },
                  {
                    id: 'trash-nav-empty',
                    label: '清空回收站…',
                    icon: <Trash2 size={14} />,
                    tone: 'danger',
                    disabled: stats.trashCount === 0,
                    onSelect: () => setConfirmEmptyTrashOpen(true),
                  },
                ]}
              >
                <div className="sm-ctx-slot">
                  <NavItem
                    compact
                    label="回收站"
                    leading={<Trash2 size={14} />}
                    trailing={stats.trashCount > 0 ? <span className="sm-nav-count">{stats.trashCount}</span> : undefined}
                    active={section === 'trash'}
                    onClick={() => setSection('trash')}
                  />
                </div>
              </MemoContextMenu>
            </div>
          </div>
        }
        inspector={
          selectedItem ? (
            <div className="sm-editor-stage">
              <article
                className="sm-note-sheet"
                data-sumemo-tint={selectedItem.colorToken}
                data-pinned={selectedItem.pinned ? 'true' : undefined}
              >
                {/* De-stiffened stationary card top bar */}
                <MemoContextMenu
                  label="当前便签操作菜单"
                  items={buildItemContextMenu(selectedItem)}
                >
                <div className="sm-sheet-top">
                  <Inline gap={1} align="center">
                    {isTrashedSelected ? (
                      <span className="sm-trash-badge">已移入回收站 · 只读预览</span>
                    ) : selectedItem.kind === 'todo' ? (
                      <>
                        <button
                          type="button"
                          className="sm-sheet-kind-pill"
                          data-kind="todo"
                          data-done={selectedItem.status === 'done' ? 'true' : undefined}
                          onClick={() => void handleToggleDone(selectedItem)}
                        >
                          <span className="sm-sheet-check-dot" data-done={selectedItem.status === 'done' ? 'true' : undefined}>
                            {selectedItem.status === 'done' ? <Check size={10} strokeWidth={2.6} /> : null}
                          </span>
                          <span>{selectedItem.status === 'done' ? '已完成' : '待办事项'}</span>
                        </button>
                        <Tooltip content="切换为自由便签卡片">
                          <button
                            type="button"
                            className="sm-sheet-switch-btn"
                            onClick={() =>
                              void client.updateItem({
                                id: selectedItem.id,
                                kind: 'note',
                                status: 'open',
                                originWindowId: ORIGIN_MAIN,
                              })
                            }
                          >
                            转便签
                          </button>
                        </Tooltip>
                      </>
                    ) : (
                      <>
                        <span className="sm-sheet-kind-pill" data-kind="note">
                          <span className="sm-item-dot" data-sumemo-tint={selectedItem.colorToken} />
                          <span>便签卡片</span>
                        </span>
                        <Tooltip content="切换为可勾选待办事项">
                          <button
                            type="button"
                            className="sm-sheet-switch-btn"
                            onClick={() =>
                              void client.updateItem({
                                id: selectedItem.id,
                                kind: 'todo',
                                originWindowId: ORIGIN_MAIN,
                              })
                            }
                          >
                            转待办
                          </button>
                        </Tooltip>
                      </>
                    )}
                  </Inline>

                  <Inline gap={1} align="center">
                    {isTrashedSelected ? (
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
                        <Tooltip content="弹出为独立桌面便签">
                          <button
                            type="button"
                            className="sm-pin-desktop-btn"
                            onClick={() => void handleOpenSingleItemSticky(selectedItem)}
                          >
                            <ExternalLink size={12} />
                            <span>贴桌面</span>
                          </button>
                        </Tooltip>

                        <Tooltip content={selectedItem.pinned ? '取消置顶' : '置顶便签'}>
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
                          title="更多便签属性"
                          tooltip="条目属性"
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
                              <span className="sm-popover-field-label">类型</span>
                              <SegmentedControl<'note' | 'todo'>
                                size="sm"
                                value={selectedItem.kind === 'note' ? 'note' : 'todo'}
                                onValueChange={(kind) =>
                                  void client.updateItem({
                                    id: selectedItem.id,
                                    kind,
                                    status: kind === 'note' ? 'open' : selectedItem.status,
                                    originWindowId: ORIGIN_MAIN,
                                  })
                                }
                                options={[
                                  { value: 'note', label: '便签' },
                                  { value: 'todo', label: '待办' },
                                ]}
                              />
                            </div>

                            <div className="sm-popover-block">
                              <span className="sm-popover-field-label">便签纸色（12 色）</span>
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
                              <span className="sm-popover-field-label">重要</span>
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
                              <span className="sm-popover-field-label">紧急</span>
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

                            <Divider />

                            <Button
                              size="xs"
                              variant="secondary"
                              fullWidth
                              icon={<Layers size={12} />}
                              onClick={() => void handleOpenDesktopBoard(makeItemTab(selectedItem))}
                            >
                              同时加入多标签桌面大贴条
                            </Button>
                          </div>
                        </Popover>

                        <Tooltip content="移入回收站">
                          <IconButton
                            size="xs"
                            variant="ghost"
                            label="移入回收站"
                            icon={<Trash2 size={14} />}
                            onClick={() => {
                              const id = selectedItem.id;
                              ephemeralIdsRef.current.delete(id);
                              void flushPendingDraft().then(() =>
                                client.trashItem(id, ORIGIN_MAIN).then(() => {
                                  setSelectedId(null);
                                  toast('已移入回收站', { tone: 'info' });
                                }),
                              );
                            }}
                          />
                        </Tooltip>
                      </>
                    )}

                    <Tooltip content="收起编辑区">
                      <IconButton
                        size="xs"
                        variant="ghost"
                        label="收起编辑区"
                        icon={<X size={14} />}
                        onClick={() => setSelectedId(null)}
                      />
                    </Tooltip>
                  </Inline>
                </div>
                </MemoContextMenu>

                {/* Scrollable stationary sheet content */}
                <div className="sm-sheet-scroll">
                  <div className="sm-sheet-hero">
                    <div className="sm-sheet-kicker">
                      <span className="sm-sheet-dateline">
                        <span>更新于 {formatUpdatedStamp(selectedItem.updatedAt)}</span>
                        {selectedItem.pinned ? <span className="sm-sheet-pin-chip">已置顶</span> : null}
                      </span>
                    </div>

                    <input
                      ref={editorTitleRef}
                      className="sm-editor-title"
                      data-done={selectedItem.kind === 'todo' && selectedItem.status === 'done' ? 'true' : undefined}
                      aria-label="标题"
                      placeholder="写下便签标题…"
                      readOnly={isTrashedSelected}
                      value={activeDraftTitle}
                      onChange={(e) => {
                        if (isTrashedSelected) return;
                        const next = e.target.value;
                        setDraftState({
                          id: selectedItem.id,
                          title: next,
                          content: activeDraftContent,
                        });
                        scheduleDraftSave(selectedItem.id, next, activeDraftContent);
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingEvent(e)) return;
                        if (
                          e.key === 'Escape' &&
                          ephemeralIdsRef.current.has(selectedItem.id) &&
                          !activeDraftTitle.trim() &&
                          !activeDraftContent.trim()
                        ) {
                          e.preventDefault();
                          setSelectedId(null);
                        } else if (e.key === 'Enter') {
                          e.preventDefault();
                          editorMdRef.current?.focusStart();
                        }
                      }}
                      onBlur={() => {
                        if (editingDraftRef.current?.id === selectedItem.id && editingDraftRef.current.dirty) {
                          void flushDraft(selectedItem.id, activeDraftTitle, activeDraftContent);
                        }
                      }}
                    />

                    {/* Warm tactile metadata pills right below title instead of stiff bottom status line */}
                    <div className="sm-sheet-meta-row">
                      {/* 1. Folder pill */}
                      {isTrashedSelected ? (
                        <span className="sm-sheet-pill" data-static="true">
                          <Folder size={11} />
                          <span>{selectedFolderName}</span>
                        </span>
                      ) : (
                        <Popover
                          open={folderChipOpen}
                          onOpenChange={(open) => {
                            setFolderChipOpen(open);
                            if (!open) setInlineFolderName('');
                          }}
                          align="start"
                          tooltip="切换或新建所属清单"
                          trigger={
                            <button type="button" className="sm-sheet-pill">
                              <Folder size={11} />
                              <span>{selectedFolderName}</span>
                            </button>
                          }
                        >
                          <div className="sm-mini-pop">
                            <span className="sm-board-pop-label">移至清单</span>
                            <div className="sm-folder-chip-grid">
                              {folders.map((f) => (
                                <Button
                                  key={f.id}
                                  size="xs"
                                  variant={selectedItem.folderId === f.id ? 'accent' : 'secondary'}
                                  onClick={() => {
                                    setFolderChipOpen(false);
                                    void client.updateItem({
                                      id: selectedItem.id,
                                      folderId: f.id,
                                      originWindowId: ORIGIN_MAIN,
                                    });
                                  }}
                                >
                                  {f.name}
                                </Button>
                              ))}
                            </div>
                            <Divider />
                            <form
                              className="sm-inline-folder-form"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleCreateFolderAndAssign(selectedItem);
                              }}
                            >
                              <input
                                className="sm-inline-folder-input"
                                aria-label="新建清单名称"
                                placeholder="新清单名称，回车新建…"
                                value={inlineFolderName}
                                onChange={(e) => setInlineFolderName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (isImeComposingEvent(e)) e.stopPropagation();
                                }}
                              />
                              <Button
                                type="submit"
                                size="xs"
                                variant="secondary"
                                disabled={!inlineFolderName.trim()}
                                icon={<FolderPlus size={11} />}
                              >
                                新建
                              </Button>
                            </form>
                          </div>
                        </Popover>
                      )}

                      {/* 2. Quadrant priority pill */}
                      {isTrashedSelected ? (
                        selectedQuadrant ? (
                          <span className="sm-sheet-pill" data-static="true">
                            <span className="sm-q-dot" data-q={getQuadrant(selectedItem)} />
                            <span>{selectedQuadrant}</span>
                          </span>
                        ) : null
                      ) : (
                        <Popover
                          open={quadrantChipOpen}
                          onOpenChange={setQuadrantChipOpen}
                          align="start"
                          tooltip="设置四象限重要紧急度"
                          trigger={
                            <button
                              type="button"
                              className="sm-sheet-pill"
                              data-active={selectedQuadrant ? 'true' : undefined}
                            >
                              <span
                                className="sm-q-dot"
                                data-q={selectedQuadrant ? getQuadrant(selectedItem) : 'q4'}
                              />
                              <span>{selectedQuadrant ?? '优先级'}</span>
                            </button>
                          }
                        >
                          <div className="sm-mini-pop">
                            <span className="sm-board-pop-label">四象限优先级</span>
                            <Stack gap={1}>
                              {QUADRANT_META.map((q) => {
                                const active =
                                  (selectedItem.importance || selectedItem.urgency || selectedItem.kind === 'todo') &&
                                  getQuadrant(selectedItem) === q.key;
                                return (
                                  <button
                                    key={q.key}
                                    type="button"
                                    className="sm-mini-pop-option"
                                    data-active={active ? 'true' : undefined}
                                    onClick={() => {
                                      setQuadrantChipOpen(false);
                                      void client.updateItem({
                                        id: selectedItem.id,
                                        importance: q.importance,
                                        urgency: q.urgency,
                                        originWindowId: ORIGIN_MAIN,
                                      });
                                    }}
                                  >
                                    <span className="sm-q-dot" data-q={q.key} />
                                    <span>{q.title}</span>
                                    {active ? <Check size={12} style={{ marginLeft: 'auto' }} /> : null}
                                  </button>
                                );
                              })}
                            </Stack>
                          </div>
                        </Popover>
                      )}

                      {/* 3. Due date pill */}
                      {isTrashedSelected ? (
                        selectedDue ? (
                          <span
                            className="sm-sheet-pill"
                            data-static="true"
                            data-overdue={selectedDue.overdue && selectedItem.status !== 'done' ? 'true' : undefined}
                          >
                            <Calendar size={11} />
                            <span>{selectedDue.text}</span>
                          </span>
                        ) : null
                      ) : (
                        <Popover
                          open={dateChipOpen}
                          onOpenChange={setDateChipOpen}
                          align="start"
                          tooltip={
                            selectedItem.dueAt !== null
                              ? `截止：${formatFullDateSummary(selectedItem.dueAt)}`
                              : '设置截止日期'
                          }
                          trigger={
                            <button
                              type="button"
                              className="sm-sheet-pill"
                              data-active={selectedDue ? 'true' : undefined}
                              data-overdue={
                                selectedDue?.overdue && selectedItem.status !== 'done' ? 'true' : undefined
                              }
                            >
                              <Calendar size={11} />
                              <span>{selectedDue ? selectedDue.text : '设日期'}</span>
                            </button>
                          }
                        >
                          <MemoDatePicker
                            value={selectedItem.dueAt}
                            onChange={(dueAt) => {
                              setDateChipOpen(false);
                              void client.updateItem({
                                id: selectedItem.id,
                                dueAt,
                                allDay: dueAt !== null,
                                originWindowId: ORIGIN_MAIN,
                              });
                            }}
                          />
                        </Popover>
                      )}

                      {/* 4. Tactile tag pills + inline + 标签 */}
                      {selectedItem.tags.map((t) =>
                        isTrashedSelected ? (
                          <span key={t} className="sm-sheet-tag-pill">
                            #{t}
                          </span>
                        ) : (
                          <Tooltip key={t} content={`移除标签 #${t}`}>
                            <button
                              type="button"
                              className="sm-sheet-tag-pill"
                              onClick={() => void handleRemoveTag(selectedItem, t)}
                            >
                              <span>#{t}</span>
                              <X size={9} className="sm-sheet-tag-x" />
                            </button>
                          </Tooltip>
                        ),
                      )}

                      {!isTrashedSelected ? (
                        inlineTagAdding ? (
                          <input
                            className="sm-inline-tag-input"
                            aria-label="添加标签"
                            placeholder="标签名，回车保存"
                            autoFocus
                            value={draftTagInput}
                            onChange={(e) => setDraftTagInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (isImeComposingEvent(e)) return;
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleAddTag(selectedItem).then(() => setInlineTagAdding(false));
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setDraftTagInput('');
                                setInlineTagAdding(false);
                              }
                            }}
                            onBlur={() => {
                              if (draftTagInput.trim()) {
                                void handleAddTag(selectedItem);
                              }
                              setInlineTagAdding(false);
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="sm-sheet-add-tag"
                            onClick={() => setInlineTagAdding(true)}
                          >
                            <Plus size={10} />
                            <span>标签</span>
                          </button>
                        )
                      ) : null}
                    </div>
                  </div>

                  <div className="sm-sheet-body">
                    <MarkdownEditor
                      key={selectedItem.id}
                      ref={editorMdRef}
                      itemId={selectedItem.id}
                      value={activeDraftContent}
                      readOnly={isTrashedSelected}
                      placeholder={
                        isTrashedSelected
                          ? '无正文内容'
                          : '随手记录灵感与待办… 支持 - 列表、[] 待办、# 标题、**加粗** 与粘贴截图'
                      }
                      onChange={(next, immediate) => {
                        if (isTrashedSelected) return;
                        const curTitle =
                          editingDraftRef.current?.id === selectedItem.id
                            ? editingDraftRef.current.title
                            : selectedItem.title;
                        setDraftState({
                          id: selectedItem.id,
                          title: curTitle,
                          content: next,
                        });
                        scheduleDraftSave(selectedItem.id, curTitle, next, immediate);
                      }}
                      onBlur={(latest) => {
                        if (isTrashedSelected) return;
                        const curTitle =
                          editingDraftRef.current?.id === selectedItem.id
                            ? editingDraftRef.current.title
                            : selectedItem.title;
                        void flushDraft(selectedItem.id, curTitle, latest);
                      }}
                      onEscapeWhenEmpty={
                        ephemeralIdsRef.current.has(selectedItem.id) && !activeDraftTitle.trim()
                          ? () => setSelectedId(null)
                          : undefined
                      }
                    />
                  </div>
                </div>

                {/* Whisper-quiet stationary footer */}
                <div className="sm-sheet-foot">
                  <div className="sm-sheet-foot-stats">
                    <span>{editorPlainCharCount} 字</span>
                    {editorChecklistProgress ? (
                      <span className="sm-sheet-progress-pill">
                        ✓ {editorChecklistProgress.done}/{editorChecklistProgress.total} 已完成
                      </span>
                    ) : null}
                  </div>
                </div>
              </article>
            </div>
          ) : undefined
        }
      >
        <div className="sm-center">
          <div className="sm-center-head">
            <h1 className="sm-center-title">{sectionTitle}</h1>
            <Inline gap={2} align="center">
              {section === 'notes' ? (
                <SegmentedControl<NotesViewMode>
                  size="sm"
                  aria-label="便签视图布局"
                  value={notesViewMode}
                  onValueChange={handleNotesViewChange}
                  options={[
                    { value: 'cards', label: '卡片', icon: <LayoutGrid size={12} /> },
                    { value: 'list', label: '列表', icon: <List size={12} /> },
                  ]}
                />
              ) : null}
              <Inline gap={1}>
                {section !== 'trash' ? (
                  <Tooltip content={`将「${sectionTitle}」贴为独立桌面贴片`}>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      label={`将${sectionTitle}贴为独立桌面贴片`}
                      icon={<Pin size={14} />}
                      onClick={pinCurrentSectionAsSticky}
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
              <Tooltip content="点击切换便签 / 待办">
                <button
                  type="button"
                  className="sm-kind-pill"
                  onClick={() => setCaptureKind((k) => (k === 'note' ? 'todo' : 'note'))}
                >
                  {captureKind === 'note' ? '便签' : '待办'}
                </button>
              </Tooltip>
            </form>
          ) : null}

          <MemoContextMenu label={`${sectionTitle} 视图画布菜单`} items={centerCanvasMenuItems}>
          <div className="sm-center-scroll">
            {section === 'quadrant' ? (
              <div className="sm-quadrant-grid">
                {QUADRANT_META.map((q) => {
                  const qItems = visibleItems.filter((it) => getQuadrant(it) === q.key);
                  return (
                    <MemoContextMenu
                      key={q.key}
                      label={`四象限 ${q.title} 菜单`}
                      items={[
                        {
                          id: `q-new-todo-${q.key}`,
                          label: `在「${q.title}」新建待办`,
                          icon: <Plus size={14} />,
                          onSelect: () =>
                            void handleCreateBlank({
                              kind: 'todo',
                              importance: q.importance,
                              urgency: q.urgency,
                            }),
                        },
                        { type: 'separator', id: `sep-q-${q.key}` },
                        {
                          id: `q-pin-${q.key}`,
                          label: '将四象限贴为独立桌面贴片',
                          icon: <Pin size={14} />,
                          onSelect: () => void handleOpenSingleCategorySticky('quadrant'),
                        },
                      ]}
                    >
                    <section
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
                        <Tooltip content={`在「${q.title}」新增`}>
                          <IconButton
                            size="xs"
                            variant="ghost"
                            label={`在${q.title}新增`}
                            icon={<Plus size={13} />}
                            onClick={(e) => {
                              e.currentTarget.blur();
                              void handleCreateBlank({
                                kind: 'todo',
                                importance: q.importance,
                                urgency: q.urgency,
                              });
                            }}
                          />
                        </Tooltip>
                      </div>
                      <Stack gap={1}>
                        {qItems.length === 0 ? (
                          <Text size="xs" tone="subtle" style={{ padding: '10px 4px' }}>
                            拖入任务或点 + 新增
                          </Text>
                        ) : (
                          qItems.map((it) => (
                            <MemoContextMenu
                              key={it.id}
                              label={`${it.title || '无标题'} 操作菜单`}
                              items={buildItemContextMenu(it)}
                            >
                              <div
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
                            </MemoContextMenu>
                          ))
                        )}
                      </Stack>
                    </section>
                    </MemoContextMenu>
                  );
                })}
              </div>
            ) : section === 'calendar' ? (
              <div className="sm-cal-view">
                <div className="sm-cal-head">
                  <Inline gap={1} align="center">
                    <Tooltip content="上个月">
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
                    </Tooltip>
                    <Text size="sm" weight="semibold">
                      {calMonth.year} 年 {calMonth.month + 1} 月
                    </Text>
                    <Tooltip content="下个月">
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
                    </Tooltip>
                  </Inline>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      const now = new Date();
                      setCalMonth({ year: now.getFullYear(), month: now.getMonth() });
                      const todayStart = startOfLocalDay(now.getTime());
                      setSelectedCalDayMs(todayStart);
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
                    const createOnDay = (kind: 'todo' | 'note' = 'todo') => {
                      const d = new Date(cell.dayStartMs);
                      d.setHours(18, 0, 0, 0);
                      void handleCreateBlank({ kind, dueAt: d.getTime() });
                    };
                    const dayLabel = `${cell.date.getMonth() + 1}月${cell.date.getDate()}日`;
                    return (
                      <MemoContextMenu
                        key={cell.dayStartMs}
                        label={`${dayLabel} 日历菜单`}
                        items={[
                          {
                            id: `cal-select-${cell.dayStartMs}`,
                            label: `查看 ${dayLabel} 安排`,
                            icon: <Calendar size={14} />,
                            onSelect: () => {
                              setSelectedCalDayMs(cell.dayStartMs);
                              if (dayItems[0]) setSelectedId(dayItems[0].id);
                            },
                          },
                          {
                            id: `cal-new-todo-${cell.dayStartMs}`,
                            label: `在 ${dayLabel} 新建待办`,
                            icon: <CheckSquare size={14} />,
                            onSelect: () => {
                              setSelectedCalDayMs(cell.dayStartMs);
                              createOnDay('todo');
                            },
                          },
                          {
                            id: `cal-new-note-${cell.dayStartMs}`,
                            label: `在 ${dayLabel} 新建便签`,
                            icon: <StickyNote size={14} />,
                            onSelect: () => {
                              setSelectedCalDayMs(cell.dayStartMs);
                              createOnDay('note');
                            },
                          },
                        ]}
                      >
                      <div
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
                        onDoubleClick={() => createOnDay('todo')}
                      >
                        <div className="sm-cal-cell-head">
                          <span className="sm-cal-day">{cell.date.getDate()}</span>
                          <Tooltip content="新增当日待办">
                            <button
                              type="button"
                              className="sm-cal-add-btn"
                              aria-label={`在 ${cell.date.getMonth() + 1}月${cell.date.getDate()}日 新增待办`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCalDayMs(cell.dayStartMs);
                                createOnDay('todo');
                              }}
                            >
                              <Plus size={11} />
                            </button>
                          </Tooltip>
                        </div>
                        {dayItems.slice(0, 2).map((it) => (
                          <MemoContextMenu
                            key={it.id}
                            label={`${it.title || '无标题'} 操作菜单`}
                            items={buildItemContextMenu(it)}
                          >
                            <div
                              className="sm-cal-entry"
                              data-done={it.status === 'done' ? 'true' : undefined}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCalDayMs(cell.dayStartMs);
                                setSelectedId(it.id);
                              }}
                            >
                              {it.title || '无标题'}
                            </div>
                          </MemoContextMenu>
                        ))}
                        {dayItems.length > 2 ? (
                          <button
                            type="button"
                            className="sm-cal-more-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCalDayMs(cell.dayStartMs);
                              if (dayItems[2]) setSelectedId(dayItems[2].id);
                              requestAnimationFrame(() => {
                                calAgendaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                              });
                            }}
                          >
                            +{dayItems.length - 2}
                          </button>
                        ) : null}
                      </div>
                      </MemoContextMenu>
                    );
                  })}
                </div>

                {/* Selected-day full agenda list so >2 items (+N) are always reachable */}
                <div ref={calAgendaRef} className="sm-cal-agenda">
                  <div className="sm-cal-agenda-head">
                    <span className="sm-cal-agenda-title">
                      <span className="sm-cal-agenda-date">
                        {selectedCalDateObj.getMonth() + 1}月{selectedCalDateObj.getDate()}日 周
                        {WEEKDAYS[(selectedCalDateObj.getDay() + 6) % 7]}
                      </span>
                      <span className="sm-cal-agenda-count">
                        {selectedCalDayItems.length} 项安排
                      </span>
                    </span>
                    <button
                      type="button"
                      className="sm-meta-trigger"
                      onClick={() => {
                        const d = new Date(selectedCalDayMs);
                        d.setHours(18, 0, 0, 0);
                        void handleCreateBlank({ kind: 'todo', dueAt: d.getTime() });
                      }}
                    >
                      <Plus size={12} />
                      <span>新增当日待办</span>
                    </button>
                  </div>

                  <form className="sm-cal-agenda-quick" onSubmit={(e) => void handleCalAgendaCreate(e)}>
                    <Plus size={13} style={{ color: 'var(--sk-fg-subtle)', flexShrink: 0 }} />
                    <input
                      className="sm-quick-input"
                      placeholder={`添加 ${selectedCalDateObj.getMonth() + 1}月${selectedCalDateObj.getDate()}日 待办，回车保存…`}
                      value={calAgendaInput}
                      onChange={(e) => setCalAgendaInput(e.target.value)}
                    />
                  </form>

                  {selectedCalDayItems.length === 0 ? (
                    <div className="sm-cal-agenda-empty">当日暂无排期，点击上方或双击日历格即可安排</div>
                  ) : (
                    <div className="sm-list">
                      {selectedCalDayItems.map((item) => renderStandardRow(item))}
                    </div>
                  )}
                </div>
              </div>
            ) : visibleItems.length === 0 ? (
              <EmptyState
                title={section === 'trash' ? '回收站为空' : '暂无内容'}
                description={section === 'trash' ? '已删除的条目会暂存于此。' : '在上方输入回车即可记录。'}
              />
            ) : section === 'notes' && notesViewMode === 'cards' ? (
              <div className="sm-notes-grid">
                {visibleItems.map((item) => {
                  const previewLines = extractNotePreviewLines(item.contentMd, 4);
                  const due = formatDueLabel(item.dueAt);
                  return (
                    <MemoContextMenu
                      key={item.id}
                      label={`${item.title || '无标题'} 操作菜单`}
                      items={buildItemContextMenu(item)}
                    >
                    <article
                      className="sm-note-card"
                      data-sumemo-tint={item.colorToken}
                      data-selected={selectedId === item.id ? 'true' : undefined}
                      onClick={() => setSelectedId(item.id)}
                    >
                      <div className="sm-note-card-head">
                        <div className="sm-note-card-title-wrap">
                          <span className="sm-item-dot" data-sumemo-tint={item.colorToken} />
                          <span className="sm-note-card-title">{item.title || '无标题'}</span>
                          {item.pinned ? <Pin size={11} className="sm-pin-badge" /> : null}
                        </div>
                        <div className="sm-item-hover-action" onClick={(e) => e.stopPropagation()}>
                          <Tooltip content="贴为独立桌面便签">
                            <IconButton
                              size="xs"
                              variant="ghost"
                              label={`贴为独立桌面便签 ${item.title}`}
                              icon={<ExternalLink size={13} />}
                              onClick={() => void handleOpenSingleItemSticky(item)}
                            />
                          </Tooltip>
                        </div>
                      </div>

                      {previewLines.length > 0 ? (
                        <div className="sm-note-card-body">
                          {previewLines.map((line) =>
                            line.check ? (
                              <div
                                key={line.lineIndex}
                                className="sm-note-card-check"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleChecklistLine(item, line.lineIndex);
                                }}
                              >
                                <span
                                  className="sm-mini-box"
                                  data-checked={line.check === 'done' ? 'true' : undefined}
                                >
                                  {line.check === 'done' ? <Check size={9} strokeWidth={2.5} /> : null}
                                </span>
                                <span data-done={line.check === 'done' ? 'true' : undefined}>
                                  {line.text}
                                </span>
                              </div>
                            ) : (
                              <p key={line.lineIndex} className="sm-note-card-line">
                                {line.text}
                              </p>
                            ),
                          )}
                        </div>
                      ) : (
                        <p className="sm-note-card-empty">空白便签，点击开始书写…</p>
                      )}

                      {due || item.tags.length > 0 ? (
                        <div className="sm-note-card-foot">
                          {due ? (
                            <span className={due.overdue ? 'sm-item-sub-overdue' : undefined}>
                              {due.text}
                            </span>
                          ) : null}
                          {item.tags.slice(0, 3).map((t) => (
                            <span key={t}>#{t}</span>
                          ))}
                        </div>
                      ) : null}
                    </article>
                    </MemoContextMenu>
                  );
                })}
              </div>
            ) : section === 'todos' ? (
              <div className="sm-todos-sections">
                {openTodos.length > 0 ? (
                  <div className="sm-list">{openTodos.map((item) => renderStandardRow(item))}</div>
                ) : (
                  <div className="sm-todos-all-done">待办已全部完成</div>
                )}

                {completedTodos.length > 0 ? (
                  <div className="sm-done-group">
                    <button
                      type="button"
                      className="sm-done-toggle"
                      onClick={() => setDoneGroupOpen((v) => !v)}
                    >
                      {doneGroupOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span>已完成</span>
                      <span className="sm-nav-count">{completedTodos.length}</span>
                    </button>
                    {doneGroupOpen ? (
                      <div className="sm-list">{completedTodos.map((item) => renderStandardRow(item))}</div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="sm-list">
                {visibleItems.map((item) => renderStandardRow(item))}
              </div>
            )}
          </div>
          </MemoContextMenu>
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
        open={settingsOpen}
        activationKey={settingsActivationKey}
        onOpenChange={setSettingsOpen}
        modal={false}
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
                description="关闭主窗口时常驻系统托盘，点击托盘图标或按热键可随时唤出。"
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
              <SettingRow
                title="本地数据库（SQLite 3 · WAL + FTS5）"
                description={
                  <span className="sm-db-path-desc">
                    <Database size={11} />
                    <code>{storagePath || '%LOCALAPPDATA%\\SuMemo\\sumemo.db'}</code>
                  </span>
                }
                control={
                  inTauri ? (
                    <Button
                      size="xs"
                      variant="secondary"
                      icon={<FolderOpen size={12} />}
                      onClick={() => void client.openStorageDir()}
                    >
                      打开目录
                    </Button>
                  ) : undefined
                }
              />
              <Notice tone="info">
                <span className="sm-hotkey-list">
                  <span>全局热键：</span>
                  <span className="sm-hotkey-item">
                    <Kbd>Alt+N</Kbd>
                    <span>新建桌面便签</span>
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
        <ToastProvider placement="bottom-center">
          <WorkbenchInner />
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
