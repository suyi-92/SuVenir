import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveEndpointPreview,
  sanitizeUrlForDisplay,
} from '../packages/ui/src/endpointPreview.ts';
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

test('InMemorySuDexClient supports workspace binding, inline approval decisions, and session-level ApproveForThread', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 10, seedSampleHistory: false });
  const ws = await client.setWorkspace!({ rootPath: 'D:\\SuMeshing\\SuVenir\\SuTerm' });
  assert.equal(ws.displayName, 'SuTerm');
  assert.equal(ws.hasSukitSkill, true);
  assert.equal(ws.hasSukitChecker, true);

  const th = await client.createThread({ scopeLabel: '@SuTerm' });

  // 1) ApproveForThread grants session-level approval for subsequent edits in the same thread
  const waitApproval1 = new Promise<{ approvalId: string; planDigest: string }>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (
          ev.payload.type === 'itemUpserted' &&
          ev.payload.item.kind === 'approval' &&
          ev.payload.item.decision === null
        ) {
          unsub();
          resolve({
            approvalId: ev.payload.item.approvalId,
            planDigest: ev.payload.item.planDigest,
          });
        }
      },
    });
  });

  const waitTurn1Done = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (ev.payload.type === 'turnUpdated' && ev.payload.turn.status === 'completed') {
          unsub();
          resolve();
        }
      },
    });
  });

  await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-code-1',
    text: '[coding] 重构 SessionLatencyHint 组件',
  });

  const app1 = await waitApproval1;
  await client.respondApproval({
    threadId: th.id,
    approvalId: app1.approvalId,
    decision: 'approveForThread',
    expectedPlanDigest: app1.planDigest,
  });
  await waitTurn1Done;

  // 2) Second coding turn in the same thread + workspace auto-executes without prompting a new Approval
  let sawSecondPrompt = false;
  const waitTurn2Done = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (
          ev.payload.type === 'itemUpserted' &&
          ev.payload.item.kind === 'approval' &&
          ev.payload.item.decision === null
        ) {
          sawSecondPrompt = true;
        }
        if (ev.payload.type === 'turnUpdated' && ev.payload.turn.status === 'completed') {
          unsub();
          resolve();
        }
      },
    });
  });

  await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-code-2',
    text: '[coding] 继续优化 SessionLatencyHint 组件',
  });
  await waitTurn2Done;
  assert.equal(sawSecondPrompt, false);
});

test('InMemorySuDexClient cancels undecided Approval on interruptTurn and blocks setWorkspace during active turn', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 10, seedSampleHistory: false });
  await client.setWorkspace!({ rootPath: 'D:\\SuMeshing\\SuVenir\\SuTerm' });
  const th = await client.createThread({ scopeLabel: '@SuTerm' });

  const waitPendingApproval = new Promise<string>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (
          ev.payload.type === 'itemUpserted' &&
          ev.payload.item.kind === 'approval' &&
          ev.payload.item.decision === null &&
          !ev.payload.item.cancelled
        ) {
          unsub();
          resolve(ev.payload.item.approvalId);
        }
      },
    });
  });

  await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-interrupt-approval',
    text: '[coding] 修改 SessionLatencyHint 并在审批阶段点击停止',
  });

  const approvalId = await waitPendingApproval;

  // Switching workspace while awaiting approval must reject
  await assert.rejects(
    () => client.setWorkspace!({ rootPath: 'D:\\SuMeshing\\SuVenir\\SuDex' }),
    /当前有正在运行或等待审批的对话轮次/,
  );

  // Interrupting turn cancels both the turn and the undecided Approval
  const afterCancel = await client.interruptTurn(th.id);
  assert.equal(afterCancel.turns[0].status, 'cancelled');
  const cancelledApproval = afterCancel.items.find(
    (it) => it.kind === 'approval' && it.approvalId === approvalId,
  );
  assert.ok(cancelledApproval && cancelledApproval.kind === 'approval');
  assert.equal(cancelledApproval.decision, null);
  assert.equal(cancelledApproval.cancelled, true);

  // Switching workspace and starting a follow-up turn now succeed immediately
  const switched = await client.setWorkspace!({ rootPath: 'D:\\SuMeshing\\SuVenir\\SuDex' });
  assert.equal(switched.displayName, 'SuDex');

  const nextTurn = await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-after-cancel',
    text: '取消审批后继续普通对话',
  });
  assert.equal(nextTurn.status, 'started');
});

test('resolveEndpointPreview matches backend URL resolution rules and sanitizes display URLs', () => {
  const r1 = resolveEndpointPreview('https://zzz.suyi92.com/v1', 'openAiResponses');
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.equal(r1.requestUrl, 'https://zzz.suyi92.com/v1/responses');
    assert.equal(r1.modelsUrl, 'https://zzz.suyi92.com/v1/models');
  }

  const r2 = resolveEndpointPreview(
    'https://zzz.suyi92.com/v1/chat/completions',
    'openAiResponses',
  );
  assert.equal(r2.ok, true);
  if (r2.ok) {
    assert.equal(r2.requestUrl, 'https://zzz.suyi92.com/v1/responses');
  }

  const r3 = resolveEndpointPreview('https://api.deepseek.com', 'openAiChatCompletions');
  assert.equal(r3.ok, true);
  if (r3.ok) {
    assert.equal(r3.requestUrl, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(r3.modelsUrl, 'https://api.deepseek.com/v1/models');
  }

  const r4 = resolveEndpointPreview(
    'https://api.deepseek.com/chat/completions',
    'openAiChatCompletions',
  );
  assert.equal(r4.ok, true);
  if (r4.ok) {
    assert.equal(r4.requestUrl, 'https://api.deepseek.com/chat/completions');
  }

  const r5 = resolveEndpointPreview('https://api.anthropic.com/v1', 'anthropicMessages');
  assert.equal(r5.ok, true);
  if (r5.ok) {
    assert.equal(r5.requestUrl, 'https://api.anthropic.com/v1/messages');
  }

  const badHttp = resolveEndpointPreview('http://public.example.com/v1', 'openAiResponses');
  assert.equal(badHttp.ok, false);

  // Strict frontend/backend URL validation parity boundaries
  assert.equal(resolveEndpointPreview('https://@host.example/v1', 'openAiResponses').ok, false);
  assert.equal(resolveEndpointPreview('https://host.example:/v1', 'openAiResponses').ok, false);
  assert.equal(resolveEndpointPreview('http://127.1:11434/v1', 'openAiResponses').ok, false);
  assert.equal(resolveEndpointPreview('http://2130706433:11434/v1', 'openAiResponses').ok, false);
  assert.equal(
    resolveEndpointPreview('http://[0:0:0:0:0:0:0:1]:11434/v1', 'openAiResponses').ok,
    false,
  );
  const okIpv6 = resolveEndpointPreview('http://[::1]:11434/v1', 'openAiResponses');
  assert.equal(okIpv6.ok, true);
  if (okIpv6.ok) {
    assert.equal(okIpv6.isLocalLoopback, true);
    assert.equal(okIpv6.requestUrl, 'http://[::1]:11434/v1/responses');
  }

  assert.equal(
    sanitizeUrlForDisplay('https://u:p@host.example/v1/responses?api_key=sk-123#hash'),
    'https://host.example/v1/responses',
  );
  assert.equal(
    sanitizeUrlForDisplay('//user:pass@evil.example/v1/responses?api_key=sk-123#hash'),
    '//evil.example/v1/responses',
  );
});

test('InMemorySuDexClient supports draft probe, model fetch, codex import, reasoning stream, and workspaceAuto', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 10, seedSampleHistory: false });

  // Draft test & model fetch without saving first
  const fetched = await client.fetchProviderModels!({
    providerId: 'openai',
    protocol: 'openAiResponses',
    endpoint: 'https://zzz.suyi92.com/v1',
  });
  assert.ok(fetched.models.some((m) => m.id === 'gpt-5.4-codex'));
  assert.equal(fetched.resolvedUrl, 'https://zzz.suyi92.com/v1/models');

  const draftTest = await client.testProviderDraft!({
    providerId: 'openai',
    protocol: 'openAiResponses',
    endpoint: 'https://zzz.suyi92.com/v1',
    modelId: 'gpt-5.4',
  });
  assert.equal(draftTest.ok, true);
  assert.equal(draftTest.resolvedUrl, 'https://zzz.suyi92.com/v1/responses');

  // Read-only Codex import
  const imported = await client.importCodexConfig!();
  assert.equal(imported.importedCount, 1);
  assert.equal(imported.activeProviderId, 'codex-relay');

  // Recent workspaces & pick folder
  const picked = await client.pickWorkspaceFolder!();
  assert.ok(picked && picked.includes('SuTerm'));
  await client.setWorkspace!({ rootPath: 'D:\\Projects\\Alpha' });
  const wsBeta = await client.setWorkspace!({ rootPath: 'D:\\Projects\\Beta' });
  assert.deepEqual(wsBeta.recentWorkspaces?.slice(0, 2), [
    'D:\\Projects\\Beta',
    'D:\\Projects\\Alpha',
  ]);

  // Reasoning effort + streaming reasoning delta
  const th = await client.createThread({ reasoningEffort: 'high', approvalMode: 'workspaceAuto' });
  assert.equal(th.reasoningEffort, 'high');
  assert.equal(th.approvalMode, 'workspaceAuto');

  let sawReasoningDelta = false;
  const doneReasoning = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (ev.payload.type === 'assistantReasoningDelta') {
          sawReasoningDelta = true;
        }
        if (ev.payload.type === 'turnUpdated' && ev.payload.turn.status === 'completed') {
          unsub();
          resolve();
        }
      },
    });
  });

  await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-think-1',
    text: '测试推理流式摘要',
    reasoningEffort: 'high',
  });
  await doneReasoning;
  assert.equal(sawReasoningDelta, true);
});
