import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveEndpointPreview,
  sanitizeUrlForDisplay,
} from '../packages/ui/src/endpointPreview.ts';
import { shouldSubmitComposerKey, isImeComposing } from '../packages/ui/src/ime.ts';
import { createReplayEventSequencer } from '../packages/ui/src/eventSequencer.ts';
import {
  parseInlineTokens,
  parseMarkdownBlocks,
  parseWorkspaceFileRef,
  serializeMarkdownTable,
  splitTableRow,
} from '../packages/ui/src/markdownParser.ts';
import { createInMemorySuDexClient } from '../packages/ui/src/mockClient.ts';
import {
  formatWorkspaceShortLabel,
  normalizeWorkspaceDisplayPath,
  normalizeWorkspaceKey,
} from '../packages/ui/src/workspacePath.ts';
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

  const tableBlocks = parseMarkdownBlocks(
    [
      '| 主题 | 默认模式 | 按钮几何 |',
      '| :--- | :---: | ---: |',
      '| **Paper** | Light | `9px` |',
      '| Pure | Light | `9px` |',
    ].join('\n'),
  );
  assert.equal(tableBlocks.length, 1);
  assert.equal(tableBlocks[0].type, 'table');
  if (tableBlocks[0].type === 'table') {
    assert.deepEqual(tableBlocks[0].headers, [
      [{ type: 'text', value: '主题' }],
      [{ type: 'text', value: '默认模式' }],
      [{ type: 'text', value: '按钮几何' }],
    ]);
    assert.equal(tableBlocks[0].rows.length, 2);
    assert.deepEqual(tableBlocks[0].rows[0], [
      [{ type: 'strong', value: 'Paper' }],
      [{ type: 'text', value: 'Light' }],
      [{ type: 'code', value: '9px' }],
    ]);
  }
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

test('InMemorySuDexClient supports workspaceRoot inheritance, streaming command deltas, @file listing, /compact, and safe undo', async () => {
  const client = createInMemorySuDexClient({
    chunkDelayMs: 10,
    seedSampleHistory: true,
    initialWorkspacePath: 'D:\\SuMeshing\\SuVenir\\SuTerm',
  });

  // 1) Workspace-bound thread creation inherits active workspaceRoot
  const th = await client.createThread({ scopeLabel: '@SuTerm' });
  assert.equal(th.workspaceRoot, 'D:\\SuMeshing\\SuVenir\\SuTerm');
  assert.ok(th.contextUsage && th.contextUsage.contextWindow > 0);

  // 2) Workspace file autocomplete listing
  const files = await client.listWorkspaceFiles!('SuDexPanel', 10);
  assert.equal(files[0], 'packages/ui/src/SuDexPanel.tsx');

  // 3) Image file picker returns valid PNG attachment
  const pickedImgs = await client.pickImageFiles!();
  assert.equal(pickedImgs.length, 1);
  assert.equal(pickedImgs[0]!.mimeType, 'image/png');

  // 4) Streaming command output emits multiple ActionOutputDelta frames before completion
  const deltas: string[] = [];
  const waitCmdDone = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (ev.payload.type === 'actionOutputDelta') {
          deltas.push(ev.payload.delta);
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
    clientCommandId: 'cmd-stream-test',
    text: '[cmd-stream] 运行流式测试命令',
    referencedFiles: ['packages/ui/src/SuDexPanel.tsx'],
    attachments: pickedImgs,
  });
  await waitCmdDone;
  assert.ok(deltas.length >= 2, `expected >= 2 actionOutputDelta chunks, got ${deltas.length}`);

  // 5) Lossless compaction reduces active context while preserving every item in history
  const beforeCompact = await client.openThread(th.id);
  const itemsCountBefore = beforeCompact.items.length;
  const compactRes = await client.compactThread!({
    threadId: th.id,
    focusNote: '保留流式测试结果',
  });
  assert.ok(compactRes.compactedCount >= 2);
  assert.equal(compactRes.snapshot.contextUsage?.hasCompactionSummary, true);
  assert.ok(
    compactRes.snapshot.items.length > itemsCountBefore,
    'compaction must never delete existing items and appends SystemNotice',
  );

  // 6) Coding edit issues undoToken -> undoActionEdit marks action undone=true and blocks repeat undo
  const waitApproval = new Promise<{ approvalId: string; planDigest: string }>((resolve) => {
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
  const waitCodingDone = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (
          ev.payload.type === 'turnUpdated' &&
          ev.payload.turn.clientCommandId === 'cmd-undo-demo' &&
          ev.payload.turn.status === 'completed'
        ) {
          unsub();
          resolve();
        }
      },
    });
  });

  await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-undo-demo',
    text: '[coding] 修改 SessionLatencyHint 并验证一键撤销',
  });
  const app = await waitApproval;
  await client.respondApproval({
    threadId: th.id,
    approvalId: app.approvalId,
    decision: 'approveOnce',
    expectedPlanDigest: app.planDigest,
  });
  await waitCodingDone;

  const afterEdit = await client.openThread(th.id);
  const editAction = afterEdit.items.find(
    (it) => it.kind === 'action' && Boolean(it.undoToken) && !it.undone,
  );
  assert.ok(editAction && editAction.kind === 'action');

  const afterUndo = await client.undoActionEdit!({
    threadId: th.id,
    itemId: editAction.id,
  });
  const undoneAction = afterUndo.items.find((it) => it.id === editAction.id);
  assert.ok(undoneAction && undoneAction.kind === 'action');
  assert.equal(undoneAction.undone, true);
  assert.equal(undoneAction.undoToken, null);
  await assert.rejects(() =>
    client.undoActionEdit!({ threadId: th.id, itemId: editAction.id }),
  );
});

test('workspacePath normalization unifies Windows verbatim, slash, trailing slash, and case variants', () => {
  assert.equal(normalizeWorkspaceDisplayPath('\\\\?\\D:\\Repo\\'), 'D:\\Repo');
  assert.equal(normalizeWorkspaceDisplayPath('D:/Repo/'), 'D:\\Repo');
  assert.equal(normalizeWorkspaceDisplayPath('D:\\Repo\\\\'), 'D:\\Repo');
  assert.equal(normalizeWorkspaceDisplayPath('\\\\?\\D:\\'), 'D:\\');
  assert.equal(normalizeWorkspaceDisplayPath('D:/'), 'D:\\');
  assert.equal(
    normalizeWorkspaceDisplayPath('\\\\?\\UNC\\filesrv\\share\\proj\\'),
    '\\\\filesrv\\share\\proj',
  );
  assert.equal(
    normalizeWorkspaceDisplayPath('//filesrv/share//proj/'),
    '\\\\filesrv\\share\\proj',
  );

  assert.equal(normalizeWorkspaceKey('\\\\?\\D:\\Repo\\'), 'd:\\repo');
  assert.equal(normalizeWorkspaceKey('D:/Repo/'), 'd:\\repo');
  assert.equal(normalizeWorkspaceKey('d:\\repo'), 'd:\\repo');
  assert.equal(formatWorkspaceShortLabel('\\\\?\\D:\\Repo\\'), 'Repo');
  assert.equal(formatWorkspaceShortLabel('\\\\?\\D:\\'), 'D:\\');
});

test('InMemorySuDexClient Battle 3: Skills toggle, Prompt Presets CRUD, MCP Server vault/test/import, and mandatory MCP approval under workspaceAuto', async () => {
  const client = createInMemorySuDexClient({
    chunkDelayMs: 10,
    seedSampleHistory: false,
    initialWorkspacePath: 'D:\\SuMeshing\\SuVenir\\SuDex',
  });

  // 1. Skills listing & toggle
  const skills0 = await client.listSkills!();
  assert.ok(skills0.skills.some((s) => s.id === 'project:mesh-check' && s.enabled));
  assert.ok(skills0.projectRules.some((r) => r.filename === 'AGENTS.md'));
  const skills1 = await client.setSkillEnabled!('project:mesh-check', false);
  assert.equal(
    skills1.skills.find((s) => s.id === 'project:mesh-check')?.enabled,
    false,
  );

  // 2. Prompt presets CRUD & builtin deletion guard
  const prompts0 = await client.listPrompts!();
  assert.equal(prompts0.presets.length, 3);
  await assert.rejects(() => client.deletePromptPreset!('builtin-default'));
  const prompts1 = await client.savePromptPreset!({
    name: '网格专家',
    description: '审阅网格内核',
    content: '优先核查拓扑闭合性与法向一致性。',
  });
  const customPreset = prompts1.presets.find((p) => !p.isBuiltin)!;
  const prompts2 = await client.setActivePromptPreset!(customPreset.id);
  assert.equal(prompts2.activePresetId, customPreset.id);
  const prompts3 = await client.deletePromptPreset!(customPreset.id);
  assert.equal(prompts3.activePresetId, null);

  // 3. MCP server save, token isolation, tool discovery, per-tool disable, and Codex import (default disabled)
  const imported = await client.importCodexMcp!();
  assert.equal(imported.importedCount, 1);
  const listAfterImport = await client.listMcpServers!();
  const codexSrv = listAfterImport.find((s) => s.id === imported.importedServerIds[0])!;
  assert.equal(codexSrv.enabled, false);

  const savedMcp = await client.saveMcpServer!({
    name: '自定义检索服务',
    transport: 'streamableHttp',
    enabled: true,
    command: null,
    args: [],
    env: {},
    endpoint: 'https://mcp.example.com/rpc',
    authToken: 'secret-bearer-token-999',
    clearAuthToken: false,
    approvalPolicy: 'alwaysAsk',
    disabledTools: [],
  });
  assert.equal(savedMcp.hasAuthToken, true);
  assert.ok(!JSON.stringify(savedMcp).includes('secret-bearer-token-999'));

  const tested = await client.testMcpServer!(savedMcp.id);
  assert.equal(tested.ok, true);
  assert.ok(tested.tools.length >= 2);

  // 4. [mcp] turn under workspaceAuto MUST STILL emit Approval card before executing
  const th = await client.createThread({ approvalMode: 'workspaceAuto' });
  const waitApproval = new Promise<{ approvalId: string; planDigest: string }>((resolve) => {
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
  const waitDone = new Promise<void>((resolve) => {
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
    clientCommandId: 'cmd-mcp-1',
    text: '[mcp] 检索规范文档',
    approvalMode: 'workspaceAuto',
  });
  const app = await waitApproval;
  await client.respondApproval({
    threadId: th.id,
    approvalId: app.approvalId,
    decision: 'approveOnce',
    expectedPlanDigest: app.planDigest,
  });
  await waitDone;

  const snap = await client.openThread(th.id);
  assert.ok(
    snap.items.some(
      (it) => it.kind === 'action' && it.state === 'succeeded' && it.toolName?.startsWith('mcp__'),
    ),
  );
});

test('Markdown parser never hangs on attributed fences, preserves escaped pipes and nested list indents', () => {
  const trickyInput = [
    '#### 四级小标题',
    '```ts title="packages/ui/src/SuDexPanel.tsx" {12-18}',
    'const x: string | number = 1;',
    '```',
    '```c++ (win32 demo)',
    'int main() { return 0; }',
    '```',
    '行内三反引号 ```not_a_fence``` 普通段落不卡死',
    '- 一级条目',
    '  - 二级缩进条目',
    '    - 三级缩进条目',
    '| 表达式 | 含义 |',
    '| --- | --- |',
    '| `a | b` | 转义竖线 a \\| b 正常分列 |',
    '```python unclosed fence at EOF',
    'print("safe")',
  ].join('\n');

  const t0 = performance.now();
  const blocks = parseMarkdownBlocks(trickyInput);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 100, `parser must terminate immediately, took ${elapsedMs}ms`);

  assert.equal(blocks[0]?.type, 'heading');
  if (blocks[0]?.type === 'heading') {
    assert.equal(blocks[0].level, 4);
  }
  assert.equal(blocks[1]?.type, 'code');
  if (blocks[1]?.type === 'code') {
    assert.equal(blocks[1].language, 'ts');
    assert.equal(blocks[1].code, 'const x: string | number = 1;');
  }
  assert.equal(blocks[2]?.type, 'code');
  if (blocks[2]?.type === 'code') {
    assert.equal(blocks[2].language, 'c++');
  }
  assert.equal(blocks[3]?.type, 'paragraph');

  const ulBlock = blocks[4];
  assert.equal(ulBlock?.type, 'ul');
  if (ulBlock?.type === 'ul') {
    assert.deepEqual(
      ulBlock.items.map((it) => it.indent),
      [0, 1, 2],
    );
  }

  assert.deepEqual(splitTableRow('| `a | b` | 转义竖线 a \\| b 正常分列 |'), [
    '`a | b`',
    '转义竖线 a | b 正常分列',
  ]);
  const tableBlock = blocks[5];
  assert.equal(tableBlock?.type, 'table');
  if (tableBlock?.type === 'table') {
    assert.equal(tableBlock.headers.length, 2);
    assert.equal(tableBlock.rows[0]?.length, 2);
    const serialized = serializeMarkdownTable(tableBlock);
    assert.ok(serialized.startsWith('| 表达式 | 含义 |'));
    assert.ok(!serialized.includes('四级小标题'), 'serialized table must not include surrounding prose');
  }
});

test('InMemorySuDexClient Batch 2: mid-turn Steer injection, Follow-up FIFO queue & cancel, live summary status fields, and forkThread (beforeTurn & inclusive)', async () => {
  const client = createInMemorySuDexClient({
    chunkDelayMs: 30,
    seedSampleHistory: false,
    initialWorkspacePath: 'D:\\SuMeshing\\SuVenir\\SuDex',
  });

  const th = await client.createThread({ title: '双轨分叉测试' });
  const completedCmds: string[] = [];
  const waitTwoTurns = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (ev.payload.type === 'turnUpdated' && ev.payload.turn.status === 'completed') {
          completedCmds.push(ev.payload.turn.clientCommandId);
          if (completedCmds.length >= 2) {
            unsub();
            resolve();
          }
        }
      },
    });
  });

  await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-b2-1',
    text: '[multi-step] 排查队列状态链路',
  });

  // Enqueue 1 Steer + 2 FollowUps while Turn 1 is actively running
  await client.enqueuePrompt!({
    threadId: th.id,
    clientCommandId: 'cmd-b2-steer',
    mode: 'steer',
    text: '补充零拷贝约束',
  });
  const afterFu1 = await client.enqueuePrompt!({
    threadId: th.id,
    clientCommandId: 'cmd-b2-fu-cancel',
    mode: 'followUp',
    text: '待取消的排队项',
  });
  const cancelTarget = afterFu1.queuedPrompts!.find(
    (q) => q.clientCommandId === 'cmd-b2-fu-cancel',
  )!;
  await client.enqueuePrompt!({
    threadId: th.id,
    clientCommandId: 'cmd-b2-fu-run',
    mode: 'followUp',
    text: '正式自动接续的第二轮提问',
  });

  const summariesRunning = await client.listThreads();
  const runningSummary = summariesRunning.find((s) => s.id === th.id)!;
  assert.ok(runningSummary.runningTurnId);
  assert.ok((runningSummary.queuedCount ?? 0) >= 2);

  await client.cancelQueuedPrompt!({
    threadId: th.id,
    queueId: cancelTarget.id,
  });

  await waitTwoTurns;
  assert.deepEqual(completedCmds, ['cmd-b2-1', 'cmd-b2-fu-run']);

  const finalSnap = await client.openThread(th.id);
  assert.equal(finalSnap.turns.length, 2);
  assert.equal(finalSnap.queuedPrompts?.length ?? 0, 0);
  const turn1Id = finalSnap.turns[0]!.id;
  const turn2Id = finalSnap.turns[1]!.id;

  const steerMsg = finalSnap.items.find(
    (it) => it.kind === 'userMessage' && it.text.includes('补充零拷贝约束'),
  );
  assert.ok(steerMsg);
  assert.equal(steerMsg.turnId, turn1Id);

  // Fork inclusive of Turn 1 -> keeps 1 turn with remapped turn/item IDs and strips undo/operation tokens
  const forkedInclusive = await client.forkThread!({
    sourceThreadId: th.id,
    upToTurnId: turn1Id,
    beforeTurn: false,
  });
  assert.notEqual(forkedInclusive.id, th.id);
  assert.equal(forkedInclusive.turns.length, 1);
  assert.notEqual(forkedInclusive.turns[0]!.id, turn1Id);
  assert.ok(forkedInclusive.title.endsWith(' · 分叉'));

  // Fork before Turn 2 -> also keeps only Turn 1
  const forkedBeforeT2 = await client.forkThread!({
    sourceThreadId: th.id,
    upToTurnId: turn2Id,
    beforeTurn: true,
  });
  assert.equal(forkedBeforeT2.turns.length, 1);
});

test('parseWorkspaceFileRef extracts file:line and #Lline anchors while rejecting URLs, @scopes, and traversal', () => {
  assert.deepEqual(parseWorkspaceFileRef('packages/ui/src/SuDexPanel.tsx:128'), {
    path: 'packages/ui/src/SuDexPanel.tsx',
    line: 128,
  });
  assert.deepEqual(parseWorkspaceFileRef('src\\App.tsx:7:12'), {
    path: 'src/App.tsx',
    line: 7,
  });
  assert.deepEqual(parseWorkspaceFileRef('crates/runtime/src/lib.rs#L42-L55'), {
    path: 'crates/runtime/src/lib.rs',
    line: 42,
  });
  assert.deepEqual(parseWorkspaceFileRef('README.md:10'), {
    path: 'README.md',
    line: 10,
  });
  assert.deepEqual(parseWorkspaceFileRef('src/SessionLatencyHint.tsx'), {
    path: 'src/SessionLatencyHint.tsx',
    line: null,
  });

  // Must reject non-workspace or ambiguous tokens
  assert.equal(parseWorkspaceFileRef('https://api.openai.com/v1'), null);
  assert.equal(parseWorkspaceFileRef('@sukit/primitives'), null);
  assert.equal(parseWorkspaceFileRef('127.0.0.1:11434'), null);
  assert.equal(parseWorkspaceFileRef('localhost:4178'), null);
  assert.equal(parseWorkspaceFileRef('/etc/nginx/conf.d/gateway.conf'), null);
  assert.equal(parseWorkspaceFileRef('check-ui-boundaries.mjs'), null);
  assert.equal(parseWorkspaceFileRef('../outside/secret.ts:1'), null);
});

test('InMemorySuDexClient Batch 3: PlanOnly read-only gate & todo_write, Net Diff collapse, revertFile, undoTurnEdits, budget pause, readFilePreview, and workspace-scoped searchHistory', async () => {
  const client = createInMemorySuDexClient({
    chunkDelayMs: 10,
    seedSampleHistory: true,
    initialWorkspacePath: 'D:\\SuMeshing\\SuVenir\\SuDex',
  });

  const th = await client.createThread({
    title: '第三批综合测试',
    approvalMode: 'planOnly',
  });
  assert.equal(th.approvalMode, 'planOnly');

  // 1) PlanOnly turn with [try-write]: blocks file_edit without approval, emits planUpdated
  let sawPlanUpdated = false;
  const waitPlanDone = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (ev.payload.type === 'planUpdated' && ev.payload.todos.length === 3) {
          sawPlanUpdated = true;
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
    clientCommandId: 'cmd-b3-plan',
    text: '[try-write] 先输出结构化改造计划',
    approvalMode: 'planOnly',
  });
  await waitPlanDone;
  assert.equal(sawPlanUpdated, true);

  const afterPlan = await client.openThread(th.id);
  assert.equal(afterPlan.todos?.length, 3);
  assert.equal(
    afterPlan.items.some((it) => it.kind === 'approval'),
    false,
    'PlanOnly must never emit approval cards for write attempts',
  );
  assert.ok(
    afterPlan.items.some(
      (it) => it.kind === 'action' && it.toolName === 'file_edit' && it.state === 'failed',
    ),
  );

  // 2) Switch to confirmWrites and run [multi-edit] -> 2 edits on SessionLatencyHint collapse into 1 net diff
  const waitMultiDone = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (
          ev.payload.type === 'turnUpdated' &&
          ev.payload.turn.clientCommandId === 'cmd-b3-multi' &&
          ev.payload.turn.status === 'completed'
        ) {
          unsub();
          resolve();
        }
      },
    });
  });

  await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-b3-multi',
    text: '[multi-edit] 执行多步重构',
    approvalMode: 'confirmWrites',
  });
  await waitMultiDone;

  const afterMulti = await client.openThread(th.id);
  const netDiffs = afterMulti.netFileDiffs ?? [];
  assert.equal(netDiffs.length, 2);
  const hintNet = netDiffs.find((d) => d.filePath === 'src/SessionLatencyHint.tsx')!;
  assert.equal(hintNet.editCount, 2);
  assert.equal(hintNet.canRevertFile, true);

  // Revert single file `src/SessionLatencyHint.tsx`
  const revFileRes = await client.revertFile!({
    threadId: th.id,
    filePath: 'src/SessionLatencyHint.tsx',
  });
  assert.equal(revFileRes.snapshot.netFileDiffs?.length, 1);
  assert.equal(revFileRes.snapshot.netFileDiffs?.[0]?.filePath, 'src/App.tsx');

  // Revert remaining edits of the turn via `undoTurnEdits`
  const multiTurnId = afterMulti.turns[afterMulti.turns.length - 1]!.id;
  const undoTurnRes = await client.undoTurnEdits!({
    threadId: th.id,
    turnId: multiTurnId,
  });
  assert.deepEqual(undoTurnRes.revertedFiles, ['src/App.tsx']);
  assert.equal(undoTurnRes.snapshot.netFileDiffs?.length ?? 0, 0);

  // 3) [budget-pause] marks turn `interrupted`
  const waitBudgetPause = new Promise<void>((resolve) => {
    const unsub = client.subscribe({
      threadId: th.id,
      onEvent: (ev) => {
        if (
          ev.payload.type === 'turnUpdated' &&
          ev.payload.turn.clientCommandId === 'cmd-b3-budget' &&
          ev.payload.turn.status === 'interrupted'
        ) {
          unsub();
          resolve();
        }
      },
    });
  });
  await client.startTurn({
    threadId: th.id,
    clientCommandId: 'cmd-b3-budget',
    text: '[budget-pause] 触发 16 步预算暂停',
  });
  await waitBudgetPause;

  // 4) readFilePreview & workspace-scoped searchHistory
  const preview = await client.readFilePreview!({
    workspaceRoot: 'D:\\SuMeshing\\SuVenir\\SuDex',
    path: 'packages/ui/src/SuDexPanel.tsx',
    line: 6,
    contextLines: 5,
  });
  assert.equal(preview.focusLine, 6);
  assert.ok(preview.lines.some((l) => l.lineNumber === 6 && l.text.includes('PlanOnly')));

  const globalHits = await client.searchHistory('443', null);
  assert.ok(globalHits.hits.length >= 1);
  assert.ok(globalHits.hits.every((h) => h.threadId === 'thread-seed-cert'));
  const scopedHits = await client.searchHistory('443', 'D:\\SuMeshing\\SuVenir\\SuDex');
  assert.equal(scopedHits.hits.length, 0);
});
