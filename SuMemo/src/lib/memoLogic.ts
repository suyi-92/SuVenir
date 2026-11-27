import type { Item, QuadrantKey, SearchHit } from '../types.ts';

export type NavSection =
  | 'today'
  | 'inbox'
  | 'notes'
  | 'todos'
  | 'quadrant'
  | 'calendar'
  | 'trash'
  | `folder:${string}`
  | `tag:${string}`;

export function getQuadrant(item: Pick<Item, 'importance' | 'urgency'>): QuadrantKey {
  if (item.importance && item.urgency) return 'q1';
  if (item.importance && !item.urgency) return 'q2';
  if (!item.importance && item.urgency) return 'q3';
  return 'q4';
}

export function quadrantFlags(key: QuadrantKey): { importance: boolean; urgency: boolean } {
  switch (key) {
    case 'q1':
      return { importance: true, urgency: true };
    case 'q2':
      return { importance: true, urgency: false };
    case 'q3':
      return { importance: false, urgency: true };
    case 'q4':
      return { importance: false, urgency: false };
  }
}

export function isSameLocalDay(epochMs: number, referenceMs: number): boolean {
  const a = new Date(epochMs);
  const b = new Date(referenceMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function startOfLocalDay(referenceMs: number): number {
  const d = new Date(referenceMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfLocalDay(referenceMs: number): number {
  const d = new Date(referenceMs);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export function isDueTodayOrOverdue(item: Item, nowMs = Date.now()): boolean {
  if (item.trashedAt !== null) return false;
  if (item.dueAt === null) return false;
  return item.dueAt <= endOfLocalDay(nowMs);
}

export function filterItems(items: readonly Item[], section: NavSection, nowMs = Date.now()): Item[] {
  if (section === 'trash') {
    return items.filter((item) => item.trashedAt !== null);
  }
  const active = items.filter((item) => item.trashedAt === null && !item.archived);
  switch (section) {
    case 'today':
      return active.filter(
        (item) =>
          item.pinned ||
          isDueTodayOrOverdue(item, nowMs) ||
          (item.kind === 'todo' && item.status === 'open' && item.importance && item.urgency),
      );
    case 'inbox':
      return active.filter((item) => item.folderId === 'inbox');
    case 'notes':
      return active.filter((item) => item.kind === 'note');
    case 'todos':
      return active.filter((item) => item.kind === 'todo');
    case 'quadrant':
      return active.filter((item) => item.kind === 'todo' || item.importance || item.urgency);
    case 'calendar':
      return active.filter((item) => item.dueAt !== null || item.startAt !== null);
    default:
      if (section.startsWith('folder:')) {
        const folderId = section.slice('folder:'.length);
        return active.filter((item) => item.folderId === folderId);
      }
      if (section.startsWith('tag:')) {
        const tag = section.slice('tag:'.length).toLowerCase();
        return active.filter((item) => item.tags.some((t) => t.toLowerCase() === tag));
      }
      return active;
  }
}

export interface WorkspaceStats {
  todayCount: number;
  inboxCount: number;
  notesCount: number;
  openTodosCount: number;
  doneTodosCount: number;
  trashCount: number;
  quadrantCounts: Record<QuadrantKey, number>;
}

export function computeStats(items: readonly Item[], nowMs = Date.now()): WorkspaceStats {
  const active = items.filter((item) => item.trashedAt === null && !item.archived);
  const quadrantCounts: Record<QuadrantKey, number> = { q1: 0, q2: 0, q3: 0, q4: 0 };
  for (const item of active) {
    if (item.kind === 'todo' && item.status === 'open') {
      quadrantCounts[getQuadrant(item)] += 1;
    }
  }
  return {
    todayCount: filterItems(items, 'today', nowMs).length,
    inboxCount: active.filter((item) => item.folderId === 'inbox').length,
    notesCount: active.filter((item) => item.kind === 'note').length,
    openTodosCount: active.filter((item) => item.kind === 'todo' && item.status === 'open').length,
    doneTodosCount: active.filter((item) => item.kind === 'todo' && item.status === 'done').length,
    trashCount: items.filter((item) => item.trashedAt !== null).length,
    quadrantCounts,
  };
}

export function searchItemsLocal(items: readonly Item[], rawQuery: string, limit = 30): SearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (const item of items) {
    if (item.trashedAt !== null) continue;
    const titleLower = item.title.toLowerCase();
    const bodyLower = item.contentMd.toLowerCase();
    const tagMatched = item.tags.some((t) => t.toLowerCase().includes(q));
    const idx = bodyLower.indexOf(q);
    if (titleLower.includes(q) || idx >= 0 || tagMatched) {
      const source = item.contentMd.trim() || item.title;
      const start = idx >= 0 ? Math.max(0, idx - 18) : 0;
      const slice = source.slice(start, start + 68).replace(/\s+/g, ' ');
      const snippet = `${start > 0 ? '…' : ''}${slice}${start + 68 < source.length ? '…' : ''}`;
      hits.push({
        itemId: item.id,
        kind: item.kind,
        title: item.title || '无标题便签',
        snippet,
        folderId: item.folderId,
        status: item.status,
        updatedAt: item.updatedAt,
      });
      if (hits.length >= limit) break;
    }
  }
  return hits;
}

export function formatDueLabel(dueAt: number | null, nowMs = Date.now()): {
  text: string;
  overdue: boolean;
} | null {
  if (dueAt === null) return null;
  const todayStart = startOfLocalDay(nowMs);
  const dueStart = startOfLocalDay(dueAt);
  const diffDays = Math.round((dueStart - todayStart) / 86_400_000);
  if (diffDays === 0) return { text: '今天', overdue: dueAt < nowMs };
  if (diffDays === 1) return { text: '明天', overdue: false };
  if (diffDays === -1) return { text: '昨天', overdue: true };
  const d = new Date(dueAt);
  return {
    text: `${d.getMonth() + 1}月${d.getDate()}日`,
    overdue: diffDays < 0,
  };
}

export function buildMonthGrid(year: number, monthIndex: number): Array<{
  date: Date;
  inCurrentMonth: boolean;
  dayStartMs: number;
}> {
  const first = new Date(year, monthIndex, 1);
  // Monday-first calendar week (0 = Mon ... 6 = Sun)
  const leading = (first.getDay() + 6) % 7;
  const start = new Date(year, monthIndex, 1 - leading);
  const cells: Array<{ date: Date; inCurrentMonth: boolean; dayStartMs: number }> = [];
  for (let i = 0; i < 42; i += 1) {
    const cellDate = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cellDate.setHours(0, 0, 0, 0);
    cells.push({
      date: cellDate,
      inCurrentMonth: cellDate.getMonth() === monthIndex,
      dayStartMs: cellDate.getTime(),
    });
  }
  return cells;
}

/**
 * Extracts inline `#tag` tokens from a single-line quick-capture input while preserving
 * a clean non-empty title. Example: `"整理会议纪要 #工作 #重点"` -> `{ title: "整理会议纪要", tags: ["工作", "重点"] }`.
 */
export function parseQuickCapture(
  raw: string,
  baseTags: readonly string[] = [],
): { title: string; tags: string[] } {
  const seen = new Set<string>();
  const tags: string[] = [];
  const pushTag = (tag: string) => {
    const clean = tag.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    tags.push(clean);
  };
  for (const t of baseTags) pushTag(t);

  const stripped = raw
    .replace(/(^|\s)#([^\s#]+)/g, (full, lead: string, token: string) => {
      pushTag(token);
      return lead;
    })
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title: stripped || raw.trim(),
    tags,
  };
}
