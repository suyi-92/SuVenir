import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMonthGrid,
  computeStats,
  extractChecklistProgress,
  extractNotePreviewLines,
  filterItems,
  formatDateInputValue,
  formatDueLabel,
  formatFullDateSummary,
  getQuadrant,
  handleMarkdownChecklistEnter,
  parseDateInputValue,
  parseQuickCapture,
  quadrantFlags,
  resolveQuickDatePreset,
  searchItemsLocal,
  toggleChecklistLineAt,
} from '../src/lib/memoLogic.ts';
import {
  docToMarkdown,
  isTaskCheckboxToggleOnly,
  markdownToDoc,
  stripInlineMarkdown,
} from '../src/lib/markdownCodec.ts';
import {
  EDITABLE_TEXT_SELECTOR,
  shouldAllowNativeEditingContextMenu,
} from '../src/lib/contextMenuGuard.ts';
import {
  buildSingleCategoryStickyInput,
  buildSingleFolderStickyInput,
  buildSingleItemStickyInput,
  buildSingleTagStickyInput,
  createDefaultBoardState,
  createSingleStickyState,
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
    makeItem({
      id: 't_future_q1',
      kind: 'todo',
      title: '天枢发布（下周排期）',
      folderId: 'work',
      importance: true,
      urgency: true,
      dueAt: now + 7 * 86_400_000,
    }),
    makeItem({
      id: 't_overdue_open',
      kind: 'todo',
      title: '昨日未完成待办',
      status: 'open',
      dueAt: now - 86_400_000,
    }),
    makeItem({
      id: 't_overdue_done',
      kind: 'todo',
      title: '昨日已完成待办',
      status: 'done',
      dueAt: now - 86_400_000,
    }),
    makeItem({ id: 't2', kind: 'todo', title: '已删待办', trashedAt: now - 1000 }),
  ];

  // Today strictly contains today-due items + open overdue items (never future-dated or unscheduled items)
  assert.deepEqual(
    filterItems(items, 'today', now).map((i) => i.id),
    ['t1', 't_overdue_open'],
  );
  assert.deepEqual(
    filterItems(items, 'notes', now).map((i) => i.id),
    ['n1'],
  );
  assert.deepEqual(
    filterItems(items, 'todos', now).map((i) => i.id),
    ['t1', 't_future_q1', 't_overdue_open', 't_overdue_done'],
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
  assert.equal(stats.todayCount, 2);
  assert.equal(stats.notesCount, 1);
  assert.equal(stats.openTodosCount, 3);
  assert.equal(stats.trashCount, 1);
  assert.equal(stats.quadrantCounts.q1, 2);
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
  const base = new Date(2026, 10, 27, 20, 0, 0).getTime();
  // Even if earlier today (e.g. 18:00 when now is 20:00), Today never false-positives as overdue
  assert.deepEqual(formatDueLabel(base - 2 * 3600_000, base), { text: '今天', overdue: false });
  assert.deepEqual(formatDueLabel(base + 2 * 3600_000, base), { text: '今天', overdue: false });
  assert.deepEqual(formatDueLabel(base + 86_400_000, base), { text: '明天', overdue: false });
  assert.deepEqual(formatDueLabel(base + 2 * 86_400_000, base), { text: '后天', overdue: false });
  assert.deepEqual(formatDueLabel(base - 86_400_000, base), { text: '昨天', overdue: true });
  assert.deepEqual(formatDueLabel(base - 2 * 86_400_000, base), { text: '前天', overdue: true });

  // Upcoming 3–7 days include Chinese weekday
  const fourDaysOut = new Date(2026, 11, 1, 18, 0, 0).getTime();
  assert.deepEqual(formatDueLabel(fourDaysOut, base), { text: '12月1日 周二', overdue: false });

  // Cross-year dates include explicit year
  const nextYear = new Date(2027, 0, 5, 18, 0, 0).getTime();
  assert.deepEqual(formatDueLabel(nextYear, base), { text: '2027年1月5日', overdue: false });
  assert.match(formatFullDateSummary(fourDaysOut, base), /12月1日 周二 · 4天后/);

  const presetAfter = resolveQuickDatePreset('dayAfter', base);
  assert.deepEqual(formatDueLabel(presetAfter, base), { text: '后天', overdue: false });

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

test('sinks completed todos below open todos and supports date/checklist helpers', () => {
  const items: Item[] = [
    makeItem({ id: 'done1', kind: 'todo', title: '已完成', status: 'done', pinned: true, sortOrder: 0 }),
    makeItem({ id: 'open1', kind: 'todo', title: '未完成', status: 'open', pinned: false, sortOrder: 20 }),
  ];
  assert.deepEqual(
    filterItems(items, 'todos').map((i) => i.id),
    ['open1', 'done1'],
  );

  const parsedMs = parseDateInputValue('2026-12-05');
  assert.notEqual(parsedMs, null);
  assert.equal(formatDateInputValue(parsedMs), '2026-12-05');

  const md = '导言\n- [ ] 第一步\n- [x] 第二步';
  assert.deepEqual(extractChecklistProgress(md), { done: 1, total: 2 });
  const toggled = toggleChecklistLineAt(md, 1);
  assert.deepEqual(extractChecklistProgress(toggled), { done: 2, total: 2 });
  const preview = extractNotePreviewLines(md, 3);
  assert.equal(preview.length, 3);
  assert.equal(preview[1]?.check, 'open');
  assert.equal(preview[2]?.check, 'done');

  const enterRes = handleMarkdownChecklistEnter('- [ ] 第一项\n后续段落', 9);
  assert.deepEqual(enterRes, {
    nextContent: '- [ ] 第一项\n- [ ] \n后续段落',
    nextCaret: 16,
  });
  const exitRes = handleMarkdownChecklistEnter('- [ ] 第一项\n- [ ] \n后续段落', 16);
  assert.deepEqual(exitRes, {
    nextContent: '- [ ] 第一项\n\n后续段落',
    nextCaret: 10,
  });
});

test('round-trips Markdown AST blocks, task lists, inline marks, and image stripping', () => {
  const sample = [
    '## 核心要点',
    '',
    '支持 **加粗**、*斜体*、`Ctrl+K`、==高亮== 与 ~~删除线~~。',
    '',
    '- 第一条列表',
    '- 第二条列表',
    '',
    '- [ ] 待办子项一',
    '- [x] 已完成子项二',
    '',
    '> 保持无界纯白与极简留白',
    '',
    '```ts',
    'const ready = true;',
    '```',
  ].join('\n');

  const doc = markdownToDoc(sample);
  const serialized = docToMarkdown(doc);
  assert.equal(serialized, sample);

  assert.equal(
    stripInlineMarkdown('点击 **贴到桌面** 或按 `Ctrl+K` ![架构图](data:image/webp;base64,AAAA)'),
    '点击 贴到桌面 或按 Ctrl+K [图片: 架构图]',
  );
});

test('supports single-category and single-note desktop sticky configs alongside multi-tab board', () => {
  const todoSingle = buildSingleCategoryStickyInput('todos', 'main');
  assert.equal(todoSingle.id, 'sticky_single_todos');
  assert.equal(todoSingle.widgetType, 'todo_view');
  const parsedTodo = parseBoardState(todoSingle.tabsJson);
  assert.equal(parsedTodo.mode, 'single');
  assert.equal(parsedTodo.tabs.length, 1);
  assert.equal(parsedTodo.tabs[0]?.kind, 'todos');

  const noteSingle = buildSingleItemStickyInput({ id: 'n_demo', title: '灵感卡片', colorToken: 'default' });
  assert.equal(noteSingle.widgetType, 'note');
  assert.equal(noteSingle.colorToken, 'default');
  assert.equal(parseBoardState(noteSingle.tabsJson).mode, 'single');

  const folderSingle = buildSingleFolderStickyInput({ id: 'work', name: '工作项目' });
  assert.equal(folderSingle.id, 'sticky_folder_work');
  assert.equal(parseBoardState(folderSingle.tabsJson).tabs[0]?.refId, 'work');

  const tagSingle = buildSingleTagStickyInput('重点');
  assert.equal(tagSingle.id, 'sticky_tag_重点');
  assert.equal(parseBoardState(tagSingle.tabsJson).tabs[0]?.label, '#重点');

  const customSingle = createSingleStickyState({ id: 'quadrant', kind: 'quadrant', label: '四象限' });
  assert.equal(customSingle.mode, 'single');
});

test('guards desktop contextmenu so only editable text surfaces keep native editing menu', () => {
  const makeTarget = (matchedSelector: boolean, disabled = false) => ({
    closest: (sel: string) => {
      assert.equal(sel, EDITABLE_TEXT_SELECTOR);
      return matchedSelector ? { disabled } : null;
    },
  });

  // Text inputs, textareas, and live contenteditable editors allow native Cut/Copy/Paste
  assert.equal(shouldAllowNativeEditingContextMenu(makeTarget(true, false)), true);
  // Disabled inputs and all non-editable chrome (sidebar folders, blank canvas, checkboxes, sliders) suppress browser menu
  assert.equal(shouldAllowNativeEditingContextMenu(makeTarget(true, true)), false);
  assert.equal(shouldAllowNativeEditingContextMenu(makeTarget(false, false)), false);
  assert.equal(shouldAllowNativeEditingContextMenu(null), false);
});

test('detects task checkbox check and uncheck transitions for immediate persistence', () => {
  const checkedMd = [
    '- [x] 对齐郭永杰的四种点选细化方式',
    '- [ ] 解决罗婷的 `2-1-2.su` 螺旋天线初始网格问题',
    '- [ ] EModel 新建、释放内存、删除，ACIS 初始化、终止',
  ].join('\n');
  const uncheckedMd = [
    '- [ ] 对齐郭永杰的四种点选细化方式',
    '- [ ] 解决罗婷的 `2-1-2.su` 螺旋天线初始网格问题',
    '- [ ] EModel 新建、释放内存、删除，ACIS 初始化、终止',
  ].join('\n');

  assert.equal(isTaskCheckboxToggleOnly(checkedMd, uncheckedMd), true);
  assert.equal(isTaskCheckboxToggleOnly(uncheckedMd, checkedMd), true);
  assert.equal(isTaskCheckboxToggleOnly(uncheckedMd, uncheckedMd), false);
  assert.equal(isTaskCheckboxToggleOnly(uncheckedMd, `${uncheckedMd}\n- [ ] 新增项`), false);

  const doc = markdownToDoc(checkedMd);
  const taskList = doc.content?.[0];
  assert.equal(taskList?.type, 'taskList');
  assert.equal(taskList?.content?.[0]?.attrs?.checked, true);
  taskList!.content![0]!.attrs = { checked: false };
  assert.equal(docToMarkdown(doc), uncheckedMd);
});



