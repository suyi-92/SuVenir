import { expect, test, type Page } from '@playwright/test';

async function assertZeroOverflowAndCleanFocus(page: Page, expectNoButtonFocus = false) {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const shell = document.querySelector<HTMLElement>('.sudex-app-shell');
    const panel = document.querySelector<HTMLElement>('.sudex-panel');
    const transcript = document.querySelector<HTMLElement>('[data-testid="sudex-transcript"]');
    const active = document.activeElement;
    return {
      docOverflow: doc.scrollWidth - doc.clientWidth,
      shellOverflow: shell ? shell.scrollWidth - shell.clientWidth : 0,
      panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : 0,
      transcriptOverflow: transcript ? transcript.scrollWidth - transcript.clientWidth : 0,
      activeTag: active ? active.tagName.toLowerCase() : 'none',
    };
  });

  expect(metrics.docOverflow).toBeLessThanOrEqual(0);
  expect(metrics.shellOverflow).toBeLessThanOrEqual(0);
  expect(metrics.panelOverflow).toBeLessThanOrEqual(0);
  expect(metrics.transcriptOverflow).toBeLessThanOrEqual(0);
  if (expectNoButtonFocus) {
    expect(metrics.activeTag).not.toBe('button');
  }
}

async function openCompletedSteps(page: Page) {
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);
  // Verify approval released focus before the user focuses the disclosure button.
  await assertZeroOverflowAndCleanFocus(page, true);
  await page.getByTestId('sudex-turn-process-toggle').last().click();
}

test('workspace binding, inline Unified Diff approval (ApproveOnce), expandable Action diff, and theme toggle in 1280x800 wide mode', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?streamDelay=15');
  await expect(page.getByText('Stage 2')).toHaveCount(0);

  // 1. Bind local workspace via Popover (verify folder picker & recent workspaces list)
  await page.getByTestId('sudex-workspace-trigger').click();
  await expect(page.getByTestId('sudex-workspace-popover')).toBeVisible();
  await expect(page.getByTestId('sudex-workspace-pick-btn')).toBeVisible();

  const wsInput = page.getByTestId('sudex-workspace-input');
  await wsInput.fill('D:\\SuMeshing\\SuVenir\\SuTerm');
  await page.getByTestId('sudex-workspace-save-btn').click();

  await expect(
    page.locator('section.sudex-rail-group[data-workspace-label="SuTerm"]'),
  ).toHaveAttribute('data-active-workspace', 'true');
  // Reopen workspace popover to verify recent workspace shortcut was recorded
  await page.getByTestId('sudex-workspace-trigger').click();
  await expect(page.getByTestId('sudex-recent-workspaces')).toBeVisible();
  await expect(page.getByTestId('sudex-recent-ws-0')).toContainText('SuTerm');
  await page.getByTestId('sudex-recent-ws-0').click();
  await expect(page.getByTestId('sudex-workspace-popover')).toHaveCount(0);
  await assertZeroOverflowAndCleanFocus(page, true);

  // 2. Start a new thread, verify empty hero project pill, and trigger coding bootstrap turn
  await page.getByTestId('sudex-new-thread-btn').click();
  await expect(page.getByTestId('sudex-hero-project-selector')).toContainText('SuTerm');
  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('[coding] 请为 SuTerm 开发 SessionLatencyHint 组件并通过 SuKit 门禁');
  await composer.press('Enter');

  // 3. Verify awaitingApproval state, Stop button availability, and inline Unified Diff preview
  const approvalCard = page.getByTestId('sudex-approval-card');
  await expect(approvalCard).toBeVisible();
  await expect(page.getByText('等待审批确认').first()).toBeVisible();
  await expect(page.getByTestId('sudex-stop-btn')).toBeVisible();

  const diffPreview = approvalCard.getByTestId('sudex-diff-preview');
  await expect(diffPreview).toBeVisible();
  await expect(diffPreview.locator('[data-diff-kind="hunk"]').first()).toContainText('@@ -1,7 +1,14 @@');
  await expect(diffPreview.locator('[data-diff-kind="del"]').first()).toContainText('<button');
  await expect(diffPreview.locator('[data-diff-kind="add"]').first()).toBeVisible();
  await assertZeroOverflowAndCleanFocus(page);

  // Toggle dark/light theme while approval card with wide diff is open
  const themeBtn = page.getByTestId('sudex-theme-toggle').getByRole('button');
  await themeBtn.click();
  await assertZeroOverflowAndCleanFocus(page);

  // 4. Click "允许一次" -> collapses into compact single-line receipt, completes turn, leaves zero button focus ring
  await page.getByTestId('sudex-approve-once-btn').click();
  await expect(page.getByTestId('sudex-approval-card')).toHaveCount(0);
  await openCompletedSteps(page);
  const receipt = page.getByTestId('sudex-approval-receipt');
  await expect(receipt).toBeVisible();
  await expect(receipt).toContainText('已允许执行');
  await expect(page.locator('.sudex-item-assistant')).toContainText('activeFindingsCount === 0');
  await assertZeroOverflowAndCleanFocus(page);

  // 5. Expand completed Action rows to inspect Unified Diff and SuKit 0-violation check JSON
  await page.getByText(/已完成 · 修改文件 src\/SessionLatencyHint\.tsx/).click();
  await expect(page.getByTestId('sudex-diff-preview').first()).toBeVisible();

  await page.getByText(/已完成 · SuKit 门禁检查 SuTerm \(0 违例\)/).click();
  await expect(page.getByTestId('sudex-action-output').first()).toContainText('"installedVerified": true');
  await assertZeroOverflowAndCleanFocus(page);
});

test('360x760 narrow sidebar mode verifies ApproveForThread auto-grant, Reject flow, and zero horizontal overflow across light and dark themes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/?mode=sidebar&streamDelay=15&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuTerm');

  await expect(page.getByTestId('sudex-sidebar-frame')).toBeVisible();
  await page.getByTestId('sudex-workspace-trigger').click();
  await page.getByTestId('sudex-workspace-pick-btn').click();
  await expect(page.getByTestId('sudex-workspace-trigger')).toContainText('项目 · SuTerm');
  await assertZeroOverflowAndCleanFocus(page);

  // 1. Test Reject flow in 360px narrow sidebar
  await page.getByTestId('sudex-new-thread-btn').click();
  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('[coding] 尝试修改 SessionLatencyHint');
  await composer.press('Enter');

  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
  await assertZeroOverflowAndCleanFocus(page);

  // Switch theme in 360px mode with long diff line inside approval card
  const themeBtn = page.getByTestId('sudex-theme-toggle').getByRole('button');
  await themeBtn.click();
  await assertZeroOverflowAndCleanFocus(page);

  await page.getByTestId('sudex-approve-reject-btn').click();
  await openCompletedSteps(page);
  await expect(page.getByTestId('sudex-approval-receipt')).toContainText('已拒绝');
  await expect(page.getByText(/已取消 · 修改文件 src\/SessionLatencyHint\.tsx/)).toBeVisible();
  await expect(page.locator('.sudex-item-assistant')).toContainText('保持原样未变动');
  await assertZeroOverflowAndCleanFocus(page);

  // 2. Test ApproveForThread ("本会话允许") -> subsequent edit in same thread executes without prompting again
  await composer.fill('[coding] 正式重构 SessionLatencyHint');
  await composer.press('Enter');

  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
  await page.getByTestId('sudex-approve-thread-btn').click();

  await openCompletedSteps(page);
  await expect(page.getByTestId('sudex-approval-receipt').last()).toContainText('本会话已授权');
  await expect(page.locator('.sudex-item-assistant').last()).toContainText('activeFindingsCount === 0');
  await assertZeroOverflowAndCleanFocus(page);

  // Second coding turn in same thread must NOT show another pending approval card
  await composer.fill('[coding] 补充微调 SessionLatencyHint 文案');
  await composer.press('Enter');

  await expect(page.getByTestId('sudex-approval-card')).toHaveCount(0);
  await expect(page.locator('.sudex-item-assistant')).toHaveCount(3);
  await assertZeroOverflowAndCleanFocus(page);
});

test('interrupting pending Approval via Stop button renders 已取消 receipt, unlocks composer for next turn, preserves approval across workspace draft switches, and guards synchronous double-click', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?streamDelay=15&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuTerm');

  await page.getByTestId('sudex-rail-group-new-SuTerm').click();
  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('[coding] 触发待审批卡片后测试停止与工作区切换保护');
  await composer.press('Enter');

  // 1. Enter pending Approval state
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
  await expect(page.getByText('等待审批确认').first()).toBeVisible();
  await expect(page.getByTestId('sudex-stop-btn')).toBeVisible();

  // 2. [P2-3] Pressing Enter in composer while awaiting approval must NOT submit or clear draft
  await composer.fill('取消审批后继续正常提问');
  await composer.press('Enter');
  await expect(composer).toHaveValue('取消审批后继续正常提问');
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();

  // 3. Select another draft workspace and return to the still-pending approval.
  await page.getByTestId('sudex-workspace-trigger').click();
  await expect(page.getByTestId('sudex-workspace-popover')).toBeVisible();
  await page.getByTestId('sudex-workspace-input').fill('D:\\SuMeshing\\SuVenir\\SuDex');
  await page.getByTestId('sudex-workspace-save-btn').click();
  await expect(page.getByTestId('sudex-hero-project-selector')).toHaveText('SuDex');
  await page.getByTestId('sudex-cross-thread-approval-jump').click();
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
  await expect(composer).toHaveValue('取消审批后继续正常提问');

  // 4. [P0-1] Click Stop button -> pending Approval card immediately becomes "已取消" receipt and composer unlocks!
  await page.getByTestId('sudex-stop-btn').click();
  await expect(page.getByTestId('sudex-approval-card')).toHaveCount(0);
  await expect(page.getByText('等待审批确认')).toHaveCount(0);
  const cancelledReceipt = page.getByTestId('sudex-approval-receipt').first();
  await expect(cancelledReceipt).toBeVisible();
  await expect(cancelledReceipt).toContainText('已取消');

  const sendBtn = page.getByTestId('sudex-send-btn');
  await expect(sendBtn).toBeVisible();
  await expect(sendBtn).toBeEnabled();

  // Send follow-up turn immediately and verify normal completion
  await sendBtn.click();
  await expect(page.locator('.sudex-item-assistant').last()).toContainText('portable-items-only');
  await assertZeroOverflowAndCleanFocus(page);

  // 5. [P2-3] Switch to 360x760 narrow sidebar with deep Windows backslash path in approval steps + same-frame double-click guard
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(
    '/?mode=sidebar&streamDelay=15&workspace=D%3A%5CSuMeshing%5CSuVenir%5CDeepNestedWorkspaceFolder%5CSuTermSubProject%5CSrcTree',
  );
  await page.getByTestId('sudex-workspace-trigger').click();
  await page.getByTestId('sudex-recent-ws-0').click();
  await composer.fill('[coding] 窄栏超长反斜杠路径换行与同帧连点防护测试');
  await composer.press('Enter');

  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
  await assertZeroOverflowAndCleanFocus(page);

  // Trigger two synchronous clicks in the exact same JS tick -> approvingLockRef prevents duplicate error banner
  await page.evaluate(() => {
    const btn = document.querySelector<HTMLButtonElement>('[data-testid="sudex-approve-once-btn"]');
    if (!btn) throw new Error('missing approve-once button');
    btn.click();
    btn.click();
  });

  await expect(page.getByTestId('sudex-approval-card')).toHaveCount(0);
  await openCompletedSteps(page);
  await expect(page.getByTestId('sudex-approval-receipt')).toContainText('已允许执行');
  await expect(page.locator('.sudex-item-assistant').last()).toContainText('activeFindingsCount === 0');
  await expect(page.locator('.sudex-banner')).toHaveCount(0);
  await assertZeroOverflowAndCleanFocus(page);
});

test('inTauri frameless split header starts dragging once synchronously on mousedown and toggles maximize on double-click without conflict', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.addInitScript(() => {
    const winCalls: string[] = [];
    (window as unknown as { __sudexWinCalls: string[] }).__sudexWinCalls = winCalls;
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      invoke: async (cmd: string) => {
        if (cmd.startsWith('plugin:window|')) {
          winCalls.push(cmd);
        }
        return false;
      },
      transformCallback: () => 1,
      unregisterCallback: () => {},
    };
  });

  await page.goto('/?mock=1&streamDelay=15&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuTerm');
  const stageHeader = page.locator('.sudex-panel-header');
  const railHeader = page.locator('.sudex-rail-header');
  await expect(stageHeader).toBeVisible();
  await expect(railHeader).toBeVisible();
  await expect(stageHeader.locator('.sudex-win-controls')).toBeVisible();

  const readCalls = () =>
    page.evaluate(() => {
      const w = window as unknown as { __sudexWinCalls: string[] };
      const copy = w.__sudexWinCalls.slice();
      w.__sudexWinCalls.length = 0;
      return copy;
    });
  await readCalls();

  // 1. Single mousedown on stage header empty space triggers exactly 1 start_dragging IPC
  const headerBox = (await stageHeader.boundingBox())!;
  await page.mouse.move(headerBox.x + headerBox.width / 2, headerBox.y + headerBox.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  expect(await readCalls()).toEqual(['plugin:window|start_dragging']);

  // 2. Single mousedown on rail brand text "SuDex" also drags cleanly
  const brandBox = (await railHeader.locator('.sudex-rail-brand-name').boundingBox())!;
  await page.mouse.move(brandBox.x + brandBox.width / 2, brandBox.y + brandBox.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  expect(await readCalls()).toEqual(['plugin:window|start_dragging']);

  // 3. Clicking sidebar toggle button inside activity rail does NOT trigger start_dragging
  await page.getByTestId('sudex-sidebar-toggle').click();
  expect(await readCalls()).toEqual([]);

  // 4. Double-clicking stage header triggers start_dragging on 1st down and toggle_maximize on 2nd down
  const collapsedHeaderBox = (await stageHeader.boundingBox())!;
  await page.mouse.dblclick(
    collapsedHeaderBox.x + collapsedHeaderBox.width / 2,
    collapsedHeaderBox.y + collapsedHeaderBox.height / 2,
  );
  const dblCalls = await readCalls();
  expect(dblCalls.filter((c) => c === 'plugin:window|start_dragging')).toHaveLength(1);
  expect(dblCalls.filter((c) => c === 'plugin:window|toggle_maximize')).toHaveLength(1);
});
