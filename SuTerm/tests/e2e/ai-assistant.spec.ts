import { expect, test } from "@playwright/test";
import {
  activeBackendId,
  chooseTerminalAction,
  installSshMock,
  outputSsh,
  sshCalls,
  terminalShortcut,
} from "./ssh-fixture";

const host = {
  id: "assistant-fixture",
  name: "助手测试主机",
  address: "192.0.2.42",
  user: "tester",
  port: 22,
  group: "测试",
  note: "",
};

test("opens 360px SuDex drawer via workbench command, topbar button, and Ctrl+Shift+I with zero overflow or lingering pointer focus ring", async ({
  page,
}) => {
  await installSshMock(page);
  await page.addInitScript(
    h => localStorage.setItem("suterm.hosts.v1", JSON.stringify([h])),
    host,
  );
  await page.goto("/");

  const drawer = page.getByTestId("suterm-sudex-drawer");
  await expect(drawer).toHaveCount(0);

  // 1. Open from workbench command palette before any terminal session is opened
  await page.getByRole("button", { name: "工作台命令", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "工作台命令", exact: true });
  await palette.getByRole("combobox", { name: "搜索工作台命令" }).fill("SuDex 助手");
  await palette.getByRole("option", { name: "SuDex 助手", exact: true }).click();
  await expect(drawer).toBeVisible();

  const measureGeometry = () =>
    drawer.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const panel = el.querySelector<HTMLElement>(".sudex-panel")!;
      const transcript = el.querySelector<HTMLElement>('[data-testid="sudex-transcript"]')!;
      return {
        width: Math.round(rect.width),
        drawerOverflow: el.scrollWidth > el.clientWidth,
        panelOverflow: panel.scrollWidth > panel.clientWidth,
        transcriptOverflow: transcript.scrollWidth > transcript.clientWidth,
      };
    });

  expect(await measureGeometry()).toEqual({
    width: 360,
    drawerOverflow: false,
    panelOverflow: false,
    transcriptOverflow: false,
  });

  // Switch theme and verify zero horizontal overflow in dark/light mode as well
  const themeBtn = page.getByRole("button", { name: /切换(深色|浅色)模式/u });
  await themeBtn.click();
  expect(await measureGeometry()).toEqual({
    width: 360,
    drawerOverflow: false,
    panelOverflow: false,
    transcriptOverflow: false,
  });

  // Closing drawer on HostHome while focused inside #sudex-panel restores focus to HostHome's SuDex button (not body)
  await drawer.getByTestId("sudex-close-btn").click();
  await expect(drawer).toBeHidden();
  const homeSudexBtn = page
    .locator("#host-home")
    .getByRole("button", { name: "SuDex 助手", exact: true });
  await expect(homeSudexBtn).toBeFocused();

  // Reopen via HostHome SuDex button
  await homeSudexBtn.click();
  await expect(drawer).toBeVisible();

  // Connect terminal session and test titlebar toggle button + 920px dual-sidebar width deduction + pointer focus
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).first().click();
  await activeBackendId(page);

  await page.setViewportSize({ width: 920, height: 620 });
  const resizer = page.getByRole("separator", { name: "调整侧栏宽度", exact: true });
  await expect(resizer).toBeVisible();
  await resizer.press("End");
  const narrowLayout = await page.evaluate(() => {
    const workbench = document.querySelector<HTMLElement>(".workbench")!;
    const workbenchBody = document.querySelector<HTMLElement>(".workbench-body")!;
    const topbar = document.querySelector<HTMLElement>(".workspace-topbar")!;
    const workspaceContent = document.querySelector<HTMLElement>(".workspace-content")!;
    const toggle = document.querySelector<HTMLElement>('[data-testid="suterm-sudex-toggle"]')!;
    const limitPx = Number.parseFloat(workbenchBody.style.getPropertyValue("--sidebar-limit"));
    const toggleRect = toggle.getBoundingClientRect();
    return {
      limitPx,
      contentWidth: workspaceContent.clientWidth,
      workbenchOverflow: workbench.scrollWidth > workbench.clientWidth,
      topbarOverflow: topbar.scrollWidth > topbar.clientWidth,
      toggleRightWithinViewport: Math.round(toggleRect.right) <= window.innerWidth,
    };
  });
  // 920 - 44(rail) - 1(resizer) - 360(right drawer) - 320(mainReserve) = 195px (clamped >= 180px)
  expect(narrowLayout.limitPx).toBeLessThanOrEqual(200);
  expect(narrowLayout.limitPx).toBeGreaterThanOrEqual(180);
  expect(narrowLayout.contentWidth).toBeGreaterThanOrEqual(315);
  expect(narrowLayout.workbenchOverflow).toBe(false);
  expect(narrowLayout.topbarOverflow).toBe(false);
  expect(narrowLayout.toggleRightWithinViewport).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });

  const toggleBtn = page.getByTestId("suterm-sudex-toggle");
  await expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
  await toggleBtn.click();
  await expect(drawer).toBeHidden();
  await expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

  await toggleBtn.click();
  await expect(drawer).toBeVisible();
  const pointerRing = await toggleBtn.evaluate(btn => {
    const style = getComputedStyle(btn);
    return {
      modality: document.documentElement.getAttribute("data-ui-input-modality"),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      boxShadow: style.boxShadow,
    };
  });
  expect(pointerRing.modality).toBe("pointer");
  expect(
    pointerRing.outlineStyle === "none" || pointerRing.outlineWidth === "0px",
  ).toBe(true);
  expect(pointerRing.boxShadow).toBe("none");

  // Toggle closed via Ctrl+Shift+I -> focus returns to active terminal
  await terminalShortcut(page, "Control+Shift+I");
  await expect(drawer).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.activeElement?.classList.contains("xterm-helper-textarea"),
      ),
    )
    .toBe(true);

  // Toggle open via Ctrl+Shift+I -> focuses SuDex composer textarea
  await terminalShortcut(page, "Control+Shift+I");
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId("sudex-composer-input")).toBeFocused();
});

test("enforces terminal context privacy when detached and read-only observation with zero ssh_write", async ({
  page,
}) => {
  await installSshMock(page);
  await page.addInitScript(
    h => localStorage.setItem("suterm.hosts.v1", JSON.stringify([h])),
    host,
  );
  await page.goto("/");

  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).first().click();
  const backendId = await activeBackendId(page);
  await outputSsh(page, backendId, "\r\n\u001b[31mTERMINAL-PRIVATE-SECRET-8848\u001b[0m\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText(
    "TERMINAL-PRIVATE-SECRET-8848",
  );

  await chooseTerminalAction(page, "SuDex 助手");
  const drawer = page.getByTestId("suterm-sudex-drawer");
  await expect(drawer).toBeVisible();

  // Remove `@助手测试主机` context chip and ask ordinary question -> zero private text leaked
  await drawer.getByRole("button", { name: "移除上下文标签", exact: true }).click();
  const composer = drawer.getByTestId("sudex-composer-input");
  await composer.fill("普通网络概念提问");
  await drawer.getByTestId("sudex-send-btn").click();
  await expect(drawer.getByTestId("sudex-transcript")).toContainText("（无终端上下文）");

  const getTurns = () => page.evaluate(() => (window as any).__sshTest.sudexTurns);
  const turnsAfterFirst = await getTurns();
  expect(turnsAfterFirst).toHaveLength(1);
  expect(turnsAfterFirst[0].contextLabel).toBeNull();
  expect(turnsAfterFirst[0].attachedTerminalTail).toBeNull();
  expect(JSON.stringify(turnsAfterFirst[0])).not.toContain("TERMINAL-PRIVATE-SECRET-8848");

  // Re-attach `@助手测试主机` context chip -> sanitized terminal excerpt is attached
  await drawer.getByRole("button", { name: `附加上下文 @${host.name}`, exact: true }).click();
  await composer.fill("请结合当前终端分析报错");
  await drawer.getByTestId("sudex-send-btn").click();
  await expect(drawer.getByTestId("sudex-transcript")).toContainText("（已含终端上下文）");

  const turnsAfterSecond = await getTurns();
  expect(turnsAfterSecond).toHaveLength(2);
  expect(turnsAfterSecond[1].contextLabel).toBe(`@${host.name}`);
  expect(turnsAfterSecond[1].attachedTerminalTail).toContain("TERMINAL-PRIVATE-SECRET-8848");
  expect(turnsAfterSecond[1].attachedTerminalTail).not.toContain("\u001b[31m");

  // Detach chip and invoke read-only terminal observation tool -> reads accurately with 0 ssh_write!
  await drawer.getByRole("button", { name: "移除上下文标签", exact: true }).click();
  await composer.fill("请只读观察终端最新输出");
  await drawer.getByTestId("sudex-send-btn").click();
  await expect(drawer.getByTestId("sudex-transcript")).toContainText(
    "已通过只读工具观察终端：成功定位输出摘录",
  );
  await expect(drawer.getByTestId("sudex-action-row")).toContainText(
    `已完成 · 读取终端输出 ${host.name}`,
  );

  const turnsAfterThird = await getTurns();
  expect(turnsAfterThird[2].toolObservedTail).toContain("TERMINAL-PRIVATE-SECRET-8848");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("switches models across Claude, GPT, and DeepSeek in one thread and jumps to Chinese short-word search hits", async ({
  page,
}) => {
  await installSshMock(page);
  await page.goto("/");

  await page.getByRole("region", { name: "主机首页" }).getByRole("button", { name: "SuDex 助手", exact: true }).click();
  const drawer = page.getByTestId("suterm-sudex-drawer");
  await expect(drawer).toBeVisible();

  const composer = drawer.getByTestId("sudex-composer-input");
  await composer.fill("请排查证书与锁竞争");
  await drawer.getByTestId("sudex-send-btn").click();
  await expect(drawer.getByTestId("sudex-transcript")).toContainText(
    "[Anthropic Claude · Claude Sonnet 4.5] 网关证书链正常，未发现死锁异常。",
  );

  // Switch to OpenAI GPT-5.4
  await drawer.getByTestId("sudex-model-selector").click();
  await page.getByRole("menuitem", { name: "OpenAI · GPT-5.4", exact: true }).click();
  await expect(drawer.getByTestId("sudex-model-switch-notice").first()).toContainText(
    "已切换至 OpenAI · GPT-5.4",
  );

  await composer.fill("继续分析端口延迟");
  await drawer.getByTestId("sudex-send-btn").click();
  await expect(drawer.getByTestId("sudex-transcript")).toContainText(
    "[OpenAI · GPT-5.4] 回复：继续分析端口延迟",
  );

  // Switch to DeepSeek V3
  await drawer.getByTestId("sudex-model-selector").click();
  await page.getByRole("menuitem", { name: "DeepSeek · DeepSeek V3", exact: true }).click();
  await expect(drawer.getByTestId("sudex-model-switch-notice")).toHaveCount(2);

  await composer.fill("汇总最终结论");
  await drawer.getByTestId("sudex-send-btn").click();
  await expect(drawer.getByTestId("sudex-transcript")).toContainText(
    "[DeepSeek · DeepSeek V3] 回复：汇总最终结论",
  );
  // Prior messages remain intact
  await expect(drawer.getByTestId("sudex-transcript")).toContainText("网关证书链正常");

  // Open history view, search 2-char Chinese word "证书", click hit, and verify jump + highlight
  await drawer.getByTestId("sudex-history-btn").click();
  const searchInput = drawer.getByTestId("sudex-history-search-input");
  await searchInput.fill("证书");
  await expect(drawer.getByTestId("sudex-history-view")).toContainText("中文短词精准匹配");
  const hitBtn = drawer.getByTestId("sudex-search-hit-0");
  await expect(hitBtn).toBeVisible();
  await hitBtn.click();

  await expect(drawer.locator('[data-highlighted="true"]')).toBeVisible();
  await expect(drawer.locator('[data-highlighted="true"]')).toContainText("证书");
});

test("approves SFTP upload and download inline, updates async status to completed, and preserves records across drawer close/reopen", async ({
  page,
}) => {
  await installSshMock(page);
  await page.addInitScript(
    h => localStorage.setItem("suterm.hosts.v1", JSON.stringify([h])),
    host,
  );
  await page.goto("/");

  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).first().click();
  await activeBackendId(page);

  await page.getByTestId("suterm-sudex-toggle").click();
  const drawer = page.getByTestId("suterm-sudex-drawer");
  await expect(drawer).toBeVisible();

  // 1. SFTP Upload -> inline approval card -> Allow Once -> queued -> completed
  const composer = drawer.getByTestId("sudex-composer-input");
  await composer.fill("请执行SFTP上传 release.tar.gz");
  await drawer.getByTestId("sudex-send-btn").click();

  const approvalCard = drawer.getByTestId("sudex-approval-card");
  await expect(approvalCard).toBeVisible();
  await expect(approvalCard).toContainText(`上传 1 个文件至 ${host.name}:/opt/releases`);
  await expect(drawer.getByTestId("sudex-action-row").first()).toContainText("待审批");

  await approvalCard.getByTestId("sudex-approve-once-btn").click();
  await expect(drawer.getByTestId("sudex-approval-receipt").first()).toContainText("已允许执行");
  await expect(drawer.getByTestId("sudex-action-row").first()).toContainText(
    `已完成 · 上传本地文件 release.tar.gz → ${host.name}:/opt/releases`,
  );

  // 2. SFTP Download -> inline approval card -> Allow Once -> completed
  await composer.fill("请执行SFTP下载 remote-log.txt");
  await drawer.getByTestId("sudex-send-btn").click();

  await expect(approvalCard).toBeVisible();
  await expect(approvalCard).toContainText(`从 ${host.name} 下载 1 项至本地受权目录`);
  await approvalCard.getByTestId("sudex-approve-once-btn").click();
  await expect(drawer.getByTestId("sudex-action-row").nth(1)).toContainText(
    `已完成 · 下载远端文件 ${host.name}:/opt/releases/remote-log.txt → 本地受权目录`,
  );

  // 3. Close drawer and reopen -> conversation & SFTP action history remain 100% preserved
  await drawer.getByTestId("sudex-close-btn").click();
  await expect(drawer).toBeHidden();

  await page.getByTestId("suterm-sudex-toggle").click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId("sudex-action-row")).toHaveCount(2);
  await expect(drawer.getByTestId("sudex-approval-receipt")).toHaveCount(2);
  await expect(drawer.getByTestId("sudex-transcript")).toContainText(
    "下载批次已排入 SuTerm SFTP 受权队列。",
  );
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});
