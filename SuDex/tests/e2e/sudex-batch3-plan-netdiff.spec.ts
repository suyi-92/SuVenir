import { expect, test, type Page } from '@playwright/test';

async function assertZeroOverflow(page: Page) {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const shell = document.querySelector<HTMLElement>('.sudex-app-shell');
    const panel = document.querySelector<HTMLElement>('.sudex-panel');
    const transcript = document.querySelector<HTMLElement>('[data-testid="sudex-transcript"]');
    return {
      docOverflow: doc.scrollWidth - doc.clientWidth,
      shellOverflow: shell ? shell.scrollWidth - shell.clientWidth : 0,
      panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : 0,
      transcriptOverflow: transcript ? transcript.scrollWidth - transcript.clientWidth : 0,
    };
  });

  expect(metrics.docOverflow).toBeLessThanOrEqual(0);
  expect(metrics.shellOverflow).toBeLessThanOrEqual(0);
  expect(metrics.panelOverflow).toBeLessThanOrEqual(0);
  expect(metrics.transcriptOverflow).toBeLessThanOrEqual(0);
}

test('Batch 3: PlanOnly read-only enforcement & Shift+Tab, live Todo progress card, clickable file:line preview, Net Diff collapse & multi-granularity revert, 16-step budget resume, and project-scoped history filter', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1320, height: 840 });
  await page.goto('/?streamDelay=40&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');

  await page.getByTestId('sudex-rail-group-new-SuDex').click();
  const composer = page.getByTestId('sudex-composer-input');
  const modeBtn = page.getByTestId('sudex-approval-mode-selector');

  // 1. Shift+Tab cycles confirmWrites -> workspaceAuto -> fullAccess -> planOnly
  await expect(modeBtn).toContainText('请求批准');
  await composer.focus();
  await composer.press('Shift+Tab');
  await expect(modeBtn).toContainText('自动改码');
  await composer.press('Shift+Tab');
  await expect(modeBtn).toContainText('完全访问');
  await composer.press('Shift+Tab');
  await expect(modeBtn).toContainText('规划模式');

  // 2. Submit a PlanOnly turn with [try-write] -> write is hard-blocked without approval card, Todo card renders, file:line opens source preview!
  await composer.fill('[try-write] 先梳理组件改造方案并给出步骤');
  await composer.press('Enter');

  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId('sudex-approval-card')).toHaveCount(0);

  // Live Todo progress card shows 1/3 completed
  const planCard = page.getByTestId('sudex-plan-card');
  await expect(planCard).toBeVisible();
  await expect(planCard).toContainText('任务计划 · 1/3');
  await expect(page.getByTestId('sudex-plan-todo-item')).toHaveCount(3);

  // Collapse & re-expand Todo card
  await page.getByTestId('sudex-plan-card-toggle').click();
  await expect(page.getByTestId('sudex-plan-todo-item')).toHaveCount(0);
  await page.getByTestId('sudex-plan-card-toggle').click();
  await expect(page.getByTestId('sudex-plan-todo-item')).toHaveCount(3);

  // Expand intermediate process group to verify file_edit was hard-blocked by PlanOnly gate
  await page.getByTestId('sudex-turn-process-toggle').first().click();
  await expect(page.getByTestId('sudex-turn-process-body').first()).toContainText(
    '执行失败 · 调用工具 file_edit',
  );

  // Click inline `packages/ui/src/SuDexPanel.tsx:6` evidence link -> opens right drawer in Source Preview with line 6 focused!
  const fileRefBtn = page
    .getByTestId('sudex-file-ref-link')
    .filter({ hasText: 'packages/ui/src/SuDexPanel.tsx:6' })
    .first();
  await expect(fileRefBtn).toBeVisible();
  await fileRefBtn.click();

  await expect(page.getByTestId('sudex-changes-drawer')).toBeVisible();
  await expect(page.getByTestId('sudex-file-preview-pane')).toContainText(
    'packages/ui/src/SuDexPanel.tsx',
  );
  const focusLine = page.getByTestId('sudex-preview-focus-line');
  await expect(focusLine).toBeVisible();
  await expect(focusLine).toHaveAttribute('data-line', '6');
  await expect(focusLine).toContainText('PlanOnly');

  // 3. One-click "确认方案并切换执行" banner switches back to confirmWrites and runs [multi-edit]!
  await expect(page.getByTestId('sudex-plan-execute-banner')).toBeVisible();
  await composer.fill('[multi-edit] 按方案执行双文件改造');
  await page.getByTestId('sudex-plan-execute-btn').click();

  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0, { timeout: 10_000 });
  await expect(modeBtn).toContainText('请求批准');
  await expect(planCard).toContainText('任务计划 · 3/3');

  // Switch drawer tab to Net Changes ("按文件净变更 (2)") -> 2 edits on SessionLatencyHint collapsed into 1 net diff!
  const drawer = page.getByTestId('sudex-changes-drawer');
  await drawer.getByRole('radio', { name: /按文件净变更/ }).click();
  const netCards = drawer.getByTestId('sudex-net-diff-card');
  await expect(netCards).toHaveCount(2);
  await expect(
    netCards.filter({ hasText: 'src/SessionLatencyHint.tsx' }),
  ).toContainText('合并 2 次修改');

  // Switch to Step-by-Step ("逐次记录 (3)") -> shows all 3 individual action diffs, then back to Net Changes
  await drawer.getByRole('radio', { name: /逐次记录/ }).click();
  await expect(drawer.locator('pre, table').first()).toBeVisible();
  await drawer.getByRole('radio', { name: /按文件净变更/ }).click();

  // Per-file revert on `src/SessionLatencyHint.tsx` -> leaves only `src/App.tsx` (1 file)!
  await netCards
    .filter({ hasText: 'src/SessionLatencyHint.tsx' })
    .getByTestId('sudex-revert-file-btn')
    .click();
  await expect(netCards).toHaveCount(1);
  await expect(netCards.first()).toContainText('src/App.tsx');

  // Whole-turn atomic revert on the concluding assistant message -> reverts remaining `src/App.tsx` too!
  const multiEditAsst = page
    .locator('.sudex-item-assistant', { hasText: '已完成多文件迭代重构' })
    .first();
  await multiEditAsst.hover();
  await multiEditAsst.getByTestId('sudex-undo-turn-btn').click();
  await expect(netCards).toHaveCount(0);
  await expect(drawer).toContainText('暂无文件变更');

  // 4. 16-round budget exhaustion pause notice + one-click "继续执行" button
  await composer.fill('[budget-pause] 深度扫描全部子模块');
  await composer.press('Enter');
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0, { timeout: 10_000 });
  const continueBtn = page.getByTestId('sudex-budget-continue-btn');
  await expect(continueBtn).toBeVisible();
  await continueBtn.click();
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator('.sudex-item-user').last()).toContainText('请继续执行剩余步骤');

  // 5. Project-scoped History Search ("仅当前项目 · SuDex")
  await page.getByTestId('sudex-history-btn').click();
  await expect(page.getByTestId('sudex-history-view')).toBeVisible();
  const searchInput = page.getByTestId('sudex-history-search-input');

  // Under "全部项目", searching "443" finds the non-SuDex TLS gateway thread
  await searchInput.fill('443');
  await expect(page.getByTestId('sudex-search-hit-0')).toContainText('443 端口排查');

  // Toggle "仅当前项目 · SuDex" -> "443" (from general/SuTerm thread) is filtered out!
  await page.getByTestId('sudex-history-project-filter').click();
  await expect(page.getByTestId('sudex-search-hit-0')).toHaveCount(0);
  await expect(page.getByTestId('sudex-history-view')).toContainText('未找到匹配的历史记录');

  // Searching "互斥锁" (which belongs to SuDex workspace) succeeds under "仅当前项目 · SuDex"!
  await searchInput.fill('互斥锁');
  await expect(page.getByTestId('sudex-search-hit-0')).toContainText('异步运行时互斥锁顺序审查');

  await assertZeroOverflow(page);
  await page.getByTestId('sudex-theme-toggle').getByRole('button').click();
  await assertZeroOverflow(page);
});
