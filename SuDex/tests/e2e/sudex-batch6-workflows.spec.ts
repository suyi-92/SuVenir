import { expect, test } from '@playwright/test';

const WS_URL = '/?mock=1&streamDelay=10&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex';

test.describe('SuDex Batch 6 delivery workflows & controls', () => {
  test('isolated worktree dirty git review, secret protection, scoped commit, and merge-back', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);
    await page.getByTestId('sudex-rail-group-new-SuDex').click();

    // Toggle isolated Git Worktree before starting thread
    const isolateBtn = page.getByTestId('sudex-isolate-worktree-btn');
    await expect(isolateBtn).toBeVisible();
    await isolateBtn.click();

    const composer = page.getByTestId('sudex-composer-input');
    await composer.fill('生成工作树多文件改动 [git-dirty]');
    await page.getByTestId('sudex-send-btn').click();

    // Header shows clickable `sudex/*` worktree badge
    const wtBadge = page.getByTestId('sudex-worktree-badge');
    await expect(wtBadge).toBeVisible();
    await expect(wtBadge).toContainText('sudex/');

    // Wait for turn reply to finish
    await expect(page.getByTestId('sudex-transcript')).toContainText('Git 工作树');

    // Click worktree badge to open ChangesDrawer directly on the `git` tab
    await wtBadge.click();
    const gitPane = page.getByTestId('sudex-git-worktree-pane');
    await expect(gitPane).toBeVisible();
    await expect(page.getByTestId('sudex-worktree-merge-card')).toBeVisible();

    // `.env.local` must be displayed with secret lock protection and its checkbox disabled
    const envCard = page.locator(
      '[data-testid="sudex-git-file-card"][data-filepath=".env.local"]',
    );
    await expect(envCard).toBeVisible();
    await expect(envCard).toContainText('敏感文件保护');
    await expect(envCard.getByRole('checkbox')).toBeDisabled();

    // Draft Chinese commit message with 1 click and commit committable files
    await page.getByTestId('sudex-git-draft-msg-btn').click();
    const commitInput = page.getByTestId('sudex-git-commit-input');
    await expect(commitInput).toHaveValue(/^【/);
    await page.getByTestId('sudex-git-commit-btn').click();

    // Merge isolated worktree back to `main` and verify `sudex-worktree-badge` disappears
    const mergeBtn = page.getByTestId('sudex-merge-worktree-btn');
    await expect(mergeBtn).toBeEnabled();
    await mergeBtn.click();

    await expect(wtBadge).toBeHidden();
    await expect(page.getByTestId('sudex-transcript')).toContainText('回收临时 Worktree');
  });

  test('$skill autocomplete chip, /review built-in command, and custom /preset slash command', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);
    await page.getByTestId('sudex-rail-group-new-SuDex').click();
    const composer = page.getByTestId('sudex-composer-input');

    // Type `/` to inspect built-in `/review`, `/init`, and `/preset:*` commands
    await composer.fill('/');
    const slashPopup = page.getByTestId('sudex-slash-popup');
    await expect(slashPopup).toBeVisible();
    await expect(page.getByTestId('sudex-slash-item-review')).toBeVisible();
    await expect(page.getByTestId('sudex-slash-item-init')).toBeVisible();
    await expect(
      slashPopup.locator('[data-testid^="sudex-slash-item-preset-"]').first(),
    ).toBeVisible();

    const customCommand = page.getByTestId('sudex-slash-item-Fix-Issue');
    await expect(customCommand).toContainText('修复指定问题');
    await customCommand.click();
    await expect(composer).toHaveValue('/Fix-Issue ');
    await composer.fill('/fix-i');
    await composer.press('Enter');
    await expect(composer).toHaveValue('/Fix-Issue ');
    await composer.fill('/fix-issue #42');
    await page.getByTestId('sudex-send-btn').click();
    await expect(page.getByTestId('sudex-transcript')).toContainText('/fix-issue #42');
    await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);

    // Clear and type `$` to trigger `$skill` autocomplete popup and pin `sukit-ui`
    await composer.fill('$');
    const skillPopup = page.getByTestId('sudex-skill-popup');
    await expect(skillPopup).toBeVisible();
    await page.getByTestId('sudex-skill-item-sukit-ui').click();

    const skillChip = page.getByTestId('sudex-pinned-skill-chip');
    await expect(skillChip).toBeVisible();
    await expect(skillChip).toContainText('$sukit-ui');

    // Run `/review` with pinned `$sukit-ui`
    await composer.fill('/review 核查高频状态刷新');
    await page.getByTestId('sudex-send-btn').click();

    await expect(page.getByTestId('sudex-user-context-pill')).toContainText('/review');
    await expect(page.getByTestId('sudex-user-context-pill')).toContainText('$sukit-ui');
    await expect(page.getByTestId('sudex-transcript')).toContainText('代码审查结论');
    await expect(page.getByTestId('sudex-transcript')).toContainText('已在首轮直接注入技能规范');
  });

  test('Settings General prefix allowlist safety validation & InspectorRail background process controls', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto(WS_URL);
    await page.getByTestId('sudex-rail-group-new-SuDex').click();

    // Open Settings via Ctrl+, and switch to `常规`
    await page.keyboard.press('Control+,');
    await expect(page.getByTestId('sudex-settings-view')).toBeVisible();
    await page.getByTestId('sudex-settings-nav-general').click();

    const prefixCard = page.getByTestId('sudex-allowed-prefixes-card');
    await expect(prefixCard).toBeVisible();

    // Unsafe chained command must be rejected with visible error notice
    const prefixInput = page.getByTestId('sudex-prefix-input');
    await prefixInput.fill('cargo test && whoami');
    await page.getByTestId('sudex-prefix-add-btn').click();
    await expect(page.getByTestId('sudex-prefix-error')).toContainText('安全拦截');

    // Valid command normalizes to `cargo test` pill and can be removed
    await prefixInput.fill('cargo test --workspace');
    await page.getByTestId('sudex-prefix-add-btn').click();
    const pill = page.getByTestId('sudex-allowed-prefix-pill');
    await expect(pill).toContainText('cargo test');
    await page.getByTestId('sudex-remove-prefix-cargo test').click();
    await expect(pill).toHaveCount(0);

    // Return to chat and start a managed background process `[bg-dev]`
    await page.getByTestId('sudex-back-to-chat').click();
    const composer = page.getByTestId('sudex-composer-input');
    await composer.fill('启动开发预览服务 [bg-dev]');
    await page.getByTestId('sudex-send-btn').click();

    const bgSection = page.getByTestId('sudex-inspector-bg-section');
    await expect(bgSection).toBeVisible();
    await expect(page.getByTestId('sudex-inspector-bg-summary')).toContainText('1 运行中');

    // Click background process row to view terminal output log in drawer, then close drawer & stop it
    await bgSection.locator('[data-testid^="sudex-bg-open-"]').first().click();
    await expect(page.getByTestId('sudex-changes-drawer')).toContainText('5190');
    await page.getByRole('button', { name: '关闭变更抽屉' }).click();

    await bgSection.locator('[data-testid^="sudex-bg-stop-btn-"]').first().click();
    await expect(page.getByTestId('sudex-inspector-bg-summary')).toContainText('已结束');
  });

  test('cross-thread pending approval banner & background unread dot work end-to-end', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto('/?mock=1&streamDelay=60&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');
    await page.getByTestId('sudex-new-thread-btn').click();

    // Start a multi-step background turn in Thread B, then immediately switch away so it completes in the background
    const composer = page.getByTestId('sudex-composer-input');
    await composer.fill('后台多步分析任务 [multi-step]');
    await page.getByTestId('sudex-send-btn').click();
    await page.getByTestId('sudex-new-thread-btn').click();

    // Wait for background Thread B to finish -> `sudex-rail-unread-dot` appears!
    await expect(page.getByTestId('sudex-rail-unread-dot')).toBeVisible({ timeout: 8000 });

    // Start a coding turn in Thread A that pauses on inline approval
    await composer.fill('重构延迟徽章组件 [coding]');
    await page.getByTestId('sudex-send-btn').click();
    await expect(page.getByTestId('sudex-approval-card')).toBeVisible();

    // Switch to a brand new draft session -> cross-thread approval banner must appear!
    await page.getByTestId('sudex-new-thread-btn').click();
    const banner = page.getByTestId('sudex-cross-thread-approval-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('正在等待审批确认');

    // Click `前往处理` to jump back to Thread A's approval card
    await page.getByTestId('sudex-cross-thread-approval-jump').click();
    await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
    await expect(banner).toBeHidden();
  });
});
