import type { Folder, Item, NoteColor, OpenStickyInput, StickyWidgetType } from '../types.ts';

export const MAIN_BOARD_ID = 'sticky_board_main';

export type StickyTabKind =
  | 'today'
  | 'notes'
  | 'todos'
  | 'quadrant'
  | 'calendar'
  | 'folder'
  | 'tag'
  | 'item';

export interface StickyBoardTab {
  id: string;
  kind: StickyTabKind;
  label: string;
  refId?: string;
}

export interface StickyBoardState {
  mode?: 'single' | 'board';
  activeTabId: string;
  tabs: StickyBoardTab[];
}

export const DEFAULT_BOARD_TABS: readonly StickyBoardTab[] = [
  { id: 'today', kind: 'today', label: '今日' },
  { id: 'notes', kind: 'notes', label: '便签' },
  { id: 'todos', kind: 'todos', label: '待办' },
  { id: 'quadrant', kind: 'quadrant', label: '四象限' },
];

export function createDefaultBoardState(): StickyBoardState {
  return {
    mode: 'board',
    activeTabId: 'today',
    tabs: DEFAULT_BOARD_TABS.map((t) => ({ ...t })),
  };
}

export function createSingleStickyState(tab: StickyBoardTab): StickyBoardState {
  return {
    mode: 'single',
    activeTabId: tab.id,
    tabs: [{ ...tab }],
  };
}

export function parseBoardState(raw?: string | null): StickyBoardState {
  if (!raw) return createDefaultBoardState();
  try {
    const parsed = JSON.parse(raw) as Partial<StickyBoardState>;
    const tabs = Array.isArray(parsed.tabs)
      ? parsed.tabs.filter(
          (t): t is StickyBoardTab =>
            Boolean(t && typeof t.id === 'string' && typeof t.kind === 'string' && typeof t.label === 'string'),
        )
      : [];
    if (tabs.length === 0) return createDefaultBoardState();
    const activeTabId =
      typeof parsed.activeTabId === 'string' && tabs.some((t) => t.id === parsed.activeTabId)
        ? parsed.activeTabId
        : tabs[0]!.id;
    const mode = parsed.mode === 'single' ? 'single' : 'board';
    return { mode, activeTabId, tabs };
  } catch {
    return createDefaultBoardState();
  }
}

export function serializeBoardState(state: StickyBoardState): string {
  return JSON.stringify(state);
}

export function upsertBoardTab(state: StickyBoardState, tab: StickyBoardTab): StickyBoardState {
  const exists = state.tabs.some((t) => t.id === tab.id);
  const nextTabs = exists
    ? state.tabs.map((t) => (t.id === tab.id ? { ...t, label: tab.label } : t))
    : [...state.tabs, tab];
  return {
    mode: 'board',
    activeTabId: tab.id,
    tabs: nextTabs,
  };
}

export function removeBoardTab(state: StickyBoardState, tabId: string): StickyBoardState {
  if (state.tabs.length <= 1) return state;
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx < 0) return state;
  const nextTabs = state.tabs.filter((t) => t.id !== tabId);
  const nextActive =
    state.activeTabId === tabId
      ? (nextTabs[Math.max(0, idx - 1)]?.id ?? nextTabs[0]!.id)
      : state.activeTabId;
  return {
    mode: state.mode ?? 'board',
    activeTabId: nextActive,
    tabs: nextTabs,
  };
}

export function makeItemTab(item: Pick<Item, 'id' | 'title'>): StickyBoardTab {
  const clean = item.title.trim();
  const label = clean.length > 8 ? `${clean.slice(0, 8)}…` : clean || '便签';
  return { id: `item:${item.id}`, kind: 'item', label, refId: item.id };
}

export function makeTagTab(tag: string): StickyBoardTab {
  return { id: `tag:${tag}`, kind: 'tag', label: `#${tag}`, refId: tag };
}

export function makeFolderTab(folder: Pick<Folder, 'id' | 'name'>): StickyBoardTab {
  return { id: `folder:${folder.id}`, kind: 'folder', label: folder.name, refId: folder.id };
}

export type SingleCategoryKind = 'today' | 'todos' | 'notes' | 'quadrant' | 'calendar';

export function buildSingleCategoryStickyInput(
  kind: SingleCategoryKind,
  originWindowId?: string,
): OpenStickyInput {
  const meta: Record<
    SingleCategoryKind,
    {
      id: string;
      widgetType: StickyWidgetType;
      title: string;
      colorToken: NoteColor;
      width: number;
      height: number;
      tab: StickyBoardTab;
    }
  > = {
    today: {
      id: 'sticky_single_today',
      widgetType: 'todo_view',
      title: '今日待办',
      colorToken: 'amber',
      width: 336,
      height: 430,
      tab: { id: 'today', kind: 'today', label: '今日待办' },
    },
    todos: {
      id: 'sticky_single_todos',
      widgetType: 'todo_view',
      title: '待办清单',
      colorToken: 'sage',
      width: 336,
      height: 440,
      tab: { id: 'todos', kind: 'todos', label: '待办清单' },
    },
    notes: {
      id: 'sticky_single_notes',
      widgetType: 'todo_view',
      title: '便签速记',
      colorToken: 'amber',
      width: 336,
      height: 430,
      tab: { id: 'notes', kind: 'notes', label: '便签速记' },
    },
    quadrant: {
      id: 'sticky_single_quadrant',
      widgetType: 'quadrant',
      title: '四象限贴',
      colorToken: 'default',
      width: 460,
      height: 440,
      tab: { id: 'quadrant', kind: 'quadrant', label: '四象限' },
    },
    calendar: {
      id: 'sticky_single_calendar',
      widgetType: 'calendar',
      title: '日程月历',
      colorToken: 'sky',
      width: 340,
      height: 470,
      tab: { id: 'calendar', kind: 'calendar', label: '日程月历' },
    },
  };
  const cfg = meta[kind];
  return {
    id: cfg.id,
    widgetType: cfg.widgetType,
    title: cfg.title,
    colorToken: cfg.colorToken,
    width: cfg.width,
    height: cfg.height,
    tabsJson: serializeBoardState(createSingleStickyState(cfg.tab)),
    originWindowId,
  };
}

export function buildSingleItemStickyInput(
  item: Pick<Item, 'id' | 'title' | 'colorToken'>,
  originWindowId?: string,
): OpenStickyInput {
  const clean = item.title.trim() || '便签贴';
  return {
    widgetType: 'note',
    targetItemId: item.id,
    title: clean,
    colorToken: item.colorToken === 'default' ? 'amber' : item.colorToken,
    width: 330,
    height: 400,
    tabsJson: serializeBoardState(createSingleStickyState(makeItemTab(item))),
    originWindowId,
  };
}

export function buildSingleFolderStickyInput(
  folder: Pick<Folder, 'id' | 'name'>,
  originWindowId?: string,
): OpenStickyInput {
  const tab = makeFolderTab(folder);
  return {
    id: `sticky_folder_${folder.id}`,
    widgetType: 'todo_view',
    targetFolderId: folder.id,
    title: folder.name,
    colorToken: 'default',
    width: 336,
    height: 430,
    tabsJson: serializeBoardState(createSingleStickyState(tab)),
    originWindowId,
  };
}

export function buildSingleTagStickyInput(tag: string, originWindowId?: string): OpenStickyInput {
  const tab = makeTagTab(tag);
  return {
    id: `sticky_tag_${tag}`,
    widgetType: 'todo_view',
    title: `#${tag}`,
    colorToken: 'lavender',
    width: 336,
    height: 420,
    tabsJson: serializeBoardState(createSingleStickyState(tab)),
    originWindowId,
  };
}
