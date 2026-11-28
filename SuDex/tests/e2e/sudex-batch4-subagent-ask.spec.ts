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

test('Batch 4: parallel read-only subagents in right-rail inspector & structured ask_user multi-question card', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1320, height: 840 });
  await page.goto('/?streamDelay=40&workspace=D%3A%5CSuMeshing%5CSuVenir%5CSuDex');

  await page.getByTestId('sudex-new-thread-btn').click();
  const composer = page.getByTestId('sudex-composer-input');

  // 1. Trigger combined parallel subagents (`explore` + `review`) + structured `ask_user` prompt
  await composer.fill('[subagent] [ask] 请并行调研缓存链路并向我确认关键选项');
  await composer.press('Enter');

  // 2. Structured `ask_user` card appears and pauses the turn cleanly
  const askCard = page.getByTestId('sudex-ask-user-card');
  await expect(askCard).toBeVisible({ timeout: 10_000 });
  await expect(askCard).toContainText('确认第四批架构细节');
  await expect(askCard).toContainText('共 2 题');

  // Right-rail inspector already reflects the 2 completed subagents (`探索` + `审查`)
  const subSummary = page.getByTestId('sudex-inspector-subagent-summary');
  await expect(subSummary).toContainText('2 完成');
  await expect(page.getByTestId('sudex-subagent-row-explore')).toContainText('梳理上下文编译与缓存链路');
  await expect(page.getByTestId('sudex-subagent-row-review')).toContainText('审查审批门禁与并发边界');

  await assertZeroOverflow(page);

  // 3. Select options across single-select & multi-select questions + enter custom note
  await expect(page.getByTestId('sudex-ask-opt-0-0')).toHaveAttribute('data-selected', 'true');
  await page.getByTestId('sudex-ask-opt-1-0').click();
  await page.getByTestId('sudex-ask-opt-1-1').click();
  await page.getByTestId('sudex-ask-custom-0').fill('兼容 CodexExecutor 中转');

  await page.getByTestId('sudex-ask-submit-btn').click();

  // 4. Card transitions into compact receipt and turn finishes with cache telemetry
  const receipt = page.getByTestId('sudex-ask-user-receipt');
  await expect(receipt).toBeVisible({ timeout: 10_000 });
  await expect(receipt).toContainText('已确认选项');
  await expect(receipt).toContainText('自动剥离并重试（推荐）');
  await expect(receipt).toContainText('兼容 CodexExecutor 中转');

  await expect(page.getByTestId('sudex-stop-btn')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByTestId('sudex-transcript')).toContainText('已收到你的确认');
  await expect(page.getByTestId('sudex-assistant-telemetry').last()).toContainText('缓存命中');

  // 5. Clicking the `审查` subagent row in the right-rail unfolds both TurnProcessGroup and ActionItemRow!
  await page.getByTestId('sudex-subagent-row-review').click();
  await expect(page.getByTestId('sudex-action-output').last()).toContainText(
    '子智能体报告（审查 · 审查审批门禁与并发边界）',
  );

  await assertZeroOverflow(page);
});
