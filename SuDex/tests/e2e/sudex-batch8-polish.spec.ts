import { expect, test } from '@playwright/test';

const WS_URL = '/?mock=1&streamDelay=10&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex';

test.describe('SuDex Batch 8 resilience, text/log attachments, @dir mention & session management', () => {
  test('usage popover displays 90% auto-compact watermark & [retry-429] / [auto-compact] turn recovers cleanly', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);
    await page.getByTestId('sudex-new-thread-btn').click();

    // Open Usage Popover and verify explicit 90% Auto-Compact threshold note
    await page.getByTestId('sudex-context-usage').click();
    const popover = page.getByTestId('sudex-usage-popover');
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('sudex-usage-autocompact-note')).toContainText('90%');
    await page.keyboard.press('Escape');

    // Trigger transient 429 retry + auto-compact flow
    const composer = page.getByTestId('sudex-composer-input');
    await composer.fill('验证长程运行韧性 [retry-429] [auto-compact]');
    await page.getByTestId('sudex-send-btn').click();

    const transcript = page.getByTestId('sudex-transcript');
    await expect(transcript).toContainText('长程韧性自愈验证完成');
    await expect(transcript).toContainText('90% 自动压缩水位线');
    await expect(transcript).toContainText('上游瞬态抖动已恢复');
  });

  test('attaches text/log file, blocks .env secret file, and resolves @src/ directory mention', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);
    await page.getByTestId('sudex-rail-group-new-SuDex').click();

    // 1. Secret `.env` file via hidden file input is blocked with security toast
    await page.getByTestId('sudex-hidden-text-file-input').setInputFiles({
      name: '.env.production',
      mimeType: 'text/plain',
      buffer: Buffer.from('OPENAI_API_KEY=sk-secret-value\n', 'utf-8'),
    });
    await expect(page.getByTestId('sudex-pending-text-files')).toHaveCount(0);

    // 2. Pick log file via `+` attach menu (`pickTextFiles` mock)
    await page.getByTestId('sudex-attach-menu').click();
    await page.getByRole('menuitem', { name: /附加文本或日志文件/ }).click();
    const pendingText = page.getByTestId('sudex-pending-text-files');
    await expect(pendingText).toBeVisible();
    await expect(pendingText).toContainText('panic-backtrace.log');

    // 3. Type `@src/` and select directory entry from `@` mention popup
    const composer = page.getByTestId('sudex-composer-input');
    await composer.fill('请排查崩溃堆栈 @src/');
    const mentionPopup = page.getByTestId('sudex-mention-popup');
    await expect(mentionPopup).toBeVisible();
    await expect(mentionPopup).toContainText('src/');
    await page.keyboard.press('Enter');

    await expect(page.getByTestId('sudex-ref-file-chip')).toContainText('@src/');

    // 4. Send and verify user bubble displays both `@src/` and attached log card
    await page.getByTestId('sudex-send-btn').click();
    await expect(page.getByTestId('sudex-user-ref-files')).toContainText('@src/');
    await expect(page.getByTestId('sudex-user-text-attachments')).toContainText(
      'panic-backtrace.log',
    );
  });

  test('inline stage-header & left-rail thread rename syncs history search + exports Markdown file', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);

    // Open seeded thread `thread-seed-lock`
    const railItem = page.getByTestId('sudex-rail-thread-thread-seed-lock');
    await railItem.click();
    const headerTitle = page.getByTestId('sudex-header-title');
    await expect(headerTitle).toHaveText('异步运行时互斥锁顺序审查');

    // 1. Double-click stage header title to rename inline
    await headerTitle.dblclick();
    const headerInput = page.getByTestId('sudex-header-title-input');
    await expect(headerInput).toBeVisible();
    await headerInput.fill('并发只读调度与锁序复盘');
    await headerInput.press('Enter');

    await expect(headerTitle).toHaveText('并发只读调度与锁序复盘');
    await expect(railItem).toContainText('并发只读调度与锁序复盘');

    // 2. Right-click left-rail thread item -> `重命名对话`
    await railItem.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名对话' }).click();
    const railInput = page.getByTestId('sudex-rail-rename-input');
    await expect(railInput).toBeVisible();
    await railInput.fill('六路并发调度最终验收');
    await railInput.press('Enter');

    await expect(headerTitle).toHaveText('六路并发调度最终验收');
    await expect(railItem).toContainText('六路并发调度最终验收');

    // 3. Export Markdown file via header `...` menu
    await page.getByTestId('sudex-header-more-btn').click();
    await page.getByRole('menuitem', { name: '导出会话为 Markdown 文件…' }).click();
    await expect(page.locator('body')).toContainText('已导出 Markdown 文件');

    // 4. Verify Ctrl+H History search finds the renamed title immediately
    await page.getByTestId('sudex-history-btn').click();
    const histInput = page.getByTestId('sudex-history-search-input');
    await histInput.fill('六路并发调度');
    await expect(page.getByTestId('sudex-history-view')).toContainText('六路并发调度最终验收');
  });

  test('360px narrow sidebar mode supports text file chips with zero horizontal overflow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 520, height: 820 });
    await page.goto('/?mock=1&mode=sidebar&streamDelay=10');

    await page.getByTestId('sudex-attach-menu').click();
    await page.getByRole('menuitem', { name: /附加文本或日志文件/ }).click();
    await expect(page.getByTestId('sudex-pending-text-files')).toContainText(
      'panic-backtrace.log',
    );

    const frame = page.getByTestId('sudex-sidebar-frame');
    const overflow = await frame.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
