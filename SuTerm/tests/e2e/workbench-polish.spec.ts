import { expect, test, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import { terminalThemes } from "../../src/terminal-theme";
import { activeBackendId, chooseTerminalAction, installSshMock, outputSsh, sshCalls } from "./ssh-fixture";

const hosts = Array.from({ length: 40 }, (_, index) => ({
  id: `polish-host-${index}`, name: `Polish host ${String(index + 1).padStart(2, "0")}`,
  address: `192.0.2.${index + 10}`, port: 22, user: "fixture", group: "fixture",
  note: "Synthetic scrollbar and pane focus fixture",
}));
type PolishWindow = Window & { __polishTerminals: Record<string, Terminal> };
const inactiveTerminalColors = {
  light: { background: "#f1f4f8", foreground: "#454b55" },
  dark: { background: "#1a1d24", foreground: "#b8bec9" },
};

test.use({
  launchOptions: {
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: ["--disable-features=OverlayScrollbar,OverlayScrollbars,FluentOverlayScrollbar"],
  },
});

async function seed(page: Page, theme: string) {
  await installSshMock(page);
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\n(globalThis.__polishTerminals ??= {})[element.dataset.sessionId] = terminal;`) });
  });
  await page.addInitScript(({ hosts, theme }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    localStorage.setItem("mono-theme", theme);
    localStorage.setItem("suterm.design.v3", "1");
  }, { hosts, theme });
  await page.goto("/");
}

async function bufferViewport(page: Page) {
  return page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)[0].buffer.active.viewportY);
}

for (const theme of ["dark", "light"] as const) {
  test(`refined scrollbars retain dragging and pane activation stays clear in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 880 });
    await seed(page, theme);
    const home = page.getByRole("region", { name: "主机首页", exact: true });
    await expect(home).toHaveClass(/ui-scroll-area/);
    await page.getByRole("button", { name: `打开 ${hosts[0].name} 终端`, exact: true }).click();
    await expect(page.locator(".terminal-connection-status")).toContainText("已连接");
    const backendId = await activeBackendId(page);
    const list = page.locator(".connection-browser-list");
    await expect(list).toHaveClass(/ui-scroll-area/);
    expect(await list.evaluate(element => ({
      track: element.offsetWidth - element.clientWidth,
      arrow: getComputedStyle(element, "::-webkit-scrollbar-button").display,
      radius: getComputedStyle(element, "::-webkit-scrollbar-thumb").borderRadius,
    }))).toEqual({ track: 10, arrow: "none", radius: "6px" });
    await list.hover();
    await page.mouse.wheel(0, 460);
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);

    const native = await list.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const thumbHeight = element.clientHeight * element.clientHeight / element.scrollHeight;
      const thumbTop = element.scrollTop * element.clientHeight / element.scrollHeight;
      return { x: bounds.right - 5, y: bounds.top + thumbTop + thumbHeight / 2, before: element.scrollTop };
    });
    await page.mouse.move(native.x, native.y);
    await expect(list).toHaveAttribute("data-scrollbar-hover", "true");
    await page.mouse.down();
    await expect(list).toHaveAttribute("data-scrollbar-dragging", "true");
    await page.mouse.move(native.x, native.y + 150, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(native.before);

    await outputSsh(page, backendId, Array.from({ length: 400 }, (_, index) => `\r\nPOLISH_LINE_${index} fixture output`).join(""));
    await expect.poll(() => page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)[0].buffer.active.baseY)).toBeGreaterThan(200);
    expect(await page.locator(".xterm-viewport").evaluate(element => ({
      gutter: element.offsetWidth - element.clientWidth,
      overflow: getComputedStyle(element).overflowY,
    }))).toEqual({ gutter: 0, overflow: "hidden" });
    const terminal = page.locator(".terminal-emulator").first();
    const scrollbar = terminal.locator(".xterm-scrollable-element > .scrollbar.vertical");
    await terminal.hover();
    await expect(scrollbar).toHaveCSS("opacity", "0");
    const beforeWheel = await bufferViewport(page);
    await page.mouse.wheel(0, -500);
    await expect.poll(() => bufferViewport(page)).toBeLessThan(beforeWheel);
    await expect(scrollbar).toHaveCSS("opacity", "1");
    const slider = scrollbar.locator(".slider");
    await slider.hover();
    const sliderStyle = await slider.evaluate(element => {
      const style = getComputedStyle(element);
      return { width: element.getBoundingClientRect().width, border: style.borderLeftWidth,
        radius: style.borderRadius, clip: style.backgroundClip, hover: style.backgroundColor };
    });
    expect(sliderStyle).toMatchObject({ width: 14, border: "4px", radius: "8px", clip: "padding-box" });
    const sliderBox = (await slider.boundingBox())!;
    const beforeDrag = await bufferViewport(page);
    await page.mouse.move(sliderBox.x + sliderBox.width / 2, sliderBox.y + sliderBox.height / 2);
    await page.mouse.down();
    await expect(slider).toHaveClass(/active/);
    expect(await slider.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(sliderStyle.hover);
    await page.mouse.move(sliderBox.x + sliderBox.width / 2, sliderBox.y + sliderBox.height / 2 - 150, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => bufferViewport(page)).toBeLessThan(beforeDrag);
    await terminal.hover();
    await expect(terminal).not.toHaveAttribute("data-terminal-scrolling");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    await slider.hover();
    await expect(scrollbar).toHaveCSS("opacity", "1");
    const interruptedSliderBox = (await slider.boundingBox())!;
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(terminal).toHaveAttribute("data-scrollbar-suspended", "");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(terminal).not.toHaveAttribute("data-scrollbar-suspended");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    await page.mouse.move(interruptedSliderBox.x + interruptedSliderBox.width / 2, interruptedSliderBox.y + interruptedSliderBox.height / 2 + 1);
    await expect(scrollbar).toHaveCSS("opacity", "1");
    await page.mouse.down();
    await expect(slider).toHaveClass(/active/);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(slider).not.toHaveClass(/active/);
    await expect(scrollbar).toHaveCSS("opacity", "0");
    const interruptedPosition = await bufferViewport(page);
    await page.mouse.move(interruptedSliderBox.x + interruptedSliderBox.width / 2, interruptedSliderBox.y + interruptedSliderBox.height / 2 - 100);
    await page.mouse.up();
    expect(await bufferViewport(page)).toBe(interruptedPosition);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await list.hover();
    await expect(terminal).not.toHaveAttribute("data-scrollbar-pointer");
    await expect(scrollbar).toHaveCSS("opacity", "0");

    await page.getByRole("button", { name: "左右分屏", exact: true }).click();
    const panes = page.locator(".session-pane:visible");
    await expect(panes).toHaveCount(2);
    const first = panes.first();
    const second = panes.last();
    for (const pane of [first, second]) {
      await expect(pane).toHaveCSS("box-shadow", "none");
      const heading = pane.locator(".pane-heading");
      await expect(heading).toHaveCSS("height", "32px");
      await expect(heading.locator(".terminal-connection-status strong")).toHaveText("已连接");
      await expect(pane.locator(":scope > .terminal-connection-status")).toHaveCount(0);
      expect(await heading.evaluate(element => getComputedStyle(element, "::before").content)).toBe("none");
    }
    await expect(page.locator(".split-divider-controls")).toHaveCount(0);
    await expect(page.locator(".pane-focus, .pane-name")).toHaveCount(0);
    expect(await page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)
      .map(terminal => terminal.options.cursorInactiveStyle))).toEqual(["none", "none"]);
    const firstActions = first.getByRole("button", { name: `操作 ${hosts[0].name} 会话 1`, exact: true });
    await firstActions.focus();
    await firstActions.press("Tab");
    await expect(first).toHaveAttribute("data-primary", "true");
    await expect(first.locator("textarea.xterm-helper-textarea")).toBeFocused();
    await expect(first.locator(".xterm")).toHaveCSS("opacity", "1");
    await expect(second.locator(".xterm")).toHaveCSS("opacity", "1");
    await expect.poll(() => page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)
      .map(terminal => terminal.options.theme))).toEqual([
      terminalThemes[theme],
      { ...terminalThemes[theme], ...inactiveTerminalColors[theme] },
    ]);
    const activeBackground = await first.evaluate(element => getComputedStyle(element).backgroundColor);
    expect(await second.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(activeBackground);
    await second.locator(".terminal-emulator").click({ position: { x: 40, y: 40 } });
    await expect(second).toHaveAttribute("data-primary", "true");
    await expect(first).toHaveAttribute("data-primary", "false");
    await expect(second.locator("textarea.xterm-helper-textarea")).toBeFocused();
    await expect(second.locator(".xterm")).toHaveCSS("opacity", "1");
    await expect(first.locator(".xterm")).toHaveCSS("opacity", "1");
    await expect.poll(() => page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)
      .map(terminal => terminal.options.theme))).toEqual([
      { ...terminalThemes[theme], ...inactiveTerminalColors[theme] },
      terminalThemes[theme],
    ]);
    await page.emulateMedia({ forcedColors: "active" });
    await expect(first.locator(".xterm")).toHaveCSS("opacity", "1");
    await expect(second.locator(".xterm")).toHaveCSS("opacity", "1");
    await expect(second).toHaveCSS("outline-style", "solid");
    await page.emulateMedia({ forcedColors: "none" });
    await terminal.hover();
    await page.mouse.wheel(0, -100);
    await expect(scrollbar).toHaveCSS("opacity", "1");
    await second.locator(".terminal-emulator").hover();
    await expect(terminal).not.toHaveAttribute("data-terminal-scrolling");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);

    const originalElement = await terminal.elementHandle();
    await chooseTerminalAction(page, "打开新的 SSH 会话");
    const extraBackendId = await activeBackendId(page);
    await expect(terminal).not.toBeVisible();
    await expect(terminal).toHaveAttribute("data-scrollbar-suspended", "");
    await page.getByRole("button", { name: `切换到 ${hosts[0].name} 会话 1`, exact: true }).click();
    await expect(terminal).toBeVisible();
    await expect(terminal).not.toHaveAttribute("data-scrollbar-suspended");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    expect(await terminal.evaluate((element, original) => element === original, originalElement)).toBe(true);
    await terminal.hover();
    const beforeReturnWheel = await bufferViewport(page);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => bufferViewport(page)).toBeGreaterThan(beforeReturnWheel);
    await expect(scrollbar).toHaveCSS("opacity", "1");
    await page.getByRole("button", { name: `切换到 ${hosts[0].name} 会话 3`, exact: true }).hover();
    await page.getByRole("button", { name: `关闭 ${hosts[0].name} 会话 3`, exact: true }).click();
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
    expect(new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)))
      .toEqual(new Set([extraBackendId]));
  });
}
