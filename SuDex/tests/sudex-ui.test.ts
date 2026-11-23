import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldSubmitComposerKey, isImeComposing } from '../packages/ui/src/ime.ts';
import { createReplayEventSequencer } from '../packages/ui/src/eventSequencer.ts';
import { parseInlineTokens, parseMarkdownBlocks } from '../packages/ui/src/markdownParser.ts';
import { createInMemorySuDexClient } from '../packages/ui/src/mockClient.ts';
import type { RuntimeEvent } from '../packages/ui/src/types.ts';

test('Chinese IME composition blocks Enter submission until compositionend', () => {
  assert.equal(
    isImeComposing({ isComposing: false, keyCode: 229, composingTracked: false }),
    true,
  );
  assert.equal(
    shouldSubmitComposerKey({
      key: 'Enter',
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      isComposing: true,
      composingTracked: true,
    }),
    false,
  );
  assert.equal(
    shouldSubmitComposerKey({
      key: 'Enter',
      shiftKey: true,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      isComposing: false,
      composingTracked: false,
    }),
    false,
  );
  assert.equal(
    shouldSubmitComposerKey({
      key: 'Enter',
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
      metaKey: false,
      isComposing: false,
      composingTracked: false,
    }),
    true,
  );
});

test('Safe Markdown parser handles code fences, lists, bold, and treats raw HTML as text', () => {
  const sample = [
    '### 检查摘要',
    '- 第一项包含 **加粗** 与 `inline_code`',
    '- <script>window.__xss = 1</script>',
    '```rust',
    'fn main() {}',
    '```',
  ].join('\n');

  const blocks = parseMarkdownBlocks(sample);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[1].type, 'ul');
  assert.equal(blocks[2].type, 'code');
  if (blocks[2].type === 'code') {
    assert.equal(blocks[2].language, 'rust');
    assert.equal(blocks[2].code, 'fn main() {}');
  }

  const xssTokens = parseInlineTokens('<img src=x onerror=alert(1)>');
  assert.deepEqual(xssTokens, [{ type: 'text', value: '<img src=x onerror=alert(1)>' }]);
});

test('InMemorySuDexClient supports Chinese short-word search, deduplication, and local-to-public consent', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 10, seedSampleHistory: true });

  // 1-char & 2-char Chinese search
  const oneChar = await client.searchHistory('锁');
  assert.equal(oneChar.matchStrategy, 'substringFallback');
  assert.ok(oneChar.hits.length >= 1);
  assert.equal(oneChar.hits[0].threadId, 'thread-seed-lock');

  const twoChar = await client.searchHistory('证书');
  assert.equal(twoChar.matchStrategy, 'substringFallback');
  assert.ok(twoChar.hits.some((h) => h.itemId === 'item-seed-a1' || h.itemId === 'item-seed-u1'));

  // Local loopback -> public provider consent gate
  const localThread = await client.createThread({
    providerId: 'ollama',
    modelId: 'qwen2.5-coder:14b',
  });
  const turnCompleted = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: localThread.id,
      onEvent: (ev) => {
        if (ev.payload.type === 'turnUpdated' && ev.payload.turn.status === 'completed') {
          unsub();
          resolve();
        }
      },
    });
  });

  const firstRun = await client.startTurn({
    threadId: localThread.id,
    clientCommandId: 'cmd-1',
    text: '测试本地会话',
  });
  assert.equal(firstRun.status, 'started');

  // Idempotent duplicate command check
  const dupRun = await client.startTurn({
    threadId: localThread.id,
    clientCommandId: 'cmd-1',
    text: '测试本地会话',
  });
  assert.equal(dupRun.status, 'deduplicated');

  await turnCompleted;

  await client.selectModel({
    threadId: localThread.id,
    providerId: 'openai',
    modelId: 'gpt-5.4',
  });

  const blocked = await client.startTurn({
    threadId: localThread.id,
    clientCommandId: 'cmd-public-1',
    text: '切换到云端继续',
  });
  assert.equal(blocked.status, 'destinationConsentRequired');

  await client.grantExternalDestination('openai');
  const allowed = await client.startTurn({
    threadId: localThread.id,
    clientCommandId: 'cmd-public-1',
    text: '切换到云端继续',
  });
  assert.equal(allowed.status, 'started');
});

test('ReplayEventSequencer buffers live seq=10 until replay [8,9,10] resolves with zero frame loss or duplicates', () => {
  const delivered: number[] = [];
  const makeEv = (seq: number, threadId = 'th-1'): RuntimeEvent => ({
    seq,
    threadId,
    timestamp: 1000 + seq,
    payload: {
      type: 'assistantDelta',
      turnId: 'turn-1',
      itemId: 'item-1',
      delta: `${seq}`,
      text: `${seq}`,
    },
  });

  const seq = createReplayEventSequencer({
    afterSeq: 7,
    threadId: 'th-1',
    onEvent: (ev) => delivered.push(ev.seq),
  });

  // Live listener receives seq=10 BEFORE sudex_events_after resolves!
  seq.pushLive(makeEv(10));
  seq.pushLive(makeEv(9, 'other-thread'));
  assert.deepEqual(delivered, []);

  // Replay returns missed frames [8, 9, 10] (plus already-seen 7)
  seq.completeReplay([makeEv(7), makeEv(8), makeEv(9), makeEv(10)]);
  assert.deepEqual(delivered, [8, 9, 10]);

  // Subsequent live events pass straight through with strict monotonicity
  seq.pushLive(makeEv(10));
  seq.pushLive(makeEv(11));
  assert.deepEqual(delivered, [8, 9, 10, 11]);
});
