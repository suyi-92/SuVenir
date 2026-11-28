import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AppSettings,
  CreateFolderInput,
  CreateItemInput,
  Folder,
  Item,
  OpenStickyInput,
  PatchStickyInput,
  RenameFolderInput,
  SearchHit,
  StateChangedEvent,
  StickyWindowConfig,
  ThemeChangedEvent,
  UpdateItemInput,
  WorkspaceSnapshot,
} from '../types.ts';
import { searchItemsLocal } from './memoLogic.ts';

const STORAGE_KEY = 'sumemo.browser.snapshot.v1';
const BROADCAST_CHANNEL_NAME = 'sumemo-browser-sync-v1';

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export interface SuMemoClient {
  readonly isNative: boolean;
  windowReady(): Promise<void>;
  startDragging(): Promise<void>;
  minimizeWindow(): Promise<void>;
  toggleMaximize(): Promise<boolean>;
  closeWindow(): Promise<void>;
  snapshot(): Promise<WorkspaceSnapshot>;
  createItem(input: CreateItemInput): Promise<Item>;
  updateItem(input: UpdateItemInput): Promise<Item>;
  trashItem(id: string, originWindowId?: string): Promise<void>;
  restoreItem(id: string, originWindowId?: string): Promise<void>;
  purgeItem(id: string, originWindowId?: string): Promise<void>;
  emptyTrash(originWindowId?: string): Promise<void>;
  createFolder(input: CreateFolderInput): Promise<Folder>;
  renameFolder(input: RenameFolderInput): Promise<Folder>;
  deleteFolder(id: string, originWindowId?: string): Promise<void>;
  search(query: string, limit?: number): Promise<SearchHit[]>;
  openSticky(input: OpenStickyInput): Promise<StickyWindowConfig>;
  patchSticky(patch: PatchStickyInput): Promise<StickyWindowConfig>;
  closeSticky(id: string, removeRecord?: boolean, originWindowId?: string): Promise<void>;
  showAllStickies(): Promise<void>;
  setPassthroughHotspot(
    id: string,
    x: number,
    y: number,
    width: number,
    height: number,
  ): Promise<void>;
  unlockAllClickThrough(): Promise<void>;
  updateSettings(settings: AppSettings, originWindowId?: string): Promise<AppSettings>;
  showMainWindow(): Promise<void>;
  getStoragePath(): Promise<string>;
  openStorageDir(): Promise<void>;
  onStateChanged(handler: (event: StateChangedEvent) => void): Promise<() => void>;
  onThemeChanged(handler: (event: ThemeChangedEvent) => void): Promise<() => void>;
}

function createTauriClient(): SuMemoClient {
  return {
    isNative: true,
    windowReady: () => invoke<void>('sumemo_window_ready'),
    startDragging: () => invoke<void>('sumemo_start_dragging'),
    minimizeWindow: () => invoke<void>('sumemo_minimize_window'),
    toggleMaximize: () => invoke<boolean>('sumemo_toggle_maximize'),
    closeWindow: () => invoke<void>('sumemo_close_window'),
    snapshot: () => invoke<WorkspaceSnapshot>('sumemo_snapshot'),
    createItem: (input) => invoke<Item>('sumemo_create_item', { input }),
    updateItem: (input) => invoke<Item>('sumemo_update_item', { input }),
    trashItem: (id, originWindowId) => invoke<void>('sumemo_trash_item', { id, originWindowId }),
    restoreItem: (id, originWindowId) => invoke<void>('sumemo_restore_item', { id, originWindowId }),
    purgeItem: (id, originWindowId) => invoke<void>('sumemo_purge_item', { id, originWindowId }),
    emptyTrash: (originWindowId) => invoke<void>('sumemo_empty_trash', { originWindowId }),
    createFolder: (input) => invoke<Folder>('sumemo_create_folder', { input }),
    renameFolder: (input) => invoke<Folder>('sumemo_rename_folder', { input }),
    deleteFolder: (id, originWindowId) => invoke<void>('sumemo_delete_folder', { id, originWindowId }),
    search: (query, limit = 30) => invoke<SearchHit[]>('sumemo_search', { query, limit }),
    openSticky: (input) => invoke<StickyWindowConfig>('sumemo_open_sticky', { input }),
    patchSticky: (patch) => invoke<StickyWindowConfig>('sumemo_patch_sticky', { patch }),
    closeSticky: (id, removeRecord = false, originWindowId) =>
      invoke<void>('sumemo_close_sticky', { id, removeRecord, originWindowId }),
    showAllStickies: () => invoke<void>('sumemo_show_all_stickies'),
    setPassthroughHotspot: (id, x, y, width, height) =>
      invoke<void>('sumemo_set_passthrough_hotspot', { id, x, y, width, height }),
    unlockAllClickThrough: () => invoke<void>('sumemo_unlock_all_click_through'),
    updateSettings: (settings, originWindowId) =>
      invoke<AppSettings>('sumemo_update_settings', { settings, originWindowId }),
    showMainWindow: () => invoke<void>('sumemo_show_main_window'),
    getStoragePath: () => invoke<string>('sumemo_storage_path'),
    openStorageDir: () => invoke<void>('sumemo_open_storage_dir'),
    onStateChanged: async (handler) => {
      const unlisten = await listen<StateChangedEvent>('sumemo://state-changed', (e) => handler(e.payload));
      return unlisten;
    },
    onThemeChanged: async (handler) => {
      const unlisten = await listen<ThemeChangedEvent>('sumemo://theme-changed', (e) => handler(e.payload));
      return unlisten;
    },
  };
}

function createSeedBrowserSnapshot(): WorkspaceSnapshot {
  const now = Date.now();
  const todayDue = now + 4 * 3600 * 1000;
  const tomorrowDue = now + 26 * 3600 * 1000;
  const nextWeekDue = now + 4 * 24 * 3600 * 1000;

  return {
    revision: 1,
    folders: [
      { id: 'inbox', name: '收集箱', icon: 'inbox', color: 'default', sortOrder: 0, createdAt: now, updatedAt: now },
      { id: 'work', name: '工作项目', icon: 'briefcase', color: 'sky', sortOrder: 10, createdAt: now, updatedAt: now },
      { id: 'life', name: '日常灵感', icon: 'sparkles', color: 'amber', sortOrder: 20, createdAt: now, updatedAt: now },
    ],
    items: [
      {
        id: 'item_welcome_note',
        kind: 'note',
        title: '欢迎使用 SuMemo 桌面便签',
        contentMd:
          '把常用的便签、待办和四象限直接贴在 Windows 桌面上：\n\n- 点击右上角 **贴到桌面** 即可弹出无边框多标签桌面大贴条\n- 贴片支持贴桌面底层（不占任务栏）、置顶、鼠标穿透与透明度调节\n- 按 `Ctrl+K` 毫秒秒搜中文便签与待办，按 `Alt+N` 一键唤起贴条\n\n- [ ] 试试在正文中直接点击勾选框，或另起一行输入 `[] ` 加空格\n- [ ] 选中任意文字体验悬浮格式条，或直接 `Ctrl+V` 粘贴截图',
        folderId: 'inbox',
        parentId: null,
        status: 'open',
        importance: true,
        urgency: false,
        startAt: null,
        dueAt: null,
        allDay: false,
        colorToken: 'amber',
        pinned: true,
        archived: false,
        sortOrder: 0,
        tags: ['指南', '桌面贴片'],
        createdAt: now - 3600_000,
        updatedAt: now - 120_000,
        completedAt: null,
        trashedAt: null,
        syncVersion: 1,
      },
      {
        id: 'item_q1_demo',
        kind: 'todo',
        title: '确认今日核心交付并勾选完成',
        contentMd: '重要且紧急的任务会自动落入四象限第一象限（立即行动），勾选后同步刷新桌面贴片。',
        folderId: 'work',
        parentId: null,
        status: 'open',
        importance: true,
        urgency: true,
        startAt: null,
        dueAt: todayDue,
        allDay: false,
        colorToken: 'rose',
        pinned: false,
        archived: false,
        sortOrder: 10,
        tags: ['重点', '今日'],
        createdAt: now - 3000_000,
        updatedAt: now - 60_000,
        completedAt: null,
        trashedAt: null,
        syncVersion: 1,
      },
      {
        id: 'item_q2_demo',
        kind: 'todo',
        title: '规划本周日历与四象限节奏',
        contentMd: '重要但不紧急的长期事项建议固定时间块推进。',
        folderId: 'work',
        parentId: null,
        status: 'open',
        importance: true,
        urgency: false,
        startAt: null,
        dueAt: tomorrowDue,
        allDay: false,
        colorToken: 'sage',
        pinned: false,
        archived: false,
        sortOrder: 20,
        tags: ['规划'],
        createdAt: now - 2000_000,
        updatedAt: now - 40_000,
        completedAt: null,
        trashedAt: null,
        syncVersion: 1,
      },
      {
        id: 'item_q3_demo',
        kind: 'todo',
        title: '整理桌面贴片透明度与纸色卡',
        contentMd: '可在便签属性或贴片设置中切换 12 种护眼纸色与 5 套 SuKit 主题。',
        folderId: 'life',
        parentId: null,
        status: 'open',
        importance: false,
        urgency: true,
        startAt: null,
        dueAt: todayDue,
        allDay: false,
        colorToken: 'sky',
        pinned: false,
        archived: false,
        sortOrder: 30,
        tags: ['外观'],
        createdAt: now - 1500_000,
        updatedAt: now - 30_000,
        completedAt: null,
        trashedAt: null,
        syncVersion: 1,
      },
      {
        id: 'item_q4_demo',
        kind: 'todo',
        title: '周末整理灵感书签与待读书单',
        contentMd: '不重要也不紧急的事项先记进第四象限，空闲时按需处理。',
        folderId: 'life',
        parentId: null,
        status: 'open',
        importance: false,
        urgency: false,
        startAt: null,
        dueAt: nextWeekDue,
        allDay: true,
        colorToken: 'lavender',
        pinned: false,
        archived: false,
        sortOrder: 40,
        tags: ['清单'],
        createdAt: now - 1000_000,
        updatedAt: now - 20_000,
        completedAt: null,
        trashedAt: null,
        syncVersion: 1,
      },
    ],
    tags: ['指南', '桌面贴片', '重点', '今日', '规划', '外观', '清单'],
    stickyWindows: [
      {
        id: 'sticky_note_welcome',
        widgetType: 'note',
        targetItemId: 'item_welcome_note',
        targetFolderId: null,
        title: '欢迎使用 SuMemo 桌面便签',
        colorToken: 'amber',
        x: 160,
        y: 120,
        width: 330,
        height: 400,
        monitorId: null,
        pinLayer: 'normal',
        clickThrough: false,
        edgeDock: 'none',
        opacity: 0.88,
        collapsed: false,
        visible: true,
        tabsJson: JSON.stringify({
          mode: 'single',
          activeTabId: 'item:item_welcome_note',
          tabs: [{ id: 'item:item_welcome_note', kind: 'item', label: '欢迎使用 SuM…', refId: 'item_welcome_note' }],
        }),
        updatedAt: now,
      },
      {
        id: 'sticky_board_main',
        widgetType: 'board',
        targetItemId: null,
        targetFolderId: null,
        title: 'SuMemo 多标签大贴条',
        colorToken: 'default',
        x: -1,
        y: -1,
        width: 380,
        height: 680,
        monitorId: null,
        pinLayer: 'normal',
        clickThrough: false,
        edgeDock: 'none',
        opacity: 0.90,
        collapsed: false,
        visible: true,
        tabsJson: null,
        updatedAt: now - 1000,
      },
    ],
    settings: {
      themePreset: 'pure',
      themeMode: 'light',
      closeToTray: true,
      launchAtLogin: false,
      globalNewNoteShortcut: 'Alt+N',
      globalToggleMainShortcut: 'Ctrl+Shift+M',
      defaultPinLayer: 'normal',
    },
  };
}

function collectActiveTags(items: readonly Item[]): string[] {
  const seen = new Map<string, string>();
  for (const item of items) {
    if (item.trashedAt !== null) continue;
    for (const tag of item.tags) {
      const clean = tag.trim();
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.set(clean.toLowerCase(), clean);
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function createBrowserClient(): SuMemoClient {
  let seq = 1;
  const stateListeners = new Set<(event: StateChangedEvent) => void>();
  const themeListeners = new Set<(event: ThemeChangedEvent) => void>();
  const channel =
    typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(BROADCAST_CHANNEL_NAME) : null;

  const load = (): WorkspaceSnapshot => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as WorkspaceSnapshot;
        if (parsed && Array.isArray(parsed.items) && Array.isArray(parsed.folders)) {
          return parsed;
        }
      }
    } catch {
      // Fallback to seed
    }
    const seed = createSeedBrowserSnapshot();
    save(seed, null, 'seed', false);
    return seed;
  };

  const emitLocal = (ev: StateChangedEvent) => {
    for (const fn of stateListeners) fn(ev);
  };

  const emitTheme = (ev: ThemeChangedEvent) => {
    for (const fn of themeListeners) fn(ev);
  };

  const save = (
    snap: WorkspaceSnapshot,
    originWindowId: string | null,
    reason: string,
    broadcast = true,
  ) => {
    snap.tags = collectActiveTags(snap.items);
    snap.revision += 1;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snap));
    } catch {
      // Ignore storage quota issues in restricted browser contexts
    }
    if (broadcast) {
      const event: StateChangedEvent = { revision: snap.revision, originWindowId, reason };
      emitLocal(event);
      channel?.postMessage({ type: 'state', payload: event });
    }
  };

  if (channel) {
    channel.onmessage = (msg) => {
      if (msg.data?.type === 'state') {
        emitLocal(msg.data.payload as StateChangedEvent);
      } else if (msg.data?.type === 'theme') {
        emitTheme(msg.data.payload as ThemeChangedEvent);
      }
    };
  }

  const nextId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(seq++).toString(36)}`;

  return {
    isNative: false,
    windowReady: async () => {},
    startDragging: async () => {},
    minimizeWindow: async () => {},
    toggleMaximize: async () => false,
    closeWindow: async () => {},
    snapshot: async () => load(),
    createItem: async (input) => {
      const snap = load();
      const now = Date.now();
      const minSort = snap.items.reduce((acc, it) => Math.min(acc, it.sortOrder), 10);
      const item: Item = {
        id: nextId('item'),
        kind: input.kind ?? 'note',
        title: input.title.trim(),
        contentMd: input.contentMd ?? '',
        folderId: input.folderId ?? 'inbox',
        parentId: input.parentId ?? null,
        status: 'open',
        importance: Boolean(input.importance),
        urgency: Boolean(input.urgency),
        startAt: input.startAt ?? null,
        dueAt: input.dueAt ?? null,
        allDay: Boolean(input.allDay),
        colorToken: input.colorToken ?? 'default',
        pinned: Boolean(input.pinned),
        archived: false,
        sortOrder: minSort - 10,
        tags: input.tags ?? [],
        createdAt: now,
        updatedAt: now,
        completedAt: null,
        trashedAt: null,
        syncVersion: 1,
      };
      snap.items = [item, ...snap.items];
      save(snap, input.originWindowId ?? null, 'item_created');
      return item;
    },
    updateItem: async (input) => {
      const snap = load();
      const now = Date.now();
      let updated: Item | null = null;
      snap.items = snap.items.map((it) => {
        if (it.id !== input.id) return it;
        const nextStatus = input.status ?? it.status;
        updated = {
          ...it,
          kind: input.kind ?? it.kind,
          title: input.title ?? it.title,
          contentMd: input.contentMd ?? it.contentMd,
          folderId: input.folderId ?? it.folderId,
          status: nextStatus,
          importance: input.importance ?? it.importance,
          urgency: input.urgency ?? it.urgency,
          startAt: input.startAt === undefined ? it.startAt : input.startAt,
          dueAt: input.dueAt === undefined ? it.dueAt : input.dueAt,
          allDay: input.allDay ?? it.allDay,
          colorToken: input.colorToken ?? it.colorToken,
          pinned: input.pinned ?? it.pinned,
          archived: input.archived ?? it.archived,
          sortOrder: input.sortOrder ?? it.sortOrder,
          tags: input.tags ?? it.tags,
          updatedAt: now,
          completedAt: nextStatus === 'done' ? it.completedAt ?? now : null,
          syncVersion: it.syncVersion + 1,
        };
        return updated;
      });
      if (!updated) throw new Error(`Item not found: ${input.id}`);
      if (input.colorToken !== undefined || (input.title !== undefined && input.title.trim())) {
        snap.stickyWindows = snap.stickyWindows.map((w) => {
          if (w.targetItemId !== input.id) return w;
          return {
            ...w,
            colorToken: input.colorToken ?? w.colorToken,
            title: input.title && input.title.trim() ? input.title.trim() : w.title,
            updatedAt: now,
          };
        });
      }
      save(snap, input.originWindowId ?? null, 'item_updated');
      return updated;
    },
    trashItem: async (id, originWindowId) => {
      const snap = load();
      const now = Date.now();
      snap.items = snap.items.map((it) => (it.id === id ? { ...it, trashedAt: now, updatedAt: now } : it));
      save(snap, originWindowId ?? null, 'item_trashed');
    },
    restoreItem: async (id, originWindowId) => {
      const snap = load();
      const now = Date.now();
      snap.items = snap.items.map((it) => (it.id === id ? { ...it, trashedAt: null, updatedAt: now } : it));
      save(snap, originWindowId ?? null, 'item_restored');
    },
    purgeItem: async (id, originWindowId) => {
      const snap = load();
      snap.items = snap.items.filter((it) => it.id !== id);
      save(snap, originWindowId ?? null, 'item_purged');
    },
    emptyTrash: async (originWindowId) => {
      const snap = load();
      snap.items = snap.items.filter((it) => it.trashedAt === null);
      save(snap, originWindowId ?? null, 'trash_emptied');
    },
    createFolder: async (input) => {
      const snap = load();
      const now = Date.now();
      const folder: Folder = {
        id: nextId('folder'),
        name: input.name.trim(),
        icon: input.icon ?? 'folder',
        color: input.color ?? 'default',
        sortOrder: snap.folders.length * 10 + 10,
        createdAt: now,
        updatedAt: now,
      };
      snap.folders = [...snap.folders, folder];
      save(snap, input.originWindowId ?? null, 'folder_created');
      return folder;
    },
    renameFolder: async (input) => {
      if (input.id === 'inbox') throw new Error('默认收集箱不可重命名');
      const name = input.name.trim();
      if (!name) throw new Error('清单名称不能为空');
      const snap = load();
      const now = Date.now();
      let updated: Folder | null = null;
      snap.folders = snap.folders.map((f) => {
        if (f.id !== input.id) return f;
        updated = { ...f, name, updatedAt: now };
        return updated;
      });
      if (!updated) throw new Error(`Folder not found: ${input.id}`);
      snap.stickyWindows = snap.stickyWindows.map((w) =>
        w.targetFolderId === input.id ? { ...w, title: name, updatedAt: now } : w,
      );
      save(snap, input.originWindowId ?? null, 'folder_renamed');
      return updated;
    },
    deleteFolder: async (id, originWindowId) => {
      if (id === 'inbox') throw new Error('默认收集箱不可删除');
      const snap = load();
      snap.items = snap.items.map((it) => (it.folderId === id ? { ...it, folderId: 'inbox' } : it));
      snap.folders = snap.folders.filter((f) => f.id !== id);
      save(snap, originWindowId ?? null, 'folder_deleted');
    },
    search: async (query, limit = 30) => searchItemsLocal(load().items, query, limit),
    openSticky: async (input) => {
      const snap = load();
      const now = Date.now();
      const existing = snap.stickyWindows.find(
        (w) =>
          (input.id && w.id === input.id) ||
          (!input.id && input.widgetType === 'note' && input.targetItemId && w.targetItemId === input.targetItemId),
      );
      const id = existing?.id ?? input.id ?? nextId('sticky');
      const cfg: StickyWindowConfig = {
        id,
        widgetType: input.widgetType,
        targetItemId: input.targetItemId ?? existing?.targetItemId ?? null,
        targetFolderId: input.targetFolderId ?? existing?.targetFolderId ?? null,
        title: input.title ?? existing?.title ?? 'SuMemo 贴片',
        colorToken: input.colorToken ?? existing?.colorToken ?? 'default',
        x: input.x ?? existing?.x ?? 140,
        y: input.y ?? existing?.y ?? 120,
        width: input.width ?? existing?.width ?? (input.widgetType === 'board' ? 380 : input.widgetType === 'quadrant' ? 460 : input.widgetType === 'note' ? 330 : 336),
        height: input.height ?? existing?.height ?? (input.widgetType === 'board' ? 680 : input.widgetType === 'quadrant' ? 440 : input.widgetType === 'calendar' ? 470 : input.widgetType === 'note' ? 400 : 430),
        monitorId: existing?.monitorId ?? null,
        pinLayer: input.pinLayer ?? existing?.pinLayer ?? snap.settings.defaultPinLayer,
        clickThrough: existing?.clickThrough ?? false,
        edgeDock: existing?.edgeDock ?? 'none',
        opacity: Math.max(0, Math.min(1, input.opacity ?? existing?.opacity ?? 0.90)),
        collapsed: existing?.collapsed ?? false,
        visible: true,
        tabsJson: input.tabsJson !== undefined ? input.tabsJson : (existing?.tabsJson ?? null),
        updatedAt: now,
      };
      snap.stickyWindows = [cfg, ...snap.stickyWindows.filter((w) => w.id !== id)];
      save(snap, input.originWindowId ?? null, 'sticky_opened');
      return cfg;
    },
    patchSticky: async (patch) => {
      const snap = load();
      const now = Date.now();
      let updated: StickyWindowConfig | null = null;
      snap.stickyWindows = snap.stickyWindows.map((w) => {
        if (w.id !== patch.id) return w;
        updated = {
          ...w,
          title: patch.title ?? w.title,
          colorToken: patch.colorToken ?? w.colorToken,
          x: patch.x ?? w.x,
          y: patch.y ?? w.y,
          width: patch.width ?? w.width,
          height: patch.height ?? w.height,
          monitorId: patch.monitorId === undefined ? w.monitorId : patch.monitorId,
          pinLayer: patch.pinLayer ?? w.pinLayer,
          clickThrough: patch.clickThrough ?? w.clickThrough,
          edgeDock: patch.edgeDock ?? w.edgeDock,
          opacity: patch.opacity !== undefined ? Math.max(0, Math.min(1, patch.opacity)) : w.opacity,
          collapsed: patch.collapsed ?? w.collapsed,
          visible: patch.visible ?? w.visible,
          tabsJson: patch.tabsJson !== undefined ? patch.tabsJson : w.tabsJson,
          updatedAt: now,
        };
        return updated;
      });
      if (!updated) throw new Error(`Sticky window not found: ${patch.id}`);
      const targetItemId = (updated as StickyWindowConfig).targetItemId;
      if (patch.colorToken !== undefined && targetItemId) {
        snap.items = snap.items.map((it) =>
          it.id === targetItemId
            ? {
                ...it,
                colorToken: patch.colorToken!,
                updatedAt: now,
                syncVersion: it.syncVersion + 1,
              }
            : it,
        );
      }
      save(snap, patch.originWindowId ?? null, 'sticky_patched');
      return updated;
    },
    closeSticky: async (id, removeRecord = false, originWindowId) => {
      const snap = load();
      if (removeRecord) {
        snap.stickyWindows = snap.stickyWindows.filter((w) => w.id !== id);
      } else {
        snap.stickyWindows = snap.stickyWindows.map((w) => (w.id === id ? { ...w, visible: false } : w));
      }
      save(snap, originWindowId ?? null, 'sticky_closed');
    },
    showAllStickies: async () => {
      const snap = load();
      snap.stickyWindows = snap.stickyWindows.map((w) => ({ ...w, visible: true }));
      save(snap, 'browser', 'stickies_shown');
    },
    setPassthroughHotspot: async () => {},
    unlockAllClickThrough: async () => {
      const snap = load();
      snap.stickyWindows = snap.stickyWindows.map((w) => ({ ...w, clickThrough: false }));
      save(snap, 'browser', 'click_through_unlocked');
    },
    updateSettings: async (settings, originWindowId) => {
      const snap = load();
      snap.settings = settings;
      save(snap, originWindowId ?? null, 'settings_updated');
      const themeEv: ThemeChangedEvent = {
        themePreset: settings.themePreset,
        themeMode: settings.themeMode,
        originWindowId: originWindowId ?? null,
      };
      emitTheme(themeEv);
      channel?.postMessage({ type: 'theme', payload: themeEv });
      return settings;
    },
    showMainWindow: async () => {
      if (window.location.pathname.endsWith('sticky.html')) {
        window.open('/', '_blank');
      }
    },
    getStoragePath: async () => '%LOCALAPPDATA%\\SuMemo\\sumemo.db（当前为浏览器预览隔离存储）',
    openStorageDir: async () => {},
    onStateChanged: async (handler) => {
      stateListeners.add(handler);
      return () => {
        stateListeners.delete(handler);
      };
    },
    onThemeChanged: async (handler) => {
      themeListeners.add(handler);
      return () => {
        themeListeners.delete(handler);
      };
    },
  };
}

let cachedClient: SuMemoClient | null = null;

export function getSuMemoClient(): SuMemoClient {
  if (!cachedClient) {
    cachedClient = isTauriRuntime() ? createTauriClient() : createBrowserClient();
  }
  return cachedClient;
}
