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

test('Batch 2: in-flight Steer & Follow-up queue/recall, rail status indicators, TurnProcessGroup collapse & search auto-expand, isolated session drafts, mid-sentence @file, image drop, and Turn Fork', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/?streamDelay=110&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');

  // 1. Start a [multi-step] turn and verify running rail indicator + Steer + Follow-up queue/recall
  await page.getByTestId('sudex-rail-group-new-SuDex').click();
  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('[multi-step] 梳理运行时与面板事件流');
  await composer.press('Enter');

  // Running spinner appears in the left rail while turn is streaming
  await expect(page.getByTestId('sudex-rail-status-running')).toBeVisible();
  await expect(page.getByTestId('sudex-stop-btn')).toBeVisible();

  // Type a Steer correction and submit via Enter while Turn 1 is still streaming
  await composer.fill('改为零拷贝切片传递');
  await expect(page.getByTestId('sudex-steer-btn')).toBeVisible();
  await expect(page.getByTestId('sudex-followup-btn')).toBeVisible();
  await composer.press('Enter');
  await expect(composer).toHaveValue('');

  // Enqueue a Follow-up via Alt+Enter, verify queue bar + rail +1 badge, then recall to edit!
  await composer.fill('待撤回重编的排队消息');
  await composer.press('Alt+Enter');
  await expect(page.getByTestId('sudex-queue-bar')).toBeVisible();
  await expect(page.getByTestId('sudex-queue-item').last()).toContainText('排队下一轮');
  await expect(page.getByTestId('sudex-queue-item').last()).toContainText('待撤回重编的排队消息');

  await page.getByTestId('sudex-queue-recall-btn').last().click();
  await expect(composer).toHaveValue('待撤回重编的排队消息');

  // Re-submit edited Follow-up via explicit "排队" button so it auto-chains as Turn 2
  await composer.fill('自动接续第二轮边界核验');
  await page.getByTestId('sudex-followup-btn').click();
  await expect(page.getByTestId('sudex-queue-bar')).toContainText('自动接续第二轮边界核验');

  // Wait for Turn 1 (with Steer incorporated) AND auto-chained Turn 2 to both finish cleanly
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('sudex-queue-bar')).toHaveCount(0);
  await expect(page.locator('.sudex-item-assistant')).toContainText([
    /已采纳本轮插话纠偏：改为零拷贝切片传递/,
    /自动接续第二轮边界核验/,
  ]);

  // 2. Verify TurnProcessGroup auto-collapsed the 3 exploratory steps of Turn 1
  const procGroup = page.getByTestId('sudex-turn-process-group').first();
  await expect(procGroup).toBeVisible();
  await expect(procGroup).toHaveAttribute('data-open', 'false');
  await expect(page.getByTestId('sudex-turn-process-toggle').first()).toContainText(
    /检索 1 次 · 读取 2 项/,
  );

  // Toggle open -> 3 action rows visible -> toggle closed again
  await page.getByTestId('sudex-turn-process-toggle').first().click();
  await expect(procGroup).toHaveAttribute('data-open', 'true');
  await expect(procGroup.getByTestId('sudex-action-row')).toHaveCount(3);
  await page.getByTestId('sudex-turn-process-toggle').first().click();
  await expect(procGroup).toHaveAttribute('data-open', 'false');

  // Search history for an inner tool action target ("TurnProcessGroup") -> auto-expands TurnProcessGroup!
  await page.getByTestId('sudex-history-btn').click();
  await page.getByTestId('sudex-history-search-input').fill('TurnProcessGroup');
  await page.getByTestId('sudex-search-hit-0').click();
  await expect(page.getByTestId('sudex-turn-process-group').first()).toHaveAttribute(
    'data-open',
    'true',
  );
  await assertZeroOverflow(page);

  // 3. Mid-sentence cursor @file autocomplete + Drag-and-drop image + Per-session isolated drafts
  await composer.fill('请重点检查  这里的并发锁边界');
  await composer.evaluate((el: HTMLTextAreaElement) => {
    // Place cursor right after "请重点检查 " (index 6) in the middle of the sentence
    el.focus();
    el.setSelectionRange(6, 6);
  });
  await page.keyboard.type('@SuDexPanel');
  await expect(page.getByTestId('sudex-mention-popup')).toBeVisible();
  await composer.press('Enter');

  await expect(page.getByTestId('sudex-ref-file-chip').first()).toContainText(
    '@packages/ui/src/SuDexPanel.tsx',
  );
  await expect(composer).toHaveValue('请重点检查 这里的并发锁边界');

  // Drag & drop a PNG image onto composer dropzone
  await page.getByTestId('sudex-composer-dropzone').evaluate((dropEl) => {
    const pngBytes = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      ),
      (c) => c.charCodeAt(0),
    );
    const file = new File([pngBytes], 'dropped-arch.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    dropEl.dispatchEvent(
      new DragEvent('drop', {
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page.getByTestId('sudex-pending-images')).toContainText('dropped-arch.png');

  // Capture current thread id from rail active item, then switch to thread-seed-cert
  const activeRailItem = page.locator('.sudex-rail-item[data-active="true"] button').first();
  const threadATitle = (await activeRailItem.textContent()) ?? '';
  await page.getByTestId('sudex-rail-thread-thread-seed-cert').click();

  // Seed thread has clean empty draft (zero leaked text, @file, or dropped image!)
  await expect(composer).toHaveValue('');
  await expect(page.getByTestId('sudex-ref-file-chip')).toHaveCount(0);
  await expect(page.getByTestId('sudex-pending-images')).toHaveCount(0);
  await composer.fill('TLS 证书会话专属未发送草稿');

  // Switch back to Thread A -> full draft, @file chip, and dropped image are restored!
  await page
    .locator('.sudex-rail-item button', { hasText: threadATitle.slice(0, 12) })
    .first()
    .click();
  await expect(composer).toHaveValue('请重点检查 这里的并发锁边界');
  await expect(page.getByTestId('sudex-ref-file-chip').first()).toContainText(
    '@packages/ui/src/SuDexPanel.tsx',
  );
  await expect(page.getByTestId('sudex-pending-images')).toContainText('dropped-arch.png');

  // Switch back to thread-seed-cert -> its own draft is also preserved!
  await page.getByTestId('sudex-rail-thread-thread-seed-cert').click();
  await expect(composer).toHaveValue('TLS 证书会话专属未发送草稿');

  // 4. Turn Fork ("分叉" on AssistantMessage & "编辑分叉" on UserMessage) + Rail approval/failed dots
  await page
    .locator('.sudex-rail-item button', { hasText: threadATitle.slice(0, 12) })
    .first()
    .click();

  // Hover first concluding AssistantMessage (Turn 1) and click "分叉" -> keeps Turn 1, drops Turn 2
  const firstFinalAsst = page
    .locator('.sudex-item-assistant', { hasText: '多步排查结论' })
    .first();
  await firstFinalAsst.hover();
  await firstFinalAsst.getByTestId('sudex-fork-turn-btn').click();
  await page.getByTestId('sudex-fork-mode-inclusive').click();

  await expect(page.locator('.sudex-header-title')).toContainText('· 分叉');
  await expect(page.locator('.sudex-item-assistant', { hasText: '多步排查结论' })).toHaveCount(1);
  await expect(
    page.locator('.sudex-item-assistant', { hasText: '自动接续第二轮边界核验' }),
  ).toHaveCount(0);

  // Hover first UserMessage in forked thread and click "编辑分叉" -> opens clean pre-Turn-1 fork with prompt in composer
  const firstUserItem = page.locator('.sudex-item-user').first();
  await firstUserItem.hover();
  await firstUserItem.getByTestId('sudex-edit-fork-btn').click();
  await expect(composer).toHaveValue('[multi-step] 梳理运行时与面板事件流');

  // Trigger [fail-once] in this forked thread to verify failed dot in left rail, then switch theme
  await composer.fill('[fail-once] 验证左栏失败圆点');
  await composer.press('Enter');
  await expect(page.getByTestId('sudex-rail-status-failed')).toBeVisible();

  await page.getByTestId('sudex-theme-toggle').getByRole('button').click();
  await assertZeroOverflow(page);
});
