import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import type { Host, SshConfigHost } from "../../src/hosts";
import { terminalThemes, type TerminalColorScheme } from "../../src/terminal-theme";
import { createWorkspaceDocument, defaultTerminalSettings } from "../../src/workspace-storage";
import { createWorkspace } from "../../src/workspace";
import { chooseTerminalAction, activeBackendId, chooseApplicationAction, installSshMock, outputSsh, sshCalls, terminalShortcut } from "./ssh-fixture";

const workspaceKey = "suterm.workspace.v1";
const host: Host = {
  id: "personalization-host", name: "Personalization host", address: "192.0.2.151",
  port: 22, user: "tester", group: "开发环境", note: "Synthetic personalization fixture",
};
const otherHost: Host = {
  ...host, id: "personalization-other", name: "Other personalization host", address: "192.0.2.152", group: "计算节点",
};
const backgroundColors = { light: "rgb(255, 255, 255)", dark: "rgb(23, 25, 29)" };
const cursorColors = { light: "rgb(54, 95, 157)", dark: "rgb(145, 180, 250)" };
type ThemeWindow = Window & {
  __personalizationTerminals: Record<string, Terminal>;
  __personalizationBefore: Record<string, { terminal: Terminal; node: Element }>;
};

async function seed(page: Page, options: {
  theme?: TerminalColorScheme;
  hosts?: Host[];
  raw?: string;
  configHosts?: SshConfigHost[];
} = {}) {
  await installSshMock(page, true, options.configHosts);
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\n(globalThis.__personalizationTerminals ??= {})[element.dataset.sessionId] = terminal;`) });
  });
  await page.goto("/");
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
  await page.evaluate(({ hosts, theme, raw, workspaceKey }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    localStorage.setItem("mono-theme", theme);
    if (raw !== undefined) localStorage.setItem(workspaceKey, raw);
  }, { hosts: options.hosts ?? [host, otherHost], theme: options.theme ?? "light", raw: options.raw, workspaceKey });
  await page.reload();
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
}

async function openHost(page: Page, name = host.name) {
  await page.getByRole("button", { name: `打开 ${name} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
}

async function selectColorScheme(page: Page, label: string) {
  await chooseApplicationAction(page, "终端设置");
  const dialog = page.getByRole("dialog", { name: "应用设置", exact: true });
  await dialog.getByRole("combobox", { name: "终端配色", exact: true }).click();
  await page.getByRole("option", { name: label, exact: true }).click();
  await dialog.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).not.toBeVisible();
}

async function expectTerminalTheme(page: Page, scheme: TerminalColorScheme, count = 1) {
  await expect(page.locator(".terminal-workspace")).toHaveAttribute("data-terminal-theme", scheme);
  await expect(page.locator(".terminal-workspace")).toHaveAttribute("data-theme", scheme);
  await expect(page.locator(".terminal-stage")).toHaveCSS("background-color", backgroundColors[scheme]);
  await expect(page.locator(".terminal-emulator")).toHaveCount(count);
  await expect.poll(() => page.evaluate(() => {
    const terminals = (window as ThemeWindow).__personalizationTerminals;
    return Array.from(document.querySelectorAll(".terminal-emulator"), element =>
      terminals[element.getAttribute("data-session-id")!].options.theme);
  })).toEqual(Array.from({ length: count }, () => terminalThemes[scheme]));
  for (const pane of await page.locator(".session-pane:visible").all()) {
    const background = backgroundColors[scheme];
    await expect(pane).toHaveCSS("background-color", background);
    await expect(pane.locator(".xterm-viewport")).toHaveCSS("background-color", background);
    await expect(pane.locator(".xterm-scrollable-element")).toHaveCSS("background-color", background);
  }
}

async function expectCommandPanelTheme(panel: Locator, _scheme: TerminalColorScheme) {
  const colors = await panel.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.setProperty("transition", "none", "important");
    probe.style.backgroundColor = "var(--sk-overlay-bg)";
    probe.style.color = "var(--sk-fg)";
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const result = { background: style.backgroundColor, text: style.color, secondary: "" };
    probe.style.color = "var(--sk-fg-secondary)";
    result.secondary = getComputedStyle(probe).color;
    probe.remove();
    return result;
  });
  await expect(panel).toHaveCSS("background-color", colors.background);
  await expect(panel.locator(".sk-dialog-header h2")).toHaveCSS("color", colors.text);
  const command = panel.getByRole("button", { name: "查看目录", exact: true });
  await expect(command).toBeEnabled();
  await expect(command).toHaveCSS("color", colors.secondary);
}

async function fontSizes(page: Page) {
  return page.evaluate(() => {
    const terminals = (window as ThemeWindow).__personalizationTerminals;
    return Array.from(document.querySelectorAll(".terminal-emulator"), element =>
      terminals[element.getAttribute("data-session-id")!].options.fontSize);
  });
}

async function expectTerminalDropAccent(page: Page, scheme: TerminalColorScheme) {
  const panes = page.locator(".session-pane:visible");
  const source = panes.last();
  const target = panes.first();
  await source.locator(".pane-heading").hover();
  const handle = (await source.getByRole("button", { name: /^拖动 / }).boundingBox())!;
  const bounds = (await target.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 16, bounds.y + bounds.height / 2, { steps: 12 });
  const preview = page.locator(".pane-drop-preview");
  await expect(preview).toHaveAttribute("data-side", "left");
  await expect(preview).toHaveAttribute("data-valid", "true");
  await expect(preview).toHaveCSS("color", cursorColors[scheme]);
  await expect(preview).toHaveCSS("background-color", cursorColors[scheme]);
  await expect(preview).toHaveCSS("border-top-width", "0px");
  await expect(preview.locator("span")).toHaveCount(0);
  const marker = (await preview.boundingBox())!;
  expect(marker.width).toBe(3);
  expect(marker.height).toBeLessThanOrEqual(112);
  expect(marker.x - bounds.x).toBeCloseTo(4, 0);
  await expect(page.locator(".pane-drag-ghost")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  await expect(source.locator("textarea.xterm-helper-textarea")).toBeFocused();
}

test("an empty welcome workspace remembers an explicit sidebar choice across launches", async ({ page }) => {
  await seed(page);
  const hosts = page.getByRole("button", { name: "主机", exact: true });
  await expect(hosts).toHaveAttribute("aria-expanded", "true");
  await hosts.click();
  const storedSidebar = () => page.evaluate(() => localStorage.getItem("suterm.sidebar.v1"));
  await expect.poll(storedSidebar).toBe("closed");
  await page.reload();
  await expect(hosts).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "任务", exact: true })).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem("suterm.sidebar.v1", "background"));
  await page.reload();
  await expect(hosts).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "浏览全部主机", exact: true })).toHaveCount(0);
  await hosts.click();
  await page.getByRole("button", { name: "浏览全部主机", exact: true }).click();
  await expect.poll(storedSidebar).toBe("hosts");
  await expect(page.getByRole("region", { name: "主机首页" })).toBeVisible();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

for (const theme of ["dark", "light"] as const) {
  test(`the toolbar theme switch and command snippets follow the ${theme} interface independently of the terminal palette`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await seed(page, { theme });
    const next = theme === "light" ? "dark" : "light";
    const switchLabel = next === "light" ? "切换浅色模式" : "切换深色模式";
    const oppositeLabel = theme === "light" ? "切换浅色模式" : "切换深色模式";
    const preferences = page.getByRole("group", { name: "外观与设置" });
    const toggle = preferences.getByRole("button", { name: switchLabel, exact: true });
    await expect(toggle).toBeEnabled();
    await expect(toggle).not.toHaveAttribute("title");
    await toggle.hover();
    await expect(page.getByRole("tooltip")).toHaveText(switchLabel);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await toggle.focus();
    await toggle.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme", next);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", next);
    await preferences.getByRole("button", { name: oppositeLabel, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await preferences.getByRole("button", { name: "应用设置", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "应用设置", exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "设置分类" })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);

    await openHost(page);
    await selectColorScheme(page, next === "light" ? "浅色" : "深色");
    await expectTerminalTheme(page, next);
    await chooseTerminalAction(page, "命令片段");
    const panel = page.getByRole("dialog", { name: "命令", exact: true });
    await expect(panel).toBeVisible();
    await expectCommandPanelTheme(panel, theme);
    await preferences.getByRole("button", { name: switchLabel, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", next);
    await expect(panel).toBeVisible();
    await expectCommandPanelTheme(panel, next);
    await expectTerminalTheme(page, next);
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
    expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  });

  test(`a legacy terminal preference defaults to following the ${theme} interface and updates live`, async ({ page }) => {
    const archive = createWorkspaceDocument(createWorkspace(), [], [], defaultTerminalSettings,
      { connectionsOpen: true, commandsOpen: false });
    delete archive.terminalSettings.colorScheme;
    await seed(page, { theme, raw: JSON.stringify(archive) });
    await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
    await chooseApplicationAction(page, "终端设置");
    const dialog = page.getByRole("dialog", { name: "应用设置", exact: true });
    await expect(dialog.getByRole("combobox", { name: "终端配色", exact: true })).toHaveText("跟随界面（默认）");
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await openHost(page);
    await expectTerminalTheme(page, theme);
    const next = theme === "light" ? "dark" : "light";
    await page.getByRole("button", { name: next === "light" ? "切换浅色模式" : "切换深色模式", exact: true }).click();
    await expectTerminalTheme(page, next);
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).terminalSettings.colorScheme, workspaceKey)).toBe("follow");
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  });
}

test("terminal personalization updates visible and background sessions while preserving output, identity and pane fonts", async ({ page }) => {
  await seed(page);
  await openHost(page);
  const firstBackend = await activeBackendId(page);
  await outputSsh(page, firstBackend, "\r\nFIRST_COLOR_OUTPUT\r\n");
  await terminalShortcut(page, "Control+Equal");
  await openHost(page, otherHost.name);
  const secondBackend = await activeBackendId(page);
  await outputSsh(page, secondBackend, "\r\nSECOND_COLOR_OUTPUT\r\n");
  await chooseTerminalAction(page, "左右分屏");
  await terminalShortcut(page, "Control+Equal");
  await terminalShortcut(page, "Control+Equal");
  await expect.poll(() => fontSizes(page)).toEqual([15, 14, 16]);
  await expectTerminalTheme(page, "light", 3);
  await page.evaluate(() => {
    const state = window as ThemeWindow;
    state.__personalizationBefore = Object.fromEntries(Array.from(document.querySelectorAll(".terminal-emulator"), element => {
      const id = element.getAttribute("data-session-id")!;
      return [id, { terminal: state.__personalizationTerminals[id], node: element.querySelector(".xterm")! }];
    }));
  });

  await selectColorScheme(page, "深色");
  await expectTerminalTheme(page, "dark", 3);
  await expect.poll(() => fontSizes(page)).toEqual([15, 14, 16]);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expectTerminalDropAccent(page, "dark");
  await page.getByRole("button", { name: "切换深色模式", exact: true }).click();
  await expectTerminalTheme(page, "dark", 3);
  await selectColorScheme(page, "浅色");
  await expectTerminalTheme(page, "light", 3);
  await expectTerminalDropAccent(page, "light");
  await selectColorScheme(page, "跟随界面（默认）");
  await expectTerminalTheme(page, "dark", 3);
  await expect.poll(() => fontSizes(page)).toEqual([15, 14, 16]);
  await outputSsh(page, firstBackend, "\r\nFIRST_STILL_CONNECTED\r\n");
  await expect.poll(() => page.evaluate(() => {
    const state = window as ThemeWindow;
    const buffers = Object.values(state.__personalizationTerminals).map(terminal => {
      const buffer = terminal.buffer.active;
      return Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)?.translateToString(true) ?? "").join("\n");
    }).join("\n");
    return ["FIRST_COLOR_OUTPUT", "SECOND_COLOR_OUTPUT", "FIRST_STILL_CONNECTED"].every(marker => buffers.includes(marker));
  })).toBe(true);
  expect(await page.evaluate(() => {
    const state = window as ThemeWindow;
    return Array.from(document.querySelectorAll(".terminal-emulator"), element => {
      const id = element.getAttribute("data-session-id")!;
      return state.__personalizationBefore[id].terminal === state.__personalizationTerminals[id]
        && state.__personalizationBefore[id].node === element.querySelector(".xterm");
    });
  })).toEqual([true, true, true]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("an explicit terminal palette survives restart and following the interface can be restored", async ({ page }) => {
  await seed(page);
  await selectColorScheme(page, "深色");
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).terminalSettings.colorScheme, workspaceKey)).toBe("dark");
  await page.reload();
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
  await expect(page.locator(".session-tab, .terminal-emulator")).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await openHost(page);
  await expectTerminalTheme(page, "dark");
  await selectColorScheme(page, "跟随界面（默认）");
  await expectTerminalTheme(page, "light");
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).terminalSettings.colorScheme, workspaceKey)).toBe("follow");
  await page.reload();
  await openHost(page);
  await expectTerminalTheme(page, "light");
});

for (const theme of ["dark", "light"] as const) {
  for (const width of [920, 1400]) {
    test(`welcome and host navigation remain independent at ${width}px in ${theme} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 920 ? 620 : 900 });
      const hosts = Array.from({ length: 39 }, (_, index) => ({
        ...host, id: `home-host-${index}`, name: `Home node ${String(index + 1).padStart(2, "0")}`,
        address: `192.0.2.${index + 10}`, group: index % 2 ? "计算节点" : "开发环境",
      }));
      const config = { alias: "home-config", address: "198.51.100.155", user: "fixture", port: 22 };
      const archive = createWorkspaceDocument(createWorkspace(), [],
        ["removed-host", ...hosts.slice(0, 6).map(item => item.id)], defaultTerminalSettings,
        { connectionsOpen: false, commandsOpen: false });
      await seed(page, { hosts, theme, configHosts: [config], raw: JSON.stringify(archive) });
      const home = page.getByRole("region", { name: "主机首页", exact: true });
      const panel = page.getByRole("complementary", { name: "连接面板", exact: true });
      const browse = home.getByRole("button", { name: "浏览全部主机" });
      await expect(home).toBeVisible();
      await expect(panel.getByRole("article")).toHaveCount(40);
      const recent = home.getByRole("list", { name: "最近连接" }).getByRole("button");
      await expect(recent).toHaveCount(4);
      await expect(recent.first()).toHaveAccessibleName(/^继续连接 Home node 01/u);
      await expect(home.getByRole("button", { name: "终端恢复" })).toHaveCount(0);
      await expect(page.locator(".workspace-topbar, .terminal-emulator")).toHaveCount(0);
      await expect(home.getByRole("searchbox")).toHaveCount(0);
      await expect(panel.getByRole("searchbox", { name: "搜索主机" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByRole("button", { name: "主机", exact: true }).click();
      await expect(panel).toBeHidden();
      await expect(recent).toHaveCount(4);
      await browse.press("Enter");
      const search = panel.getByRole("searchbox", { name: "搜索主机" });
      await expect(search).toBeFocused();
      await search.fill(config.alias);
      await expect(panel.getByRole("article")).toHaveCount(1);
      await expect(recent).toHaveCount(4);
      expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
      await panel.getByRole("button", { name: `打开 ${config.alias} 终端`, exact: true }).press("Enter");
      await expect(page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea')).toBeFocused();
      expect((await sshCalls(page, "ssh_connect"))[0].args.host.sshAlias).toBe(config.alias);
      await page.getByRole("button", { name: `关闭 ${config.alias} 会话 1`, exact: true }).press("Enter");
      await expect(page.getByRole("button", { name: "主机", exact: true })).toBeFocused();
      await expect(recent.first()).toHaveAccessibleName(/^继续连接 home-config/u);
      await recent.first().press("Enter");
      await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
    });
  }
}
