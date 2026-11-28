import assert from 'node:assert/strict';
import test from 'node:test';
import { createInMemorySuDexClient } from '../packages/ui/src/mockClient.ts';

async function waitForTurnCompletion(
  client: ReturnType<typeof createInMemorySuDexClient>,
  threadId: string,
  turnId: string,
) {
  const deadline = Date.now() + 3000;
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

test('Batch 6: Git working tree inspection, secret masking, scoped commit, and isolated worktree merge', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 5 });
  await client.setWorkspace!({ rootPath: 'D:/SuMeshing/SuVenir/SuTerm' });

  const wtThread = await client.createThread({
    title: '隔离重构会话',
    isolateWorktree: true,
  });
  assert.ok(wtThread.worktreeBranch?.startsWith('sudex/'));
  assert.equal(wtThread.worktreeBaseRoot, 'D:\\SuMeshing\\SuVenir\\SuTerm');

  const started = await client.startTurn({
    threadId: wtThread.id,
    clientCommandId: 'cmd-git-dirty-1',
    text: '生成多文件变更 [git-dirty]',
  });
  assert.equal(started.status, 'started');
  await waitForTurnCompletion(client, wtThread.id, started.turn.id);

  const overview = await client.inspectGitWorkingTree!({
    threadId: wtThread.id,
  });
  assert.equal(overview.isGitRepo, true);
  assert.equal(overview.worktreeBranch, wtThread.worktreeBranch);
  assert.equal(overview.baseBranch, 'main');
  assert.equal(overview.files.length, 3);

  const envFile = overview.files.find((f) => f.path === '.env.local');
  assert.ok(envFile, '.env.local should appear in status');
  assert.ok(
    !envFile.unifiedDiff?.includes('sk-secret-do-not-commit'),
    'secret file plaintext must never appear in unifiedDiff',
  );

  await assert.rejects(
    () =>
      client.commitGitChanges!({
        threadId: wtThread.id,
        paths: ['.env.local'],
        message: 'should reject secret',
      }),
    /禁止提交敏感凭据文件/,
  );

  // Scoped commit of only 1 file leaves `scripts/verify-release.ps1` uncommitted
  const commitRes = await client.commitGitChanges!({
    threadId: wtThread.id,
    paths: ['src/SessionLatencyHint.tsx'],
    message: '【WT】更新延迟状态徽章',
  });
  assert.equal(commitRes.committedFiles, 1);
  assert.equal(commitRes.overview.aheadOfBase, 1);
  assert.ok(
    commitRes.overview.files.some((f) => f.path === 'scripts/verify-release.ps1'),
  );

  // Merge isolated worktree back to main with auto-commit of remaining non-secret changes
  const merged = await client.mergeThreadWorktree!({
    threadId: wtThread.id,
    commitMessage: '【WT】补充构建检查脚本并合入主分支',
  });
  assert.equal(merged.mergedCommits, 2);
  assert.equal(merged.targetBranch, 'main');
  assert.equal(merged.removedWorktree, true);
  assert.equal(merged.snapshot.worktreeBranch, null);
  assert.equal(merged.snapshot.worktreeBaseRoot, null);
  assert.equal(merged.snapshot.workspaceRoot, 'D:\\SuMeshing\\SuVenir\\SuTerm');
});

test('Batch 6: /review, /init, and $skill direct injection enrich user context and Round-0 reply', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 5 });
  await client.setWorkspace!({ rootPath: 'D:/SuMeshing/SuVenir/SuTerm' });

  const skillsOv = await client.listSkills!();
  const enabledSkill = skillsOv.skills.find((s) => s.enabled);
  assert.ok(enabledSkill, 'expected at least one enabled mock skill');

  const thread = await client.createThread({});
  const reviewTurn = await client.startTurn({
    threadId: thread.id,
    clientCommandId: 'cmd-slash-review-1',
    text: '/review 重点核查高频渲染稳定性',
    pinnedSkills: [enabledSkill.name],
  });
  assert.equal(reviewTurn.status, 'started');
  const snap = await waitForTurnCompletion(client, thread.id, reviewTurn.turn.id);

  assert.ok(snap.title.startsWith('代码审查'));
  const userMsg = snap.items.find((it) => it.kind === 'userMessage');
  assert.equal(userMsg?.kind, 'userMessage');
  assert.ok(userMsg.contextLabel?.includes('/review'));
  assert.ok(userMsg.contextLabel?.includes(`$${enabledSkill.name}`));

  const asstMsg = snap.items.find(
    (it) => it.kind === 'assistantMessage' && it.text.includes('代码审查结论'),
  );
  assert.ok(asstMsg && asstMsg.kind === 'assistantMessage');
  assert.ok(asstMsg.text.includes(`$${enabledSkill.name}`));
});

test('Batch 6: Command prefix allowlist normalization, shell injection blocking, and background process controls', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 5 });
  await client.setWorkspace!({ rootPath: 'D:/SuMeshing/SuVenir/SuTerm' });

  await assert.rejects(
    () =>
      client.addAllowedCommandPrefix!({
        workspaceRoot: 'D:/SuMeshing/SuVenir/SuTerm',
        prefix: 'cargo test && calc.exe',
      }),
    /安全拦截/,
  );

  await assert.rejects(
    () =>
      client.addAllowedCommandPrefix!({
        workspaceRoot: 'D:/SuMeshing/SuVenir/SuTerm',
        prefix: 'powershell -Command Get-Process',
      }),
    /安全拦截/,
  );

  const added = await client.addAllowedCommandPrefix!({
    workspaceRoot: 'D:/SuMeshing/SuVenir/SuTerm',
    prefix: 'cargo test --workspace',
  });
  assert.deepEqual(added.prefixes, ['cargo test']);

  const afterNpm = await client.addAllowedCommandPrefix!({
    workspaceRoot: 'D:/SuMeshing/SuVenir/SuTerm',
    prefix: 'npm run verify',
  });
  assert.deepEqual(afterNpm.prefixes, ['cargo test', 'npm run verify']);

  const removed = await client.removeAllowedCommandPrefix!({
    workspaceRoot: 'D:/SuMeshing/SuVenir/SuTerm',
    prefix: 'cargo test',
  });
  assert.deepEqual(removed.prefixes, ['npm run verify']);

  const cleared = await client.clearAllowedCommandPrefixes!({
    workspaceRoot: 'D:/SuMeshing/SuVenir/SuTerm',
  });
  assert.deepEqual(cleared.prefixes, []);

  // Background process start, inspect, and 1-click stop
  const thread = await client.createThread({});
  const bgTurn = await client.startTurn({
    threadId: thread.id,
    clientCommandId: 'cmd-bg-dev-1',
    text: '启动本地开发预览 [bg-dev]',
  });
  assert.equal(bgTurn.status, 'started');
  await waitForTurnCompletion(client, thread.id, bgTurn.turn.id);

  const runningList = await client.listBackgroundProcesses!({ threadId: thread.id });
  assert.equal(runningList.length, 1);
  assert.equal(runningList[0]!.status, 'running');
  assert.equal(runningList[0]!.label, 'dev-preview');
  assert.ok(runningList[0]!.recentOutput.includes('5190'));

  const stopped = await client.stopBackgroundProcess!({
    threadId: thread.id,
    handleId: runningList[0]!.handleId,
  });
  assert.equal(stopped.status, 'stopped');
});
