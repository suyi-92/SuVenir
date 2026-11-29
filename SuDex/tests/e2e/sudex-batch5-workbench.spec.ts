import { expect, test } from '@playwright/test';

test.describe('SuDex 第五批：Worktree 隔离、命令前缀白名单、并排 Diff 与安全沙箱产物预览', () => {
  test('1. 独立 Git Worktree 隔离开关：首轮自动挂载独立分支徽章，且左栏仍归属父项目分组', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto('/?mock=1&streamDelay=10&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');
    await page.getByTestId('sudex-rail-group-new-SuDex').click();

    const wtBtn = page.getByTestId('sudex-isolate-worktree-btn');
    await expect(wtBtn).toBeVisible();
    await expect(wtBtn).toContainText('独立分支');
    await wtBtn.click();
    await expect(wtBtn).toContainText('Worktree 隔离');

    const input = page.getByTestId('sudex-composer-input');
    await input.fill('在隔离分支检查上下文隔离逻辑');
    await page.getByTestId('sudex-send-btn').click();

    const wtBadge = page.getByTestId('sudex-worktree-badge');
    await expect(wtBadge).toBeVisible();
    await expect(wtBadge).toContainText('sudex/');

    // Header breadcrumb still displays parent project `SuDex` rather than `.sudex-worktrees`
    await expect(page.locator('.sudex-header-breadcrumb-ws')).toHaveText('SuDex');

    // Wait for turn completion and verify left rail shows compact WT badge under parent project
    await expect(page.getByTestId('sudex-rail-worktree-pill').first()).toBeVisible({
      timeout: 8000,
    });
  });

  test('2. 命令前缀白名单（execpolicy）：允许 `cargo test` 前缀后同项目免批放行，链式命令严格阻断自动放行', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1320, height: 840 });
    await page.goto('/?mock=1&streamDelay=10&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');
    await page.getByTestId('sudex-rail-group-new-SuDex').click();

    const input = page.getByTestId('sudex-composer-input');
    await input.fill('请运行测试 [cmd-prefix]');
    await page.getByTestId('sudex-send-btn').click();

    const prefixBtn = page.getByTestId('sudex-approve-prefix-btn');
    await expect(prefixBtn).toBeVisible();
    await expect(prefixBtn).toContainText('允许 `cargo test` 前缀');
    await prefixBtn.click();

    await expect(page.getByTestId('sudex-approval-receipt').first()).toContainText(
      '已加入前缀白名单',
    );
    await expect(page.getByTestId('sudex-transcript')).toContainText('18 项单元测试全部通过');

    // Second run with `cargo test --lib` auto-approves without prompting an approval card!
    await input.fill('再次运行测试 [cmd-prefix]');
    await page.getByTestId('sudex-send-btn').click();
    await expect(page.getByTestId('sudex-transcript')).toContainText(
      '已命中项目级命令前缀白名单（cargo test）免审批执行完毕',
    );

    // Chained command `cargo test --lib; Write-Output ...` MUST still prompt approval and NOT offer a prefix button!
    await input.fill('尝试链式命令 [cmd-chained]');
    await page.getByTestId('sudex-send-btn').click();
    await expect(page.getByTestId('sudex-approval-card')).toBeVisible();
    await expect(page.getByTestId('sudex-approve-prefix-btn')).toHaveCount(0);
    await page.getByTestId('sudex-approve-reject-btn').click();
  });

  test('3. 右侧抽屉「统一 / 并排」Split Diff 切换与 HTML 安全沙箱产物预览 + 代码语法高亮', async ({
    page,
  }) => {
    await page.goto('/?mock=1&streamDelay=10&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');

    const input = page.getByTestId('sudex-composer-input');
    await input.fill('执行多文件重构 [multi-edit]');
    await page.getByTestId('sudex-send-btn').click();
    await expect(page.getByTestId('sudex-transcript')).toContainText('已完成多文件迭代重构');

    // Open ChangesDrawer and switch from Unified to Split Diff
    await page.getByTestId('sudex-changes-drawer-toggle').click();
    const drawer = page.getByTestId('sudex-changes-drawer');
    await expect(drawer).toBeVisible();
    await drawer.getByRole('radio', { name: '并排' }).click();
    await expect(drawer.getByTestId('sudex-split-diff-view').first()).toBeVisible();
    await page.getByRole('button', { name: '关闭变更抽屉' }).click();

    // Generate HTML + Table + TypeScript artifacts
    await input.fill('生成状态卡片预览产物 [artifact-html]');
    await page.getByTestId('sudex-send-btn').click();
    await expect(page.getByTestId('sudex-highlighted-code-card').first()).toBeVisible();

    // Click HTML artifact in right InspectorRail -> opens sandboxed iframe preview
    const htmlArtifactBtn = page
      .getByTestId('sudex-inspector-rail')
      .getByRole('button', { name: /HTML 预览产物/ });
    await expect(htmlArtifactBtn).toBeVisible();
    await htmlArtifactBtn.click();

    const previewPane = page.getByTestId('sudex-artifact-preview-pane');
    await expect(previewPane).toBeVisible();
    const iframe = previewPane.getByTestId('sudex-artifact-sandbox-iframe');
    await expect(iframe).toBeVisible();
    await expect(iframe).toHaveAttribute('sandbox', '');

    // Toggle to Source view inside ArtifactPreviewPane
    await previewPane.getByRole('radio', { name: '源码' }).click();
    await expect(previewPane.getByTestId('sudex-highlighted-code-card')).toBeVisible();
  });
});
