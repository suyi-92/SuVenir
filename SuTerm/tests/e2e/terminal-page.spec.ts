import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseHostScope, fillSavedCommand, activeBackendId, emitSsh, expectTabInsideStrip, installSshMock, outputSsh, readWorkspaceAfterConflict, setConnectionPanelOpen, sshCalls, chooseTerminalAction, terminalShortcut } from "./ssh-fixture";

const host = {
  id: "page-host",
  name: "page-host",
  address: "192.0.2.41",
  port: 22,
  user: "tester",
  group: "开发环境",
  note: "Isolated terminal page fixture",
};
const otherHost = {
  ...host,
  id: "other-page-host",
  name: "other-page-host",
  address: "198.51.100.42",
  group: "计算节点",
};

async function seed(page: Page, hosts = [host, otherHost], theme = "dark") {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(({ hosts, theme }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    localStorage.setItem("mono-theme", theme);
  }, { hosts, theme });
  await page.reload();
  await page.getByRole("button", { name: `打开 ${hosts[0].name} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
}

for (const theme of ["dark", "light"]) {
  for (const width of [920, 1280]) {
    test(`compact header and shortcut search preserve the terminal viewport at ${width}px in ${theme} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height: 620 });
      await seed(page, [host], theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.locator(".terminal-page-heading, .terminal-tools, .terminal-statusbar")).toHaveCount(0);
      for (const name of ["搜索终端", "复制选中内容", "粘贴到终端"]) {
        await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
      }

      const header = page.locator(".workspace-topbar");
      const headerBox = (await header.boundingBox())!;
      expect(headerBox.height).toBeLessThanOrEqual(52);
      for (const name of ["命令片段", "左右分屏", "上下分屏", "更多终端操作"]) {
        const button = header.getByRole("button", { name, exact: true });
        await expectInViewport(button, page);
        const bounds = (await button.boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(headerBox.y);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
      }

      await expectInViewport(page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: "应用设置" }), page);
      const workspace = page.locator(".terminal-workspace");
      const before = (await workspace.boundingBox())!;
      expect(Math.abs(before.y - headerBox.y - headerBox.height)).toBeLessThanOrEqual(1);
      const pane = page.locator(".session-pane:visible");
      const heading = pane.locator(".pane-heading");
      const row = pane.locator(".xterm-rows > div").first();
      await expect(row).toHaveText(`[正在连接 ${host.user}@${host.address}:22]`);
      const rowBox = (await row.boundingBox())!;
      const headingBox = (await heading.boundingBox())!;
      const controlHeight = await heading.evaluate(element => Number.parseFloat(getComputedStyle(element).getPropertyValue("--ui-control-sm")));
      expect(headingBox.height).toBe(controlHeight);
      expect(rowBox.y - before.y).toBeLessThanOrEqual(controlHeight + 4);
      for (const button of await heading.getByRole("button").all()) {
        const bounds = (await button.boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(headingBox.y);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(rowBox.y);
      }
      const terminalBeforeHover = await pane.locator(".terminal-emulator").boundingBox();
      await heading.hover({ position: { x: 12, y: controlHeight / 2 } });
      await expect(pane.locator(".pane-drag-handle")).toHaveCSS("opacity", "1");
      expect(await pane.locator(".terminal-emulator").boundingBox()).toEqual(terminalBeforeHover);
      await terminalShortcut(page, "Control+Shift+f");
      const search = page.getByRole("textbox", { name: "搜索终端", exact: true });
      await expect(search).toBeFocused();
      await expectInViewport(search, page);
      const after = (await workspace.boundingBox())!;
      expect(after).toEqual(before);
      await search.press("Escape");
      await expect(search).toHaveCount(0);
      await expect(page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea')).toBeFocused();
      expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });

    test(`compact host filters preserve counts and group selection at ${width}px in ${theme} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height: 620 });
      await seed(page, [host, otherHost], theme);
      const panel = page.getByRole("complementary", { name: "连接面板", exact: true });
      const panelBox = (await panel.boundingBox())!;
      const listBox = (await panel.locator(".connection-browser-list").boundingBox())!;
      expect(listBox.y - panelBox.y).toBeLessThanOrEqual(150);
      await expect(panel.getByRole("heading", { name: "主机", exact: true })).toBeVisible();
      await expectInViewport(panel.getByRole("button", { name: "添加主机连接", exact: true }), page);
      await panel.getByRole("button", { name: "搜索主机", exact: true }).click();
      const search = panel.getByRole("searchbox", { name: "搜索主机", exact: true });
      await expect(search).toHaveAttribute("placeholder", "名称、地址、用户名或备注");
      const count = panel.locator('[aria-label="主机数量"]');
      const matches = panel.getByRole("status", { name: "匹配主机数量", exact: true });
      await expect(count).toHaveText("2");
      await expect(matches).toHaveText("匹配 2 台主机，共 2 台");
      await expect(page.getByRole("combobox", { name: "主机分组", exact: true })).toHaveCount(0);

      const groupFilter = panel.getByRole("button", { name: "筛选主机", exact: true });
      await groupFilter.click();
      await expect(page.getByText("2 台本机 · 0 台 config", { exact: true })).toBeVisible();
      await page.getByRole("combobox", { name: "主机分组", exact: true }).click();
      await page.getByRole("option", { name: "开发环境", exact: true }).click();
      await expect(groupFilter).toHaveAttribute("aria-pressed", "true");
      await expect(count).toHaveText("1 / 2");
      await expect(matches).toHaveText("匹配 1 台主机，共 2 台");
      await expect(panel.getByRole("article", { name: host.name, exact: true })).toBeVisible();
      await expect(panel.getByRole("article", { name: otherHost.name, exact: true })).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "主机分组", exact: true })).toHaveCount(0);
      await panel.getByRole("button", { name: "清除主机筛选", exact: true }).click();
      await expect(groupFilter).toHaveAttribute("aria-pressed", "false");
      await expect(count).toHaveText("2");

      for (const name of ["已打开", "最近"] as const) {
        await chooseHostScope(page, name);
        await expect(panel.locator(".connection-active-group")).toContainText(name);
        await expect(count).toHaveText("1 / 2");
        await expect(panel.getByRole("article", { name: otherHost.name, exact: true })).toHaveCount(0);
      }
      await chooseHostScope(page, "全部");
      await expect(count).toHaveText("2");
      await search.fill("no matching host");
      await expect(count).toHaveText("0 / 2");
      await expect(matches).toHaveText("匹配 0 台主机，共 2 台");
      await expect(panel.getByRole("article")).toHaveCount(0);
      await search.fill("");
      await expect(count).toHaveText("2");
      expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
      expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
      expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}

async function showTerminal(page: Page) {
  await setConnectionPanelOpen(page, false);
}

async function expectInViewport(locator: Locator, page: Page) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
}

test("a disconnected session remains opened in the host filter and card", async ({ page }) => {
  await seed(page);
  await showTerminal(page);
  await chooseTerminalAction(page, "连接信息");
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.locator('.session-pane[data-primary="true"] .terminal-connection-status')).toContainText("已断开");
  await expect(page.locator(".session-tabs .session-dot"))
    .toHaveAttribute("data-connected", "false");

  await setConnectionPanelOpen(page, true);
  await chooseHostScope(page, "已打开");
  const card = page.getByRole("article", { name: host.name, exact: true });
  await expect(card).toHaveAttribute("data-opened", "true");
  await expect(card.getByRole("button", { name: `切换到 ${host.name} 终端` })).toHaveAttribute("aria-description", /^已断开/u);
  await expect(page.getByRole("article", { name: otherHost.name, exact: true })).toHaveCount(0);
  await expect(page.locator(".hosts-page-footer"))
    .toContainText("1 个会话已打开 · 0 个运行中");
  await expect(page.locator(".hosts-page-footer .connection-dot"))
    .toHaveAttribute("data-connected", "false");
});

test("keyboard terminal-menu creation focuses the new connection and routes input to it", async ({ page }) => {
  await seed(page, [host]);
  const originalBackend = await activeBackendId(page);
  const more = page.getByRole("button", { name: "更多终端操作", exact: true });
  await more.focus();
  await more.press("Enter");
  const connections = page.getByRole("menuitem", { name: "会话与连接", exact: true });
  await expect(connections).toBeFocused();
  await connections.press("Enter");
  const create = page.getByRole("menuitem", { name: "打开新的 SSH 会话", exact: true });
  await expect(create).toBeFocused();
  await create.press("Enter");
  await expect(page.locator(".session-tab")).toHaveCount(2);
  const input = page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea');
  await expect(input).toBeFocused();
  const newBackend = await activeBackendId(page);
  expect(newBackend).not.toBe(originalBackend);
  await page.keyboard.insertText("MENU_NEW_TAB_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write"))
    .filter(call => call.args.sessionId === newBackend).map(call => call.args.data).join(""))
    .toBe("MENU_NEW_TAB_INPUT");
  expect((await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === originalBackend)).toHaveLength(0);
});

test("keyboard closing a session focuses the next tab and then the home browse action", async ({ page }) => {
  await seed(page);
  await showTerminal(page);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  const closeSecond = page.getByRole("button", { name: `关闭 ${host.name} 会话 2`, exact: true });
  await closeSecond.focus();
  await closeSecond.press("Enter");
  await expect(page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true })).toBeFocused();

  const closeLast = page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true });
  await closeLast.focus();
  await closeLast.press("Enter");
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
  await expect(page.locator(".session-tab")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "浏览全部主机", exact: true })).toBeFocused();
});

test("opening and switching tabs focuses their own terminal and preserves each connection", async ({ page }) => {
  await seed(page);
  const firstPane = page.getByRole("region", { name: `${host.name} 终端面板`, exact: true });
  const firstInput = firstPane.locator("textarea.xterm-helper-textarea");
  await expect(firstInput).toBeFocused();
  const firstId = await activeBackendId(page);
  await page.keyboard.insertText("FIRST_SESSION_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write"))
    .filter(call => call.args.sessionId === firstId).map(call => call.args.data).join(""))
    .toBe("FIRST_SESSION_INPUT");

  await page.getByRole("button", { name: `打开 ${otherHost.name} 终端`, exact: true }).click();
  const secondPane = page.getByRole("region", { name: `${otherHost.name} 终端面板`, exact: true });
  const secondInput = secondPane.locator("textarea.xterm-helper-textarea");
  await expect(secondInput).toBeFocused();
  const secondId = await activeBackendId(page);
  expect(secondId).not.toBe(firstId);
  await page.keyboard.insertText("SECOND_SESSION_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write"))
    .filter(call => call.args.sessionId === secondId).map(call => call.args.data).join(""))
    .toBe("SECOND_SESSION_INPUT");

  await outputSsh(page, firstId, "\r\nBACKGROUND_FIRST_OUTPUT\r\n");
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await expect(firstInput).toBeFocused();
  await expect.poll(() => firstPane.locator(".xterm-rows").innerText()).toContain("BACKGROUND_FIRST_OUTPUT");
  await expect(secondPane).not.toBeVisible();
  await page.getByRole("button", { name: `切换到 ${otherHost.name} 会话 1`, exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(secondInput).toBeFocused();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("host search and editing retain focus while terminal output arrives", async ({ page }) => {
  await seed(page);
  const backendId = await activeBackendId(page);
  await page.getByRole("button", { name: "搜索主机", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
  await search.fill(otherHost.name);
  await outputSsh(page, backendId, "\r\nOUTPUT_DURING_HOST_SEARCH\r\n");
  await expect(search).toBeFocused();
  await expect(page.getByRole("article", { name: host.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole("article", { name: otherHost.name, exact: true })).toBeVisible();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);

  await page.getByRole("button", { name: `${otherHost.name} 操作`, exact: true }).click();
  await page.getByRole("menuitem", { name: "编辑连接", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑连接", exact: true });
  const address = dialog.getByLabel("主机地址", { exact: true });
  await address.fill("198.51.100.99");
  await outputSsh(page, backendId, "\r\nOUTPUT_DURING_HOST_EDIT\r\n");
  await expect(address).toBeFocused();
  await expect(address).toHaveValue("198.51.100.99");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
});

test("reconnecting from connection details keeps dialog controls focused through incoming output", async ({ page }) => {
  await seed(page);
  const originalId = await activeBackendId(page);
  await outputSsh(page, originalId, "\r\nHISTORY_BEFORE_RECONNECT");
  await expect(page.locator(".session-pane:visible .xterm-rows")).toContainText("HISTORY_BEFORE_RECONNECT");
  await chooseTerminalAction(page, "连接信息");
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  const reconnect = details.getByRole("button", { name: "重新连接", exact: true });
  await reconnect.focus();
  await reconnect.press("Enter");
  await expect.poll(() => activeBackendId(page)).not.toBe(originalId);
  const backendId = await activeBackendId(page);
  await expect.poll(() => page.locator(".session-pane:visible .xterm-rows").innerText())
    .toMatch(/HISTORY_BEFORE_RECONNECT\n\[正在连接 tester@192\.0\.2\.41:22\]/u);
  await expect(details).toBeVisible();
  await expect(details.getByRole("button", { name: "断开连接", exact: true })).toBeFocused();
  await outputSsh(page, backendId, "\r\nOUTPUT_DURING_DETAILS_RECONNECT\r\n");
  await expect(details.getByRole("button", { name: "断开连接", exact: true })).toBeFocused();
  const close = details.getByRole("button", { name: "关闭", exact: true });
  await close.focus();
  await outputSsh(page, backendId, "\r\nOUTPUT_WHILE_DETAILS_CLOSE_FOCUSED\r\n");
  await expect(close).toBeFocused();
  await close.press("Enter");
  await expect(details).not.toBeVisible();
});

test("collapsing the connection panel retains the terminal DOM, output and split ownership", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
  await expect(page.locator(".session-tab")).toHaveCount(1);
  const panes = page.locator(".session-pane:visible");
  await expect(panes).toHaveCount(2);
  const paneIds = await panes.locator(".terminal-emulator").evaluateAll(elements => elements.map(element => element.getAttribute("data-session-id")));
  await panes.first().locator(".xterm").evaluate(element => { Object.assign(window, { __panelToggleXterm: element }); });
  const originalWidth = (await panes.first().boundingBox())!.width;
  const connections = await sshCalls(page, "ssh_connect");
  expect(connections).toHaveLength(2);

  await page.getByRole("button", { name: "主机", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "连接面板", exact: true })).not.toBeVisible();
  await expect.poll(async () => (await panes.first().boundingBox())!.width).toBeGreaterThan(originalWidth);
  await outputSsh(page, connections[0].args.sessionId, "\r\nOUTPUT_WITH_COLLAPSED_CONNECTIONS\r\n");
  await expect.poll(() => panes.first().locator(".xterm-rows").innerText()).toContain("OUTPUT_WITH_COLLAPSED_CONNECTIONS");
  await page.getByRole("button", { name: "主机", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "连接面板", exact: true })).toBeVisible();
  expect(await panes.locator(".terminal-emulator").evaluateAll(elements => elements.map(element => element.getAttribute("data-session-id")))).toEqual(paneIds);
  expect(await panes.first().locator(".xterm").evaluate(element => element === (window as any).__panelToggleXterm)).toBe(true);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("new-tab host selection clears filters without starting a connection", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "搜索主机", exact: true }).click();
  await page.getByRole("searchbox", { name: "搜索主机", exact: true }).fill("missing-host");
  await chooseHostScope(page, "已打开");
  await setConnectionPanelOpen(page, false);
  await page.getByRole("button", { name: "选择主机打开 SSH 会话", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(page.getByRole("article", { name: otherHost.name, exact: true })).toBeVisible();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
});

test("closing a split tab closes both owned sessions and focuses the home browse action", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  await expect(page.locator(".session-tab")).toHaveCount(1);
  const connections = await sshCalls(page, "ssh_connect");
  const close = page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true });
  await close.focus();
  await close.press("Enter");
  await expect(page.locator(".terminal-emulator")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "浏览全部主机", exact: true })).toBeFocused();
  await expect.poll(async () => new Set((await sshCalls(page, "ssh_disconnect"))
    .map(call => call.args.sessionId)).size).toBe(2);
  expect([...new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId))].sort())
    .toEqual(connections.map(call => call.args.sessionId).sort());
});

test("closing a background tab preserves the selected tab and focuses its control", async ({ page }) => {
  await seed(page);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  const selected = page.getByRole("button", { name: `切换到 ${host.name} 会话 3`, exact: true });
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  const first = page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true });
  await first.focus();
  await first.press("Tab");
  const closeFirst = page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true });
  await expect(closeFirst).toBeFocused();
  await closeFirst.press("Enter");
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await expect(selected).toBeFocused();
  await expect(page.getByRole("button", { name: `切换到 ${host.name} 会话 2`, exact: true })).toHaveAttribute("aria-pressed", "false");
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)).size).toBe(1);
});

for (const theme of ["dark", "light"]) {
  test(`terminal tool icons stay centered and shared tooltips dismiss cleanly in ${theme} mode`, async ({ page }) => {
    await seed(page, [host], theme);
    const topbar = page.locator(".workspace-topbar");
    const terminalExplanations: Record<string, string> = {
      "命令片段": "命令片段",
      "左右分屏": "左右分屏 · Ctrl+Shift+E",
      "上下分屏": "上下分屏 · Ctrl+Shift+O",
      "更多终端操作": "更多终端操作 · Alt+F10",
    };
    await expect(topbar.locator("[title]")).toHaveCount(0);
    await expect(page.locator(".connection-browser [title]")).toHaveCount(0);
    const dimensions = [];
    for (const label of ["命令片段", "左右分屏", "上下分屏"]) {
      const button = topbar.getByRole("button", { name: label, exact: true });
      const geometry = await button.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const svg = element.querySelector("svg")!;
        const icon = svg.getBoundingClientRect();
        const drawing = svg.getBBox();
        const center = new DOMPoint(drawing.x + drawing.width / 2, drawing.y + drawing.height / 2)
          .matrixTransform(svg.getScreenCTM()!);
        return {
          width: bounds.width, height: bounds.height,
          iconX: icon.x + icon.width / 2 - bounds.x - bounds.width / 2,
          iconY: icon.y + icon.height / 2 - bounds.y - bounds.height / 2,
          drawingX: center.x - bounds.x - bounds.width / 2,
          drawingY: center.y - bounds.y - bounds.height / 2,
        };
      });
      dimensions.push({ width: geometry.width, height: geometry.height });
      expect(geometry.width).toBe(geometry.height);
      for (const offset of [geometry.iconX, geometry.iconY, geometry.drawingX, geometry.drawingY]) {
        expect(Math.abs(offset)).toBeLessThan(0.5);
      }
    }
    expect(dimensions).toEqual(dimensions.map(() => dimensions[0]));

    const themeLabel = theme === "light" ? "切换深色模式" : "切换浅色模式";
    for (const [label, explanation] of Object.entries({ ...terminalExplanations, [themeLabel]: themeLabel })) {
      const owner = label === themeLabel ? page.getByRole("navigation", { name: "活动栏" }) : topbar;
      const button = owner.getByRole("button", { name: label, exact: true });
      await button.hover();
      await expect(page.getByRole("tooltip")).toHaveText(explanation);
      await expect(page.locator(".ui-tooltip")).toBeVisible();
      await expect(page.locator(".ui-tooltip")).toHaveAttribute("data-side", label === themeLabel ? "right" : "bottom");
      await page.mouse.move(500, 120, { steps: 8 });
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    }

    const commands = topbar.getByRole("button", { name: "命令片段", exact: true });
    await topbar.getByRole("button", { name: "选择主机打开 SSH 会话", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(commands).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveText("命令片段");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    const more = topbar.getByRole("button", { name: "更多终端操作", exact: true });
    await more.hover();
    await expect(page.getByRole("tooltip")).toHaveText(terminalExplanations["更多终端操作"]);
    await more.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    await commands.hover();
    await expect(page.getByRole("tooltip")).toHaveText("命令片段");
    await commands.click();
    await expect(page.getByRole("dialog", { name: "Shell 与命令", exact: true })).toBeVisible();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.mouse.move(500, 4, { steps: 8 });
    await commands.hover();
    await page.waitForTimeout(650);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await commands.click();

    await page.getByRole("button", { name: `关闭 ${host.name} 面板 1`, exact: true }).click();
    await expect(topbar).toHaveCount(0);
    await expect(page.getByRole("region", { name: "主机首页" })).toBeVisible();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: themeLabel, exact: true })).toBeEnabled();
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
    expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  });

  test(`tab hover reveals close without shifting controls and keeps keyboard closing available in ${theme} mode`, async ({ page }) => {
    await seed(page, [host], theme);
    await chooseTerminalAction(page, "打开新的 SSH 会话");
    await page.mouse.move(0, 100);
    const first = page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true });
    const selected = page.getByRole("button", { name: `切换到 ${host.name} 会话 2`, exact: true });
    const tab = page.locator(".session-tab").filter({ has: first });
    const close = tab.locator(".session-tab-close button");
    await expect(close).not.toBeVisible();
    const before = await tab.boundingBox();
    const selectedBefore = await selected.boundingBox();
    const create = page.getByRole("button", { name: "选择主机打开 SSH 会话", exact: true });
    const createBefore = await create.boundingBox();
    const background = await tab.evaluate(element => getComputedStyle(element).backgroundColor);

    await first.hover();
    await expect(close).toBeVisible();
    await expect.poll(() => tab.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(background);
    expect(await tab.boundingBox()).toEqual(before);
    expect(await selected.boundingBox()).toEqual(selectedBefore);
    expect(await create.boundingBox()).toEqual(createBefore);
    const closeBackground = await close.evaluate(element => getComputedStyle(element).backgroundColor);
    await close.hover();
    await expect.poll(() => close.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(closeBackground);

    await page.mouse.move(0, 100);
    await expect(close).not.toBeVisible();
    await first.focus();
    await first.press("Tab");
    await expect(close).toBeFocused();
    await close.press("Enter");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await expect(selected).toBeFocused();
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
    expect(new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)).size).toBe(1);
  });

  test(`tab status dots and descriptions distinguish SSH lifecycle states in ${theme} mode`, async ({ page }) => {
    await installSshMock(page, false);
    await page.goto("/");
    await page.evaluate(({ host, theme }) => {
      localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
      localStorage.setItem("mono-theme", theme);
    }, { host, theme });
    await page.reload();
    await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
    let backendId = await activeBackendId(page);
    const tab = page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true });
    const dot = tab.locator(".session-dot");
    async function statusStyle(status: string, label: string, active: boolean) {
      await expect(dot).toHaveAttribute("data-status", status);
      await expect(dot).toHaveAttribute("data-connected", String(active));
      await expect(tab).not.toHaveAttribute("title");
      await expect(tab).toHaveAttribute("aria-description", label);
      return dot.evaluate(element => {
        const style = getComputedStyle(element);
        return { border: style.borderTopColor, background: style.backgroundColor };
      });
    }
    const connecting = await statusStyle("connecting", "连接中", false);
    await emitSsh(page, backendId, { type: "status", status: "running" });
    const running = await statusStyle("running", "运行中", true);
    expect(running.border).toBe(connecting.border);
    expect(running.background).toBe(running.border);
    expect(connecting.background).toBe("rgba(0, 0, 0, 0)");
    await emitSsh(page, backendId, { type: "status", status: "connected" });
    const connected = await statusStyle("connected", "已连接", true);
    expect(connected.border).not.toBe(running.border);
    expect(connected.background).toBe(connected.border);
    await emitSsh(page, backendId, { type: "status", status: "disconnected" });
    const disconnected = await statusStyle("disconnected", "已断开", false);
    expect(disconnected).toEqual(connecting);

    await page.locator(".disconnected-overlay").getByRole("button", { name: "重新连接", exact: true }).click();
    await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
    backendId = await activeBackendId(page);
    await emitSsh(page, backendId, { type: "status", status: "error", message: "Synthetic status color failure" });
    const error = await statusStyle("error", "连接失败", false);
    expect(error.border).not.toBe(connected.border);
    expect(error.border).not.toBe(running.border);
    expect(error.background).toBe(error.border);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("suterm.workspace.v1") ?? "null")?.sessions.length)).toBe(1);
    const archive = await page.evaluate(() => localStorage.getItem("suterm.workspace.v1")!);
    await page.reload();
    await expect(page.locator(".session-tab")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("suterm.workspace.v1") ?? "null")?.sessions.length)).toBe(0);
    await readWorkspaceAfterConflict(page, archive);
    const waiting = await statusStyle("waiting", "等待连接", false);
    expect(waiting.border).not.toBe(connecting.border);
    expect(waiting.background).toBe("rgba(0, 0, 0, 0)");
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  });
}

test("overflowing tabs keep the active terminal and new-connection controls reachable", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page, [host]);
  await showTerminal(page);
  const create = page.getByRole("button", { name: "选择主机打开 SSH 会话", exact: true });
  const firstTabBox = (await page.locator(".session-tab").boundingBox())!;
  const createBox = (await create.boundingBox())!;
  expect(createBox.x - firstTabBox.x - firstTabBox.width).toBeGreaterThanOrEqual(0);
  expect(createBox.x - firstTabBox.x - firstTabBox.width).toBeLessThanOrEqual(8);
  const settings = page.getByRole("button", { name: "应用设置", exact: true });
  const settingsBefore = await settings.boundingBox();
  for (let index = 0; index < 10; index++) {
    await chooseTerminalAction(page, "打开新的 SSH 会话");
  }
  await expect(page.locator(".session-tab")).toHaveCount(11);
  const last = page.getByRole("button", { name: `切换到 ${host.name} 会话 11`, exact: true });
  await expect(last).toHaveAttribute("aria-pressed", "true");
  await expectInViewport(last, page);
  await expectInViewport(page.getByRole("button", { name: `关闭 ${host.name} 会话 11`, exact: true }), page);
  await expectTabInsideStrip(page, last);
  await expectInViewport(create, page);
  expect(await settings.boundingBox()).toEqual(settingsBefore);
  expect(await page.locator(".session-tabs").evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  await expect(page.locator(".session-pane:visible textarea.xterm-helper-textarea")).toBeFocused();
  const first = page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true });
  await last.focus();
  await last.press("Home");
  await expect(first).toBeFocused();
  await expect(last).toHaveAttribute("aria-pressed", "true");
  await expectTabInsideStrip(page, first);
  await first.press("End");
  await expect(last).toBeFocused();
  await expectTabInsideStrip(page, last);
  await last.press("Enter");
  await expect(page.locator(".session-pane:visible textarea.xterm-helper-textarea")).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(11);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("arrow and boundary keys navigate tab controls before Enter selects a terminal", async ({ page }) => {
  await seed(page);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  const first = page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true });
  const second = page.getByRole("button", { name: `切换到 ${host.name} 会话 2`, exact: true });
  const third = page.getByRole("button", { name: `切换到 ${host.name} 会话 3`, exact: true });
  await third.focus();
  await third.press("ArrowRight");
  await expect(first).toBeFocused();
  await expect(third).toHaveAttribute("aria-pressed", "true");
  await first.press("ArrowRight");
  await expect(second).toBeFocused();
  await second.press("Home");
  await expect(first).toBeFocused();
  await first.press("End");
  await expect(third).toBeFocused();
  await third.press("ArrowLeft");
  await expect(second).toBeFocused();
  await second.press("Enter");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".session-pane:visible textarea.xterm-helper-textarea")).toBeFocused();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
});

{
  test("the empty-session new SSH entry clears filters and opens a selected host", async ({ page }) => {
    await seed(page);
    await setConnectionPanelOpen(page, true);
    await page.getByRole("button", { name: "筛选主机", exact: true }).click();
    await page.getByRole("combobox", { name: "主机分组", exact: true }).click();
    await page.getByRole("option", { name: "开发环境", exact: true }).click();
    await page.getByRole("button", { name: "搜索主机", exact: true }).click();
    await page.getByRole("searchbox", { name: "搜索主机", exact: true }).fill("no matching host");
    await chooseHostScope(page, "已打开");
    await showTerminal(page);
    const closeLast = page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true });
    await closeLast.focus();
    await closeLast.press("Enter");
    const choose = page.getByRole("button", { name: "浏览全部主机", exact: true });
    await choose.focus();
    await choose.press("Enter");

    const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "筛选主机", exact: true })).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("article", { name: host.name, exact: true })).toBeVisible();
    await expect(page.getByRole("article", { name: otherHost.name, exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: `打开 ${otherHost.name} 终端`, exact: true }).click();
    await expect(page.getByRole("region", { name: `${otherHost.name} 终端面板`, exact: true })).toBeVisible();
    await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)!.args.host)
      .toMatchObject({ address: otherHost.address, user: otherHost.user, port: 22 });
  });
}

for (const theme of ["dark", "light"]) {
  test(`resizing an open command panel keeps the focused terminal visible in ${theme} mode`, async ({ page }) => {
    await seed(page, [host], theme);
    await showTerminal(page);
    await page.getByRole("button", { name: "左右分屏", exact: true }).click();
    const rightPane = page.locator(".session-pane").nth(1);
    const input = rightPane.locator("textarea.xterm-helper-textarea");
    await input.focus();
    await expect(rightPane).toHaveAttribute("data-primary", "true");
    await page.getByRole("button", { name: "命令片段", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Shell 与命令", exact: true });
    await fillSavedCommand(page);
    await expect(input).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await rightPane.locator(".xterm-rows").innerText()).replaceAll("\n", ""))
      .toContain("ls -la");

    await page.setViewportSize({ width: 1200, height: 760 });
    await expect(panel).not.toBeVisible();
    await expect(input).toBeFocused();
    await page.setViewportSize({ width: 920, height: 620 });
    await expect(panel).not.toBeVisible();
    await expect(input).toBeFocused();
    await page.keyboard.insertText("pwd");
    await expect.poll(async () => (await rightPane.locator(".xterm-rows").innerText()).replaceAll("\n", ""))
      .toContain("pwd");
    await expect.poll(() => input.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const pane = element.closest(".session-pane")!;
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return pane.contains(hit);
    })).toBe(true);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await rightPane.locator(".xterm-rows").innerText()).replaceAll("\n", ""))
      .toContain("pwd");
  });

  test(`resizing preserves command-panel focus until keyboard focus returns to the terminal in ${theme} mode`, async ({ page }) => {
    await seed(page, [host], theme);
    await showTerminal(page);
    await page.getByRole("button", { name: "左右分屏", exact: true }).click();
    const rightPane = page.locator(".session-pane").nth(1);
    const input = rightPane.locator("textarea.xterm-helper-textarea");
    await input.focus();
    await page.getByRole("button", { name: "命令片段", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Shell 与命令", exact: true });
    const close = panel.getByRole("button", { name: "关闭命令窗口", exact: true });
    await close.focus();
    await page.setViewportSize({ width: 920, height: 620 });
    await expect(panel).toBeVisible();
    await expect(close).toBeFocused();
    await close.press("Enter");
    await expect(panel).not.toBeVisible();
    await expect(page.getByRole("button", { name: "命令片段", exact: true })).toBeFocused();
    await input.focus();
    await expect(input).toBeFocused();
  });

  for (const width of [920, 1280]) {
    for (const activation of ["Enter", "Space", "click"]) {
      test(`manually closing command snippets with ${activation} restores trigger focus at ${width}px in ${theme} mode`, async ({ page }) => {
        await page.setViewportSize({ width, height: 620 });
        await seed(page, [host], theme);
        await showTerminal(page);
        await page.getByRole("button", { name: "左右分屏", exact: true }).click();
        const rightPane = page.locator(".session-pane").nth(1);
        const input = rightPane.locator("textarea.xterm-helper-textarea");
        await input.focus();
        await page.keyboard.insertText("echo retained-draft");
        const commands = page.getByRole("button", { name: "命令片段", exact: true });
        await commands.focus();
        await page.keyboard.press("Enter");
        const panel = page.getByRole("dialog", { name: "Shell 与命令", exact: true });
        const close = panel.getByRole("button", { name: "关闭命令窗口", exact: true });
        await expect(panel).toBeVisible();
        await expect(commands).toHaveAttribute("aria-expanded", "true");
        if (activation === "click") {
          await close.click();
        } else {
          await close.focus();
          await page.keyboard.press(activation);
        }

        await expect(panel).toHaveCount(0);
        await expect(commands).toBeFocused();
        await expect(commands).toHaveAttribute("aria-expanded", "false");
        await page.keyboard.press("Tab");
        await expect(page.getByRole("button", { name: width === 920 ? "上下分屏" : "左右分屏", exact: true })).toBeFocused();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Enter");
        await expect(panel).toBeVisible();
        await input.focus();
        await expect(input).toBeFocused();
        await expect(rightPane).toHaveAttribute("data-primary", "true");
        await page.keyboard.press("Enter");
        await expect.poll(async () => (await rightPane.locator(".xterm-rows").innerText()).replaceAll("\n", ""))
          .toContain("retained-draft");
      });
    }

    test(`command snippets hand off to a visible right terminal at ${width}px in ${theme} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height: 620 });
      await seed(page, [host], theme);
      await showTerminal(page);
      await page.getByRole("button", { name: "左右分屏", exact: true }).click();
      const rightPane = page.locator(".session-pane").nth(1);
      const input = rightPane.locator("textarea.xterm-helper-textarea");
      await input.focus();
      await expect(rightPane).toHaveAttribute("data-primary", "true");
      await page.getByRole("button", { name: "命令片段", exact: true }).click();
      const panel = page.getByRole("dialog", { name: "Shell 与命令", exact: true });
      await expect(panel).toBeVisible();
      await fillSavedCommand(page);
      await expect(input).toBeFocused();
      await expect(panel).not.toBeVisible();
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await rightPane.locator(".xterm-rows").innerText()).replaceAll("\n", ""))
        .toContain("ls -la");
      await expect.poll(() => input.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const pane = element.closest(".session-pane")!;
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return pane.contains(hit);
      })).toBe(true);
      await expect(input).toBeFocused();
    });
  }
  for (const viewport of [{ width: 1280, height: 880 }, { width: 920, height: 620 }]) {
    test(`long host names preserve terminal controls at ${viewport.width}px in ${theme} mode`, async ({ page }) => {
      const longHost = { ...host, name: "W".repeat(80), note: "Long terminal title fixture" };
      await page.setViewportSize(viewport);
      await seed(page, [longHost], theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await showTerminal(page);
      const stageBackground = await page.locator(".terminal-stage")
        .evaluate(element => getComputedStyle(element).backgroundColor);
      for (const surface of await page.locator(".session-pane:visible .xterm-viewport, .session-pane:visible .xterm-scrollable-element").all()) {
        await expect(surface).toHaveCSS("background-color", stageBackground);
      }
      const tab = page.getByRole("button", { name: `切换到 ${longHost.name} 会话 1`, exact: true });
      const title = tab.locator(".session-tab-name");
      await expect(tab).not.toHaveAttribute("title");
      await expect(tab).toHaveAttribute("aria-label", `切换到 ${longHost.name} 会话 1`);
      await expect(tab).toHaveAttribute("aria-description", "已连接");
      await expect.poll(() => title.evaluate((element) => ({
        clipped: element.scrollWidth > element.clientWidth,
        ellipsis: getComputedStyle(element).textOverflow === "ellipsis",
      }))).toEqual({ clipped: true, ellipsis: true });

      const commands = page.getByRole("button", { name: "命令片段", exact: true });
      const split = page.getByRole("button", { name: "左右分屏", exact: true });
      const info = page.getByRole("button", { name: "更多终端操作", exact: true });
      for (const control of [commands, split, info]) await expectInViewport(control, page);
      await commands.click();
      await expect(page.getByRole("dialog", { name: "Shell 与命令", exact: true })).toBeVisible();
      await page.getByRole("dialog", { name: "Shell 与命令", exact: true }).getByRole("button", { name: "关闭弹窗", exact: true }).click();
      await split.click();
      await expect(page.locator(".pane-heading")).toHaveCount(2);
      for (const heading of await page.locator(".pane-heading").all()) {
        await expectInViewport(heading, page);
        await expect(heading.locator(".pane-focus, .pane-name")).toHaveCount(0);
        const status = heading.locator(".terminal-connection-status strong");
        await expect(status).toHaveText("已连接");
        await expectInViewport(status, page);
        await expectInViewport(heading.getByRole("button", { name: /^拖动 / }), page);
        await expectInViewport(heading.getByRole("button", { name: /^关闭 .* 面板 / }), page);
      }
      await info.click();
      await page.getByRole("menuitem", { name: "字号与布局", exact: true }).click();
      const separate = page.getByRole("menuitem", { name: "退出分屏", exact: true });
      await expectInViewport(separate, page);
      await separate.click();
      await page.getByRole("button", { name: `切换到 ${longHost.name} 会话 2`, exact: true }).hover();
      const closeSecond = page.getByRole("button", { name: `关闭 ${longHost.name} 会话 2`, exact: true });
      await expectInViewport(closeSecond, page);
      await closeSecond.click();
      await chooseTerminalAction(page, "连接信息");
      const details = page.getByRole("dialog", { name: "连接信息", exact: true });
      await expect(details).toBeVisible();
      await details.getByRole("button", { name: "关闭", exact: true }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}
