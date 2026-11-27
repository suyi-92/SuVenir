import type { Folder, Item } from '../types.ts';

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
    activeTabId: 'today',
    tabs: DEFAULT_BOARD_TABS.map((t) => ({ ...t })),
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
    return { activeTabId, tabs };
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
