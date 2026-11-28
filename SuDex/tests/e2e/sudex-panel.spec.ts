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
  // Verify debug shell remnants are removed from production topbar
  await expect(page.getByText('Stage 2')).toHaveCount(0);
  await expect(page.getByText('360px 侧栏预览')).toHaveCount(0);
  // Workspace mode uses Codex-style full-height layout (Activity Rail + Thread Rail + Stage + Right Inspector Card)
  await expect(page.locator('header.sudex-app-topbar')).toHaveCount(0);
  await expect(page.getByTestId('sudex-activity-rail')).toBeVisible();
  await expect(page.locator('aside.sudex-thread-rail')).toBeVisible();
  await expect(page.getByTestId('sudex-header-folder-btn')).toBeVisible();
  await expect(page.getByTestId('sudex-inspector-card')).toBeVisible();
  await assertNoHorizontalOverflow(page);

  // Toggle theme (ThemeToggle switches light/dark in rail footer)
  const themeBtn = page.getByTestId('sudex-theme-toggle').getByRole('button');
  await themeBtn.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await assertNoHorizontalOverflow(page);

  // Collapse and expand left rail while keeping navigation buttons unique and accessible
  await page.getByTestId('sudex-sidebar-toggle').click();
  await expect(page.locator('aside.sudex-thread-rail')).toHaveCount(0);
  await expect(page.getByTestId('sudex-new-thread-btn')).toHaveCount(1);
  await expect(page.getByTestId('sudex-history-btn')).toHaveCount(1);
  await expect(page.getByTestId('sudex-settings-btn')).toHaveCount(1);
  await assertNoHorizontalOverflow(page);

  await page.getByTestId('sudex-sidebar-toggle').click();
  await expect(page.locator('aside.sudex-thread-rail')).toBeVisible();
  await expect(page.getByTestId('sudex-new-thread-btn')).toHaveCount(1);
  await expect(page.getByTestId('sudex-history-btn')).toHaveCount(1);
  await expect(page.getByTestId('sudex-settings-btn')).toHaveCount(1);
  await assertNoHorizontalOverflow(page);

  // New thread enters centered empty-hero DRAFT mode WITHOUT creating an empty '新对话' row in the rail, and persists only upon sending
  const railItemCountBeforeNew = await page.locator('.sudex-rail-item').count();
  await page.getByTestId('sudex-new-thread-btn').click();
  await expect(page.locator('.sudex-chat-stage')).toHaveAttribute('data-empty-hero', 'true');
  await expect(page.locator('.sudex-rail-item', { hasText: '新对话' })).toHaveCount(0);
  expect(await page.locator('.sudex-rail-item').count()).toBe(railItemCountBeforeNew);

  const composer = page.getByTestId('sudex-composer-input');
  await composer.focus();
  await expect(composer).toBeFocused();
  await composer.fill('验证空态居中聚焦切换');
  await composer.press('Enter');
  await expect(page.locator('.sudex-chat-stage')).not.toHaveAttribute('data-empty-hero', 'true');
  await expect(page.locator('.sudex-user-bubble').first()).toContainText('验证空态居中聚焦切换');
  await expect(page.locator('.sudex-rail-item', { hasText: '验证空态居中聚焦切换' })).toHaveCount(1);
  await expect(composer).toBeFocused();
  await assertNoHorizontalOverflow(page);

  // Navigate to isolated 360px sidebar mode via query parameter `?mode=sidebar`
  await page.goto('/?mode=sidebar');
  const sidebarFrame = page.getByTestId('sudex-sidebar-frame');
  await expect(sidebarFrame).toBeVisible();

  const box = await sidebarFrame.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.width)).toBe(360);
  await assertNoHorizontalOverflow(page);

  // Switch theme again in 360px mode
  await page.getByTestId('sudex-theme-toggle').getByRole('button').click();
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

  // Open settings view, verify provider pill zero-jitter on click, vault badge, test connection and save
  await page.getByTestId('sudex-settings-btn').click();
  await expect(page.getByTestId('sudex-settings-view')).toBeVisible();
  const secondPill = page.locator('.sudex-provider-pill').nth(1);
  const thirdPill = page.locator('.sudex-provider-pill').nth(2);
  const thirdBoxBefore = await thirdPill.boundingBox();
  await secondPill.click();
  const thirdBoxAfter = await thirdPill.boundingBox();
  expect(Math.round(thirdBoxAfter!.x)).toBe(Math.round(thirdBoxBefore!.x));
  await page.locator('.sudex-provider-pill').first().click();
  await expect(page.getByText('密钥已存入系统凭据箱')).toBeVisible();

  await page.getByTestId('sudex-test-provider-btn').click();
  await expect(page.getByText(/连接成功/)).toBeVisible();

  const nameInput = page.getByTestId('sudex-provider-name-input');
  await nameInput.fill('DeepSeek 主力节点');
  await page.getByTestId('sudex-save-provider-btn').click();
  await expect(page.getByText('已保存服务商「DeepSeek 主力节点」配置')).toBeVisible();
});

test('settings supports Base URL live preview, draft test without saving, model fetch/filter/check, and Codex read-only import', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('sudex-settings-btn').click();
  await expect(page.getByTestId('sudex-settings-view')).toBeVisible();

  // 1. Click OpenAI-compatible preset & type Base URL -> live resolved URL preview updates
  await page.getByTestId('sudex-preset-openai-compat').click();
  const endpointInput = page.getByTestId('sudex-provider-endpoint-input');
  await endpointInput.fill('https://zzz.suyi92.com/v1');
  await expect(page.getByTestId('sudex-resolved-endpoint-preview')).toContainText(
    'https://zzz.suyi92.com/v1/responses',
  );

  // Fill inline API key -> test unsaved draft directly (WITHOUT clicking save!)
  await page.getByTestId('sudex-provider-apikey-input').fill('sk-draft-live-check');
  await page.getByTestId('sudex-test-provider-btn').click();
  await expect(page.getByTestId('sudex-settings-feedback')).toContainText(
    'https://zzz.suyi92.com/v1/responses',
  );

  // 2. Fetch models from draft Base URL, filter by keyword, and check a model into list
  await page.getByTestId('sudex-fetch-models-btn').click();
  const fetchedPanel = page.getByTestId('sudex-fetched-models-panel');
  await expect(fetchedPanel).toBeVisible();

  await page.getByTestId('sudex-fetched-models-filter').fill('codex');
  const codexRow = page.getByTestId('sudex-fetched-model-gpt-5.4-codex');
  await expect(codexRow).toBeVisible();
  await codexRow.getByRole('checkbox').click();
  await expect(page.locator('.sudex-model-item-row', { hasText: 'gpt-5.4-codex' })).toBeVisible();

  // 3. Import local Codex config (read-only)
  await page.getByTestId('sudex-import-codex-btn').click();
  await expect(page.getByTestId('sudex-settings-feedback')).toContainText('SuRelay (Codex)');
  await expect(page.getByTestId('sudex-provider-endpoint-input')).toHaveValue(
    'https://zzz.suyi92.com/v1',
  );
  await assertNoHorizontalOverflow(page);
});

test('Codex composer controls (reasoning effort, approval mode), collapsible reasoning stream, and failed turn retry/settings actions', async ({
  page,
}) => {
  await page.goto('/?streamDelay=15');
  await page.getByTestId('sudex-new-thread-btn').click();

  // 1. Verify per-model auto-detected reasoning effort capabilities & grouped provider headers
  await page.getByTestId('sudex-model-selector').click();
  await expect(page.getByTestId('sudex-model-popover')).toContainText('OpenAI');
  await expect(page.getByTestId('sudex-model-popover')).toContainText('Anthropic');
  await expect(page.getByTestId('sudex-model-popover')).toContainText('DeepSeek');
  await page.getByTestId('sudex-model-opt-deepseek-deepseek-reasoner').click();
  await expect(page.getByTestId('sudex-reasoning-selector')).toHaveCount(0);
  await expect(page.getByTestId('sudex-reasoning-fixed')).toBeVisible();

  await page.getByTestId('sudex-model-selector').click();
  await page.getByTestId('sudex-model-opt-anthropic-claude-sonnet-4-5').click();
  await page.getByTestId('sudex-reasoning-selector').click();
  await expect(page.getByTestId('sudex-reasoning-opt-none')).toBeVisible();
  await expect(page.getByTestId('sudex-reasoning-opt-high')).toBeVisible();
  await expect(page.getByTestId('sudex-reasoning-opt-xhigh')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByTestId('sudex-model-selector').click();
  await page.getByTestId('sudex-model-opt-openai-gpt-5.4').click();
  await page.getByTestId('sudex-reasoning-selector').click();
  await expect(page.getByTestId('sudex-reasoning-opt-xhigh')).toBeVisible();
  await page.getByTestId('sudex-reasoning-opt-high').click();
  await expect(page.getByTestId('sudex-reasoning-selector')).toContainText('高');

  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('验证可折叠思考过程');
  await composer.press('Enter');

  const reasoningBlock = page.getByTestId('sudex-reasoning-block').first();
  await expect(reasoningBlock).toBeVisible();
  await expect(page.locator('.sudex-item-assistant').first()).toContainText('portable-items-only');
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);
  // Expand collapsible reasoning block
  await reasoningBlock.getByText('思考过程').click();
  await expect(reasoningBlock).toContainText('拆解问题边界');

  // 2. Trigger a failed turn -> Retry & Check API Settings actions appear; Retry succeeds cleanly
  await composer.fill('[fail-once] 测试接口 404 重试闭环');
  await composer.press('Enter');

  const failActions = page.getByTestId('sudex-failed-turn-actions');
  await expect(failActions).toBeVisible();
  await expect(page.getByText(/HTTP 404/)).toBeVisible();
  // Failed empty assistant turn should NOT display an orphan "已中断" badge
  await expect(page.getByText('已中断')).toHaveCount(0);

  // Check API Settings jumps directly to settings view, then go back and click Retry while preserving user's unsent draft!
  await page.getByTestId('sudex-check-api-settings-btn').click();
  await expect(page.getByTestId('sudex-settings-view')).toBeVisible();
  await page.getByTestId('sudex-back-to-chat').click();

  await composer.fill('保留我新写的草稿');
  await page.getByTestId('sudex-retry-turn-btn').click();
  await expect(page.locator('.sudex-item-assistant').last()).toContainText('portable-items-only');
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);
  // Retrying must NOT wipe user's active composer draft, and old Retry button hides once newer turn completes
  await expect(composer).toHaveValue('保留我新写的草稿');
  await expect(page.getByTestId('sudex-retry-turn-btn')).toHaveCount(0);

  // 3. Switch approval mode to WorkspaceAuto & FullAccess in workspace mode; verify sidebar mode hides approval mode toggle!
  await page.getByTestId('sudex-approval-mode-selector').click();
  await expect(page.getByTestId('sudex-approval-popover')).toContainText('应如何批准 SuDex 操作？');
  await page.getByTestId('sudex-approval-opt-workspaceAuto').click();
  await expect(page.getByTestId('sudex-approval-mode-selector')).toContainText('自动改码');
  await page.getByTestId('sudex-approval-mode-selector').click();
  await page.getByTestId('sudex-approval-opt-fullAccess').click();
  await expect(page.getByTestId('sudex-approval-mode-selector')).toContainText('完全访问');
  await assertNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/?mode=sidebar&streamDelay=15');
  await expect(page.getByTestId('sudex-reasoning-selector')).toBeVisible();
  await expect(page.getByTestId('sudex-approval-mode-selector')).toHaveCount(0);
  await assertNoHorizontalOverflow(page);
});

test('medium viewports (820px & 900px) adapt dedicated settings & customize views via container queries with zero horizontal overflow', async ({
  page,
}) => {
  for (const width of [820, 900]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/?workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuTerm');
    await expect(page.locator('aside.sudex-thread-rail')).toBeVisible();

    const assertSettingsZeroOverflow = async () => {
      await assertNoHorizontalOverflow(page);
      const settingsOverflow = await page.evaluate(() => {
        const body = document.querySelector<HTMLElement>('.sudex-settings-body');
        return body ? body.scrollWidth - body.clientWidth : 0;
      });
      expect(settingsOverflow).toBeLessThanOrEqual(0);
    };

    await page.getByTestId('sudex-settings-btn').click();
    const tabs = page.getByTestId('sudex-settings-tabs');
    await expect(tabs).toBeVisible();
    await assertSettingsZeroOverflow();

    await tabs.getByRole('tab', { name: /常规/ }).click();
    await expect(page.getByTestId('sudex-general-tab-panel')).toBeVisible();
    await assertSettingsZeroOverflow();

    await tabs.getByRole('tab', { name: /外观/ }).click();
    await expect(page.getByTestId('sudex-appearance-tab-panel')).toBeVisible();
    await assertSettingsZeroOverflow();

    await tabs.getByRole('tab', { name: /个性化/ }).click();
    await expect(page.getByTestId('sudex-prompts-tab-panel')).toBeVisible();
    await assertSettingsZeroOverflow();

    await page.getByTestId('sudex-activity-mcp').click();
    await expect(page.getByTestId('sudex-mcp-tab-panel')).toBeVisible();
    await expect(page.getByTestId('sudex-skills-tab-panel')).toHaveCount(0);
    await assertSettingsZeroOverflow();

    await page.getByTestId('sudex-activity-skills').click();
    await expect(page.getByTestId('sudex-skills-tab-panel')).toBeVisible();
    await expect(page.getByTestId('sudex-mcp-tab-panel')).toHaveCount(0);
    await assertSettingsZeroOverflow();
  }
});

test('rail navigation returns cleanly from settings/customize/history to chat, responsive collapse closes popover and preserves topbar controls, and short viewport empty hero keeps starters and slash menu unclipped', async ({
  page,
}) => {
  // 1. From settings & customize, back/chat button restores thread rail; from history, clicking rail thread or group '+' returns to chat
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuTerm');

  await page.getByTestId('sudex-settings-btn').click();
  await expect(page.getByTestId('sudex-settings-view')).toBeVisible();
  await expect(page.getByTestId('sudex-settings-rail')).toBeVisible();
  await page.getByTestId('sudex-back-to-chat').click();
  await expect(page.getByTestId('sudex-transcript')).toBeVisible();

  await page.getByTestId('sudex-history-btn').click();
  await expect(page.getByTestId('sudex-history-view')).toBeVisible();
  await page.getByTestId('sudex-rail-thread-thread-seed-lock').click();
  await expect(page.getByTestId('sudex-transcript')).toBeVisible();
  await expect(
    page.locator('.sudex-rail-item', {
      has: page.getByTestId('sudex-rail-thread-thread-seed-lock'),
    }),
  ).toHaveAttribute('data-active', 'true');

  await page.getByTestId('sudex-history-btn').click();
  await expect(page.getByTestId('sudex-history-view')).toBeVisible();
  await page.getByTestId('sudex-rail-group-new-SuDex').click();
  await expect(page.getByTestId('sudex-transcript')).toBeVisible();
  await expect(page.locator('.sudex-chat-stage')).toHaveAttribute('data-empty-hero', 'true');

  // 2. Workspace popover zero overflow + auto-close on narrow collapse + collapsed topbar workspace/theme + manual collapse preference
  await page.getByTestId('sudex-workspace-trigger').click();
  const wsPopover = page.getByTestId('sudex-workspace-popover');
  await expect(wsPopover).toBeVisible();
  const popOverflow = await wsPopover.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(popOverflow).toBeLessThanOrEqual(0);

  // Shrink to <= 800px -> rail auto-collapses, popover auto-closes, collapsed header still exposes workspace & theme
  await page.setViewportSize({ width: 760, height: 800 });
  await expect(page.locator('aside.sudex-thread-rail')).toHaveCount(0);
  await expect(page.getByTestId('sudex-workspace-popover')).toHaveCount(0);
  await expect(page.getByTestId('sudex-workspace-trigger')).toBeVisible();
  await expect(page.getByTestId('sudex-theme-toggle')).toBeVisible();
  await page.getByTestId('sudex-theme-toggle').getByRole('button').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await assertNoHorizontalOverflow(page);

  // Widen back to 1280px -> rail auto-expands and closed popover must NOT reappear
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('aside.sudex-thread-rail')).toBeVisible();
  await expect(page.getByTestId('sudex-workspace-popover')).toHaveCount(0);

  // Manual collapse on wide viewport must stay collapsed after narrow->wide resize
  await page.getByTestId('sudex-sidebar-toggle').click();
  await expect(page.locator('aside.sudex-thread-rail')).toHaveCount(0);
  await page.setViewportSize({ width: 760, height: 800 });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('aside.sudex-thread-rail')).toHaveCount(0);
  await page.getByTestId('sudex-sidebar-toggle').click();
  await expect(page.locator('aside.sudex-thread-rail')).toBeVisible();

  // 3. 540px short viewport empty hero: hero & starters unclipped, '/' slash popup opens downward without clipping topbar
  await page.setViewportSize({ width: 1100, height: 540 });
  await page.getByTestId('sudex-new-thread-btn').click();
  await expect(page.locator('.sudex-chat-stage')).toHaveAttribute('data-empty-hero', 'true');
  await expect(page.getByText('今天想推进什么？')).toBeVisible();
  await expect(page.getByRole('button', { name: '分析项目结构与模块职责边界' })).toBeVisible();
  await assertNoHorizontalOverflow(page);

  const composer = page.getByTestId('sudex-composer-input');
  await composer.focus();
  await assertNoHorizontalOverflow(page);
  await composer.fill('/');

  const slashPopup = page.getByTestId('sudex-slash-popup');
  await expect(slashPopup).toBeVisible();
  const headerBox = await page.locator('.sudex-panel-header').boundingBox();
  const composerCardBox = await page.locator('.sudex-composer-card').boundingBox();
  const popupBox = await slashPopup.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(composerCardBox).not.toBeNull();
  expect(popupBox).not.toBeNull();
  // Popup opens downward below composer card and never overlaps header
  expect(popupBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height);
  expect(popupBox!.y).toBeGreaterThanOrEqual(composerCardBox!.y + composerCardBox!.height - 2);

  // Dismiss slash popup, focus textarea and submit a message cleanly while keeping TextArea focused
  await composer.press('Escape');
  await composer.fill('矮视口聚焦发送回归');
  await composer.press('Enter');
  await expect(page.locator('.sudex-user-bubble').first()).toContainText('矮视口聚焦发送回归');
  await expect(composer).toBeFocused();
  await assertNoHorizontalOverflow(page);
});

test('P0 gateway compat presets, per-model capability overrides, pure-delta rAF streaming, and provider-anchored usage/cache/speed popover', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/?streamDelay=15');

  // 1. Seeded Anthropic thread exposes API-anchored ContextUsage + KV cache hit rate + TTFT/tok/s in Popover
  const ctxBtn = page.getByTestId('sudex-context-usage');
  await expect(ctxBtn).toBeVisible();
  await ctxBtn.click();
  const usagePopover = page.getByTestId('sudex-usage-popover');
  await expect(usagePopover).toBeVisible();
  await expect(usagePopover).toContainText('API 真值锚定');
  await expect(usagePopover).toContainText('KV 缓存命中');
  await expect(usagePopover.getByTestId('sudex-step-cache')).toContainText('命中前缀缓存 · 命中率 80%');
  await expect(usagePopover).toContainText('80%');
  await page.keyboard.press('Escape');
  await expect(usagePopover).toHaveCount(0);

  // 2. Send a pure-delta rAF-coalesced turn and verify completion + hover telemetry
  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('[think] 验证纯增量 rAF 合帧流与真值计量');
  await composer.press('Enter');
  await expect(page.locator('.sudex-item-assistant').last()).toContainText('portable-items-only');
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);
  await expect(page.getByTestId('sudex-assistant-telemetry').last()).toContainText('tok/s');

  // 3. Open Settings -> Models & API: apply DeepSeek preset, customize per-model capability & compat fields, and save
  await page.getByTestId('sudex-settings-btn').click();
  await expect(page.getByTestId('sudex-settings-view')).toBeVisible();

  await page.getByTestId('sudex-provider-presets-menu').click();
  await page.getByRole('menuitem', { name: /DeepSeek 官方/ }).click();
  await expect(page.getByTestId('sudex-provider-endpoint-input')).toHaveValue(
    'https://api.deepseek.com/v1',
  );
  // DeepSeek preset auto-opens compat section with non-default compat settings
  await expect(page.getByTestId('sudex-compat-max-output-tokens')).toBeVisible();
  await page.getByTestId('sudex-compat-max-output-tokens').fill('8192');
  await page.getByTestId('sudex-compat-effort-map').fill('xhigh=max');

  // Open per-model capability editor on deepseek-chat and enable Vision override
  await page.getByTestId('sudex-model-cap-toggle-deepseek-chat').click();
  const capEditor = page.getByTestId('sudex-model-cap-editor-deepseek-chat');
  await expect(capEditor).toBeVisible();
  await capEditor.getByText('视觉识图').click();
  await expect(
    page.locator('.sudex-model-item-row', { hasText: 'DeepSeek V3' }),
  ).toContainText('视觉');

  await page.getByTestId('sudex-provider-apikey-input').fill('sk-deepseek-p0-test');
  await page.getByTestId('sudex-save-provider-btn').click();
  await expect(page.getByTestId('sudex-settings-feedback')).toContainText('已保存服务商');
  await assertNoHorizontalOverflow(page);
});

test('11-point UX refinements: flush 44px caption buttons, empty project indicator, pin conversation, pre-chat context window lock, 3 fork modes, and zero redundant tooltips/toasts', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/?tauriPreview=1&emptyProjects=1&streamDelay=15');

  // 1. Frameless top-right 3 window caption buttons stretch flush to the 44px header
  const winControls = page.getByTestId('sudex-win-controls');
  await expect(winControls).toBeVisible();
  const closeBox = await page.getByTestId('sudex-win-close').boundingBox();
  expect(Math.round(closeBox!.height)).toBeGreaterThanOrEqual(43);
  expect(Math.round(closeBox!.y)).toBe(0);

  // 2. Empty projects section renders minimal "空" without duplicate add-project button, and rail items have no redundant `title`
  await expect(page.getByTestId('sudex-rail-empty-projects')).toHaveText('空');
  await expect(page.locator('[data-testid="sudex-rail-empty-add-project"]')).toHaveCount(0);
  const firstRailBtn = page.locator('.sudex-rail-item button.sk-nav-btn').first();
  await expect(firstRailBtn).not.toHaveAttribute('title', /.+/);

  // 3. Pin conversation via inline pin button -> moves to "置顶" group, then unpin
  const targetPinBtn = page.locator('[data-testid^="sudex-rail-pin-"]').first();
  await firstRailBtn.hover();
  await targetPinBtn.click();
  await expect(page.getByTestId('sudex-rail-group-pinned')).toBeVisible();
  const unpinBtn = page.locator('[data-testid^="sudex-rail-unpin-"]').first();
  await page.locator('[data-testid^="sudex-rail-pinned-thread-"]').first().hover();
  await unpinBtn.click();
  await expect(page.getByTestId('sudex-rail-group-pinned')).toHaveCount(0);

  // 4. Pre-chat configurable context window (supports 8 quick presets incl. 475K AND arbitrary custom value input, locked once conversation starts)
  await page.getByTestId('sudex-new-thread-btn').click();
  await expect(page.getByTestId('sudex-context-usage')).toContainText('200K');
  await page.getByTestId('sudex-context-usage').click();
  const usagePop = page.getByTestId('sudex-usage-popover');
  await expect(usagePop).toContainText('未开聊可设');
  await expect(page.getByTestId('sudex-context-preset-64K')).toBeVisible();
  await expect(page.getByTestId('sudex-context-preset-475K')).toBeVisible();
  await expect(page.getByTestId('sudex-context-preset-1M')).toBeVisible();
  await page.getByTestId('sudex-context-preset-475K').click();
  await expect(usagePop).toContainText('475,000 tok');
  await page.getByTestId('sudex-context-preset-128K').click();
  await expect(usagePop).toContainText('128,000 tok');

  const customInput = page.getByTestId('sudex-thread-context-window-input');
  await customInput.fill('272K');
  await customInput.press('Enter');
  await expect(usagePop).toContainText('272,000 tok');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sudex-context-usage')).toContainText('272K');

  // Verify researched GPT-6.2 Astra specs (1.05M default when cleared, blocks `none`, Codex slider supports `Max` & `Ultra` + reset + quick model switch)
  await page.getByTestId('sudex-context-usage').click();
  await page.getByTestId('sudex-context-preset-默认').click();
  await page.keyboard.press('Escape');
  await page.getByTestId('sudex-model-selector').click();
  await page.getByTestId('sudex-model-opt-openai-gpt-6.2-astra').click();
  await expect(page.getByTestId('sudex-context-usage')).toContainText('1.05M');

  // Verify composer footer controls sit on the exact same horizontal centerline (<= 0.5px delta)
  const footerTestIds = [
    'sudex-attach-menu',
    'sudex-approval-mode-selector',
    'sudex-context-usage',
    'sudex-model-selector',
    'sudex-reasoning-selector',
    'sudex-send-btn',
  ];
  const footerBoxes = await Promise.all(
    footerTestIds.map(async (tid) => {
      const box = await page.getByTestId(tid).boundingBox();
      expect(box, `${tid} must have a visible bounding box`).not.toBeNull();
      return { tid, box: box! };
    }),
  );
  const refCenterY = footerBoxes[0]!.box.y + footerBoxes[0]!.box.height / 2;
  for (const { tid, box } of footerBoxes) {
    const cy = box.y + box.height / 2;
    expect(Math.abs(cy - refCenterY), `${tid} vertical center must align`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(box.height - 28), `${tid} height must be unified 28px`).toBeLessThanOrEqual(0.5);
  }

  // Verify ACTUAL rendered inner text boxes (`1.05M`, `GPT-6.2 Astra`, `请求批准`, `自动`) align on the exact same pixel scanline
  const innerTextRects = await page.evaluate(() => {
    const ids = [
      'sudex-approval-mode-selector',
      'sudex-context-usage',
      'sudex-model-selector',
      'sudex-reasoning-selector',
    ];
    return ids.map((tid) => {
      const btn = document.querySelector(`[data-testid="${tid}"]`)!;
      const labelEl =
        btn.querySelector('.sudex-footer-btn-text') ??
        btn.querySelector('.sudex-composer-effort-label')!;
      const r = labelEl.getBoundingClientRect();
      return { tid, y: r.y, height: r.height, cy: r.y + r.height / 2, bottom: r.bottom };
    });
  });
  const refTextCy = innerTextRects[0]!.cy;
  for (const tr of innerTextRects) {
    expect(
      Math.abs(tr.cy - refTextCy),
      `${tr.tid} inner text center must match (${tr.cy} vs ${refTextCy})`,
    ).toBeLessThanOrEqual(0.5);
    expect(Math.abs(tr.height - 18), `${tr.tid} inner text height must be 18px`).toBeLessThanOrEqual(
      0.5,
    );
  }
  // Specifically assert `1.05M` and `GPT-6.2 Astra` raw text glyphs share exact top/bottom scanlines
  expect(Math.abs(innerTextRects[1]!.y - innerTextRects[2]!.y)).toBeLessThanOrEqual(0.25);
  expect(Math.abs(innerTextRects[1]!.bottom - innerTextRects[2]!.bottom)).toBeLessThanOrEqual(0.25);

  const baselineContextBox = (await page.getByTestId('sudex-context-usage').boundingBox())!;
  const baselineModelBox = (await page.getByTestId('sudex-model-selector').boundingBox())!;

  await page.getByTestId('sudex-reasoning-selector').click();
  const reasoningCard = page.getByTestId('sudex-reasoning-popover');
  const fastToggle = page.getByTestId('sudex-reasoning-fast-toggle');
  await expect(fastToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('sudex-reasoning-opt-none')).toHaveCount(0);
  await expect(page.getByTestId('sudex-reasoning-opt-max')).toBeVisible();
  await expect(page.getByTestId('sudex-reasoning-opt-ultra')).toBeVisible();

  // Step through every unit (`low -> medium -> high -> xhigh -> max -> ultra`) and verify per-tier bar & title colors + zero footer text shift
  const tierBarGradients = new Set<string>();
  const tierTitleColors = new Set<string>();
  for (const tier of ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const) {
    await page.getByTestId(`sudex-reasoning-opt-${tier}`).click();
    await expect(reasoningCard).toHaveAttribute('data-tier', tier);
    const barBg = await reasoningCard
      .locator('.sudex-codex-slider-fill')
      .evaluate((el) => getComputedStyle(el).backgroundImage);
    const titleColor = await page
      .getByTestId('sudex-reasoning-slider-title')
      .evaluate((el) => getComputedStyle(el).color);
    tierBarGradients.add(barBg);
    tierTitleColors.add(titleColor);

    const curContextBox = (await page.getByTestId('sudex-context-usage').boundingBox())!;
    const curModelBox = (await page.getByTestId('sudex-model-selector').boundingBox())!;
    expect(Math.abs(curModelBox.x - baselineModelBox.x)).toBeLessThanOrEqual(0.25);
    expect(Math.abs(curContextBox.x - baselineContextBox.x)).toBeLessThanOrEqual(0.25);
  }
  expect(tierBarGradients.size).toBe(6);
  expect(tierTitleColors.size).toBe(6);
  const shimmerAnimName = await reasoningCard
    .locator('.sudex-codex-slider-shimmer')
    .evaluate((el) => getComputedStyle(el).animationName);
  const starsAnimName = await reasoningCard
    .locator('.sudex-codex-slider-stars')
    .evaluate((el) => getComputedStyle(el).animationName);
  expect(shimmerAnimName).toBe('sudex-codex-shimmer-ltr');
  expect(starsAnimName).toBe('sudex-codex-stars-ltr');
  await expect(reasoningCard).toContainText('Ultra');
  await expect(page.getByTestId('sudex-reasoning-selector')).toContainText('Ultra');

  // Toggle Fast Mode ON and verify zero horizontal shift + side-by-side inline alignment on longest `⚡ Ultra` state, then toggle back OFF
  await fastToggle.click();
  await expect(fastToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('sudex-reasoning-selector')).toHaveAttribute('data-fast', 'true');
  const fastModelBox = (await page.getByTestId('sudex-model-selector').boundingBox())!;
  expect(Math.abs(fastModelBox.x - baselineModelBox.x)).toBeLessThanOrEqual(0.25);
  const fastIconBox = (await page
    .getByTestId('sudex-reasoning-selector')
    .locator('.sudex-composer-effort-fast-icon')
    .boundingBox())!;
  const fastLabelBox = (await page
    .getByTestId('sudex-reasoning-selector')
    .locator('.sudex-composer-effort-label')
    .boundingBox())!;
  expect(fastIconBox.x).toBeLessThan(fastLabelBox.x);
  expect(
    Math.abs(fastIconBox.y + fastIconBox.height / 2 - (fastLabelBox.y + fastLabelBox.height / 2)),
  ).toBeLessThanOrEqual(1);
  expect(Math.abs(fastLabelBox.y + fastLabelBox.height / 2 - refCenterY)).toBeLessThanOrEqual(1);
  await fastToggle.click();
  await expect(fastToggle).toHaveAttribute('aria-pressed', 'false');

  await page.getByTestId('sudex-reasoning-opt-auto').click();
  await expect(page.getByTestId('sudex-reasoning-selector')).toContainText('自动');
  // Clicking `GPT-6.2 Astra >` subtitle inside Codex slider jumps directly to Model Selector
  await page.getByTestId('sudex-reasoning-switch-model').click();
  await expect(page.getByTestId('sudex-model-popover')).toBeVisible();

  // Open settings, verify distinct color-coded capability tags, and verify an unconfigured provider (cleared API key) is hidden from model selector
  await page.getByTestId('sudex-model-open-settings').click();
  const astraTags = page.getByTestId('sudex-model-cap-tags-gpt-6.2-astra');
  await expect(astraTags.locator('.sudex-model-cap-tag[data-tone="context"]')).toHaveText('1.05M');
  await expect(astraTags.locator('.sudex-model-cap-tag[data-tone="input"]')).toHaveText('入 922K');
  await expect(astraTags.locator('.sudex-model-cap-tag[data-tone="reasoning"]')).toHaveText('思考 · Ultra');
  await expect(astraTags.locator('.sudex-model-cap-tag[data-tone="vision"]')).toHaveText('视觉');

  // Clear Anthropic API key -> Anthropic must no longer appear in the chat Model Selector
  await page.locator('.sudex-provider-pill', { hasText: 'Anthropic Claude' }).click();
  await page.getByRole('button', { name: '清除已存密钥' }).click();
  await page.getByTestId('sudex-save-provider-btn').click();
  await expect(page.getByTestId('sudex-settings-feedback')).toContainText('已保存服务商');
  await page.getByRole('button', { name: '返回对话' }).click();
  await page.getByTestId('sudex-model-selector').click();
  await expect(page.getByTestId('sudex-model-popover')).toContainText('OpenAI');
  await expect(page.getByTestId('sudex-model-popover')).not.toContainText('Anthropic');
  await page.keyboard.press('Escape');

  await page.getByTestId('sudex-context-usage').click();
  await page.getByTestId('sudex-context-preset-475K').click();
  await expect(usagePop).toContainText('475,000 tok');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sudex-context-usage')).toContainText('475K');

  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('开启对话后验证上下文上限锁定与三种分叉方式');
  await composer.press('Enter');
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);

  await page.getByTestId('sudex-context-usage').click();
  await expect(page.getByTestId('sudex-usage-popover')).toContainText('对话开启后已锁定');
  await expect(page.getByTestId('sudex-thread-context-window-input')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // 5. Open assistant 3-mode Fork popover and execute SummarySeed fork without redundant toast popup
  await page.getByTestId('sudex-fork-turn-btn').last().click();
  const forkPop = page.getByTestId('sudex-fork-popover');
  await expect(forkPop).toBeVisible();
  await expect(page.getByTestId('sudex-fork-mode-inclusive')).toBeVisible();
  await expect(page.getByTestId('sudex-fork-mode-retry')).toBeVisible();
  await page.getByTestId('sudex-fork-mode-summary').click();
  await expect(page.locator('.sudex-header-title')).toContainText('摘要分叉');
  await expect(page.getByText('已从该轮次创建新分叉会话')).toHaveCount(0);
  await assertNoHorizontalOverflow(page);
});
