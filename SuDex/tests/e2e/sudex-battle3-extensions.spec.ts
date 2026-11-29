import { expect, test, type Page } from '@playwright/test';

async function assertZeroOverflow(page: Page) {
  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const shell = document.querySelector<HTMLElement>('.sudex-app-shell');
    const panel = document.querySelector<HTMLElement>('.sudex-panel');
    const settingsBody = document.querySelector<HTMLElement>('.sudex-settings-body');
    const transcript = document.querySelector<HTMLElement>('[data-testid="sudex-transcript"]');
    return {
      docOverflow: doc.scrollWidth - doc.clientWidth,
      shellOverflow: shell ? shell.scrollWidth - shell.clientWidth : 0,
      panelOverflow: panel ? panel.scrollWidth - panel.clientWidth : 0,
      settingsOverflow: settingsBody ? settingsBody.scrollWidth - settingsBody.clientWidth : 0,
      transcriptOverflow: transcript ? transcript.scrollWidth - transcript.clientWidth : 0,
    };
  });

  expect(metrics.docOverflow).toBeLessThanOrEqual(0);
  expect(metrics.shellOverflow).toBeLessThanOrEqual(0);
  expect(metrics.panelOverflow).toBeLessThanOrEqual(0);
  expect(metrics.settingsOverflow).toBeLessThanOrEqual(0);
  expect(metrics.transcriptOverflow).toBeLessThanOrEqual(0);
}

test('Battle 3 wide mode: dedicated Settings rail vs standalone Customize (Plugins/Skills) view, per-tool disable, Codex MCP import disabled by default, and mandatory MCP approval under WorkspaceAuto', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?streamDelay=15&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');

  await page.getByTestId('sudex-rail-thread-thread-seed-lock').click();
  await expect(page.locator('.sudex-header-breadcrumb-ws')).toHaveText('SuDex');

  // Open Settings and verify dedicated Settings sidebar (without mixing Plugins/Skills into Settings)
  await page.getByTestId('sudex-settings-btn').click();
  const settingsTabs = page.getByTestId('sudex-settings-tabs');
  await expect(settingsTabs).toBeVisible();
  await expect(settingsTabs.getByRole('tab', { name: /模型与 API/ })).toBeVisible();
  await expect(settingsTabs.getByRole('tab', { name: /常规/ })).toBeVisible();
  await expect(settingsTabs.getByRole('tab', { name: /外观/ })).toBeVisible();
  await expect(settingsTabs.getByRole('tab', { name: /个性化/ })).toBeVisible();
  await expect(settingsTabs.getByRole('tab', { name: /键盘快捷键/ })).toBeVisible();
  await expect(settingsTabs.getByRole('tab', { name: /MCP 工具|插件/ })).toHaveCount(0);
  await assertZeroOverflow(page);

  // 1. Prompts (个性化) in Settings: builtin presets read-only + create custom preset + activate + clear
  await settingsTabs.getByRole('tab', { name: /个性化/ }).click();
  await expect(page.getByTestId('sudex-prompts-tab-panel')).toBeVisible();
  await expect(page.getByTestId('sudex-prompt-row-builtin-default')).toBeVisible();
  await expect(page.getByTestId('sudex-prompt-delete-builtin-default')).toHaveCount(0);

  await page.getByTestId('sudex-prompt-name-input').fill('网格内核专审');
  await page.getByTestId('sudex-prompt-desc-input').fill('核查半边拓扑与数值精度');
  await page.getByTestId('sudex-prompt-content-input').fill('请优先排查浮点精度退化与并发竞态。');
  await page.getByTestId('sudex-prompt-save-btn').click();

  await expect(page.getByText('网格内核专审')).toBeVisible();
  const customRow = page.locator('.sudex-ext-card', { hasText: '网格内核专审' });
  await customRow.getByRole('button', { name: '启用' }).click();
  await expect(customRow).toContainText('使用中');

  await page.getByTestId('sudex-prompt-clear-active-btn').click();
  await expect(page.getByText('未附加预设')).toBeVisible();
  await assertZeroOverflow(page);

  // 2. Standalone Customize -> Skills: project rules badge + toggle skill on/off + refresh scan (shows ONLY Skills!)
  await page.getByTestId('sudex-activity-skills').click();
  await expect(page.getByTestId('sudex-customize-rail')).toBeVisible();
  await expect(page.getByTestId('sudex-skills-tab-panel')).toBeVisible();
  await expect(page.getByTestId('sudex-mcp-tab-panel')).toHaveCount(0);
  await expect(page.getByTestId('sudex-settings-view')).toHaveCount(0);
  await expect(page.getByTestId('sudex-project-rules-bar')).toContainText('AGENTS.md');

  const meshSkillRow = page.getByTestId('sudex-skill-row-project:mesh-check');
  await expect(meshSkillRow).toBeVisible();
  const meshToggle = meshSkillRow.getByRole('switch');
  await expect(meshToggle).toBeChecked();
  await meshToggle.click();
  await expect(meshToggle).not.toBeChecked();

  await page.getByTestId('sudex-skills-refresh-btn').click();
  await expect(meshToggle).not.toBeChecked();
  await assertZeroOverflow(page);

  const commands = page.getByTestId('sudex-workspace-commands');
  for (const text of ['/Fix-Issue', '项目 (.claude/commands)', '修复指定问题']) {
    await expect(commands).toContainText(text);
  }
  await page.keyboard.press('Control+k');
  const paletteInput = page.getByTestId('sudex-command-palette-input');
  await paletteInput.fill('fix-issue');
  await expect(page.getByTestId('sudex-command-palette')).toContainText('工作流与斜杠命令');
  await paletteInput.press('Enter');
  const commandDraft = page.getByTestId('sudex-composer-input');
  await expect(commandDraft).toHaveValue('/Fix-Issue ');
  await expect(commandDraft).toBeFocused();
  await page.keyboard.press('Control+k');
  await paletteInput.fill('/commit');
  await page.getByTestId('sudex-command-palette-item-workflow-commit').click();
  await expect(commandDraft).toHaveValue('/commit ');
  await commandDraft.fill('/comm');
  await expect(page.getByTestId('sudex-slash-item-commit')).toContainText('本地中文提交');
  await commandDraft.press('Tab');
  await expect(commandDraft).toHaveValue('/commit ');
  await page.getByTestId('sudex-activity-skills').click();

  // 3. Standalone Customize -> Plugins (MCP): shows ONLY Plugins! Import from Codex (defaults disabled), test Streamable HTTP server, disable individual tool
  await page.getByTestId('sudex-customize-tab-mcp').click();
  await expect(page.getByTestId('sudex-mcp-tab-panel')).toBeVisible();
  await expect(page.getByTestId('sudex-skills-tab-panel')).toHaveCount(0);
  await expect(page.getByTestId('sudex-settings-view')).toHaveCount(0);

  await page.getByTestId('sudex-mcp-import-codex-btn').click();
  const codexImportedRow = page.getByTestId('sudex-mcp-server-row-codex-github-docs');
  await expect(codexImportedRow).toBeVisible();
  await expect(codexImportedRow).toContainText('已禁用');
  await expect(page.getByTestId('sudex-mcp-feedback')).toContainText('默认禁用');

  // Switch back to seeded HTTP server, test & fetch tools, then uncheck purge_cache to disable it
  await page
    .getByTestId('sudex-mcp-server-row-docs-http')
    .getByRole('button', { name: /配置|编辑中/ })
    .click();
  await page.getByTestId('sudex-mcp-test-btn').click();
  await expect(page.getByTestId('sudex-mcp-feedback')).toContainText('连接成功');
  await expect(page.getByTestId('sudex-mcp-tools-list')).toBeVisible();

  // Verify toggling a tool checkbox does NOT clobber unsaved edits in other form fields
  const mcpNameInput = page.getByTestId('sudex-mcp-name-input');
  await mcpNameInput.fill('未保存的草稿名称');
  const purgeToolCheckbox = page
    .getByTestId('sudex-mcp-tool-purge_cache')
    .getByRole('checkbox');
  await expect(purgeToolCheckbox).toBeChecked();
  await purgeToolCheckbox.click();
  await expect(purgeToolCheckbox).not.toBeChecked();
  await expect(mcpNameInput).toHaveValue('未保存的草稿名称');
  await assertZeroOverflow(page);

  // Return to chat, switch to WorkspaceAuto, trigger [mcp] -> MUST STILL prompt inline approval card!
  await page.getByTestId('sudex-back-to-chat').click();
  await page.getByTestId('sudex-new-thread-btn').click();
  await page.getByTestId('sudex-approval-mode-selector').click();
  await page.getByTestId('sudex-approval-opt-workspaceAuto').click();

  const composer = page.getByTestId('sudex-composer-input');
  await composer.fill('[mcp] 检索工程规范');
  await composer.press('Enter');

  const approvalCard = page.getByTestId('sudex-approval-card');
  await expect(approvalCard).toBeVisible();
  await expect(approvalCard).toContainText('确认调用外部 MCP 工具');
  await expect(approvalCard).toContainText('mcp__docs-http__search_docs');

  await page.getByTestId('sudex-approve-once-btn').click();
  await expect(page.getByTestId('sudex-approval-card')).toHaveCount(0);
  await expect(page.locator('.sudex-item-assistant').last()).toContainText('mcp__docs-http__search_docs');
  await assertZeroOverflow(page);
});

test('Battle 3 360x760 narrow sidebar mode: 4-tab settings navigation and dark theme with zero horizontal overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/?mode=sidebar&streamDelay=15&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');

  await page.getByTestId('sudex-settings-btn').click();
  const settingsTabs = page.getByTestId('sudex-settings-tabs');
  await expect(settingsTabs).toBeVisible();
  await assertZeroOverflow(page);

  await settingsTabs.getByRole('tab', { name: /Skills/ }).click();
  await expect(page.getByTestId('sudex-skills-tab-panel')).toBeVisible();
  await assertZeroOverflow(page);

  await settingsTabs.getByRole('tab', { name: /提示词/ }).click();
  await expect(page.getByTestId('sudex-prompts-tab-panel')).toBeVisible();
  await assertZeroOverflow(page);

  await settingsTabs.getByRole('tab', { name: /MCP 工具/ }).click();
  await expect(page.getByTestId('sudex-mcp-tab-panel')).toBeVisible();
  await assertZeroOverflow(page);

  // Switch dark theme in 360px MCP settings view
  await page.getByTestId('sudex-theme-toggle').getByRole('button').click();
  await assertZeroOverflow(page);
});
