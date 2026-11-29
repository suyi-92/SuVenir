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

test('Battle 2 wide mode: workspace-grouped rail, auto-switch & missing-dir read-only fallback, streaming command auto-expand, /compact, @file, paste/pick image, and safe undo', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    '/?streamDelay=60&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuTerm&seedMissingWorkspace=1',
  );

  // Explicitly select the project draft; switching scope preserves the established group order.
  const railList = page.getByTestId('sudex-rail-list');
  await expect(railList).toBeVisible();
  const groups = railList.locator('section.sudex-rail-group');
  await expect(groups).toHaveCount(3);
  const labels = () => groups.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-workspace-label')));
  const before = await labels();
  await page.getByTestId('sudex-rail-group-new-SuTerm').click();
  await expect(railList.locator('[data-active-workspace="true"]')).toHaveAttribute('data-workspace-label', 'SuTerm');
  expect(await labels()).toEqual(before);
  await expect(page.getByTestId('sudex-rail-group-general')).toContainText('最近');

  // Clicking a thread in SuDex automatically switches bound workspace to SuDex
  await page.getByTestId('sudex-rail-thread-thread-seed-lock').click();
  await expect(
    railList.locator('section.sudex-rail-group[data-workspace-label="SuDex"]'),
  ).toHaveAttribute('data-active-workspace', 'true');

  // Clicking a thread whose workspace directory no longer exists shows gentle toast & opens read-only history
  await page.getByTestId('sudex-rail-thread-thread-seed-missing').click();
  await expect(page.locator('.sudex-item-assistant').first()).toContainText('只读查阅');
  await expect(
    railList.locator('section.sudex-rail-group[data-workspace-label="ArchivedRepo"]'),
  ).toHaveAttribute('data-active-workspace', 'true');

  // Create a fresh thread inside SuDex group via group '+' button
  await page.getByTestId('sudex-rail-group-new-SuDex').click();
  await assertZeroOverflow(page);

  // 2. Streaming command output: [cmd-stream] auto-expands output pane while running and restores collapsible after exit
  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('[cmd-stream] 流式命令输出验证');
  await composer.press('Enter');

  // Output pane becomes visible automatically while command_run is streaming!
  const cmdOutput = page.getByTestId('sudex-action-output').first();
  await expect(cmdOutput).toBeVisible();
  await expect(cmdOutput).toContainText('[1/3] 正在编译 sudex-runtime...');

  // Wait for turn completion -> assistant summary arrives, and command_run reverts to collapsible closed state
  await expect(page.locator('.sudex-item-assistant').first()).toContainText('命令实时流式执行完成');
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);
  await expect(page.getByTestId('sudex-action-output')).toHaveCount(0);
  // Clicking the action row expands it again to inspect complete output
  await page.getByTestId('sudex-action-row').first().getByRole('button').first().click();
  await expect(page.getByTestId('sudex-action-output').first()).toContainText('全部 42 项检查通过');
  await assertZeroOverflow(page);

  // 3. Context usage indicator + '/' slash command menu + lossless /compact
  const ctxIndicator = page.getByTestId('sudex-context-usage');
  await expect(ctxIndicator).toBeVisible();
  await expect(ctxIndicator).toContainText('上下文');

  await composer.fill('/');
  const slashPopup = page.getByTestId('sudex-slash-popup');
  await expect(slashPopup).toBeVisible();
  await expect(page.getByTestId('sudex-slash-item-compact')).toBeVisible();
  await expect(page.getByTestId('sudex-slash-item-new')).toBeVisible();
  await expect(page.getByTestId('sudex-slash-item-clear')).toBeVisible();

  await page.getByTestId('sudex-slash-item-compact').click();
  await expect(page.locator('.sudex-notice-text').last()).toContainText('已压缩此前');
  // Lossless history: original user prompt is STILL visible in transcript!
  await expect(page.locator('.sudex-user-bubble').first()).toContainText('[cmd-stream]');
  await assertZeroOverflow(page);

  // 4. @file mention autocomplete + '+' menu image attach + clipboard paste + non-vision info Notice
  await composer.fill('请结合 @SuDexPanel');
  const mentionPopup = page.getByTestId('sudex-mention-popup');
  await expect(mentionPopup).toBeVisible();
  await expect(page.getByTestId('sudex-mention-item-0')).toContainText('SuDexPanel.tsx');
  await composer.press('Enter');

  await expect(page.getByTestId('sudex-ref-file-chip').first()).toContainText(
    '@packages/ui/src/SuDexPanel.tsx',
  );

  // Pick image via '+' menu (zero raw <input type="file">)
  await page.getByTestId('sudex-attach-menu').click();
  await page.getByRole('menuitem', { name: /附加图片/ }).click();
  await expect(page.getByTestId('sudex-pending-images')).toContainText('screenshot-demo.png');

  // Switch to DeepSeek V3 (supportsVision: false, supportsReasoning: false) -> gentle non-blocking info Notice appears & reasoning selector hides automatically
  await page.getByTestId('sudex-model-selector').click();
  await page.getByRole('menuitem', { name: /DeepSeek V3/ }).click();
  await expect(page.getByTestId('sudex-reasoning-selector')).toHaveCount(0);
  await expect(page.getByTestId('sudex-vision-hint')).toBeVisible();
  await expect(page.getByTestId('sudex-vision-hint')).toContainText('不支持识图');

  // Paste a PNG image via clipboard event on TextArea -> second image chip appears
  await composer.evaluate((el) => {
    const pngBytes = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      ),
      (c) => c.charCodeAt(0),
    );
    const file = new File([pngBytes], 'pasted-clip.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(ev);
  });
  await expect(page.getByTestId('sudex-pending-images')).toContainText('pasted-clip.png');

  // Send multimodal + @file turn -> chips clear, user bubble shows @file badge + thumbnails
  await composer.fill('检查界面与文件');
  await composer.press('Enter');
  await expect(page.getByTestId('sudex-user-attachments').last()).toBeVisible();
  await expect(page.getByTestId('sudex-user-ref-files').last()).toContainText(
    '@packages/ui/src/SuDexPanel.tsx',
  );
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);

  // 5. Safe per-edit undo: approve [coding] edit -> expand edit Action -> click "撤销修改" -> "已撤销" badge
  await composer.fill('[coding] 修改 SessionLatencyHint 后测试撤销');
  await composer.press('Enter');
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
  await page.getByTestId('sudex-approve-once-btn').click();
  await expect(page.getByTestId('sudex-approval-card')).toHaveCount(0);
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);

  await page.getByTestId('sudex-turn-process-toggle').last().click();
  await page.getByText(/已完成 · 修改文件 src\/SessionLatencyHint\.tsx/).click();
  const undoBtn = page.getByTestId('sudex-undo-edit-btn');
  await expect(undoBtn).toBeVisible();
  await undoBtn.click();

  await expect(page.getByTestId('sudex-action-undone-badge')).toBeVisible();
  await expect(page.getByTestId('sudex-undo-edit-btn')).toHaveCount(0);
  await expect(page.locator('.sudex-notice-text').last()).toContainText('已撤销');

  // Toggle dark theme and assert zero horizontal overflow
  await page.getByTestId('sudex-theme-toggle').getByRole('button').click();
  await assertZeroOverflow(page);

  // Check History view displays project badges
  await page.getByTestId('sudex-history-btn').click();
  await expect(page.getByTestId('sudex-history-view')).toContainText('SuDex');
  await assertZeroOverflow(page);
});

test('Battle 2 360x760 narrow sidebar mode: @file popup, /compact popup, image chip, and zero horizontal overflow in light & dark themes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/?mode=sidebar&streamDelay=20&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuTerm');

  await expect(page.getByTestId('sudex-sidebar-frame')).toBeVisible();
  await expect(page.getByTestId('sudex-context-usage')).toBeVisible();
  await assertZeroOverflow(page);

  await page.getByTestId('sudex-workspace-trigger').click();
  await page.getByTestId('sudex-workspace-pick-btn').click();
  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('/');
  await expect(page.getByTestId('sudex-slash-popup')).toBeVisible();
  await assertZeroOverflow(page);

  await composer.fill('@runtime');
  await expect(page.getByTestId('sudex-mention-popup')).toBeVisible();
  await composer.press('Enter');
  await expect(page.getByTestId('sudex-ref-file-chip').first()).toBeVisible();
  await assertZeroOverflow(page);

  await page.getByTestId('sudex-attach-menu').click();
  await page.getByRole('menuitem', { name: /附加图片/ }).click();
  await expect(page.getByTestId('sudex-pending-images')).toBeVisible();
  await assertZeroOverflow(page);

  // Toggle dark theme in 360px mode
  await page.getByTestId('sudex-theme-toggle').getByRole('button').click();
  await assertZeroOverflow(page);
});

test('Battle 2 failed turn retry preserves original @file & image without mixing composer draft attachments', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?streamDelay=15&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');

  await page.getByTestId('sudex-rail-group-new-SuDex').click();
  const composer = page.getByTestId('sudex-composer-input');

  // Attach @SuDexPanel + image and trigger a failed turn ([fail-once])
  await composer.fill('@SuDexPanel');
  await expect(page.getByTestId('sudex-mention-popup')).toBeVisible();
  await composer.press('Enter');
  await expect(page.getByTestId('sudex-ref-file-chip').first()).toContainText(
    '@packages/ui/src/SuDexPanel.tsx',
  );

  await page.getByTestId('sudex-attach-menu').click();
  await page.getByRole('menuitem', { name: /附加图片/ }).click();
  await expect(page.getByTestId('sudex-pending-images')).toContainText('screenshot-demo.png');

  await composer.fill('[fail-once] 带附件与引用的失败轮次测试');
  await composer.press('Enter');

  // Failed turn surfaces Retry button
  const retryBtn = page.getByTestId('sudex-retry-turn-btn');
  await expect(retryBtn).toBeVisible();

  // Now stage UNRELATED unsent draft text + a DIFFERENT @file in composer before clicking Retry!
  await composer.fill('@context');
  await expect(page.getByTestId('sudex-mention-popup')).toBeVisible();
  await composer.press('Enter');
  await expect(page.getByTestId('sudex-ref-file-chip').first()).toContainText('context.rs');
  await composer.fill('我新写的草稿，绝不能串入重试');

  // Click Retry -> succeeds with original @SuDexPanel.tsx + screenshot-demo.png, NOT context.rs!
  await retryBtn.click();
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);
  await expect(page.getByTestId('sudex-retry-turn-btn')).toHaveCount(0);

  // Latest user bubble carries original @SuDexPanel.tsx and image, does NOT contain context.rs
  const lastRefFiles = page.getByTestId('sudex-user-ref-files').last();
  await expect(lastRefFiles).toContainText('@packages/ui/src/SuDexPanel.tsx');
  await expect(lastRefFiles).not.toContainText('context.rs');
  await expect(page.getByTestId('sudex-user-attachments').last()).toContainText(
    'screenshot-demo.png',
  );

  // User's active composer draft AND composer's @context.rs chip remain completely untouched!
  await expect(composer).toHaveValue('我新写的草稿，绝不能串入重试');
  await expect(page.getByTestId('sudex-ref-file-chip').first()).toContainText('context.rs');
  await assertZeroOverflow(page);
});

test('切换项目会话时，文件与斜杠补全跟随会话，即使另一项目仍在等待审批', async ({ page }) => {
  await page.setViewportSize({ width: 1320, height: 840 });
  await page.goto('/?mock=1&streamDelay=10&workspace=D%3A%5Cfixtures%5CProjectA');
  await page.getByTestId('sudex-rail-group-new-ProjectA').click();
  const input = page.getByTestId('sudex-composer-input');
  async function checkCatalog(command: string, other: string) {
    await input.fill('@.claude/commands/');
    const mentions = page.getByTestId('sudex-mention-popup');
    await expect(mentions).toContainText(`${command}.md`);
    await expect(mentions).not.toContainText(`${other}.md`);
    await input.fill('/');
    await expect(page.getByTestId(`sudex-slash-item-${command}`)).toBeVisible();
    await expect(page.getByTestId(`sudex-slash-item-${other}`)).toHaveCount(0);
  }

  await checkCatalog('check-projecta', 'Fix-Issue');
  await input.fill('[coding] 保持项目 A 的审批等待');
  await page.getByTestId('sudex-send-btn').click();
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
  await page.getByTestId('sudex-rail-thread-thread-seed-lock').click();
  await expect(page.locator('.sudex-header-breadcrumb-ws')).toHaveText('SuDex');
  await checkCatalog('Fix-Issue', 'check-projecta');
  await expect(page.locator('section.sudex-rail-group[data-active-workspace="true"]'))
    .toHaveAttribute('data-workspace-label', 'SuDex');

  await page.getByTestId('sudex-activity-skills').click();
  const toggle = page.getByTestId('sudex-skill-row-project:mesh-check').getByRole('switch');
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId('sudex-workspace-commands')).toContainText('/Fix-Issue');
  await page.getByTestId('sudex-customize-tab-mcp').click();
  await page.getByTestId('sudex-mcp-import-codex-btn').click();
  await expect(page.getByTestId('sudex-mcp-server-row-codex-github-docs')).toContainText('已禁用');
});

test('待审批期间可从侧栏并发发送项目草稿与通用草稿', async ({ page }) => {
  await page.setViewportSize({ width: 1320, height: 840 });
  await page.goto('/?mock=1&streamDelay=10&workspace=D%3A%5Cfixtures%5CProjectA');
  await page.getByTestId('sudex-rail-group-new-ProjectA').click();
  const input = page.getByTestId('sudex-composer-input');
  const send = page.getByTestId('sudex-send-btn');
  const hero = page.getByTestId('sudex-hero-project-selector');
  await input.fill('[coding] 保持 A 待审批');
  await send.click();
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();

  await page.getByTestId('sudex-rail-group-new-SuDex').click();
  await expect(hero).toHaveText('SuDex');
  await input.fill('/');
  await expect(page.getByTestId('sudex-slash-item-Fix-Issue')).toBeVisible();
  await input.fill('项目 B 并发提问');
  await send.click();
  await expect(page.locator('.sudex-item-user').last()).toContainText('项目 B 并发提问');
  await expect(page.locator('.sudex-header-breadcrumb-ws')).toHaveText('SuDex');
  await page.getByTestId('sudex-new-thread-btn').click();
  await expect(hero).toHaveText('SuDex');
  await hero.click();
  await page.getByText('不关联项目（通用对话）', { exact: true }).click();
  await expect(hero).toHaveText('选择项目目录');
  await page.getByTestId('sudex-rail-group-new-general').click();
  await input.fill('/');
  await expect(page.getByTestId('sudex-slash-item-commit')).toBeVisible();
  await expect(page.getByTestId('sudex-slash-item-check-projecta')).toHaveCount(0);
  await expect(page.getByTestId('sudex-slash-item-Fix-Issue')).toHaveCount(0);
  await input.fill('通用会话并发提问');
  await send.click();
  await expect(page.getByTestId('sudex-rail-group-general')).toContainText('通用会话并发提问');
  await expect(page.getByTestId('sudex-cross-thread-approval-banner')).toBeVisible();
  await page.getByTestId('sudex-cross-thread-approval-jump').click();
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
});

test('待审批期间从历史会话新建继承其目录，添加项目立即进入草稿', async ({ page }) => {
  await page.setViewportSize({ width: 1320, height: 840 });
  await page.goto('/?mock=1&streamDelay=10&workspace=D%3A%5Cfixtures%5CProjectA');
  await page.getByTestId('sudex-rail-group-new-ProjectA').click();
  const input = page.getByTestId('sudex-composer-input');
  await input.fill('[coding] 项目 A 等待审批');
  await page.getByTestId('sudex-send-btn').click();
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();

  const projectB = page.getByTestId('sudex-rail-thread-thread-seed-lock');
  const general = page.getByTestId('sudex-rail-thread-thread-seed-cert');
  const picker = page.getByTestId('sudex-workspace-trigger');
  const hero = page.getByTestId('sudex-hero-project-selector');
  const activeGroup = page.locator('section.sudex-rail-group[data-active-workspace="true"]');
  await projectB.click();
  await expect(activeGroup).toHaveAttribute('data-workspace-label', 'SuDex');
  await page.getByTestId('sudex-rail-filter-btn').click();
  await expect(general).toHaveCount(0);
  await page.getByTestId('sudex-rail-filter-btn').click();

  await page.getByRole('button', { name: '收起侧栏', exact: true }).click();
  await expect(picker).toHaveText('项目 · SuDex');
  await page.locator('.sudex-panel-header').getByTestId('sudex-new-thread-btn').click();
  await expect(hero).toHaveText('SuDex');
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click();

  await projectB.click();
  await picker.click();
  const path = page.getByTestId('sudex-workspace-input');
  await expect(path).toHaveValue(/SuDex$/);
  await path.fill('D:\\__nonexistent__\\Missing');
  await page.getByTestId('sudex-workspace-save-btn').click();
  await expect(page.getByTestId('sudex-workspace-error')).toContainText('不存在');
  await path.fill('D:\\fixtures\\ProjectC');
  await page.getByTestId('sudex-workspace-save-btn').click();
  await expect(hero).toHaveText('ProjectC');
  await expect(activeGroup).toHaveAttribute('data-workspace-label', 'ProjectC');
  await expect(input).toBeFocused();
  await hero.click();
  await expect(page.getByRole('menuitem', { name: 'ProjectC', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await projectB.click();
  await input.fill('/new');
  await input.press('Enter');
  await expect(hero).toHaveText('SuDex');

  await projectB.click();
  await page.keyboard.press('Control+k');
  await page.getByTestId('sudex-command-palette-input').fill('Worktree');
  await page.getByTestId('sudex-command-palette-item-new-worktree-thread').click();
  await expect(hero).toHaveText('SuDex');
  await expect(page.getByTestId('sudex-isolate-worktree-btn')).toHaveAttribute('data-active', 'true');

  await general.click();
  await expect(picker).toHaveAccessibleName('添加项目文件夹');
  await page.getByTestId('sudex-new-thread-btn').click();
  await expect(hero).toHaveText('选择项目目录');
  await expect(activeGroup).toHaveCount(0);

  await projectB.click();
  await input.focus();
  await page.keyboard.press('Control+n');
  await expect(hero).toHaveText('SuDex');
  await page.getByTestId('sudex-cross-thread-approval-jump').click();
  await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
});

test('流式思考随正文收拢，连续命令在运行中和完成后均可逐条查看', async ({ page }) => {
  await page.goto('/?streamDelay=160');
  await page.getByTestId('sudex-new-thread-btn').first().click();
  const input = page.getByTestId('sudex-composer-input');
  await input.fill('[think] 核对计划');
  await input.press('Enter');
  const reasoning = page.getByTestId('sudex-reasoning-block').last();
  await expect(reasoning.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
  await expect(reasoning).toContainText('拆解问题边界');
  await expect(reasoning.getByRole('button')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0);

  await input.fill('[cmd-cluster] 验证命令束');
  await input.press('Enter');
  const cluster = page.getByTestId('sudex-command-cluster');
  await expect(cluster.getByRole('button', { name: '正在运行命令…' })).toBeVisible();
  const group = page.getByTestId('sudex-turn-process-group').last();
  const toggle = group.getByTestId('sudex-turn-process-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveText(/用时 (?:\d+分)?\d+秒 · 命令\/检查 2 次/);
  await expect(page.getByText('命令实时流式执行完成', { exact: false }).last()).toBeVisible();
  await toggle.click();
  await expect(group).toContainText('先检查项目，再运行测试。');
  await cluster.getByRole('button', { name: '运行了命令 (2)' }).click();
  const rows = cluster.getByTestId('sudex-action-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByRole('button')).toContainText('命令执行失败 · cargo check');
  await expect(rows.last().getByRole('button')).toContainText('cargo test --workspace');
  await rows.first().getByRole('button').click();
  await expect(rows.first().getByTestId('sudex-action-output')).toHaveText('error: missing fixture');
  await rows.last().getByRole('button').click();
  await expect(rows.last().getByTestId('sudex-action-output')).toContainText('全部 42 项检查通过');
});
