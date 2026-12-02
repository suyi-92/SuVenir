import { expect, test, type Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import type { Terminal } from "@xterm/xterm";
import { createWorkspaceDocument, defaultTerminalSettings } from "../../src/workspace-storage";
import { createWorkspace, MAX_WORKSPACE_PANE_NUMBER, MAX_WORKSPACE_TABS, openWorkspaceTab, splitWorkspacePane, workspacePanes } from "../../src/workspace";
import { chooseHostScope, chooseHostRowAction, installSshMock, outputSsh, readWorkspaceAfterConflict, setConnectionPanelOpen, sshCalls, chooseApplicationAction, chooseTerminalAction, terminalShortcut } from "./ssh-fixture";

const workspaceKey = "suterm.workspace.v1";
const host = {
  id: "restore-host", name: "restore-host", address: "192.0.2.81",
  port: 22, user: "tester", group: "开发环境", note: "Workspace recovery fixture",
};
const otherHost = { ...host, id: "replacement-host", name: "replacement-host", address: "192.0.2.82" };
type RestoreWindow = Window & { __restoreTerminals: Record<string, Terminal> };

async function instrumentTerminals(page: Page) {
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\n(globalThis.__restoreTerminals ??= {})[element.dataset.sessionId] = terminal;`) });
  });
}

async function seed(page: Page, raw?: string) {
  await installSshMock(page);
  await instrumentTerminals(page);
  await page.goto("/");
  await page.evaluate(({ hosts, raw, workspaceKey }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    if (raw !== undefined) localStorage.setItem(workspaceKey, raw);
  }, { hosts: [host, otherHost], raw, workspaceKey });
  await page.reload();
  await expect(page.getByRole("article", { name: host.name, exact: true })).toBeVisible();
}

async function openHost(page: Page, name = host.name) {
  await page.getByRole("button", { name: `打开 ${name} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
}

async function openAdditionalSession(page: Page, name: string) {
  await chooseHostRowAction(page, name, "另开会话");
}

async function storedWorkspace(page: Page) {
  return page.evaluate(key => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, workspaceKey);
}

async function currentOptions(page: Page) {
  return page.locator('.session-pane[data-primary="true"] .terminal-emulator').evaluate(element => {
    const terminal = (window as RestoreWindow).__restoreTerminals[element.getAttribute("data-session-id")!];
    return { fontSize: terminal.options.fontSize, lineHeight: terminal.options.lineHeight, scrollback: terminal.options.scrollback };
  });
}

async function rejectNextWorkspaceLock(page: Page) {
  await page.evaluate(key => {
    const original = navigator.locks.request;
    let rejectNext = true;
    Object.defineProperty(navigator.locks, "request", {
      configurable: true,
      value(name: string, ...args: unknown[]) {
        if (name === key && rejectNext) {
          rejectNext = false;
          return Promise.reject(new DOMException("Synthetic lock failure", "SecurityError"));
        }
        return Reflect.apply(original, navigator.locks, [name, ...args]);
      },
    });
  }, workspaceKey);
}

test("startup clears saved tabs and nested splits while retaining hosts, recent connections and terminal settings", async ({ page }) => {
  let workspace = openWorkspaceTab(createWorkspace(), "old-tab-a", { id: "old-pane-a", sessionId: "old-session-a", number: 1 });
  workspace = splitWorkspacePane(workspace, "old-session-a", { id: "old-pane-b", sessionId: "old-session-b", number: 2 }, "old-horizontal", "horizontal");
  workspace = splitWorkspacePane(workspace, "old-session-b", { id: "old-pane-c", sessionId: "old-session-c", number: 3 }, "old-vertical", "vertical");
  workspace = openWorkspaceTab(workspace, "old-tab-b", { id: "old-pane-d", sessionId: "old-session-d", number: 1 });
  const settings = { fontSize: 18, lineHeight: 1.8, scrollback: 5000 };
  const archive = createWorkspaceDocument(workspace, workspacePanes(workspace).map(pane => ({
    sessionId: pane.sessionId, host: pane.sessionId === "old-session-d" ? otherHost : host, fontSize: 20,
  })), [otherHost.id, host.id], settings, { connectionsOpen: false, commandsOpen: true });
  await seed(page, JSON.stringify(archive));
  await expect(page.locator(".session-tab, .terminal-emulator, .disconnected-overlay")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.getByRole("complementary", { name: "命令片段", exact: true })).toHaveCount(0);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions).toEqual([]);
  const saved = await storedWorkspace(page);
  expect(saved.workspace).toEqual(createWorkspace());
  expect(saved.preferences).toEqual({ connectionsOpen: true, commandsOpen: false });
  expect(saved.recentHostIds).toEqual([otherHost.id, host.id]);
  expect(saved.terminalSettings).toEqual({ ...settings, colorScheme: "follow" });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!))).toEqual([host, otherHost]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await openHost(page);
  await chooseHostScope(page, "最近");
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect.poll(() => currentOptions(page)).toEqual(settings);
});

test("startup stays on the host page when clearing the old layout cannot be saved and retries safely", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await setConnectionPanelOpen(page, false);
  await expect.poll(async () => (await storedWorkspace(page))?.preferences.connectionsOpen).toBe(false);
  const before = await page.evaluate(key => localStorage.getItem(key), workspaceKey);
  await page.addInitScript(key => {
    const original = Storage.prototype.setItem;
    const control = { denied: true };
    Object.assign(window, { __startupWorkspaceWrite: control });
    Storage.prototype.setItem = function (name, value) {
      if (name === key && control.denied) throw new DOMException("Synthetic startup quota failure", "QuotaExceededError");
      return original.call(this, name, value);
    };
  }, workspaceKey);
  await page.reload();
  await expect(page.locator(".session-tab, .terminal-emulator")).toHaveCount(0);
  const home = page.getByRole("region", { name: "主机首页", exact: true });
  await expect(home).toBeVisible();
  await expect(page.getByRole("button", { name: "主机", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(home.getByLabel("主机数量", { exact: true })).toHaveCount(0);
  await expect(home.getByRole("button", { name: "浏览全部主机", exact: true })).toBeVisible();
  await expect(home.getByRole("list", { name: "最近连接" }).getByRole("button")).toHaveAccessibleName(`继续连接 ${host.name}，${host.user}@${host.address}:${host.port}`);
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(before);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await page.evaluate(() => { (window as any).__startupWorkspaceWrite.denied = false; });
  await page.getByRole("button", { name: "重试保存工作区", exact: true }).click();
  await expect.poll(async () => (await storedWorkspace(page))?.sessions).toEqual([]);
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
});

test("explicit archive reread restores nested layout, ratio, active pane and per-pane font without connecting or replaying output", async ({ page }) => {
  await seed(page);
  const hostsRaw = await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"));
  await openHost(page);
  const firstBackend = (await sshCalls(page, "ssh_connect"))[0].args.sessionId;
  await outputSsh(page, firstBackend, "\r\nOUTPUT_NOT_PERSISTED\r\n");
  await setConnectionPanelOpen(page, false);
  await chooseTerminalAction(page, "左右分屏");
  const horizontal = page.getByRole("separator", { name: "左右分屏比例", exact: true });
  await horizontal.focus();
  await horizontal.press("ArrowRight");
  await expect(horizontal).toHaveAttribute("aria-valuenow", "55");
  await chooseTerminalAction(page, "上下分屏");
  await expect(page.locator(".terminal-emulator")).toHaveCount(3);
  await terminalShortcut(page, "Control+Equal");
  await terminalShortcut(page, "Control+Equal");
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.map((item: any) => item.fontSize)).toEqual([14, 14, 16]);
  const before = await storedWorkspace(page);
  await page.reload();
  await expect(page.locator(".terminal-emulator")).toHaveCount(0);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(0);
  await readWorkspaceAfterConflict(page, JSON.stringify(before));
  await expect(page.locator(".terminal-emulator")).toHaveCount(3);
  await expect(horizontal).toHaveAttribute("aria-valuenow", "55");
  await expect(page.getByRole("separator", { name: "上下分屏比例", exact: true })).toBeVisible();
  await expect.poll(async () => (await currentOptions(page)).fontSize).toBe(16);
  await expect(page.getByRole("button", { name: "主机", exact: true })).toHaveAttribute("aria-expanded", "false");
  expect((await storedWorkspace(page)).workspace).toEqual(before.workspace);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect((await page.locator(".terminal-emulator").allTextContents()).join("\n")).not.toContain("OUTPUT_NOT_PERSISTED");
  expect(JSON.stringify(before)).not.toContain(host.address);
  expect(JSON.stringify(before)).not.toContain("OUTPUT_NOT_PERSISTED");
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBe(hostsRaw);
});

test("explicit reconnect uses the current host configuration after layout restore", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  const archive = JSON.stringify(await storedWorkspace(page));
  const latest = { ...host, address: "198.51.100.81", user: "updated-user", port: 2208 };
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), [latest, otherHost]);
  await page.reload();
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(0);
  await readWorkspaceAfterConflict(page, archive);
  await expect(page.locator(".disconnected-overlay")).toBeVisible();
  const stageBox = (await page.locator(".terminal-stage-viewport").boundingBox())!;
  const overlayBox = (await page.locator(".disconnected-overlay").boundingBox())!;
  expect(Math.abs(overlayBox.x - stageBox.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs((overlayBox.x + overlayBox.width) - (stageBox.x + stageBox.width))).toBeLessThanOrEqual(0.5);
  expect(Math.abs((overlayBox.y + overlayBox.height) - (stageBox.y + stageBox.height))).toBeLessThanOrEqual(0.5);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await page.locator(".disconnected-overlay").getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  const connection = (await sshCalls(page, "ssh_connect"))[0];
  expect(connection.args.host).toMatchObject(latest);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
});

test("an explicitly reread archive retains a deleted host pane until replacement and reconnect", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  const archive = await storedWorkspace(page);
  const layout = archive.workspace;
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), otherHost);
  await page.reload();
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(0);
  await readWorkspaceAfterConflict(page, JSON.stringify(archive));
  await expect(page.locator(".terminal-emulator")).toHaveCount(1);
  await page.locator('.session-tab-trigger[aria-pressed="true"]').press("Alt+F10");
  await expect(page.getByRole("option", { name: "更换主机", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await chooseTerminalAction(page, "更换主机");
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("combobox", { name: "选择替代主机", exact: true }) });
  await dialog.getByRole("combobox", { name: "选择替代主机", exact: true }).click();
  await page.getByRole("option", { name: new RegExp(otherHost.name, "u") }).click();
  await dialog.getByRole("button", { name: "应用到面板", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  expect((await storedWorkspace(page)).workspace).toEqual(layout);
  await page.locator(".disconnected-overlay").getByRole("button", { name: "重新连接", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(1);
  expect((await sshCalls(page, "ssh_connect"))[0].args.host.id).toBe(otherHost.id);
});

for (const saved of [false, true]) {
test(`a ${saved ? "locally saved" : "discovered"} config alias absent during explicit archive reread stays disconnected`, async ({ page, context }) => {
  const config = { alias: "restore-config", address: "192.0.2.83", user: "config-user", port: 22 };
  await installSshMock(page, true, [config]);
  await page.goto("/");
  if (saved) {
    await chooseHostRowAction(page, config.alias, "编辑主机");
    const dialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
    await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
    await expect(dialog).not.toBeVisible();
  }
  await page.getByRole("button", { name: `打开 ${config.alias} 终端`, exact: true }).click();
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  const archive = JSON.stringify(await storedWorkspace(page));
  const next = await context.newPage();
  await installSshMock(next, true, []);
  await next.goto("/");
  await expect(next.locator(".terminal-emulator")).toHaveCount(0);
  await expect.poll(async () => (await storedWorkspace(next))?.sessions.length).toBe(0);
  await readWorkspaceAfterConflict(next, archive);
  await expect(next.locator(".terminal-emulator")).toHaveCount(1);
  await next.locator('.session-tab-trigger[aria-pressed="true"]').press("Alt+F10");
  await expect(next.getByRole("option", { name: "更换主机", exact: true })).toBeEnabled();
  await next.keyboard.press("Escape");
  expect(await sshCalls(next, "ssh_connect")).toHaveLength(0);
  await next.close();
});
}

test("recent connections survive closing all tabs and remain separate from the opened filter", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true }).click();
  await expect(page.locator(".session-tab")).toHaveCount(0);
  await expect.poll(async () => (await storedWorkspace(page))?.recentHostIds).toEqual([host.id]);
  await page.reload();
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(page.locator(".session-tab")).toHaveCount(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  expect((await storedWorkspace(page)).recentHostIds).toEqual([host.id]);
  await openHost(page, otherHost.name);
  await chooseHostScope(page, "最近");
  await expect(page.getByRole("article", { name: host.name, exact: true })).toBeVisible();
  await expect(page.getByRole("article", { name: host.name, exact: true })).not.toHaveAttribute("data-opened", "true");
  await expect(page.getByRole("article", { name: otherHost.name, exact: true })).toBeVisible();
  await chooseHostScope(page, "已打开");
  await expect(page.getByRole("article", { name: host.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole("article", { name: otherHost.name, exact: true })).toHaveAttribute("data-opened", "true");
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
});

test("terminal settings apply without reconnecting and survive restart as the reset defaults", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await chooseApplicationAction(page, "终端设置");
  const dialog = page.getByRole("dialog", { name: "应用设置", exact: true });
  await dialog.getByLabel("默认字号", { exact: true }).fill("18");
  await dialog.getByLabel("行距", { exact: true }).fill("1.8");
  await dialog.getByLabel("回滚行数", { exact: true }).fill("5000");
  await dialog.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await expect.poll(() => currentOptions(page)).toEqual({ fontSize: 18, lineHeight: 1.8, scrollback: 5000 });
  await dialog.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  await terminalShortcut(page, "Control+Equal");
  await expect.poll(async () => (await currentOptions(page)).fontSize).toBe(19);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions[0].fontSize).toBe(19);
  await page.reload();
  await expect(page.locator(".terminal-emulator")).toHaveCount(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await openHost(page);
  await expect.poll(() => currentOptions(page)).toEqual({ fontSize: 18, lineHeight: 1.8, scrollback: 5000 });
  await terminalShortcut(page, "Control+Equal");
  await expect.poll(async () => (await currentOptions(page)).fontSize).toBe(19);
  await terminalShortcut(page, "Control+0");
  await expect.poll(async () => (await currentOptions(page)).fontSize).toBe(18);
});

for (const raw of ["{damaged-workspace", JSON.stringify({ version: 999, secret: "preserve-original" })]) {
  test(`unreadable workspace is preserved and can be exported (${raw.startsWith("{damaged") ? "malformed" : "future version"})`, async ({ page }) => {
    await seed(page, raw);
    await expect(page.locator(".session-tab, .terminal-emulator")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
    await expect(page.getByText("工作区保存已暂停", { exact: true })).toBeVisible();
    await openHost(page);
    await setConnectionPanelOpen(page, false);
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出工作区原文", exact: true }).click();
    const download = await downloadPromise;
    expect(await readFile((await download.path())!, "utf8")).toBe(raw);
    expect(await page.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(raw);
    await expect(page.getByRole("button", { name: "重新读取工作区", exact: true })).toBeVisible();
  });
}

test("failed workspace writes retain the running layout and recover only after retry", async ({ page }) => {
  await seed(page);
  await page.evaluate(key => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && sessionStorage.getItem("deny-workspace-save") === "yes") {
        throw new DOMException("Synthetic quota failure", "QuotaExceededError");
      }
      return original.call(this, name, value);
    };
    sessionStorage.setItem("deny-workspace-save", "yes");
  }, workspaceKey);
  const before = await page.evaluate(key => localStorage.getItem(key), workspaceKey);
  await openHost(page);
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(before);
  await expect(page.locator(".terminal-emulator")).toHaveCount(1);
  await page.evaluate(() => sessionStorage.removeItem("deny-workspace-save"));
  await page.getByRole("button", { name: "重试保存工作区", exact: true }).click();
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
});

test("a rejected workspace lock can retry the latest running layout without reconnecting", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  const before = await page.evaluate(key => localStorage.getItem(key), workspaceKey);
  await rejectNextWorkspaceLock(page);
  await terminalShortcut(page, "Control+Equal");
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toBeVisible();
  await expect(page.getByText("无法访问工作区存储锁，自动保存已暂停。请检查存储权限后重试。", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "重试保存工作区", exact: true })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(before);

  await setConnectionPanelOpen(page, false);
  await chooseTerminalAction(page, "左右分屏");
  await terminalShortcut(page, "Control+Equal");
  await expect(page.locator(".terminal-emulator")).toHaveCount(2);
  expect(await page.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(before);
  await page.getByRole("button", { name: "重试保存工作区", exact: true }).click();
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.map((session: { fontSize: number }) => session.fontSize)).toEqual([15, 15]);
  expect((await storedWorkspace(page)).preferences.connectionsOpen).toBe(false);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("retry after a rejected workspace lock preserves an archive changed during the pause", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  await rejectNextWorkspaceLock(page);
  await terminalShortcut(page, "Control+Equal");
  await expect(page.getByRole("button", { name: "重试保存工作区", exact: true })).toBeVisible();
  const externalRaw = await page.evaluate(key => {
    const value = JSON.parse(localStorage.getItem(key)!);
    value.sessions[0].fontSize = 20;
    const raw = JSON.stringify(value);
    localStorage.setItem(key, raw);
    return raw;
  }, workspaceKey);

  await page.getByRole("button", { name: "重试保存工作区", exact: true }).click();
  await expect(page.getByText("工作区已在其他窗口修改，自动保存已暂停。重新读取前请先保留当前布局。", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "重试保存工作区", exact: true })).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(externalRaw);
  expect((await currentOptions(page)).fontSize).toBe(15);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("a stale window preserves the newer archive and confirms before replacing its own layout", async ({ page, context }) => {
  await seed(page);
  const other = await context.newPage();
  await installSshMock(other);
  await other.goto("/");
  await expect(other.locator(".terminal-emulator")).toHaveCount(0);
  await openHost(page);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  await readWorkspaceAfterConflict(other, JSON.stringify(await storedWorkspace(page)));
  await expect(other.locator(".terminal-emulator")).toHaveCount(1);
  expect(await sshCalls(other, "ssh_connect")).toHaveLength(0);
  await other.locator(".disconnected-overlay").getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(other.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);

  await setConnectionPanelOpen(page, false);
  await chooseTerminalAction(page, "左右分屏");
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(2);
  const newer = await page.evaluate(key => localStorage.getItem(key), workspaceKey);
  await terminalShortcut(other, "Control+Equal");
  await expect(other.getByText("工作区保存已暂停", { exact: true })).toBeVisible();
  expect(await other.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(newer);
  await expect(other.locator(".terminal-emulator")).toHaveCount(1);
  await other.getByRole("button", { name: "重新读取工作区", exact: true }).click();
  const confirmation = other.getByRole("dialog", { name: "重新读取工作区", exact: true });
  await expect(confirmation).toBeVisible();
  await expect(other.locator(".terminal-emulator")).toHaveCount(1);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(other.locator(".terminal-emulator")).toHaveCount(1);
  await other.getByRole("button", { name: "重新读取工作区", exact: true }).click();
  await confirmation.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(confirmation).not.toBeVisible();
  await expect(other.locator(".terminal-emulator")).toHaveCount(2);
  await expect(other.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
  expect(await sshCalls(other, "ssh_connect")).toHaveLength(1);
  await expect.poll(async () => new Set((await sshCalls(other, "ssh_disconnect")).map(call => call.args.sessionId)).size).toBe(1);
  expect(await other.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(newer);
  await other.close();
});

test("reloading the workspace invalidates a save waiting for its storage lock", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  const before = await page.evaluate(key => localStorage.getItem(key), workspaceKey);
  await page.evaluate(key => {
    const original = Storage.prototype.setItem;
    const control = { deny: true, writes: [] as string[], acquired: false, finished: false, release: () => undefined as void };
    Object.assign(window, { __workspaceSaveRace: control });
    Storage.prototype.setItem = function (name, value) {
      if (name === key) {
        if (control.deny) throw new DOMException("Synthetic quota failure", "QuotaExceededError");
        control.writes.push(String(value));
      }
      return original.call(this, name, value);
    };
  }, workspaceKey);
  await terminalShortcut(page, "Control+Equal");
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toBeVisible();
  await page.evaluate(key => {
    const control = (window as any).__workspaceSaveRace;
    control.deny = false;
    void navigator.locks.request(key, async () => {
      control.acquired = true;
      await new Promise<void>(resolve => { control.release = resolve; });
    }).then(() => { control.finished = true; });
  }, workspaceKey);
  await expect.poll(() => page.evaluate(() => (window as any).__workspaceSaveRace.acquired)).toBe(true);
  await page.getByRole("button", { name: "重试保存工作区", exact: true }).click();
  await expect.poll(() => page.evaluate(async key =>
    (await navigator.locks.query()).pending?.filter(lock => lock.name === key).length, workspaceKey)).toBe(1);
  await page.getByRole("button", { name: "重新读取工作区", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "重新读取工作区", exact: true });
  await dialog.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(async () => (await currentOptions(page)).fontSize).toBe(14);
  await page.evaluate(() => (window as any).__workspaceSaveRace.release());
  await expect.poll(() => page.evaluate(() => (window as any).__workspaceSaveRace.finished)).toBe(true);
  await expect.poll(() => page.evaluate(async key => {
    const locks = await navigator.locks.query();
    return [...(locks.pending ?? []), ...(locks.held ?? [])].filter(lock => lock.name === key).length;
  }, workspaceKey)).toBe(0);
  expect(await page.evaluate(() => (window as any).__workspaceSaveRace.writes)).toEqual([]);
  expect(await page.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(before);
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);

  // The cancelled drain must not block subsequent saves from the restored state.
  await terminalShortcut(page, "Control+Equal");
  await expect.poll(async () => (await storedWorkspace(page))?.sessions[0].fontSize).toBe(15);
});

test("reconnect reads a newly saved concrete config alias and lets OpenSSH resolve it", async ({ page }) => {
  await seed(page);
  await openHost(page);
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(1);
  const archive = JSON.stringify(await storedWorkspace(page));
  await page.reload();
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(0);
  await readWorkspaceAfterConflict(page, archive);
  const reconnect = page.locator(".disconnected-overlay").getByRole("button", { name: "重新连接", exact: true });
  await expect(reconnect).toBeEnabled();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  // Same-document writes deliberately send neither focus nor storage events, so
  // the click must validate current storage rather than the rendered host list.
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), [
    { ...host, auth: "default", sshAlias: "removed-config-alias" }, otherHost,
  ]);
  await reconnect.click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(1);
  expect((await sshCalls(page, "ssh_connect"))[0].args.host.sshAlias).toBe("removed-config-alias");
  await expect(page.locator(".disconnected-overlay")).toHaveCount(0);
});

test("explicitly reread status fits a minimum-width split and replacement follows its active-pane menu", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page);
  await openHost(page);
  await setConnectionPanelOpen(page, false);
  await chooseTerminalAction(page, "左右分屏");
  const divider = page.getByRole("separator", { name: "左右分屏比例", exact: true });
  await divider.focus();
  await divider.press("Home");
  const firstPane = page.locator(".session-pane:visible").first();
  await expect.poll(async () => Math.round((await firstPane.boundingBox())!.width)).toBe(240);
  const ratio = await divider.getAttribute("aria-valuenow");
  await expect.poll(async () => (await storedWorkspace(page))?.workspace.tabs[0].root.ratio).toBeLessThan(0.4);
  const archive = JSON.stringify(await storedWorkspace(page));
  await page.reload();
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(0);
  await readWorkspaceAfterConflict(page, archive);
  await expect(page.locator(".session-pane:visible")).toHaveCount(2);
  await expect(divider).toHaveAttribute("aria-valuenow", ratio!);
  await expect.poll(async () => Math.round((await firstPane.boundingBox())!.width)).toBe(240);

  for (const pane of await page.locator(".session-pane:visible").all()) {
    const bounds = (await pane.boundingBox())!;
    const notice = pane.locator(".disconnected-overlay");
    const reason = notice.getByRole("status");
    const reconnect = notice.getByRole("button", { name: "重新连接", exact: true });
    await expect(notice.getByRole("button", { name: "更换主机", exact: true })).toHaveCount(0);
    await expect(reconnect).toBeVisible();
    const reasonBox = (await reason.boundingBox())!;
    const reconnectBox = (await reconnect.boundingBox())!;
    expect(reasonBox.x + reasonBox.width).toBeLessThanOrEqual(reconnectBox.x);
    expect(reconnectBox.x).toBeGreaterThanOrEqual(bounds.x);
    expect(reconnectBox.y).toBeGreaterThanOrEqual(bounds.y);
    expect(reconnectBox.x + reconnectBox.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    expect(reconnectBox.y + reconnectBox.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1);
    await pane.locator("textarea.xterm-helper-textarea").focus();
    await expect(pane).toHaveAttribute("data-primary", "true");
    await page.locator('.session-tab-trigger[aria-pressed="true"]').press("Alt+F10");
    await expect(page.getByRole("option", { name: "更换主机", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await mkdir(".local/flat-tabs-startup", { recursive: true });
  await page.screenshot({ path: ".local/flat-tabs-startup/reread-minimum.png", fullPage: true });
});

test("capacity failures preserve explicitly reread layout and create no connections until a tab is freed", async ({ page }) => {
  let workspace = createWorkspace();
  for (let index = 0; index < MAX_WORKSPACE_TABS; index++) {
    workspace = openWorkspaceTab(workspace, `capacity-tab-${index}`, {
      id: `capacity-pane-${index}`, sessionId: `capacity-session-${index}`, number: index + 1,
    });
  }
  workspace = splitWorkspacePane(workspace, "capacity-session-0", {
    id: "capacity-pane-extra", sessionId: "capacity-session-extra", number: MAX_WORKSPACE_TABS + 1,
  }, "capacity-split");
  const document = createWorkspaceDocument(workspace, workspacePanes(workspace).map(pane => ({
    sessionId: pane.sessionId, host, fontSize: defaultTerminalSettings.fontSize,
  })), [], defaultTerminalSettings, { connectionsOpen: true, commandsOpen: false });
  await seed(page, JSON.stringify(document));
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(0);
  await readWorkspaceAfterConflict(page, JSON.stringify(document));
  await expect(page.locator(".terminal-emulator")).toHaveCount(MAX_WORKSPACE_TABS + 1);
  const before = await storedWorkspace(page);

  await openAdditionalSession(page, host.name);
  await expect(page.getByText("布局已达到工作区存档的容量上限，请关闭部分标签或减少分屏后重试。", { exact: true })).toBeVisible();
  await chooseTerminalAction(page, "退出分屏");
  await page.locator('.session-pane[data-pane-number="1"] .pane-heading').hover();
  await page.getByRole("button", { name: `拖动 ${host.name} 会话 1`, exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "移至独立标签", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  const handle = (await page.getByRole("button", { name: `拖动 ${host.name} 会话 1`, exact: true }).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  const strip = (await page.locator("[data-pane-tab-strip]").boundingBox())!;
  await page.mouse.move(strip.x + strip.width - 12, strip.y + strip.height / 2, { steps: 12 });
  await expect(page.locator(".pane-drop-preview")).toHaveAttribute("data-side", "tab");
  await expect(page.locator(".pane-drop-preview")).toHaveAttribute("data-valid", "false");
  await page.mouse.up();
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
  const expected = structuredClone(before);
  // A rejected drop restores input focus to its source.
  expected.workspace.tabs[0].activePaneId = "capacity-pane-0";
  await expect.poll(() => storedWorkspace(page)).toEqual(expected);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "更多会话", exact: true }).click();
  await page.getByRole("menuitem", { name: `${host.name} · 会话 ${MAX_WORKSPACE_TABS} · 等待连接`, exact: true }).click();
  await expect(page.getByRole("button", { name: `切换到 ${host.name} 会话 ${MAX_WORKSPACE_TABS}`, exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: `关闭 ${host.name} 会话 ${MAX_WORKSPACE_TABS}`, exact: true }).click();
  await expect.poll(async () => (await storedWorkspace(page))?.workspace.tabs.length).toBe(MAX_WORKSPACE_TABS - 1);
  await openAdditionalSession(page, host.name);
  await expect.poll(async () => (await storedWorkspace(page))?.workspace.tabs.length).toBe(MAX_WORKSPACE_TABS);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
});

test("explicitly reread maximum session numbers allow new tabs and splits to remain writable", async ({ page }) => {
  const workspace = openWorkspaceTab(createWorkspace(), "number-limit-tab", {
    id: "number-limit-pane", sessionId: "number-limit-session", number: MAX_WORKSPACE_PANE_NUMBER,
  });
  const document = createWorkspaceDocument(workspace, [{
    sessionId: "number-limit-session", host, fontSize: defaultTerminalSettings.fontSize,
  }], [], defaultTerminalSettings, { connectionsOpen: true, commandsOpen: false });
  await seed(page, JSON.stringify(document));
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(0);
  await readWorkspaceAfterConflict(page, JSON.stringify(document));
  await openAdditionalSession(page, host.name);
  await expect.poll(async () => (await storedWorkspace(page))?.workspace.tabs.length).toBe(2);
  await setConnectionPanelOpen(page, false);
  await chooseTerminalAction(page, "左右分屏");
  await expect.poll(async () => (await storedWorkspace(page))?.sessions.length).toBe(3);
  const saved = await storedWorkspace(page);
  const split = saved.workspace.tabs[1].root;
  expect(split.children.map((child: any) => child.pane.number)).toEqual([1, 2]);
  expect(saved.workspace.tabs[0].root.pane.number).toBe(MAX_WORKSPACE_PANE_NUMBER);
  await expect(page.getByText("工作区保存已暂停", { exact: true })).toHaveCount(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
});
