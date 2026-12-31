export type ColumnId = 'guard' | 'name' | 'auth' | 'signal' | 'actions';

export interface ColumnSpec {
  id: ColumnId;
  label: string;
  defaultPx: number;
  minPx: number;
  maxPx: number;
  align: 'left' | 'right';
  sortable: boolean;
}

export const DEFAULT_COLUMN_ORDER: readonly ColumnId[] = ['guard', 'name', 'auth', 'signal', 'actions'];

export const COLUMN_SPECS: Record<ColumnId, ColumnSpec> = {
  guard: {id: 'guard', label: '守护', defaultPx: 80, minPx: 68, maxPx: 168, align: 'left', sortable: true},
  name: {id: 'name', label: '网络名称', defaultPx: 280, minPx: 150, maxPx: 860, align: 'left', sortable: true},
  auth: {id: 'auth', label: '安全类型', defaultPx: 120, minPx: 82, maxPx: 280, align: 'left', sortable: false},
  signal: {id: 'signal', label: '信号', defaultPx: 88, minPx: 76, maxPx: 180, align: 'right', sortable: true},
  actions: {id: 'actions', label: '操作', defaultPx: 148, minPx: 132, maxPx: 240, align: 'right', sortable: false},
};

export interface ColumnLayout {
  order: ColumnId[];
  widths: Partial<Record<ColumnId, number>>;
}

export const TABLE_COLUMNS_STORAGE_KEY = 'suwifi-table-columns-v1';

export function clampColumnWidth(id: ColumnId, px: number): number {
  const spec = COLUMN_SPECS[id];
  return Math.max(spec.minPx, Math.min(spec.maxPx, Math.round(px)));
}

export function defaultColumnLayout(): ColumnLayout {
  return {order: [...DEFAULT_COLUMN_ORDER], widths: {}};
}

export function isDefaultColumnLayout(layout: ColumnLayout): boolean {
  if (layout.order.length !== DEFAULT_COLUMN_ORDER.length) return false;
  if (layout.order.some((id, idx) => id !== DEFAULT_COLUMN_ORDER[idx])) return false;
  return Object.keys(layout.widths).length === 0;
}

export function normalizeColumnLayout(raw: unknown): ColumnLayout {
  if (!raw || typeof raw !== 'object') return defaultColumnLayout();
  const obj = raw as {order?: unknown; widths?: unknown};
  const validIds = new Set<ColumnId>(DEFAULT_COLUMN_ORDER);
  let order: ColumnId[] = [...DEFAULT_COLUMN_ORDER];
  if (Array.isArray(obj.order) && obj.order.length === DEFAULT_COLUMN_ORDER.length) {
    const seen = new Set<ColumnId>();
    const parsed: ColumnId[] = [];
    for (const item of obj.order) {
      if (typeof item === 'string' && validIds.has(item as ColumnId) && !seen.has(item as ColumnId)) {
        seen.add(item as ColumnId);
        parsed.push(item as ColumnId);
      }
    }
    if (parsed.length === DEFAULT_COLUMN_ORDER.length) order = parsed;
  }
  const widths: Partial<Record<ColumnId, number>> = {};
  if (obj.widths && typeof obj.widths === 'object') {
    for (const id of DEFAULT_COLUMN_ORDER) {
      const val = (obj.widths as Record<string, unknown>)[id];
      if (typeof val === 'number' && Number.isFinite(val)) {
        widths[id] = clampColumnWidth(id, val);
      }
    }
  }
  return {order, widths};
}

export function loadColumnLayout(): ColumnLayout {
  if (typeof window === 'undefined') return defaultColumnLayout();
  try {
    const raw = window.localStorage.getItem(TABLE_COLUMNS_STORAGE_KEY);
    return raw ? normalizeColumnLayout(JSON.parse(raw)) : defaultColumnLayout();
  } catch {
    return defaultColumnLayout();
  }
}

export function saveColumnLayout(layout: ColumnLayout): void {
  if (typeof window === 'undefined') return;
  try {
    if (isDefaultColumnLayout(layout)) {
      window.localStorage.removeItem(TABLE_COLUMNS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(TABLE_COLUMNS_STORAGE_KEY, JSON.stringify(layout));
    }
  } catch {
    // ignore storage restrictions
  }
}

export function buildGridTemplateColumns(layout: ColumnLayout): string {
  const {order, widths} = layout;
  const nameLocked = typeof widths.name === 'number';
  const lastLocked = typeof widths[order[order.length - 1]] === 'number';
  return order.map((id, idx) => {
    const spec = COLUMN_SPECS[id];
    const custom = widths[id];
    if (id === 'name' && !nameLocked) {
      return `minmax(${spec.minPx}px, 1fr)`;
    }
    const px = custom ?? spec.defaultPx;
    if (nameLocked && !lastLocked && idx === order.length - 1) {
      return `minmax(${px}px, 1fr)`;
    }
    return `${px}px`;
  }).join(' ');
}

export function buildResponsiveGridTemplates(order: readonly ColumnId[]): {narrow: string; compact: string} {
  const visible = order.filter(id => id !== 'auth');
  const narrowMap: Record<Exclude<ColumnId, 'auth'>, string> = {
    guard: '74px',
    name: 'minmax(0, 1fr)',
    signal: '80px',
    actions: '98px',
  };
  const compactMap: Record<Exclude<ColumnId, 'auth'>, string> = {
    guard: '68px',
    name: 'minmax(0, 1fr)',
    signal: '46px',
    actions: '72px',
  };
  return {
    narrow: visible.map(id => narrowMap[id]).join(' '),
    compact: visible.map(id => compactMap[id]).join(' '),
  };
}
