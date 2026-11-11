import { expect, test, type Locator, type Page } from "@playwright/test";
import { installSshMock } from "./ssh-fixture";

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
  await expect(page.locator(".terminal-title")).toContainText("已连接");
}

async function showTerminal(page: Page) {
  await page.getByRole("navigation", { name: "主要导航" })
    .getByRole("button", { name: "终端", exact: true }).click();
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
  await page.getByRole("button", { name: "连接信息", exact: true }).click();
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.locator(".terminal-title")).toContainText("已断开");
  await expect(page.locator(".sidebar-sessions .session-dot"))
    .toHaveAttribute("data-connected", "false");

  await page.getByRole("navigation", { name: "主要导航" })
    .getByRole("button", { name: "主机连接", exact: true }).click();
  await page.getByRole("group", { name: "筛选主机", exact: true })
    .getByRole("button", { name: "已打开", exact: true }).click();
  const card = page.getByRole("article", { name: host.name, exact: true });
  await expect(card).toHaveAttribute("data-opened", "true");
  await expect(card.getByText("会话已打开", { exact: true })).toBeVisible();
  await expect(page.getByRole("article", { name: otherHost.name, exact: true })).toHaveCount(0);
  await expect(page.locator(".hosts-page-footer"))
    .toContainText("1 个会话已打开 · 0 个运行中");
  await expect(page.locator(".hosts-page-footer .connection-dot"))
    .toHaveAttribute("data-connected", "false");
});

test("keyboard closing a session focuses the next tab and then the empty-state action", async ({ page }) => {
  await seed(page);
  await showTerminal(page);
  await page.getByRole("button", { name: "打开新的 SSH 会话", exact: true }).click();
  const closeSecond = page.getByRole("button", { name: `关闭 ${host.name} 会话 2`, exact: true });
  await closeSecond.focus();
  await closeSecond.press("Enter");
  await expect(page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true })).toBeFocused();

  const closeLast = page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true });
  await closeLast.focus();
  await closeLast.press("Enter");
  await expect(page.getByRole("button", { name: "选择主机", exact: true })).toBeFocused();
  await expect(page.locator(".session-tab")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("searchbox", { name: "搜索主机", exact: true })).toBeFocused();
});

for (const entry of ["选择主机", "选择主机打开 SSH 会话"]) {
  test(`the empty-session ${entry} entry clears filters and opens a selected host`, async ({ page }) => {
    await seed(page);
    await page.getByRole("navigation", { name: "主机分组", exact: true })
      .getByRole("button", { name: /开发环境/ }).click();
    await page.getByRole("searchbox", { name: "搜索主机", exact: true }).fill("no matching host");
    await page.getByRole("group", { name: "筛选主机", exact: true })
      .getByRole("button", { name: "已打开", exact: true }).click();
    await showTerminal(page);
    const closeLast = page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true });
    await closeLast.focus();
    await closeLast.press("Enter");
    const choose = page.getByRole("button", { name: entry, exact: true });
    await choose.focus();
    await choose.press("Enter");

    const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(page.getByRole("group", { name: "筛选主机", exact: true })
      .getByRole("button", { name: "全部主机", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("article", { name: host.name, exact: true })).toBeVisible();
    await expect(page.getByRole("article", { name: otherHost.name, exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: `打开 ${otherHost.name} 终端`, exact: true }).click();
    await expect(page.getByRole("region", { name: `${otherHost.name} 终端面板`, exact: true })).toBeVisible();
    await expect(page.locator(".terminal-statusbar")).toContainText(`${otherHost.user}@${otherHost.address}:22`);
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
    const panel = page.getByRole("complementary", { name: "命令片段", exact: true });
    await panel.getByRole("button", { name: "填入命令 ls -la", exact: true }).click();
    await expect(input).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await rightPane.locator(".xterm-rows").innerText()).replaceAll("\n", ""))
      .toContain("ls -la");

    await page.setViewportSize({ width: 1200, height: 760 });
    await expect(panel).toBeVisible();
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
    const panel = page.getByRole("complementary", { name: "命令片段", exact: true });
    const close = panel.getByRole("button", { name: "关闭命令面板", exact: true });
    await close.focus();
    await page.setViewportSize({ width: 920, height: 620 });
    await expect(panel).toBeVisible();
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(input).toBeFocused();
    await expect(panel).not.toBeVisible();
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
        const panel = page.getByRole("complementary", { name: "命令片段", exact: true });
        const close = panel.getByRole("button", { name: "关闭命令面板", exact: true });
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
        await expect(page.getByRole("button", { name: "退出分屏", exact: true })).toBeFocused();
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
      const panel = page.getByRole("complementary", { name: "命令片段", exact: true });
      await expect(panel).toBeVisible();
      await panel.getByRole("button", { name: "填入命令 ls -la", exact: true }).click();
      await expect(input).toBeFocused();
      if (width === 920) await expect(panel).not.toBeVisible();
      else await expect(panel).toBeVisible();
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
      const longHost = { ...host, name: "n".repeat(80), note: "Long terminal title fixture" };
      await page.setViewportSize(viewport);
      await seed(page, [longHost], theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await showTerminal(page);
      const title = page.locator(".terminal-title h1");
      await expect(title).toHaveAttribute("title", longHost.name);
      await expect.poll(() => title.evaluate((element) => ({
        clipped: element.scrollWidth > element.clientWidth,
        ellipsis: getComputedStyle(element).textOverflow === "ellipsis",
      }))).toEqual({ clipped: true, ellipsis: true });

      const commands = page.getByRole("button", { name: "命令片段", exact: true });
      const split = page.getByRole("button", { name: "左右分屏", exact: true });
      const info = page.getByRole("button", { name: "连接信息", exact: true });
      for (const control of [commands, split, info]) await expectInViewport(control, page);
      await commands.click();
      await expect(page.getByRole("complementary", { name: "命令片段", exact: true })).toBeVisible();
      await commands.click();
      await split.click();
      await expect(page.locator(".pane-heading")).toHaveCount(2);
      for (const heading of await page.locator(".pane-heading").all()) {
        await expectInViewport(heading, page);
        await expect(heading.locator("span").first()).toHaveCSS("text-overflow", "ellipsis");
        await expectInViewport(heading.locator("span").last(), page);
      }
      await expectInViewport(page.getByRole("button", { name: "退出分屏", exact: true }), page);
      const closeSecond = page.getByRole("button", { name: `关闭 ${longHost.name} 会话 2`, exact: true });
      await expectInViewport(closeSecond, page);
      await closeSecond.click();
      await info.click();
      const details = page.getByRole("dialog", { name: "连接信息", exact: true });
      await expect(details).toBeVisible();
      await details.getByRole("button", { name: "关闭", exact: true }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}
