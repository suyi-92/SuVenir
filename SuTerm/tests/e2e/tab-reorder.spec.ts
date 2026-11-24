import { expect, test, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import type { Workspace } from "../../src/workspace";
import { chooseTerminalAction, installSshMock, outputSsh, setConnectionPanelOpen, sshCalls, terminalShortcut } from "./ssh-fixture";

const host = {
  id: "tab-reorder-host", name: "tab-reorder-host", address: "192.0.2.181",
  port: 22, user: "fixture", group: "fixture", note: "Synthetic tab dragging fixture",
};
type TabTestWindow = Window & {
  __tabReorderTerminals: Record<string, Terminal>;
  __tabReorderSaved?: Array<{ id: string; terminal: Terminal; node: Element; pane: Element; xterm: Element; fontSize: number | undefined }>;
};

async function seed(page: Page, count = 3) {
  await installSshMock(page);
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\n(globalThis.__tabReorderTerminals ??= {})[element.dataset.sessionId] = terminal;`) });
  });
  await page.addInitScript(host => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("mono-theme", "light");
  }, host);
  await page.goto("/");
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  for (let number = 2; number <= count; number++) await chooseTerminalAction(page, "打开新的 SSH 会话");
  await expect(page.locator(".session-tab")).toHaveCount(count);
  await expect(page.locator(".terminal-emulator")).toHaveCount(count);
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  await setConnectionPanelOpen(page, false);
}

function tabButton(page: Page, number: number) {
  return page.getByRole("button", { name: `切换到 ${host.name} 会话 ${number}`, exact: true });
}

function tab(page: Page, number: number) {
  return page.locator(".session-tab").filter({ has: tabButton(page, number) });
}

function pane(page: Page, number: number) {
  return page.locator(`.session-pane[data-pane-number="${number}"]`);
}

async function tabNumbers(page: Page) {
  return page.locator(".session-tab-trigger").evaluateAll(elements => elements.map(element =>
    Number(element.getAttribute("aria-label")!.match(/会话 (\d+)$/u)![1])));
}

async function savedWorkspace(page: Page): Promise<Workspace> {
  const expected = await page.evaluate(() => ({
    ids: Array.from(document.querySelectorAll<HTMLElement>(".session-tab"), element => element.getAttribute("data-dock-tab-id")),
    activeTabId: document.querySelector<HTMLElement>('.session-tab:has(.session-tab-trigger[aria-pressed="true"])')?.getAttribute("data-dock-tab-id") ?? null,
    paneSessionIds: Array.from(document.querySelectorAll<HTMLElement>(".session-pane"), element => element.getAttribute("data-pane-session-id")).sort(),
  }));
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem("suterm.workspace.v1");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      workspace: { tabs: { id: string }[]; activeTabId: string | null };
      sessions: { sessionId: string }[];
    };
    return {
      ids: parsed.workspace.tabs.map(item => item.id),
      activeTabId: parsed.workspace.activeTabId,
      paneSessionIds: parsed.sessions.map(item => item.sessionId).sort(),
    };
  })).toEqual(expected);
  return page.evaluate(() => JSON.parse(localStorage.getItem("suterm.workspace.v1")!).workspace);
}

async function rememberTerminals(page: Page) {
  await page.locator(".terminal-emulator").evaluateAll(elements => {
    const current = window as TabTestWindow;
    current.__tabReorderSaved = elements.map(node => {
      const id = node.getAttribute("data-session-id")!;
      const terminal = current.__tabReorderTerminals[id];
      return { id, terminal, node, pane: node.closest(".session-pane")!, xterm: node.querySelector(".xterm")!, fontSize: terminal.options.fontSize };
    });
  });
}

async function expectRememberedTerminals(page: Page) {
  expect(await page.evaluate(() => {
    const current = window as TabTestWindow;
    return current.__tabReorderSaved!.every(saved => {
      const node = document.querySelector(`.terminal-emulator[data-session-id="${saved.id}"]`);
      return node === saved.node && node.closest(".session-pane") === saved.pane && node.querySelector(".xterm") === saved.xterm
        && current.__tabReorderTerminals[saved.id] === saved.terminal && saved.terminal.options.fontSize === saved.fontSize;
    });
  })).toBe(true);
}

async function bufferText(page: Page, number: number) {
  return pane(page, number).locator(".terminal-emulator").evaluate(element => {
    const terminal = (window as TabTestWindow).__tabReorderTerminals[element.getAttribute("data-session-id")!];
    const buffer = terminal.buffer.normal;
    return Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)!.translateToString(true)).join("\n");
  });
}

async function beginTabDrag(page: Page, number: number) {
  const button = tabButton(page, number);
  await button.scrollIntoViewIfNeeded();
  const box = (await button.boundingBox())!;
  const settings = page.getByRole("button", { name: "应用设置", exact: true });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(button).toHaveCSS("cursor", "default");
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, { steps: 3 });
  await expect(tab(page, number)).toHaveAttribute("data-tab-dragging", "true");
  await expect(button).toHaveCSS("cursor", "default");
  await expect(button).toHaveCSS("outline-style", "none");
  await expect(settings).toHaveCSS("cursor", "default");
  expect(await page.evaluate(() => document.documentElement.style.cursor)).toBe("");
}

async function previewTabOrder(page: Page, target: number, placement: "before" | "after") {
  const targetTab = tab(page, target);
  const bounds = (await targetTab.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * (placement === "before" ? 0.2 : 0.8), bounds.y + bounds.height / 2, { steps: 10 });
  const marker = page.locator(".tab-reorder-indicator");
  await expect(marker).toHaveAttribute("data-placement", placement);
  await expect(marker).toHaveAttribute("data-target-tab-id", (await targetTab.getAttribute("data-dock-tab-id"))!);
  await expect(marker).toHaveCSS("pointer-events", "none");
  await expect(page.locator(".pane-drop-preview, .tab-drag-ghost, .pane-drag-ghost")).toHaveCount(0);
}

async function expectDragFinished(page: Page) {
  await expect(page.locator(".tab-reorder-indicator, .session-tab[data-tab-dragging=\"true\"], .pane-drop-preview, .pane-docking-guide")).toHaveCount(0);
  await expect(page.locator("html[data-tab-reordering], html[data-pane-dragging]")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.hasPointerCapture(1))).toBe(false);
  expect(await page.evaluate(() => document.documentElement.style.cursor)).toBe("");
}

async function hoverOtherTab(page: Page, number: number) {
  const bounds = (await tabButton(page, number).boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 10 });
  await expect(pane(page, number)).toBeVisible();
}

async function previewPaneEdge(page: Page, number: number, side: "left" | "right" | "top" | "bottom", valid: boolean) {
  const bounds = (await pane(page, number).boundingBox())!;
  await page.mouse.move(
    side === "left" ? bounds.x + 16 : side === "right" ? bounds.x + bounds.width - 16 : bounds.x + bounds.width / 2,
    side === "top" ? bounds.y + 16 : side === "bottom" ? bounds.y + bounds.height - 16 : bounds.y + bounds.height / 2,
    { steps: 12 },
  );
  const preview = page.locator(".pane-drop-preview");
  await expect(preview).toHaveAttribute("data-side", side);
  await expect(preview).toHaveAttribute("data-valid", String(valid));
  await expect(preview).toHaveAttribute("data-target-session-id", (await pane(page, number).locator(".terminal-emulator").getAttribute("data-session-id"))!);
  await expect(preview.locator("span")).toHaveCount(0);
  const marker = (await preview.boundingBox())!;
  const horizontal = side === "top" || side === "bottom";
  expect(horizontal ? marker.height : marker.width).toBe(3);
  expect(horizontal ? marker.width : marker.height).toBeLessThanOrEqual(112);
  const edge = side === "left" ? marker.x - bounds.x
    : side === "right" ? bounds.x + bounds.width - marker.x - marker.width
    : side === "top" ? marker.y - bounds.y : bounds.y + bounds.height - marker.y - marker.height;
  expect(edge).toBeCloseTo(4, 0);
}

test("dragging a split tab reorders its whole tree in both directions and docks it without replacing terminals", async ({ page }) => {
  await seed(page, 4);
  await tabButton(page, 1).click();
  await chooseTerminalAction(page, "左右分屏");
  await expect(page.locator(".terminal-emulator")).toHaveCount(5);
  const divider = page.getByRole("separator", { name: "左右分屏比例", exact: true });
  await divider.focus();
  await divider.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  await pane(page, 5).locator("textarea").focus();
  await terminalShortcut(page, "Control+Equal");
  await expect.poll(() => savedWorkspace(page).then(workspace => (workspace.tabs[0].root as { ratio: number }).ratio)).toBe(0.55);
  const before = await savedWorkspace(page);
  const sourceRoot = before.tabs[0].root;
  const connections = await sshCalls(page, "ssh_connect");
  for (let index = 0; index < connections.length; index++) {
    await outputSsh(page, connections[index].args.sessionId, `\r\nTAB_OUTPUT_${index + 1}\r\n`);
  }
  await rememberTerminals(page);
  await beginTabDrag(page, 1);
  await previewTabOrder(page, 4, "after");
  expect(await tabNumbers(page)).toEqual([1, 2, 3, 4]);
  await page.mouse.up();
  await expect.poll(() => tabNumbers(page)).toEqual([2, 3, 4, 1]);
  await expectDragFinished(page);
  const moved = await savedWorkspace(page);
  expect(moved.activeTabId).toBe(before.activeTabId);
  expect(Object.fromEntries(moved.tabs.map(item => [item.id, item]))).toEqual(Object.fromEntries(before.tabs.map(item => [item.id, item])));
  await expectRememberedTerminals(page);
  await beginTabDrag(page, 1);
  await previewTabOrder(page, 2, "before");
  await page.mouse.up();
  await expect.poll(() => tabNumbers(page)).toEqual([1, 2, 3, 4]);
  await beginTabDrag(page, 1);
  await hoverOtherTab(page, 2);
  await previewPaneEdge(page, 2, "right", true);
  await page.mouse.up();
  await expectDragFinished(page);
  await expect(page.locator(".session-tab")).toHaveCount(3);
  await expect(pane(page, 5).locator("textarea")).toBeFocused();
  const first = (await pane(page, 1).boundingBox())!;
  const second = (await pane(page, 5).boundingBox())!;
  const target = (await pane(page, 2).boundingBox())!;
  expect(first.x).toBeGreaterThanOrEqual(target.x + target.width);
  expect(first.x + first.width).toBeLessThanOrEqual(second.x);
  const docked = await savedWorkspace(page);
  const targetRoot = docked.tabs.find(item => item.id === before.tabs[1].id)!.root;
  expect(targetRoot.type).toBe("split");
  if (targetRoot.type === "split") expect(targetRoot.children[1]).toEqual(sourceRoot);
  await expectRememberedTerminals(page);
  for (let number = 1; number <= 5; number++) await expect.poll(() => bufferText(page, number)).toContain(`TAB_OUTPUT_${number}`);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await page.keyboard.insertText("TAB_DOCK_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => [call.args.sessionId, call.args.data]))
    .toEqual([[connections[4].args.sessionId, "TAB_DOCK_INPUT"]]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(5);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("tab clicks and small movements select normally while cancelled drags keep tab ownership intact", async ({ page }) => {
  await seed(page);
  const first = tabButton(page, 1);
  const bounds = (await first.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 3, bounds.y + bounds.height / 2 + 3);
  await page.mouse.up();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(pane(page, 1).locator("textarea")).toBeFocused();
  const before = await savedWorkspace(page);
  await rememberTerminals(page);
  for (const reason of ["escape", "cancel", "capture", "blur", "outside"] as const) {
    await beginTabDrag(page, 1);
    await previewTabOrder(page, 3, "after");
    if (reason === "escape") await page.keyboard.press("Escape");
    if (reason === "cancel") await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true })));
    if (reason === "capture") {
      await page.evaluate(() => document.documentElement.releasePointerCapture(1));
      await page.mouse.move(bounds.x + 20, bounds.y + bounds.height / 2);
    }
    if (reason === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    if (reason === "outside") {
      const strip = (await page.locator(".session-tabs").boundingBox())!;
      await page.mouse.move(strip.x + strip.width + 80, strip.y + strip.height + 50);
    }
    await page.mouse.up();
    if (reason === "blur") await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expectDragFinished(page);
    expect(await tabNumbers(page)).toEqual([1, 2, 3]);
    expect(await savedWorkspace(page)).toEqual(before);
  }
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("a split tab docks through the central layout without replacing its terminals or internal ratio", async ({ page }) => {
  await seed(page, 2);
  await tabButton(page, 1).click();
  await chooseTerminalAction(page, "上下分屏");
  await expect(page.locator(".terminal-emulator")).toHaveCount(3);
  const innerDivider = page.getByRole("separator", { name: "上下分屏比例", exact: true });
  await innerDivider.focus();
  await innerDivider.press("ArrowDown");
  await expect(innerDivider).toHaveAttribute("aria-valuenow", "55");
  await expect.poll(() => savedWorkspace(page).then(workspace => {
    const root = workspace.tabs[0].root;
    return root.type === "split" ? root.ratio : null;
  })).toBe(0.55);
  const before = await savedWorkspace(page);
  const sourceRoot = before.tabs[0].root;
  const connections = await sshCalls(page, "ssh_connect");
  for (const [index, connection] of connections.entries()) {
    await outputSsh(page, connection.args.sessionId, `\r\nCENTRAL_TAB_OUTPUT_${index + 1}\r\n`);
  }
  await rememberTerminals(page);
  await beginTabDrag(page, 1);
  const guide = page.getByRole("group", { name: "拖放分屏布局", exact: true });
  await expect(guide).toBeVisible();
  await expect(guide.locator('[data-dock-guide-zone][data-disabled="true"]')).toHaveCount(8);
  await hoverOtherTab(page, 2);
  await expect(guide.locator('[data-disabled="true"]')).toHaveCount(0);
  const zone = guide.locator('[data-dock-guide-zone="wide-right-right"]');
  const bounds = (await zone.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 12 });
  await expect(zone).toHaveAttribute("data-active", "true");
  const preview = page.locator('.pane-drop-preview[data-guide-zone="wide-right-right"]');
  await expect(preview).toHaveAttribute("data-valid", "true");
  const previewBounds = (await preview.boundingBox())!;
  await page.mouse.up();
  await expectDragFinished(page);
  await expect(page.locator(".session-tab")).toHaveCount(1);
  const docked = await savedWorkspace(page);
  const root = docked.tabs[0].root;
  expect(root.type).toBe("split");
  if (root.type === "split") {
    expect(root.direction).toBe("horizontal");
    expect(root.ratio).toBeCloseTo(1 / 3, 6);
    expect(root.children[1]).toEqual(sourceRoot);
  }
  const first = (await pane(page, 1).boundingBox())!;
  const third = (await pane(page, 3).boundingBox())!;
  const placed = { x: Math.min(first.x, third.x), y: Math.min(first.y, third.y),
    width: Math.max(first.x + first.width, third.x + third.width) - Math.min(first.x, third.x),
    height: Math.max(first.y + first.height, third.y + third.height) - Math.min(first.y, third.y) };
  for (const key of ["x", "y", "width", "height"] as const) expect(placed[key]).toBeCloseTo(previewBounds[key], 0);
  await expectRememberedTerminals(page);
  for (const number of [1, 2, 3]) await expect.poll(() => bufferText(page, number)).toContain(`CENTRAL_TAB_OUTPUT_${number}`);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("dragging to overflowing tab-strip edges scrolls through the hidden tabs in either direction", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page, 8);
  const strip = page.locator(".session-tabs");
  await tabButton(page, 1).focus();
  await expect.poll(() => strip.evaluate(element => element.scrollLeft)).toBeLessThan(2);
  await beginTabDrag(page, 1);
  const bounds = (await strip.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width - 8, bounds.y + bounds.height / 2, { steps: 10 });
  await expect.poll(() => strip.evaluate(element => element.scrollLeft)).toBeGreaterThan(40);
  const overflow = (await page.getByRole("button", { name: "更多会话", exact: true }).boundingBox())!;
  await page.mouse.move(overflow.x + overflow.width / 2, overflow.y + overflow.height / 2);
  await expect(page.locator(".tab-reorder-indicator")).toHaveCount(0);
  const pausedRight = await strip.evaluate(element => element.scrollLeft);
  await page.waitForTimeout(200);
  expect(await strip.evaluate(element => element.scrollLeft)).toBe(pausedRight);
  await page.mouse.move(bounds.x + bounds.width - 8, bounds.y + bounds.height / 2);
  await expect.poll(() => strip.evaluate(element => element.scrollWidth - element.clientWidth - element.scrollLeft)).toBeLessThanOrEqual(2);
  const lastId = (await tab(page, 8).getAttribute("data-dock-tab-id"))!;
  await expect(page.locator(".tab-reorder-indicator")).toHaveAttribute("data-target-tab-id", lastId);
  await page.mouse.up();
  await expect.poll(() => tabNumbers(page)).toEqual([2, 3, 4, 5, 6, 7, 8, 1]);
  await beginTabDrag(page, 1);
  const rightmost = await strip.evaluate(element => element.scrollLeft);
  await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2, { steps: 10 });
  await expect.poll(() => strip.evaluate(element => element.scrollLeft)).toBeLessThan(rightmost - 40);
  await page.mouse.move(bounds.x - 12, bounds.y + bounds.height / 2);
  const pausedLeft = await strip.evaluate(element => element.scrollLeft);
  await page.waitForTimeout(200);
  expect(await strip.evaluate(element => element.scrollLeft)).toBe(pausedLeft);
  await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2);
  await expect.poll(() => strip.evaluate(element => element.scrollLeft)).toBeLessThanOrEqual(2);
  const firstId = (await tab(page, 2).getAttribute("data-dock-tab-id"))!;
  await expect(page.locator(".tab-reorder-indicator")).toHaveAttribute("data-target-tab-id", firstId);
  await page.mouse.up();
  await expect.poll(() => tabNumbers(page)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  await expectDragFinished(page);
  await expect(page.getByRole("button", { name: "新建终端", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "应用设置", exact: true })).toBeVisible();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(8);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("keyboard tab reordering follows the visible order and keeps normal arrow navigation and terminal input", async ({ page }) => {
  await seed(page);
  const second = tabButton(page, 2);
  await second.focus();
  await second.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(second).toBeFocused();
  await expect(second).toHaveCSS("outline-style", "solid");
  await second.press("Control+Shift+ArrowRight");
  await expect.poll(() => tabNumbers(page)).toEqual([1, 3, 2]);
  await expect(second).toBeFocused();
  await expect(second).toHaveCSS("outline-style", "solid");
  await second.press("ArrowLeft");
  await expect(tabButton(page, 3)).toBeFocused();
  expect(await tabNumbers(page)).toEqual([1, 3, 2]);
  await second.focus();
  await second.press("Control+Shift+ArrowLeft");
  await expect.poll(() => tabNumbers(page)).toEqual([1, 2, 3]);
  await second.press("Control+Shift+ArrowLeft");
  await expect.poll(() => tabNumbers(page)).toEqual([2, 1, 3]);
  await second.press("Control+Shift+ArrowLeft");
  expect(await tabNumbers(page)).toEqual([2, 1, 3]);
  await expect(second).toBeFocused();
  await expect(tabButton(page, 3)).toHaveAttribute("aria-pressed", "true");
  await second.press("Enter");
  await expect(pane(page, 2).locator("textarea")).toBeFocused();
  const connections = await sshCalls(page, "ssh_connect");
  await page.keyboard.insertText("TAB_KEYBOARD_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => [call.args.sessionId, call.args.data]))
    .toEqual([[connections[1].args.sessionId, "TAB_KEYBOARD_INPUT"]]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("closing a source tab during a drag cleans up capture and preserves the remaining sessions", async ({ page }) => {
  await seed(page);
  await tabButton(page, 1).click();
  const connections = await sshCalls(page, "ssh_connect");
  await beginTabDrag(page, 1);
  await previewTabOrder(page, 3, "after");
  await page.keyboard.press("Control+Shift+w");
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expectDragFinished(page);
  await page.mouse.up();
  expect(await tabNumbers(page)).toEqual([2, 3]);
  expect(new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)))
    .toEqual(new Set([connections[0].args.sessionId]));
  await expect(pane(page, 2).locator("textarea")).toBeFocused();
  await page.keyboard.insertText("TAB_SURVIVOR_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => [call.args.sessionId, call.args.data]))
    .toEqual([[connections[1].args.sessionId, "TAB_SURVIVOR_INPUT"]]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);

  await chooseTerminalAction(page, "左右分屏");
  await expect(pane(page, 4)).toBeVisible();
  const second = tabButton(page, 2);
  const bounds = (await second.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.keyboard.press("Control+Shift+w");
  await expect(pane(page, 4)).toHaveCount(0);
  await second.focus();
  await page.mouse.up();
  await expect(pane(page, 2).locator("textarea")).toBeFocused();
  await expectDragFinished(page);
  expect(await tabNumbers(page)).toEqual([2, 3]);
  const afterSplit = await sshCalls(page, "ssh_connect");
  expect(afterSplit).toHaveLength(4);
  expect(new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)))
    .toEqual(new Set([connections[0].args.sessionId, afterSplit[3].args.sessionId]));
});

test("an oversized tab group is rejected without losing its tree and the keyboard dock action uses the same limits", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page, 2);
  await tabButton(page, 1).click();
  await chooseTerminalAction(page, "左右分屏");
  await expect(page.locator(".terminal-emulator")).toHaveCount(3);
  await setConnectionPanelOpen(page, true);
  const before = await savedWorkspace(page);
  await rememberTerminals(page);
  await beginTabDrag(page, 1);
  await hoverOtherTab(page, 2);
  await previewPaneEdge(page, 2, "right", false);
  await expect(tabButton(page, 1)).toHaveCSS("cursor", "default");
  await expect(page.getByRole("button", { name: "应用设置", exact: true })).toHaveCSS("cursor", "default");
  expect(await page.evaluate(() => document.documentElement.style.cursor)).toBe("");
  await page.mouse.up();
  await expectDragFinished(page);
  await expect(tabButton(page, 1)).toBeFocused();
  expect(await savedWorkspace(page)).toEqual(before);
  const label = `将当前标签放到 ${host.name} 会话 2 右侧`;
  await page.locator('.session-tab-trigger[aria-pressed="true"]').press("Alt+F10");
  await expect(page.getByRole("option", { name: label, exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 880 });
  await setConnectionPanelOpen(page, false);
  await chooseTerminalAction(page, label);
  await expect(page.locator(".session-tab")).toHaveCount(1);
  await expect(pane(page, 3).locator("textarea")).toBeFocused();
  const docked = await savedWorkspace(page);
  const root = docked.tabs[0].root;
  expect(root.type).toBe("split");
  if (root.type === "split") expect(root.children[1]).toEqual(before.tabs[0].root);
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});
