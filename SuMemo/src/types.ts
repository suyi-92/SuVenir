export type ItemKind = 'note' | 'todo' | 'event';
export type ItemStatus = 'open' | 'done' | 'cancelled';
export type NoteColor = 'default' | 'amber' | 'rose' | 'sage' | 'sky' | 'lavender';
export type StickyWidgetType = 'note' | 'todo_view' | 'quadrant' | 'calendar' | 'countdown' | 'board';
export type PinLayer = 'desktop_embed' | 'normal' | 'always_on_top';
export type EdgeDock = 'none' | 'top' | 'left' | 'right';
export type QuadrantKey = 'q1' | 'q2' | 'q3' | 'q4';

export interface Folder {
  id: string;
  name: string;
  icon: string;
  color: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface Item {
  id: string;
  kind: ItemKind;
  title: string;
  contentMd: string;
  folderId: string;
  parentId: string | null;
  status: ItemStatus;
  importance: boolean;
  urgency: boolean;
  startAt: number | null;
  dueAt: number | null;
  allDay: boolean;
  colorToken: NoteColor;
  pinned: boolean;
  archived: boolean;
  sortOrder: number;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  trashedAt: number | null;
  syncVersion: number;
}

export interface StickyWindowConfig {
  id: string;
  widgetType: StickyWidgetType;
  targetItemId: string | null;
  targetFolderId: string | null;
  title: string;
  colorToken: NoteColor;
  x: number;
  y: number;
  width: number;
  height: number;
  monitorId: string | null;
  pinLayer: PinLayer;
  clickThrough: boolean;
  edgeDock: EdgeDock;
  opacity: number;
  collapsed: boolean;
  visible: boolean;
  tabsJson?: string | null;
  updatedAt: number;
}

export interface AppSettings {
  themePreset: 'paper' | 'pure' | 'silk' | 'botanical' | 'glass';
  themeMode: 'light' | 'dark' | 'system';
  closeToTray: boolean;
  launchAtLogin: boolean;
  globalNewNoteShortcut: string;
  globalToggleMainShortcut: string;
  defaultPinLayer: PinLayer;
}

export interface WorkspaceSnapshot {
  revision: number;
  folders: Folder[];
  items: Item[];
  tags: string[];
  stickyWindows: StickyWindowConfig[];
  settings: AppSettings;
}

export interface SearchHit {
  itemId: string;
  kind: ItemKind;
  title: string;
  snippet: string;
  folderId: string;
  status: ItemStatus;
  updatedAt: number;
}

export interface CreateItemInput {
  kind?: ItemKind;
  title: string;
  contentMd?: string;
  folderId?: string;
  parentId?: string | null;
  importance?: boolean;
  urgency?: boolean;
  startAt?: number | null;
  dueAt?: number | null;
  allDay?: boolean;
  colorToken?: NoteColor;
  pinned?: boolean;
  tags?: string[];
  originWindowId?: string;
}

export interface UpdateItemInput {
  id: string;
  kind?: ItemKind;
  title?: string;
  contentMd?: string;
  folderId?: string;
  status?: ItemStatus;
  importance?: boolean;
  urgency?: boolean;
  startAt?: number | null;
  dueAt?: number | null;
  allDay?: boolean;
  colorToken?: NoteColor;
  pinned?: boolean;
  archived?: boolean;
  sortOrder?: number;
  tags?: string[];
  originWindowId?: string;
}

export interface CreateFolderInput {
  name: string;
  icon?: string;
  color?: string;
  originWindowId?: string;
}

export interface OpenStickyInput {
  id?: string;
  widgetType: StickyWidgetType;
  targetItemId?: string | null;
  targetFolderId?: string | null;
  title?: string;
  colorToken?: NoteColor;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  pinLayer?: PinLayer;
  opacity?: number;
  tabsJson?: string | null;
  originWindowId?: string;
}

export interface PatchStickyInput {
  id: string;
  title?: string;
  colorToken?: NoteColor;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  monitorId?: string | null;
  pinLayer?: PinLayer;
  clickThrough?: boolean;
  edgeDock?: EdgeDock;
  opacity?: number;
  collapsed?: boolean;
  visible?: boolean;
  tabsJson?: string | null;
  originWindowId?: string;
}

export interface StateChangedEvent {
  revision: number;
  originWindowId: string | null;
  reason: string;
}

export interface ThemeChangedEvent {
  themePreset: AppSettings['themePreset'];
  themeMode: AppSettings['themeMode'];
  originWindowId: string | null;
}

export const NOTE_COLORS: ReadonlyArray<{
  key: NoteColor;
  label: string;
  swatch: string;
}> = [
  { key: 'default', label: '纸墨默认', swatch: '#d6cfc2' },
  { key: 'amber', label: '暖杏便签', swatch: '#e5b96c' },
  { key: 'rose', label: '樱粉便签', swatch: '#df8b9b' },
  { key: 'sage', label: '青瓷便签', swatch: '#7db094' },
  { key: 'sky', label: '雾蓝便签', swatch: '#7ba9d9' },
  { key: 'lavender', label: '柔紫便签', swatch: '#a392d6' },
];

export const QUADRANT_META: ReadonlyArray<{
  key: QuadrantKey;
  title: string;
  subtitle: string;
  importance: boolean;
  urgency: boolean;
  tone: 'danger' | 'accent' | 'warning' | 'neutral';
}> = [
  {
    key: 'q1',
    title: '重要且紧急',
    subtitle: '立即行动 · 优先闭环',
    importance: true,
    urgency: true,
    tone: 'danger',
  },
  {
    key: 'q2',
    title: '重要不紧急',
    subtitle: '计划推进 · 长期复利',
    importance: true,
    urgency: false,
    tone: 'accent',
  },
  {
    key: 'q3',
    title: '紧急不重要',
    subtitle: '快速处理 · 减少打扰',
    importance: false,
    urgency: true,
    tone: 'warning',
  },
  {
    key: 'q4',
    title: '不重要不紧急',
    subtitle: '随时记录 · 稍后整理',
    importance: false,
    urgency: false,
    tone: 'neutral',
  },
];

export const PIN_LAYER_LABELS: Record<PinLayer, string> = {
  desktop_embed: '贴在桌面',
  normal: '普通窗口',
  always_on_top: '全局置顶',
};
