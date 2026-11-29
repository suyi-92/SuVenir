import assert from 'node:assert/strict';
import test from 'node:test';
import { createInMemorySuDexClient } from '../packages/ui/src/mockClient.ts';

async function waitForTurnCompletion(
  client: ReturnType<typeof createInMemorySuDexClient>,
  threadId: string,
  turnId: string,
) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const snap = await client.openThread(threadId);
    const turn = snap.turns.find((t) => t.id === turnId);
    if (turn && turn.status !== 'running') {
      return snap;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for turn ${turnId}`);
}

test('Batch 8: @directory/ completion entries & file ranking in listWorkspaceFiles', async () => {
  const client = createInMemorySuDexClient({ initialWorkspacePath: 'D:/fixtures/ProjectA' });
  assert.deepEqual(await client.listWorkspaceFiles!('src/', 10, { workspaceRoot: '' }), []);
  const dirMatches = await client.listWorkspaceFiles!('src/', 10);
  assert.ok(dirMatches.includes('src/'));
  assert.equal(dirMatches[0], 'src/');

  const fileMatches = await client.listWorkspaceFiles!('App', 10);
  assert.equal(fileMatches[0], 'src/App.tsx');
});

test('Batch 8: text/log attachments metadata, >12KiB spill_id & secret filename rejection', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 5 });
  const thread = await client.createThread({});

  await assert.rejects(
    () =>
      client.startTurn({
        threadId: thread.id,
        clientCommandId: 'cmd-secret-env',
        text: '检查配置',
        textAttachments: [{ name: '.env.local', content: 'API_KEY=secret' }],
      }),
    /安全拦截/,
  );

  await assert.rejects(
    () =>
      client.startTurn({
        threadId: thread.id,
        clientCommandId: 'cmd-secret-pem',
        text: '检查证书',
        textAttachments: [{ name: 'server-private.pem', content: '-----BEGIN KEY-----' }],
      }),
    /安全拦截/,
  );

  const bigLog = Array.from({ length: 320 }, (_, i) => `line ${i + 1}: stack frame detail abcdefghijklmnopqrstuvwxyz`).join('\n');
  assert.ok(bigLog.length > 12 * 1024);

  const out = await client.startTurn({
    threadId: thread.id,
    clientCommandId: 'cmd-txt-only',
    text: '',
    referencedFiles: ['src/'],
    textAttachments: [
      { name: 'small-note.txt', content: 'Windows 11 build note' },
      { name: 'large-crash.log', content: bigLog },
    ],
  });
  assert.equal(out.status, 'started');
  const snap = await waitForTurnCompletion(client, thread.id, out.turn.id);
  assert.equal(snap.title, '日志 · small-note.txt');

  const userMsg = snap.items.find((it) => it.kind === 'userMessage');
  assert.ok(userMsg && userMsg.kind === 'userMessage');
  assert.deepEqual(userMsg.referencedFiles, ['src/']);
  assert.equal(userMsg.textAttachments?.length, 2);
  assert.equal(userMsg.textAttachments?.[0]?.name, 'small-note.txt');
  assert.equal(userMsg.textAttachments?.[0]?.spillId, null);
  assert.equal(userMsg.textAttachments?.[1]?.name, 'large-crash.log');
  assert.ok(userMsg.textAttachments?.[1]?.spillId?.startsWith('txtatt-'));
});

test('Batch 8: [retry-429] transient backoff notice & [auto-compact] watermark compaction', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 8 });
  const thread = await client.createThread({});

  const out = await client.startTurn({
    threadId: thread.id,
    clientCommandId: 'cmd-resilience-1',
    text: '验证限流重试与自动压缩 [retry-429] [auto-compact]',
  });
  assert.equal(out.status, 'started');
  const snap = await waitForTurnCompletion(client, thread.id, out.turn.id);

  assert.equal(snap.turns.at(-1)?.status, 'completed');
  assert.equal(snap.contextUsage?.hasCompactionSummary, true);

  const notices = snap.items.filter((it) => it.kind === 'systemNotice');
  assert.ok(
    notices.some((n) => n.kind === 'systemNotice' && n.text.includes('90% 自动压缩水位线')),
  );
  assert.ok(
    notices.some(
      (n) =>
        n.kind === 'systemNotice' &&
        n.tone === 'info' &&
        n.text.includes('上游瞬态抖动已恢复'),
    ),
  );
});

test('Batch 8: renameThread updates summary/search & exportMarkdownFile sanitizes filename', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 5 });
  const thread = await client.createThread({ title: '初始草稿标题' });

  const updated = await client.renameThread!({
    threadId: thread.id,
    title: '  四面体边界层网格修复复盘  ',
  });
  assert.equal(updated.title, '四面体边界层网格修复复盘');

  const hit = await client.searchHistory('边界层网格');
  assert.ok(hit.hits.some((h) => h.threadId === thread.id));

  const exp = await client.exportMarkdownFile!({
    suggestedFilename: '四面体:网格/报告?.md',
    content: '# 四面体边界层网格修复复盘\n\n正文内容',
  });
  assert.equal(exp.saved, true);
  assert.ok(exp.savedPath?.endsWith('四面体-网格-报告-.md'));
});
