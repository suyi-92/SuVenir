import { expect, test } from '@playwright/test';

const WS_URL = '/?mock=1&streamDelay=10&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex';

test.describe('SuDex Batch 7 command palette, in-thread find, code apply & usage cost', () => {
  test('Ctrl+K global command palette filters & executes theme/approval/workflow actions via keyboard', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);
    await page.getByTestId('sudex-new-thread-btn').click();

    // Open Command Palette via Ctrl+K
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('sudex-command-palette');
    await expect(palette).toBeVisible();
    const paletteInput = page.getByTestId('sudex-command-palette-input');
    await expect(paletteInput).toBeFocused();

    // Filter to `规划只读模式` and execute via Enter
    await paletteInput.fill('规划只读模式');
    await expect(page.getByTestId('sudex-command-palette-item-approval-planOnly')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.getByTestId('sudex-approval-mode-selector')).toContainText('规划模式');

    // Open via header button, filter to Dark theme, and execute
    await page.getByTestId('sudex-command-palette-trigger').click();
    await expect(palette).toBeVisible();
    await paletteInput.fill('深色主题');
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    await expect(page.locator('[data-sukit-mode="dark"]')).toHaveCount(1);

    // Switch back to ConfirmWrites via Ctrl+K
    await page.keyboard.press('Control+k');
    await paletteInput.fill('请求批准');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('sudex-approval-mode-selector')).toContainText('请求批准');
  });

  test('Ctrl+F in-thread find bar locates text inside collapsed process groups and auto-expands them', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);
    await page.getByTestId('sudex-new-thread-btn').click();

    const composer = page.getByTestId('sudex-composer-input');
    await composer.fill('排查多步链路 [multi-step]');
    await page.getByTestId('sudex-send-btn').click();

    await expect(page.getByTestId('sudex-transcript')).toContainText('多步排查结论');
    // Read-only process group collapses automatically upon completion
    const procGroup = page.getByTestId('sudex-turn-process-group').first();
    await expect(procGroup).toHaveAttribute('data-open', 'false');

    // Press Ctrl+F and search for `SuDexPanel.tsx`, which only appears inside the collapsed `file_read` action!
    await page.keyboard.press('Control+f');
    const findBar = page.getByTestId('sudex-thread-find-bar');
    await expect(findBar).toBeVisible();
    const findInput = page.getByTestId('sudex-thread-find-input');
    await expect(findInput).toBeFocused();

    await findInput.fill('SuDexPanel.tsx');
    await expect(page.getByTestId('sudex-thread-find-count')).toContainText('1 /');
    // Process group automatically opens so the matched action item is visible!
    await expect(procGroup).toHaveAttribute('data-open', 'true');

    // Escape closes the find bar
    await page.keyboard.press('Escape');
    await expect(findBar).toBeHidden();
  });

  test('fenced code block 预览并应用 opens Diff confirmation drawer, writes atomically, and supports revert', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);
    await page.getByTestId('sudex-new-thread-btn').click();

    const composer = page.getByTestId('sudex-composer-input');
    await composer.fill('请给出状态栏增强代码块 [code-apply]');
    await page.getByTestId('sudex-send-btn').click();

    const applyBtn = page.getByTestId('sudex-codeblock-apply-btn');
    await expect(applyBtn).toBeVisible();
    await applyBtn.click();

    // Right drawer opens on `应用预览` with Unified/Split toggle and confirm button
    const previewCard = page.getByTestId('sudex-code-apply-preview-card');
    await expect(previewCard).toBeVisible();
    await expect(previewCard).toContainText('src/App.tsx');
    await expect(previewCard).toContainText('覆盖更新');

    // Confirm writing to workspace file
    await page.getByTestId('sudex-confirm-code-apply-btn').click();

    // Switches to `按文件净变更` tab showing `src/App.tsx` and supports 1-click file revert
    const netCard = page.locator('[data-testid="sudex-net-diff-card"][data-filepath="src/App.tsx"]');
    await expect(netCard).toBeVisible();
    await netCard.getByTestId('sudex-revert-file-btn').click();
    await expect(netCard).toHaveCount(0);
  });

  test('usage popover displays estimated cost & KV cache savings, and Settings supports costMultiplier', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);

    // Seeded thread (`thread-seed-cert`) already has Anthropic usage with 80% cache hit
    await expect(page.getByTestId('sudex-turn-cost-pill').first()).toContainText('约 $');

    await page.getByTestId('sudex-context-usage').click();
    const costCard = page.getByTestId('sudex-usage-cost-card');
    await expect(costCard).toBeVisible();
    await expect(page.getByTestId('sudex-usage-estimated-cost')).toContainText('$');
    await expect(page.getByTestId('sudex-usage-cache-saved')).toContainText('省 $');
    await expect(page.getByTestId('sudex-usage-cache-saved')).toContainText('80%');

    // Open Settings -> Models -> Compat section -> verify `sudex-compat-cost-multiplier` input
    await page.keyboard.press('Control+,');
    await expect(page.getByTestId('sudex-settings-view')).toBeVisible();
    await page.getByTestId('sudex-provider-compat-section').getByRole('button').first().click();
    const multInput = page.getByTestId('sudex-compat-cost-multiplier');
    await expect(multInput).toBeVisible();
    await multInput.fill('0.5');
    await page.getByTestId('sudex-save-provider-btn').click();
    await expect(page.getByTestId('sudex-settings-feedback')).toContainText('已保存');
  });
});
