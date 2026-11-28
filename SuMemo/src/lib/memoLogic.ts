import type { Item, QuadrantKey, SearchHit } from '../types.ts';
import { stripInlineMarkdown } from './markdownCodec.ts';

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
  if (item.trashedAt !== null || item.archived) return false;
  if (item.dueAt === null) return false;
  if (isSameLocalDay(item.dueAt, nowMs)) return true;
  // Unfinished overdue items stay visible in Today until completed or rescheduled
  return item.dueAt < startOfLocalDay(nowMs) && item.status === 'open';
}

function sortSectionItems(list: Item[]): Item[] {
  return [...list].sort((a, b) => {
    const aDone = a.status === 'done' || a.status === 'cancelled' ? 1 : 0;
    const bDone = b.status === 'done' || b.status === 'cancelled' ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return b.updatedAt - a.updatedAt;
  });
}

export function filterItems(items: readonly Item[], section: NavSection, nowMs = Date.now()): Item[] {
  if (section === 'trash') {
    return [...items]
      .filter((item) => item.trashedAt !== null)
      .sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0));
  }
  const active = items.filter((item) => item.trashedAt === null && !item.archived);
  switch (section) {
    case 'today':
      return sortSectionItems(active.filter((item) => isDueTodayOrOverdue(item, nowMs)));
    case 'inbox':
      return sortSectionItems(active.filter((item) => item.folderId === 'inbox'));
    case 'notes':
      return sortSectionItems(active.filter((item) => item.kind === 'note'));
    case 'todos':
      return sortSectionItems(active.filter((item) => item.kind === 'todo'));
    case 'quadrant':
      return sortSectionItems(active.filter((item) => item.kind === 'todo' || item.importance || item.urgency));
    case 'calendar':
      return sortSectionItems(active.filter((item) => item.dueAt !== null || item.startAt !== null));
    default:
      if (section.startsWith('folder:')) {
        const folderId = section.slice('folder:'.length);
        return sortSectionItems(active.filter((item) => item.folderId === folderId));
      }
      if (section.startsWith('tag:')) {
        const tag = section.slice('tag:'.length).toLowerCase();
        return sortSectionItems(active.filter((item) => item.tags.some((t) => t.toLowerCase() === tag)));
      }
      return sortSectionItems(active);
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

const WEEKDAY_CHARS = ['一', '二', '三', '四', '五', '六', '日'] as const;

export type QuickDatePreset = 'today' | 'tomorrow' | 'dayAfter' | 'nextWeek';

export function resolveQuickDatePreset(preset: QuickDatePreset, nowMs = Date.now()): number {
  const d = new Date(nowMs);
  d.setHours(18, 0, 0, 0);
  const offsetDays =
    preset === 'today' ? 0 : preset === 'tomorrow' ? 1 : preset === 'dayAfter' ? 2 : 7;
  d.setDate(d.getDate() + offsetDays);
  return d.getTime();
}

export function formatDueLabel(dueAt: number | null, nowMs = Date.now()): {
  text: string;
  overdue: boolean;
} | null {
  if (dueAt === null) return null;
  const todayStart = startOfLocalDay(nowMs);
  const dueStart = startOfLocalDay(dueAt);
  const diffDays = Math.round((dueStart - todayStart) / 86_400_000);
  if (diffDays === 0) return { text: '今天', overdue: false };
  if (diffDays === 1) return { text: '明天', overdue: false };
  if (diffDays === 2) return { text: '后天', overdue: false };
  if (diffDays === -1) return { text: '昨天', overdue: true };
  if (diffDays === -2) return { text: '前天', overdue: true };
  const d = new Date(dueAt);
  const nowDate = new Date(nowMs);
  if (d.getFullYear() !== nowDate.getFullYear()) {
    return {
      text: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`,
      overdue: diffDays < 0,
    };
  }
  if (diffDays >= 3 && diffDays <= 7) {
    const wk = WEEKDAY_CHARS[(d.getDay() + 6) % 7];
    return {
      text: `${d.getMonth() + 1}月${d.getDate()}日 周${wk}`,
      overdue: false,
    };
  }
  return {
    text: `${d.getMonth() + 1}月${d.getDate()}日`,
    overdue: diffDays < 0,
  };
}

export function formatFullDateSummary(dueAt: number | null, nowMs = Date.now()): string {
  if (dueAt === null) return '未设置截止日期';
  const d = new Date(dueAt);
  if (Number.isNaN(d.getTime())) return '未设置截止日期';
  const nowDate = new Date(nowMs);
  const wk = WEEKDAY_CHARS[(d.getDay() + 6) % 7];
  const prefix = d.getFullYear() !== nowDate.getFullYear() ? `${d.getFullYear()}年` : '';
  const datePart = `${prefix}${d.getMonth() + 1}月${d.getDate()}日 周${wk}`;

  const diffDays = Math.round((startOfLocalDay(dueAt) - startOfLocalDay(nowMs)) / 86_400_000);
  if (diffDays === 0) return `${datePart} · 今天`;
  if (diffDays === 1) return `${datePart} · 明天`;
  if (diffDays === 2) return `${datePart} · 后天`;
  if (diffDays > 2 && diffDays <= 30) return `${datePart} · ${diffDays}天后`;
  if (diffDays === -1) return `${datePart} · 昨天`;
  if (diffDays < -1) return `${datePart} · 逾期 ${Math.abs(diffDays)} 天`;
  return datePart;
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

export function formatDateInputValue(epochMs: number | null): string {
  if (epochMs === null) return '';
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function parseDateInputValue(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(year, month, day, 18, 0, 0, 0);
  if (Number.isNaN(d.getTime())) return null;
  return d.getTime();
}

export interface ChecklistProgress {
  done: number;
  total: number;
}

const CHECKLIST_LINE_RE = /^(\s*-\s*\[)([ xX])(\]\s*)(.*)$/;

export function extractChecklistProgress(contentMd: string): ChecklistProgress | null {
  if (!contentMd) return null;
  let done = 0;
  let total = 0;
  for (const line of contentMd.split('\n')) {
    const m = CHECKLIST_LINE_RE.exec(line);
    if (m) {
      total += 1;
      if (m[2]!.toLowerCase() === 'x') done += 1;
    }
  }
  return total > 0 ? { done, total } : null;
}

export function toggleChecklistLineAt(contentMd: string, lineIndex: number): string {
  const lines = contentMd.split('\n');
  const target = lines[lineIndex];
  if (target === undefined) return contentMd;
  const m = CHECKLIST_LINE_RE.exec(target);
  if (!m) return contentMd;
  const nextMark = m[2]!.toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${m[1]}${nextMark}${m[3]}${m[4]}`;
  return lines.join('\n');
}

export interface NotePreviewLine {
  text: string;
  check?: 'open' | 'done';
  lineIndex: number;
}

export function extractNotePreviewLines(contentMd: string, maxLines = 4): NotePreviewLine[] {
  if (!contentMd.trim()) return [];
  const rawLines = contentMd.split('\n');
  const out: NotePreviewLine[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i]!;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const m = CHECKLIST_LINE_RE.exec(raw);
    if (m) {
      const label = stripInlineMarkdown(m[4]!.trim());
      if (label) {
        out.push({
          text: label,
          check: m[2]!.toLowerCase() === 'x' ? 'done' : 'open',
          lineIndex: i,
        });
      }
    } else {
      if (trimmed.startsWith('```') || /^(?:---+|\*\*\*+|___+)$/.test(trimmed)) continue;
      const clean = stripInlineMarkdown(
        trimmed.replace(/^(?:[-*]\s+|#{1,6}\s+|>\s*|\d+\.\s+)+/, '').trim(),
      );
      if (clean) {
        out.push({ text: clean, lineIndex: i });
      }
    }
    if (out.length >= maxLines) break;
  }
  return out;
}

export function handleMarkdownChecklistEnter(
  contentMd: string,
  caretPos: number,
): { nextContent: string; nextCaret: number } | null {
  const safePos = Math.max(0, Math.min(contentMd.length, caretPos));
  const lineStart = contentMd.lastIndexOf('\n', safePos - 1) + 1;
  const currentLine = contentMd.slice(lineStart, safePos);

  const emptyMatch = /^([ \t]*)-\s*\[[ xX]\][ \t]*$/.exec(currentLine);
  if (emptyMatch) {
    const nextContent = `${contentMd.slice(0, lineStart)}${contentMd.slice(safePos)}`;
    return { nextContent, nextCaret: lineStart };
  }

  const itemMatch = /^([ \t]*-[ \t]*\[)[ xX](\][ \t]+).+/.exec(currentLine);
  if (itemMatch) {
    const insert = `\n${itemMatch[1]} ${itemMatch[2]}`;
    const nextContent = `${contentMd.slice(0, safePos)}${insert}${contentMd.slice(safePos)}`;
    return { nextContent, nextCaret: safePos + insert.length };
  }

  return null;
}
