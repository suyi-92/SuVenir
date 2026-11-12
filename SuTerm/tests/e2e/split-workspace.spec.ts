import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import { emitSsh, installSshMock, outputSsh, setConnectionPanelOpen, sshCalls, chooseTerminalAction } from "./ssh-fixture";

const host = {
  id: "split-workspace-host",
  name: "split-workspace-host",
  address: "192.0.2.65",
  port: 22,
  user: "tester",
  group: "开发环境",
  note: "Isolated split workspace fixture",
};

type SplitTestWindow = Window & {
  __splitTerminals: Record<string, Terminal>;
  __splitSaved?: Array<{ id: string; terminal: Terminal; element: Element; pane: Element; xterm: Element }>;
};

async function seed(page: Page) {
  await installSshMock(page);
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\n(globalThis.__splitTerminals ??= {})[element.dataset.sessionId] = terminal;`) });
  });
  await page.goto("/");
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), host);
  await page.reload();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.locator('.session-pane[data-primary="true"] .terminal-connection-status')).toContainText("已连接");
  await setConnectionPanelOpen(page, false);
}

function paneNumber(page: Page, number: number) {
  return page.locator(".session-pane").filter({
    has: page.getByRole("button", { name: `操作 ${host.name} 会话 ${number}`, exact: true }),
  });
}

function terminalNumber(page: Page, number: number) {
  return paneNumber(page, number).locator(".terminal-emulator");
}

async function split(page: Page, direction: "左右" | "上下", count: number) {
  await page.getByRole("button", { name: `${direction}分屏`, exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(count);
  await expect(page.locator(".terminal-emulator")).toHaveCount(count);
}

async function bufferText(terminal: Locator) {
  return terminal.evaluate(element => {
    const terminal = (window as SplitTestWindow).__splitTerminals[element.getAttribute("data-session-id")!];
    const buffer = terminal.buffer.active;
    return Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)!.translateToString(true)).join("");
  });
}

async function rememberTerminals(page: Page) {
  await page.locator(".terminal-emulator").evaluateAll(elements => {
    const current = window as SplitTestWindow;
    current.__splitSaved = elements.map(element => {
      const id = element.getAttribute("data-session-id")!;
      return { id, terminal: current.__splitTerminals[id], element, pane: element.closest(".session-pane")!, xterm: element.querySelector(".xterm")! };
    });
  });
}

async function expectRememberedTerminals(page: Page) {
  expect(await page.evaluate(() => {
    const current = window as SplitTestWindow;
    return current.__splitSaved!.every(saved => {
      const element = document.querySelector(`.terminal-emulator[data-session-id="${saved.id}"]`);
      return element === saved.element && element.closest(".session-pane") === saved.pane
        && element.querySelector(".xterm") === saved.xterm && current.__splitTerminals[saved.id] === saved.terminal;
    });
  })).toBe(true);
}

async function paneActions(page: Page, number: number) {
  const name = `操作 ${host.name} 会话 ${number}`;
  if (await page.locator(".session-pane:visible").count() > 1) {
    await page.getByRole("button", { name, exact: true }).click();
  } else {
    await chooseTerminalAction(page, name);
  }
  const dialog = page.getByRole("dialog", { name: "面板操作", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function selectOption(page: Page, dialog: Locator, name: string, option: string) {
  await dialog.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("mixed split directions retain terminal hosts, continuous output, ACKs and input ownership", async ({ page }) => {
  await seed(page);
  const original = page.locator(".terminal-emulator").first();
  const originalId = await original.getAttribute("data-session-id");
  await rememberTerminals(page);
  await split(page, "左右", 2);
  await expectRememberedTerminals(page);
  await terminalNumber(page, 2).locator("textarea").focus();
  await split(page, "上下", 3);
  await expectRememberedTerminals(page);
  await expect(page.locator(".session-tab")).toHaveCount(1);
  await expect(page.locator(".session-pane:visible")).toHaveCount(3);
  await expect(page.getByRole("separator", { name: "左右分屏比例", exact: true })).toHaveCount(1);
  await expect(page.getByRole("separator", { name: "上下分屏比例", exact: true })).toHaveCount(1);
  const first = await paneNumber(page, 1).boundingBox();
  const second = await paneNumber(page, 2).boundingBox();
  const third = await paneNumber(page, 3).boundingBox();
  expect(first!.x + first!.width).toBeLessThanOrEqual(second!.x);
  expect(second!.y + second!.height).toBeLessThanOrEqual(third!.y);
  expect(Math.abs(second!.x - third!.x)).toBeLessThan(1);
  expect(Math.abs(first!.height - second!.height - third!.height - 6)).toBeLessThan(2);
  const ratioDialog = await paneActions(page, 3);
  await expect(ratioDialog.getByRole("group", { name: "分屏比例", exact: true })).toBeVisible();
  await selectOption(page, ratioDialog, "调整分隔线", "上下分屏 2");
  await ratioDialog.getByRole("button", { name: "上下分屏比例，缩小前面板", exact: true }).click();
  await expect(page.getByRole("separator", { name: "上下分屏比例", exact: true, includeHidden: true })).toHaveAttribute("aria-valuenow", "45");
  await expect(page.getByRole("separator", { name: "左右分屏比例", exact: true, includeHidden: true })).toHaveAttribute("aria-valuenow", "50");
  await selectOption(page, ratioDialog, "调整分隔线", "左右分屏 1");
  await ratioDialog.getByRole("button", { name: "左右分屏比例，扩大前面板", exact: true }).click();
  await expect(page.getByRole("separator", { name: "左右分屏比例", exact: true, includeHidden: true })).toHaveAttribute("aria-valuenow", "55");
  await expect(page.getByRole("separator", { name: "上下分屏比例", exact: true, includeHidden: true })).toHaveAttribute("aria-valuenow", "45");
  await ratioDialog.getByRole("button", { name: "关闭", exact: true }).click();
  const connections = await sshCalls(page, "ssh_connect");
  for (let index = 0; index < connections.length; index++) {
    await outputSsh(page, connections[index].args.sessionId, `\r\nOUTPUT_${index + 1}\r\n`);
    const terminal = terminalNumber(page, index + 1);
    await expect.poll(() => bufferText(terminal)).toContain(`OUTPUT_${index + 1}`);
    await terminal.locator("textarea").focus();
    await page.keyboard.insertText(`INPUT_${index + 1}`);
    await expect.poll(async () => (await sshCalls(page, "ssh_write"))
      .filter(call => call.args.sessionId === connections[index].args.sessionId)
      .map(call => call.args.data).join("")).toBe(`INPUT_${index + 1}`);
  }
  for (let index = 0; index < connections.length; index++) {
    const text = await bufferText(terminalNumber(page, index + 1));
    for (let other = 0; other < connections.length; other++) {
      if (index !== other) expect(text).not.toContain(`OUTPUT_${other + 1}`);
    }
    await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
      .some(call => call.args.sessionId === connections[index].args.sessionId)).toBe(true);
  }
  expect(await page.locator(`.terminal-emulator[data-session-id="${originalId}"]`).count()).toBe(1);
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("splitting copies the selected host and each tab restores its own tree and ratio", async ({ page }) => {
  await seed(page);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await split(page, "左右", 3);
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expect(page.locator(".session-pane:visible")).toHaveCount(2);
  const horizontal = page.getByRole("separator", { name: "左右分屏比例", exact: true });
  await horizontal.focus();
  await horizontal.press("ArrowRight");
  await expect(horizontal).toHaveAttribute("aria-valuenow", "55");
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 2`, exact: true }).click();
  await expect(page.locator(".session-pane:visible")).toHaveCount(1);
  await expect(page.getByRole("separator")).toHaveCount(0);
  await split(page, "上下", 4);
  await rememberTerminals(page);
  const vertical = page.getByRole("separator", { name: "上下分屏比例", exact: true });
  await vertical.focus();
  await vertical.press("ArrowUp");
  await expect(vertical).toHaveAttribute("aria-valuenow", "45");
  const firstId = (await sshCalls(page, "ssh_connect"))[0].args.sessionId;
  await outputSsh(page, firstId, "\r\nBACKGROUND_SPLIT\r\n");
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await expect(horizontal).toHaveAttribute("aria-valuenow", "55");
  await expect(vertical).toHaveCount(0);
  await expect.poll(() => bufferText(terminalNumber(page, 1))).toContain("BACKGROUND_SPLIT");
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 2`, exact: true }).click();
  await expect(vertical).toHaveAttribute("aria-valuenow", "45");
  await expect(horizontal).toHaveCount(0);
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(4);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("split ratios support pointer dragging, keyboard bounds and pane-action adjustment controls", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await rememberTerminals(page);
  const divider = page.getByRole("separator", { name: "左右分屏比例", exact: true, includeHidden: true });
  await expect(page.locator(".split-divider-controls")).toHaveCount(0);
  const dividerStyle = await divider.evaluate(element => ({
    hitWidth: element.getBoundingClientRect().width,
    lineWidth: getComputedStyle(element, "::after").width,
    background: getComputedStyle(element).backgroundColor,
  }));
  expect(dividerStyle).toEqual({ hitWidth: 8, lineWidth: "1px", background: "rgba(0, 0, 0, 0)" });
  const bounds = (await divider.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 30);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 120, bounds.y + 30, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Number(await divider.getAttribute("aria-valuenow"))).toBeGreaterThan(55);
  await divider.focus();
  const beforeArrow = Number(await divider.getAttribute("aria-valuenow"));
  await divider.press("ArrowLeft");
  await expect.poll(async () => Number(await divider.getAttribute("aria-valuenow"))).toBeLessThan(beforeArrow);
  await divider.press("Home");
  expect(await divider.getAttribute("aria-valuenow")).toBe(await divider.getAttribute("aria-valuemin"));
  const minimumDialog = await paneActions(page, 2);
  await expect(minimumDialog.getByRole("button", { name: "左右分屏比例，缩小前面板", exact: true })).toBeDisabled();
  await expect(minimumDialog.getByRole("button", { name: "左右分屏比例，扩大前面板", exact: true })).toBeEnabled();
  await minimumDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await divider.press("End");
  expect(await divider.getAttribute("aria-valuenow")).toBe(await divider.getAttribute("aria-valuemax"));
  const dialog = await paneActions(page, 2);
  await expect(dialog.getByRole("button", { name: "左右分屏比例，缩小前面板", exact: true })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "左右分屏比例，扩大前面板", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "左右分屏比例，均分", exact: true }).click();
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  await expect(dialog.getByRole("button", { name: "左右分屏比例，缩小前面板", exact: true })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "左右分屏比例，扩大前面板", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "左右分屏比例，扩大前面板", exact: true }).click();
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  await dialog.getByRole("button", { name: "左右分屏比例，缩小前面板", exact: true }).click();
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  await dialog.getByRole("button", { name: "左右分屏比例，扩大前面板", exact: true }).click();
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  const moved = (await divider.boundingBox())!;
  await divider.dblclick({ position: { x: moved.width / 2, y: 30 } });
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  for (const pane of await page.locator(".session-pane:visible").all()) {
    expect((await pane.boundingBox())!.width).toBeGreaterThanOrEqual(240);
  }
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("moving between tabs and detaching a pane preserve connections while closing collapses only its branch", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  await split(page, "上下", 4);
  await rememberTerminals(page);
  const connections = await sshCalls(page, "ssh_connect");
  let dialog = await paneActions(page, 4);
  await selectOption(page, dialog, "目标面板", `${host.name} 会话 1`);
  await selectOption(page, dialog, "放置方向", "左右");
  await dialog.getByRole("button", { name: "移动面板", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expect(page.locator(".session-pane:visible")).toHaveCount(3);
  await expect(terminalNumber(page, 4).locator("textarea")).toBeFocused();
  await expectRememberedTerminals(page);
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 3`, exact: true }).click();
  await expect(page.locator(".session-pane:visible")).toHaveCount(1);
  await expect(page.getByRole("separator")).toHaveCount(0);
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  dialog = await paneActions(page, 4);
  await dialog.getByRole("button", { name: "移至独立标签", exact: true }).click();
  await expect(page.locator(".session-tab")).toHaveCount(3);
  await expect(page.locator(".session-pane:visible")).toHaveCount(1);
  await expect(page.getByRole("separator")).toHaveCount(0);
  await expect(page.locator(".session-pane:visible textarea")).toBeFocused();
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(4);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);

  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  dialog = await paneActions(page, 2);
  await dialog.getByRole("button", { name: "关闭面板", exact: true }).click();
  await expect(page.locator(".session-pane:visible")).toHaveCount(1);
  await expect(page.getByRole("separator")).toHaveCount(0);
  await expect(page.locator(".session-pane:visible textarea")).toBeFocused();
  await expect.poll(async () => new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)).size).toBe(1);
  expect([...new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId))])
    .toEqual([connections[1].args.sessionId]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(4);
});

test("moving within a nested tree, separating it and closing its last pane keep ownership valid", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await terminalNumber(page, 2).locator("textarea").focus();
  await split(page, "上下", 3);
  await rememberTerminals(page);
  const dialog = await paneActions(page, 3);
  await selectOption(page, dialog, "目标面板", `${host.name} 会话 1`);
  await selectOption(page, dialog, "放置方向", "上下");
  await dialog.getByRole("button", { name: "移动面板", exact: true }).click();
  await expect(page.locator(".session-pane:visible")).toHaveCount(3);
  const first = (await paneNumber(page, 1).boundingBox())!;
  const second = (await paneNumber(page, 2).boundingBox())!;
  const third = (await paneNumber(page, 3).boundingBox())!;
  expect(Math.abs(first.x - third.x)).toBeLessThan(1);
  expect(first.y + first.height).toBeLessThanOrEqual(third.y);
  expect(second.x).toBeGreaterThan(first.x);
  await expectRememberedTerminals(page);
  await chooseTerminalAction(page, "退出分屏");
  await expect(page.locator(".session-tab")).toHaveCount(3);
  await expect(page.locator(".session-pane:visible")).toHaveCount(1);
  await expect(page.getByRole("button", { name: `切换到 ${host.name} 会话 3`, exact: true })).toHaveAttribute("aria-pressed", "true");
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  const close = await paneActions(page, 3);
  await close.getByRole("button", { name: "关闭面板", exact: true }).click();
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expect(page.locator(".terminal-emulator")).toHaveCount(2);
  await expect(page.locator(".session-pane:visible textarea")).toBeFocused();
});

test("minimum windows limit new splits and retain usable existing panes after shrinking", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await seed(page);
  await split(page, "左右", 2);
  await terminalNumber(page, 2).locator("textarea").focus();
  await split(page, "左右", 3);
  await terminalNumber(page, 3).locator("textarea").focus();
  await split(page, "上下", 4);
  await rememberTerminals(page);
  await page.setViewportSize({ width: 920, height: 620 });
  await setConnectionPanelOpen(page, true);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator(".session-pane:visible")).toHaveCount(4);
  for (const pane of await page.locator(".session-pane:visible").all()) {
    const bounds = (await pane.boundingBox())!;
    expect(bounds.width).toBeGreaterThanOrEqual(240);
    expect(bounds.height).toBeGreaterThanOrEqual(140);
  }
  await terminalNumber(page, 3).locator("textarea").focus();
  await expect(page.getByRole("button", { name: "左右分屏", exact: true })).toBeDisabled();
  const connections = await sshCalls(page, "ssh_connect");
  await outputSsh(page, connections[2].args.sessionId, "\r\nNARROW_OUTPUT\r\n");
  await expect.poll(() => bufferText(terminalNumber(page, 3))).toContain("NARROW_OUTPUT");
  await setConnectionPanelOpen(page, false);
  await terminalNumber(page, 3).locator("textarea").focus();
  await page.keyboard.insertText("NARROW_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write"))
    .filter(call => call.args.sessionId === connections[2].args.sessionId).map(call => call.args.data).join(""))
    .toBe("NARROW_INPUT");
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(4);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("a disconnected split retains its pane actions and closes without stopping its sibling", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  const connections = await sshCalls(page, "ssh_connect");
  await outputSsh(page, connections[0].args.sessionId, "\r\nSURVIVING_SIBLING\r\n");
  await emitSsh(page, connections[1].args.sessionId, { type: "status", status: "disconnected", message: "Synthetic connection ended" });
  const stoppedPane = paneNumber(page, 2);
  await expect(stoppedPane.locator(".disconnected-overlay")).toBeVisible();
  const dialog = await paneActions(page, 2);
  await dialog.getByRole("button", { name: "关闭面板", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator(".terminal-emulator")).toHaveCount(1);
  await expect(page.locator(".session-pane:visible textarea")).toBeFocused();
  await expect(page.getByRole("separator")).toHaveCount(0);
  await expect.poll(() => bufferText(page.locator(".terminal-emulator"))).toContain("SURVIVING_SIBLING");
  await page.keyboard.insertText("SURVIVOR_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write"))
    .filter(call => call.args.sessionId === connections[0].args.sessionId).map(call => call.args.data).join(""))
    .toBe("SURVIVOR_INPUT");
  await expect.poll(async () => new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)).size).toBe(1);
  expect([...new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId))])
    .toEqual([connections[1].args.sessionId]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
});
