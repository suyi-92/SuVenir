import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeCodeBlockFilePath,
  parseMarkdownBlocks,
} from '../packages/ui/src/markdownParser.ts';
import {
  estimateUsageCostBreakdown,
  formatUsdCost,
  resolveModelPricing,
} from '../packages/ui/src/modelCapabilities.ts';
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

test('Batch 7: Markdown code block file path extraction & secret/traversal rejection', () => {
  assert.equal(normalizeCodeBlockFilePath('src/App.tsx'), 'src/App.tsx');
  assert.equal(normalizeCodeBlockFilePath('./packages\\ui\\src\\index.ts'), 'packages/ui/src/index.ts');
  assert.equal(normalizeCodeBlockFilePath('README.md'), 'README.md');
  assert.equal(normalizeCodeBlockFilePath('.env'), null);
  assert.equal(normalizeCodeBlockFilePath('.env.production'), null);
  assert.equal(normalizeCodeBlockFilePath('../outside/file.ts'), null);
  assert.equal(normalizeCodeBlockFilePath('C:\\Windows\\System32\\cmd.exe'), null);
  assert.equal(normalizeCodeBlockFilePath('https://example.com/a.ts'), null);
  assert.equal(normalizeCodeBlockFilePath('ts'), null);

  const md = [
    '```tsx src/App.tsx',
    'export const A = 1;',
    '```',
    '',
    '```rust title="crates/runtime/src/lib.rs"',
    'pub fn ok() {}',
    '```',
    '',
    '```ts',
    '// filepath: packages/ui/src/types.ts',
    'export type ID = string;',
    '```',
    '',
    '```ts',
    'const plain = true;',
    '```',
  ].join('\n');

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0]?.type, 'code');
  assert.equal(blocks[0]?.language, 'tsx');
  assert.equal(blocks[0]?.filePath, 'src/App.tsx');

  assert.equal(blocks[1]?.type, 'code');
  assert.equal(blocks[1]?.language, 'rust');
  assert.equal(blocks[1]?.filePath, 'crates/runtime/src/lib.rs');

  assert.equal(blocks[2]?.type, 'code');
  assert.equal(blocks[2]?.filePath, 'packages/ui/src/types.ts');

  // Ordinary code block without path omits `filePath` cleanly
  assert.deepEqual(blocks[3], {
    type: 'code',
    language: 'ts',
    code: 'const plain = true;',
  });
});

test('Batch 7: Token usage cost breakdown, KV cache savings, relay multiplier, and local free mode', () => {
  const sonnetPricing = resolveModelPricing('anthropicMessages', 'claude-sonnet-4-6', false);
  assert.equal(sonnetPricing.inputPerMillionUsd, 3.0);
  assert.equal(sonnetPricing.cachedInputPerMillionUsd, 0.3);

  const cost = estimateUsageCostBreakdown({
    protocol: 'anthropicMessages',
    modelId: 'claude-sonnet-4-6',
    isLocalLoopback: false,
    uncachedInputTokens: 100_000,
    cacheReadTokens: 400_000,
    cacheWriteTokens: 0,
    outputTokens: 20_000,
  });
  // Actual: 0.1 * $3.0 + 0.4 * $0.3 + 0.02 * $15.0 = $0.30 + $0.12 + $0.30 = $0.72
  // Uncached equivalent: 0.5 * $3.0 + 0.02 * $15.0 = $1.50 + $0.30 = $1.80 -> saved $1.08 (80% hit)
  assert.equal(cost.cacheHitPercent, 80);
  assert.ok(Math.abs(cost.estimatedCostUsd - 0.72) < 1e-6);
  assert.ok(Math.abs(cost.cacheSavedUsd - 1.08) < 1e-6);
  assert.equal(formatUsdCost(cost.estimatedCostUsd), '$0.720');

  // Relay 0.5x multiplier halves both estimated cost and cache savings
  const halfCost = estimateUsageCostBreakdown({
    protocol: 'anthropicMessages',
    modelId: 'claude-sonnet-4-6',
    costMultiplier: 0.5,
    uncachedInputTokens: 100_000,
    cacheReadTokens: 400_000,
    outputTokens: 20_000,
  });
  assert.ok(Math.abs(halfCost.estimatedCostUsd - 0.36) < 1e-6);
  assert.ok(Math.abs(halfCost.cacheSavedUsd - 0.54) < 1e-6);

  // Local loopback (Ollama) is always free ($0.0000)
  const localFree = estimateUsageCostBreakdown({
    protocol: 'openAiChatCompletions',
    modelId: 'qwen2.5-coder:14b',
    isLocalLoopback: true,
    uncachedInputTokens: 50_000,
    cacheReadTokens: 10_000,
    outputTokens: 8_000,
  });
  assert.equal(localFree.isLocalFree, true);
  assert.equal(localFree.estimatedCostUsd, 0);
});

test('Batch 7: Multi-file apply_patch undo & controlled code block preview/apply/TOCTOU/revert', async () => {
  const client = createInMemorySuDexClient({ chunkDelayMs: 5 });
  await client.setWorkspace!({ rootPath: 'D:/SuMeshing/SuVenir/SuDex' });

  const thread = await client.createThread({});
  const patchTurn = await client.startTurn({
    threadId: thread.id,
    clientCommandId: 'cmd-patch-1',
    text: '批量修改并新增辅助模块 [patch]',
  });
  assert.equal(patchTurn.status, 'started');
  const afterPatch = await waitForTurnCompletion(client, thread.id, patchTurn.turn.id);
  assert.equal(afterPatch.netFileDiffs?.length, 2);

  const patchAction = afterPatch.items.find(
    (it) => it.kind === 'action' && it.toolName === 'apply_patch',
  );
  assert.ok(patchAction && patchAction.kind === 'action' && patchAction.undoToken);

  // Atomic undo of multi-file `apply_patch` reverts both files at once
  const afterUndo = await client.undoActionEdit!({
    threadId: thread.id,
    itemId: patchAction.id,
  });
  assert.equal(afterUndo.netFileDiffs?.length, 0);

  // Controlled code block preview + TOCTOU check + apply + revertFile
  const preview = await client.previewFileApply!({
    threadId: thread.id,
    path: 'src/App.tsx',
    content: 'export function App() {\n  return <div>Applied v7</div>;\n}\n',
  });
  assert.equal(preview.existedBefore, true);
  assert.equal(preview.unchanged, false);
  assert.ok(preview.unifiedDiff.includes('+  return <div>Applied v7</div>;'));

  await assert.rejects(
    () =>
      client.applyFileContent!({
        threadId: thread.id,
        path: 'src/App.tsx',
        content: 'export function App() {}\n',
        expectedBaseSha256: 'stale-sha256-mismatch',
      }),
    /TOCTOU 冲突拦截/,
  );

  const applied = await client.applyFileContent!({
    threadId: thread.id,
    path: 'src/App.tsx',
    content: 'export function App() {\n  return <div>Applied v7</div>;\n}\n',
    expectedBaseSha256: preview.baseSha256,
  });
  assert.equal(applied.snapshot.netFileDiffs?.length, 1);
  assert.equal(applied.snapshot.netFileDiffs?.[0]?.filePath, 'src/App.tsx');

  const reverted = await client.revertFile!({
    threadId: thread.id,
    filePath: 'src/App.tsx',
  });
  assert.equal(reverted.snapshot.netFileDiffs?.length, 0);
});
