import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page) {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const panel = document.querySelector<HTMLElement>('.sudex-panel');
    const transcript = document.querySelector<HTMLElement>('[data-testid="sudex-transcript"]');
    return {
      docOverflow: doc.scrollWidth - doc.clientWidth,
      panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : 0,
      transcriptOverflow: transcript ? transcript.scrollWidth - transcript.clientWidth : 0,
    };
  });
  expect(metrics.docOverflow).toBeLessThanOrEqual(0);
  expect(metrics.panelOverflow).toBeLessThanOrEqual(0);
  expect(metrics.transcriptOverflow).toBeLessThanOrEqual(0);
}

test('zero horizontal overflow across workspace and 360px sidebar modes in both light and dark themes', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('sudex-workspace-frame')).toBeVisible();
  await assertNoHorizontalOverflow(page);

  // Toggle theme (ThemeToggle switches light/dark)
  const themeBtn = page.locator('header.sudex-app-topbar button').last();
  await themeBtn.click();
  await assertNoHorizontalOverflow(page);

  // Switch to 360px sidebar preview mode
  await page.getByText('360px 侧栏预览').click();
  const sidebarFrame = page.getByTestId('sudex-sidebar-frame');
  await expect(sidebarFrame).toBeVisible();

  const box = await sidebarFrame.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(360);
  await assertNoHorizontalOverflow(page);

  // Switch theme again in 360px mode
  await themeBtn.click();
  await assertNoHorizontalOverflow(page);
});

test('in-panel history view autofocuses search input immediately, finds 2-char Chinese words, handles layered Escape, and jumps to message', async ({
  page,
}) => {
  await page.goto('/?mode=sidebar');
  await page.getByTestId('sudex-new-thread-btn').click();

  // Click history button -> search input MUST immediately become document.activeElement
  await page.getByTestId('sudex-history-btn').click();
  const searchInput = page.getByTestId('sudex-history-search-input');
  await expect(searchInput).toBeVisible();
  await expect(searchInput).toBeFocused();

  // Type 2-char Chinese query "证书"
  await searchInput.fill('证书');
  const firstHit = page.getByTestId('sudex-search-hit-0');
  await expect(firstHit).toBeVisible();
  await expect(page.getByText('中文短词精准匹配')).toBeVisible();

  // First Escape clears search query while staying in history view
  await searchInput.press('Escape');
  await expect(searchInput).toHaveValue('');
  await expect(page.getByTestId('sudex-history-view')).toBeVisible();

  // Second Escape with empty query returns to chat view
  await searchInput.press('Escape');
  await expect(page.getByTestId('sudex-transcript')).toBeVisible();

  // Open via Ctrl+H shortcut, search "端口", and click hit to jump to target message
  await page.getByTestId('sudex-composer-input').press('Control+h');
  await expect(searchInput).toBeFocused();
  await searchInput.fill('端口');
  await expect(firstHit).toBeVisible();
  await firstHit.click();

  await expect(page.getByTestId('sudex-transcript')).toBeVisible();
  await expect(page.locator('[data-highlighted="true"]').first()).toBeVisible();
});

test('Chinese IME composition does not prematurely submit on Enter, then submits cleanly after compositionend', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('sudex-new-thread-btn').click();

  const composer = page.getByTestId('sudex-composer-input');
  await composer.focus();

  // Start IME composition and press Enter while composing (both synthetic isComposing keydown and physical Enter)
  await composer.fill('验证输入法组合态保护');
  await composer.dispatchEvent('compositionstart');
  await composer.dispatchEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    isComposing: true,
    keyCode: 229,
  });
  await expect(composer).toHaveValue('验证输入法组合态保护');
  await expect(page.locator('.sudex-user-bubble')).toHaveCount(0);

  await composer.press('Enter');
  await expect(page.locator('.sudex-user-bubble')).toHaveCount(0);

  // Finish IME composition and press Enter -> submits normally
  await composer.dispatchEvent('compositionend');
  await composer.press('Enter');

  await expect(composer).toHaveValue('');
  await expect(page.locator('.sudex-user-bubble')).toContainText('验证输入法组合态保护');
  await expect(page.locator('.sudex-item-assistant')).toContainText('portable-items-only');
});

test('scrolling up during streaming pauses auto-follow and surfaces jump-to-latest button', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 540 });
  await page.goto('/?streamDelay=160');

  // Seed vertical height so transcript becomes scrollable, then send a streaming turn
  const composer = page.getByTestId('sudex-composer-input');
  const tallQuestion = Array.from({ length: 18 }, (_, i) => `第 ${i + 1} 行日志上下文排查`).join(
    '\n',
  );
  await composer.fill(tallQuestion);
  await composer.press('Enter');

  await expect(page.getByTestId('sudex-stop-btn')).toBeVisible();

  const transcript = page.getByTestId('sudex-transcript');
  await transcript.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll', { bubbles: true }));
  });

  const jumpPill = page.getByTestId('sudex-JumpToLatest');
  await expect(jumpPill).toBeVisible();

  // Wait for another streaming delta and verify scrollTop was NOT yanked back to bottom
  await page.waitForTimeout(220);
  const topDuringStream = await transcript.evaluate((el) => el.scrollTop);
  expect(topDuringStream).toBe(0);

  // Click "回到最新" to resume following
  await jumpPill.getByRole('button', { name: '回到最新' }).click();
  await expect(jumpPill).toHaveCount(0);
});

test('model selector switches models in-place and settings view saves provider config', async ({
  page,
}) => {
  await page.goto('/');

  // Switch model via bottom-left DropdownMenu
  await page.getByTestId('sudex-model-selector').click();
  await page.getByRole('menuitem', { name: /DeepSeek V3/ }).click();
  await expect(page.getByTestId('sudex-model-switch-notice')).toContainText('DeepSeek V3');

  // Open settings view, verify vault badge, test connection and save
  await page.getByTestId('sudex-settings-btn').click();
  await expect(page.getByTestId('sudex-settings-view')).toBeVisible();
  await expect(page.getByText('密钥已存入系统凭据箱')).toBeVisible();

  await page.getByTestId('sudex-test-provider-btn').click();
  await expect(page.getByText(/连接成功/)).toBeVisible();

  const nameInput = page.getByTestId('sudex-provider-name-input');
  await nameInput.fill('DeepSeek 主力节点');
  await page.getByTestId('sudex-save-provider-btn').click();
  await expect(page.getByText('已保存服务商「DeepSeek 主力节点」配置')).toBeVisible();
});
