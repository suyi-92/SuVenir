import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMonthGrid,
  computeStats,
  filterItems,
  formatDueLabel,
  getQuadrant,
  parseQuickCapture,
  quadrantFlags,
  searchItemsLocal,
} from '../src/lib/memoLogic.ts';
import {
  createDefaultBoardState,
  makeFolderTab,
  makeItemTab,
  makeTagTab,
  parseBoardState,
  removeBoardTab,
  serializeBoardState,
  upsertBoardTab,
} from '../src/lib/stickyBoard.ts';
import type { Item } from '../src/types.ts';

function makeItem(partial: Partial<Item> & Pick<Item, 'id'>): Item {
  const now = 1_795_760_000_000;
  return {
    kind: 'note',
    title: '默认标题',
    contentMd: '',
    folderId: 'inbox',
    parentId: null,
    status: 'open',
    importance: false,
    urgency: false,
    startAt: null,
    dueAt: null,
    allDay: false,
    colorToken: 'default',
    pinned: false,
    archived: false,
    sortOrder: 0,
    tags: [],
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    trashedAt: null,
    syncVersion: 1,
    ...partial,
  };
}

test('maps Eisenhower quadrants bidirectionally', () => {
  assert.equal(getQuadrant({ importance: true, urgency: true }), 'q1');
  assert.equal(getQuadrant({ importance: true, urgency: false }), 'q2');
  assert.equal(getQuadrant({ importance: false, urgency: true }), 'q3');
  assert.equal(getQuadrant({ importance: false, urgency: false }), 'q4');

  assert.deepEqual(quadrantFlags('q1'), { importance: true, urgency: true });
  assert.deepEqual(quadrantFlags('q2'), { importance: true, urgency: false });
  assert.deepEqual(quadrantFlags('q3'), { importance: false, urgency: true });
  assert.deepEqual(quadrantFlags('q4'), { importance: false, urgency: false });
});

test('filters views, tags, folders and trash accurately', () => {
  const now = new Date(2026, 10, 27, 10, 0, 0).getTime();
  const items: Item[] = [
    makeItem({ id: 'n1', kind: 'note', title: '架构笔记', folderId: 'work', pinned: true, tags: ['架构'] }),
    makeItem({
      id: 't1',
      kind: 'todo',
      title: '发版验收',
      folderId: 'work',
      importance: true,
      urgency: true,
      dueAt: now + 3600_000,
      tags: ['发布'],
    }),
    makeItem({ id: 't2', kind: 'todo', title: '已删待办', trashedAt: now - 1000 }),
  ];

  assert.deepEqual(
    filterItems(items, 'today', now).map((i) => i.id),
    ['n1', 't1'],
  );
  assert.deepEqual(
    filterItems(items, 'notes', now).map((i) => i.id),
    ['n1'],
  );
  assert.deepEqual(
    filterItems(items, 'todos', now).map((i) => i.id),
    ['t1'],
  );
  assert.deepEqual(
    filterItems(items, 'tag:架构', now).map((i) => i.id),
    ['n1'],
  );
  assert.deepEqual(
    filterItems(items, 'trash', now).map((i) => i.id),
    ['t2'],
  );

  const stats = computeStats(items, now);
  assert.equal(stats.notesCount, 1);
  assert.equal(stats.openTodosCount, 1);
  assert.equal(stats.trashCount, 1);
  assert.equal(stats.quadrantCounts.q1, 1);
});

test('searches Chinese short and long queries across title, content, and tags', () => {
  const items: Item[] = [
    makeItem({
      id: 'a',
      title: '电子发票报销',
      contentMd: '本周五提交财务系统',
      tags: ['财务'],
    }),
    makeItem({
      id: 'b',
      title: '回收站草稿',
      contentMd: '发票测试',
      trashedAt: 1000,
    }),
  ];

  assert.equal(searchItemsLocal(items, '票').length, 1);
  assert.equal(searchItemsLocal(items, '财务')[0]?.itemId, 'a');
  assert.equal(searchItemsLocal(items, '电子发票')[0]?.itemId, 'a');
});

test('formats due labels and generates 6-week calendar grid', () => {
  const base = new Date(2026, 10, 27, 12, 0, 0).getTime();
  assert.deepEqual(formatDueLabel(base + 3600_000, base), { text: '今天', overdue: false });
  assert.deepEqual(formatDueLabel(base + 86_400_000, base), { text: '明天', overdue: false });
  assert.deepEqual(formatDueLabel(base - 86_400_000, base), { text: '昨天', overdue: true });

  const grid = buildMonthGrid(2026, 10);
  assert.equal(grid.length, 42);
  assert.equal(grid.filter((c) => c.inCurrentMonth).length, 30);
});

test('manages multi-tab desktop sticky board state safely', () => {
  const initial = createDefaultBoardState();
  assert.equal(initial.activeTabId, 'today');
  assert.equal(initial.tabs.length, 4);

  const withTag = upsertBoardTab(initial, makeTagTab('重点'));
  assert.equal(withTag.activeTabId, 'tag:重点');
  assert.equal(withTag.tabs.length, 5);

  const withFolder = upsertBoardTab(withTag, makeFolderTab({ id: 'work', name: '工作项目' }));
  const withNote = upsertBoardTab(withFolder, makeItemTab({ id: 'n1', title: '一条非常非常长的便签标题' }));
  assert.equal(withNote.tabs.at(-1)?.label, '一条非常非常长的…');

  const roundtripped = parseBoardState(serializeBoardState(withNote));
  assert.deepEqual(roundtripped, withNote);

  const afterRemove = removeBoardTab(roundtripped, 'item:n1');
  assert.equal(afterRemove.activeTabId, 'folder:work');
  assert.equal(afterRemove.tabs.some((t) => t.id === 'item:n1'), false);

  // Never removes the last remaining tab
  const single = { activeTabId: 'today', tabs: [{ id: 'today', kind: 'today' as const, label: '今日' }] };
  assert.equal(removeBoardTab(single, 'today').tabs.length, 1);
});

test('extracts inline #tags from quick capture cleanly', () => {
  const res = parseQuickCapture('整理周报 #工作 #重点 #工作', ['今日']);
  assert.equal(res.title, '整理周报');
  assert.deepEqual(res.tags, ['今日', '工作', '重点']);

  const tagOnly = parseQuickCapture('#仅标签');
  assert.equal(tagOnly.title, '#仅标签');
  assert.deepEqual(tagOnly.tags, ['仅标签']);
});
