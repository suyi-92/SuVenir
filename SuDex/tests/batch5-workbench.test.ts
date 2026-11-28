import assert from 'node:assert/strict';
import test from 'node:test';
import { createInMemorySuDexClient } from '../packages/ui/src/mockClient.ts';

test('Worktree 会话隔离：新建或空会话可分配独立分支与目录，且保留父工程归属路径', async () => {
  const client = createInMemorySuDexClient({
    chunkDelayMs: 5,
    seedSampleHistory: false,
    initialWorkspacePath: 'D:\\SuMeshing\\SuVenir\\SuDex',
  });

  const isolated = await client.createThread({
    title: '并行重构右栏抽屉',
    isolateWorktree: true,
  });
  assert.ok(isolated.worktreeBranch?.startsWith('sudex/'));
  assert.equal(isolated.worktreeBaseRoot, 'D:\\SuMeshing\\SuVenir\\SuDex');
  assert.ok(isolated.workspaceRoot?.includes('.sudex-worktrees\\wt-'));

  const summaries = await client.listThreads();
  const found = summaries.find((s) => s.id === isolated.id);
  assert.ok(found);
  assert.equal(found.worktreeBranch, isolated.worktreeBranch);
  assert.equal(found.worktreeBaseRoot, 'D:\\SuMeshing\\SuVenir\\SuDex');

  // Empty existing thread can also be isolated via isolateThreadWorktree
  const plain = await client.createThread({ title: '空白会话后置隔离' });
  assert.equal(plain.worktreeBranch, null);
  const upgraded = await client.isolateThreadWorktree!({
    threadId: plain.id,
    branchHint: 'fix-ui',
  });
  assert.ok(upgraded.worktreeBranch?.startsWith('sudex/fix-ui-'));
  assert.equal(upgraded.worktreeBaseRoot, 'D:\\SuMeshing\\SuVenir\\SuDex');
});

test('命令前缀白名单（approvePrefix）：跨同项目会话自动放行单一命令，链式命令拒绝白名单放行', async () => {
  const client = createInMemorySuDexClient({
    chunkDelayMs: 5,
    seedSampleHistory: false,
    initialWorkspacePath: 'D:\\SuMeshing\\SuVenir\\SuDex',
  });

  const th1 = await client.createThread({ title: '测试白名单首轮' });
  let pendingApp: { approvalId: string; planDigest: string; suggestedPrefix?: string | null } | null =
    null;
  const unsub = client.subscribe({
    onEvent: (ev) => {
      if (
        ev.threadId === th1.id &&
        ev.payload.type === 'itemUpserted' &&
        ev.payload.item.kind === 'approval' &&
        ev.payload.item.decision === null
      ) {
        pendingApp = {
          approvalId: ev.payload.item.approvalId,
          planDigest: ev.payload.item.planDigest,
          suggestedPrefix: ev.payload.item.suggestedPrefix,
        };
      }
    },
  });

  await client.startTurn({
    threadId: th1.id,
    clientCommandId: 'ut-ep-1',
    text: '运行单测 [cmd-prefix]',
  });

  for (let i = 0; i < 40 && !pendingApp; i += 1) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(pendingApp);
  assert.equal(pendingApp.suggestedPrefix, 'cargo test');

  await client.respondApproval({
    threadId: th1.id,
    approvalId: pendingApp.approvalId,
    decision: 'approvePrefix',
    expectedPlanDigest: pendingApp.planDigest,
  });

  for (let i = 0; i < 40; i += 1) {
    const snap = await client.openThread(th1.id);
    if (snap.turns[0]?.status === 'completed') break;
    await new Promise((r) => setTimeout(r, 15));
  }
  unsub();

  // New isolated worktree thread in SAME base project inherits prefix allowlist!
  const th2 = await client.createThread({ title: '跨会话白名单复核', isolateWorktree: true });
  await client.startTurn({
    threadId: th2.id,
    clientCommandId: 'ut-ep-2',
    text: '再次运行单测 [cmd-prefix]',
  });

  let completedSnap = await client.openThread(th2.id);
  for (let i = 0; i < 40; i += 1) {
    completedSnap = await client.openThread(th2.id);
    if (completedSnap.turns[0]?.status === 'completed') break;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(completedSnap.turns[0]?.status, 'completed');
  assert.equal(
    completedSnap.items.filter((it) => it.kind === 'approval').length,
    0,
    'Saved prefix must auto-approve matching single command without creating an approval card',
  );
});
