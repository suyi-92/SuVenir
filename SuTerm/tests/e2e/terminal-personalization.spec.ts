import { expect, test, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import type { Host, SshConfigHost } from "../../src/hosts";
import { terminalThemes, type TerminalColorScheme } from "../../src/terminal-theme";
import { createWorkspaceDocument, defaultTerminalSettings } from "../../src/workspace-storage";
import { createWorkspace } from "../../src/workspace";
import { activeBackendId, chooseApplicationAction, installSshMock, outputSsh, sshCalls, terminalShortcut } from "./ssh-fixture";

const workspaceKey = "suterm.workspace.v1";
const host: Host = {
  id: "personalization-host", name: "Personalization host", address: "192.0.2.151",
  port: 22, user: "tester", group: "开发环境", note: "Synthetic personalization fixture",
};
const otherHost: Host = {
  ...host, id: "personalization-other", name: "Other personalization host", address: "192.0.2.152", group: "计算节点",
};
const backgroundColors = { light: "rgb(247, 249, 252)", dark: "rgb(20, 23, 28)" };
const inactiveBackgroundColors = { light: "rgb(241, 244, 248)", dark: "rgb(26, 29, 36)" };
const inactiveTerminalColors = {
  light: { background: "#f1f4f8", foreground: "#454b55" },
  dark: { background: "#1a1d24", foreground: "#b8bec9" },
};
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
  await expect(page.locator('.session-pane[data-primary="true"] .terminal-connection-status')).toContainText("已连接");
}

async function selectColorScheme(page: Page, label: string) {
  await chooseApplicationAction(page, "终端设置");
  const dialog = page.getByRole("dialog", { name: "终端设置", exact: true });
  await dialog.getByRole("combobox", { name: "终端配色", exact: true }).click();
  await page.getByRole("option", { name: label, exact: true }).click();
  await dialog.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await expect(dialog).not.toBeVisible();
}

async function expectTerminalTheme(page: Page, scheme: TerminalColorScheme, count = 1) {
  await expect(page.locator(".terminal-workspace")).toHaveAttribute("data-terminal-theme", scheme);
  await expect(page.locator(".terminal-workspace")).toHaveAttribute("data-theme", scheme);
  await expect(page.locator(".terminal-stage")).toHaveCSS("background-color", backgroundColors[scheme]);
  await expect(page.locator(".terminal-emulator")).toHaveCount(count);
  const expectedThemes = await page.locator(".terminal-emulator").evaluateAll((elements, { active, inactive }) =>
    elements.map(element => element.closest('.terminal-stage[data-split="true"]')
      && element.closest('.session-pane[data-primary="false"]') ? inactive : active),
  { active: terminalThemes[scheme], inactive: { ...terminalThemes[scheme], ...inactiveTerminalColors[scheme] } });
  await expect.poll(() => page.evaluate(() => {
    const terminals = (window as ThemeWindow).__personalizationTerminals;
    return Array.from(document.querySelectorAll(".terminal-emulator"), element =>
      terminals[element.getAttribute("data-session-id")!].options.theme);
  })).toEqual(expectedThemes);
  for (const pane of await page.locator(".session-pane:visible").all()) {
    const inactive = await pane.evaluate(element => Boolean(element.closest('.terminal-stage[data-split="true"]')
      && element.closest('.session-pane[data-primary="false"]')));
    const background = inactive ? inactiveBackgroundColors[scheme] : backgroundColors[scheme];
    await expect(pane.locator(".xterm-viewport")).toHaveCSS("background-color", background);
    await expect(pane.locator(".xterm-scrollable-element")).toHaveCSS("background-color", background);
  }
}

async function fontSizes(page: Page) {
  return page.evaluate(() => {
    const terminals = (window as ThemeWindow).__personalizationTerminals;
    return Array.from(document.querySelectorAll(".terminal-emulator"), element =>
      terminals[element.getAttribute("data-session-id")!].options.fontSize);
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`a legacy terminal preference defaults to following the ${theme} interface and updates live`, async ({ page }) => {
    const archive = createWorkspaceDocument(createWorkspace(), [], [], defaultTerminalSettings,
      { connectionsOpen: true, commandsOpen: false });
    delete archive.terminalSettings.colorScheme;
    await seed(page, { theme, raw: JSON.stringify(archive) });
    await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
    await chooseApplicationAction(page, "终端设置");
    const dialog = page.getByRole("dialog", { name: "终端设置", exact: true });
    await expect(dialog.getByRole("combobox", { name: "终端配色", exact: true })).toHaveText("跟随界面（默认）");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await openHost(page);
    await expectTerminalTheme(page, theme);
    const next = theme === "light" ? "dark" : "light";
    await chooseApplicationAction(page, next === "light" ? "切换浅色模式" : "切换深色模式");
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
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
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
  await chooseApplicationAction(page, "切换深色模式");
  await expectTerminalTheme(page, "dark", 3);
  await selectColorScheme(page, "浅色");
  await expectTerminalTheme(page, "light", 3);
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
  for (const width of [920, 1280]) {
    test(`the ${theme} host home lists every host and supports filtering and keyboard opening at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 620 });
      const hosts = Array.from({ length: 18 }, (_, index) => ({
        ...host, id: `home-host-${index}`, name: `Home node ${String(index + 1).padStart(2, "0")}`,
        address: `192.0.2.${index + 10}`, group: index % 2 ? "计算节点" : "开发环境",
      }));
      const config = { alias: "home-config", address: "198.51.100.155", user: "fixture", port: 22 };
      await seed(page, { hosts, theme, configHosts: [config] });
      const home = page.getByRole("region", { name: "主机首页", exact: true });
      await expect(home.getByRole("article")).toHaveCount(19);
      await expect(page.locator(".connection-browser, .session-tab, .terminal-emulator")).toHaveCount(0);
      await expect(home.locator('[aria-label="主机数量"]')).toHaveText("19");
      await expect(home.getByRole("button", { name: "新建连接", exact: true })).toBeVisible();
      const layout = await home.evaluate(element => {
        const grid = element.querySelector(".host-home-grid")!;
        return {
          columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
          scrollable: element.scrollHeight > element.clientHeight,
          fitsViewport: element.getBoundingClientRect().bottom <= innerHeight + 1,
          documentOverflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      expect(layout.columns).toBeGreaterThanOrEqual(2);
      expect(layout).toMatchObject({ scrollable: true, fitsViewport: true, documentOverflow: false });
      expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);

      const search = home.getByRole("searchbox", { name: "搜索主机", exact: true });
      await search.fill("Home node 07");
      await expect(home.getByRole("article")).toHaveCount(1);
      await expect(home.locator('[aria-label="主机数量"]')).toHaveText("1 / 19");
      await search.fill("");
      const group = home.getByRole("combobox", { name: "主机分组", exact: true });
      await group.click();
      await page.getByRole("option", { name: "开发环境", exact: true }).click();
      await expect(home.getByRole("article")).toHaveCount(9);
      await expect(home.getByRole("status", { name: "匹配主机数量", exact: true })).toHaveText("匹配 9 台主机，共 19 台");
      await group.click();
      await page.getByRole("option", { name: "全部分组", exact: true }).click();
      await expect(home.getByRole("article")).toHaveCount(19);
      const open = home.getByRole("button", { name: `打开 ${config.alias} 终端`, exact: true });
      await open.scrollIntoViewIfNeeded();
      expect(await home.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      await open.focus();
      await open.press("Enter");
      await expect(home).toHaveCount(0);
      await expect(page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea')).toBeFocused();
      await expect(page.locator('.session-pane[data-primary="true"] .terminal-connection-status')).toContainText("已连接");
      expect((await sshCalls(page, "ssh_connect"))[0].args.host.sshAlias).toBe(config.alias);
      const close = page.getByRole("button", { name: `关闭 ${config.alias} 会话 1`, exact: true });
      await close.focus();
      await close.press("Enter");
      await expect(home).toBeVisible();
      await expect(home.getByRole("searchbox", { name: "搜索主机", exact: true })).toBeFocused();
      await expect(home.getByRole("article")).toHaveCount(19);
    });
  }
}
