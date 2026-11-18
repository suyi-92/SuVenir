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
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  await setConnectionPanelOpen(page, false);
}

function paneNumber(page: Page, number: number) {
  return page.locator(`.session-pane[data-pane-number="${number}"]`);
}

function terminalNumber(page: Page, number: number) {
  return paneNumber(page, number).locator(".terminal-emulator");
}

async function split(page: Page, direction: "左右" | "上下", count: number) {
  await chooseTerminalAction(page, `${direction}分屏`);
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

function paneHandle(page: Page, number: number) {
  return paneNumber(page, number).getByRole("button", { name: `拖动 ${host.name} 会话 ${number}`, exact: true });
}

function paneClose(page: Page, number: number) {
  return paneNumber(page, number).getByRole("button", { name: `关闭 ${host.name} 面板 ${number}`, exact: true });
}

async function beginPaneDrag(page: Page, number: number) {
  await paneNumber(page, number).locator(".pane-heading").hover();
  await expect(paneNumber(page, number).locator(".pane-drag-handle")).toHaveCSS("opacity", "1");
  const bounds = (await paneHandle(page, number).boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 10, bounds.y + bounds.height / 2 + 8, { steps: 3 });
  await expect(paneNumber(page, number).locator(".pane-drag-handle")).toHaveCSS("opacity", "0");
  await expect(paneNumber(page, number).locator(".pane-drag-handle")).toHaveCSS("pointer-events", "none");
}

async function expectQuietDropPreview(page: Page, side: "left" | "right" | "top" | "bottom" | "tab", valid: boolean) {
  const preview = page.locator(".pane-drop-preview");
  await expect(preview).toHaveAttribute("data-side", side);
  await expect(preview).toHaveAttribute("data-valid", String(valid));
  await expect(preview).not.toHaveAttribute("data-guide-zone");
  const paint = await preview.evaluate(element => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, borderWidth: style.borderTopWidth,
      borderStyle: style.borderTopStyle, radius: style.borderRadius, shadow: style.boxShadow,
      pointerEvents: style.pointerEvents, before: getComputedStyle(element, "::before").content,
      after: getComputedStyle(element, "::after").content };
  });
  expect(paint).toMatchObject({ shadow: "none", pointerEvents: "none", before: "none", after: "none" });
  if (valid) {
    expect(paint.borderWidth).toBe("0px");
    expect(paint.background).not.toBe("rgba(0, 0, 0, 0)");
  } else {
    expect(paint.borderStyle).toBe("dashed");
  }
  const marker = (await preview.boundingBox())!;
  if (side === "tab") {
    expect(marker.width).toBe(2);
    expect(marker.height).toBeLessThanOrEqual(34);
  } else {
    const horizontal = side === "top" || side === "bottom";
    expect(horizontal ? marker.height : marker.width).toBe(3);
    expect(horizontal ? marker.width : marker.height).toBeLessThanOrEqual(112);
  }
  await expect(preview.locator("span")).toHaveCount(0);
  await expect(page.locator(".pane-drag-ghost")).toHaveCount(0);
}

async function previewPaneEdge(page: Page, number: number, side: "left" | "right" | "top" | "bottom", valid = true) {
  const bounds = (await paneNumber(page, number).boundingBox())!;
  const horizontal = side === "top" || side === "bottom";
  const length = horizontal ? bounds.width : bounds.height;
  const guide = await page.locator(".pane-docking-guide").boundingBox();
  // Internal split midpoints can now be covered by the fixed layout chooser.
  const points = [length / 4, length * 3 / 4, length / 2, 12, length - 12].map(offset => ({
    x: horizontal ? bounds.x + offset : side === "left" ? bounds.x + 4 : bounds.x + bounds.width - 4,
    y: horizontal ? side === "top" ? bounds.y + 4 : bounds.y + bounds.height - 4 : bounds.y + offset,
  }));
  const point = points.find(point => !guide || point.x < guide.x || point.x > guide.x + guide.width
    || point.y < guide.y || point.y > guide.y + guide.height);
  expect(point, `The ${side} edge has a visible drop point outside the layout chooser`).toBeDefined();
  await page.mouse.move(point!.x, point!.y, { steps: 12 });
  await expectQuietDropPreview(page, side, valid);
  const preview = page.locator(".pane-drop-preview");
  await expect(preview).toHaveAttribute("data-target-session-id", (await terminalNumber(page, number).getAttribute("data-session-id"))!);
  const marker = (await preview.boundingBox())!;
  const edge = side === "left" ? marker.x - bounds.x
    : side === "right" ? bounds.x + bounds.width - marker.x - marker.width
    : side === "top" ? marker.y - bounds.y : bounds.y + bounds.height - marker.y - marker.height;
  expect(edge).toBeCloseTo(4, 0);
  expect(marker.x).toBeGreaterThanOrEqual(bounds.x);
  expect(marker.y).toBeGreaterThanOrEqual(bounds.y);
  expect(marker.x + marker.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(marker.y + marker.height).toBeLessThanOrEqual(bounds.y + bounds.height);
}

async function dragPaneToEdge(page: Page, source: number, target: number, side: "left" | "right" | "top" | "bottom") {
  await beginPaneDrag(page, source);
  await previewPaneEdge(page, target, side);
  await page.mouse.up();
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
}

async function dragPaneToNewTab(page: Page, source: number, valid = true) {
  await beginPaneDrag(page, source);
  const strip = (await page.locator("[data-pane-tab-strip]").boundingBox())!;
  await page.mouse.move(strip.x + strip.width - 12, strip.y + strip.height / 2, { steps: 12 });
  await expectQuietDropPreview(page, "tab", valid);
  await page.mouse.up();
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
}

async function panePositions(page: Page) {
  return page.locator(".session-pane:visible").evaluateAll(elements => elements.map(element => {
    const pane = element as HTMLElement;
    return { number: pane.dataset.paneNumber, left: pane.style.left, top: pane.style.top,
      width: pane.style.width, height: pane.style.height };
  }));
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
  const vertical = page.getByRole("separator", { name: "上下分屏比例", exact: true });
  const horizontal = page.getByRole("separator", { name: "左右分屏比例", exact: true });
  await vertical.focus();
  await vertical.press("ArrowUp");
  await expect(vertical).toHaveAttribute("aria-valuenow", "45");
  await expect(horizontal).toHaveAttribute("aria-valuenow", "50");
  await horizontal.focus();
  await horizontal.press("ArrowRight");
  await expect(horizontal).toHaveAttribute("aria-valuenow", "55");
  await expect(vertical).toHaveAttribute("aria-valuenow", "45");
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

test("split ratios support pointer dragging, keyboard bounds and double-click equalizing", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await rememberTerminals(page);
  const divider = page.getByRole("separator", { name: "左右分屏比例", exact: true, includeHidden: true });
  await expect(page.locator(".split-divider-controls")).toHaveCount(0);
  const dividerStyle = await divider.evaluate(element => ({
    hitWidth: element.getBoundingClientRect().width,
    lineWidth: getComputedStyle(element, "::after").width,
    lineHeight: getComputedStyle(element, "::after").height,
    lineOpacity: getComputedStyle(element, "::after").opacity,
    background: getComputedStyle(element).backgroundColor,
  }));
  expect(dividerStyle).toEqual({ hitWidth: 8, lineWidth: "2px", lineHeight: "32px", lineOpacity: "0", background: "rgba(0, 0, 0, 0)" });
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
  await divider.press("ArrowLeft");
  expect(await divider.getAttribute("aria-valuenow")).toBe(await divider.getAttribute("aria-valuemin"));
  await divider.press("End");
  expect(await divider.getAttribute("aria-valuenow")).toBe(await divider.getAttribute("aria-valuemax"));
  await divider.press("ArrowRight");
  expect(await divider.getAttribute("aria-valuenow")).toBe(await divider.getAttribute("aria-valuemax"));
  let moved = (await divider.boundingBox())!;
  await divider.dblclick({ position: { x: moved.width / 2, y: 30 } });
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  await divider.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  await divider.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  await divider.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "55");
  moved = (await divider.boundingBox())!;
  await divider.dblclick({ position: { x: moved.width / 2, y: 30 } });
  await expect(divider).toHaveAttribute("aria-valuenow", "50");
  for (const pane of await page.locator(".session-pane:visible").all()) {
    expect((await pane.boundingBox())!.width).toBeGreaterThanOrEqual(240);
  }
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

for (const direction of ["左右", "上下"] as const) {
  test(`${direction} split resizing keeps headers with their terminals and stops after interruption`, async ({ page }) => {
    await seed(page);
    await split(page, direction, 2);
    await rememberTerminals(page);
    const divider = page.getByRole("separator", { name: `${direction}分屏比例`, exact: true });
    const horizontal = direction === "左右";
    const calls = await sshCalls(page, "ssh_connect");
    for (const call of calls) await outputSsh(page, call.args.sessionId, "\r\nRESIZE_HISTORY\r\nfixture$ ");

    async function startResize() {
      const bounds = (await divider.boundingBox())!;
      const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await expect(divider.locator("..")).toHaveAttribute("data-dragging", "true");
      return point;
    }

    const origin = await startResize();
    for (const offset of [-80, 100, -40, 0]) {
      await page.mouse.move(origin.x + (horizontal ? offset : 0), origin.y + (horizontal ? 0 : offset), { steps: 8 });
      expect(await page.locator(".session-pane:visible").evaluateAll(elements => elements.every(element => {
        const pane = element.getBoundingClientRect();
        const heading = element.querySelector(".pane-heading")!.getBoundingClientRect();
        const emulator = element.querySelector(".terminal-emulator")!.getBoundingClientRect();
        const row = element.querySelector(".xterm-rows > div")!.getBoundingClientRect();
        return Math.abs(heading.top - pane.top) <= 4 && Math.abs(emulator.top - heading.bottom) <= 0.5
          && row.top >= heading.bottom - 0.5 && emulator.bottom <= pane.bottom + 0.5;
      }))).toBe(true);
      await expectRememberedTerminals(page);
    }
    await page.mouse.up();

    for (const interruption of ["pointercancel", "lostcapture", "blur", "Escape", "hidden"] as const) {
      const point = await startResize();
      await page.mouse.move(point.x + (horizontal ? 40 : 0), point.y + (horizontal ? 0 : 40), { steps: 6 });
      const ratio = await divider.getAttribute("aria-valuenow");
      if (interruption === "pointercancel") {
        await divider.dispatchEvent("pointercancel", { pointerId: 1, pointerType: "mouse", bubbles: true });
      } else if (interruption === "lostcapture") {
        await divider.evaluate(element => element.releasePointerCapture(1));
        // Chromium applies a pending capture release on the next pointer event.
        await page.mouse.move(point.x + (horizontal ? 40 : 1), point.y + (horizontal ? 1 : 40));
      } else if (interruption === "blur") {
        await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      } else if (interruption === "Escape") {
        await page.keyboard.press("Escape");
      } else {
        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", { configurable: true, value: true });
          document.dispatchEvent(new Event("visibilitychange"));
        });
      }
      await expect(divider.locator("..")).not.toHaveAttribute("data-dragging");
      await page.mouse.move(point.x - (horizontal ? 90 : 0), point.y - (horizontal ? 0 : 90), { steps: 6 });
      expect(await divider.getAttribute("aria-valuenow")).toBe(ratio);
      await page.mouse.up();
      if (interruption === "blur") await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      if (interruption === "hidden") await page.evaluate(() => {
        Reflect.deleteProperty(document, "hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }
    await expectRememberedTerminals(page);
    for (const terminal of await page.locator(".terminal-emulator").all()) expect(await bufferText(terminal)).toContain("RESIZE_HISTORY");
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
    expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  });
}

test("moving between tabs and detaching a pane preserve connections while closing collapses only its branch", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  await split(page, "上下", 4);
  await rememberTerminals(page);
  const connections = await sshCalls(page, "ssh_connect");
  const handle = paneHandle(page, 4);
  await handle.focus();
  await handle.press("Enter");
  await page.getByRole("menuitem", { name: `放到 ${host.name} 会话 1 右侧`, exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expect(page.locator(".session-pane:visible")).toHaveCount(3);
  await expect(terminalNumber(page, 4).locator("textarea")).toBeFocused();
  await expectRememberedTerminals(page);
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 3`, exact: true }).click();
  await expect(page.locator(".session-pane:visible")).toHaveCount(1);
  await expect(page.getByRole("separator")).toHaveCount(0);
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await dragPaneToNewTab(page, 4);
  await expect(page.locator(".session-tab")).toHaveCount(3);
  await expect(page.locator(".session-pane:visible")).toHaveCount(1);
  await expect(page.getByRole("separator")).toHaveCount(0);
  await expect(page.locator(".session-pane:visible textarea")).toBeFocused();
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(4);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);

  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await paneClose(page, 2).click();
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
  await dragPaneToEdge(page, 3, 1, "bottom");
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
  await paneClose(page, 3).click();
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
  await page.locator('.session-tab-trigger[aria-pressed="true"]').press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "左右分屏", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  const connections = await sshCalls(page, "ssh_connect");
  await outputSsh(page, connections[2].args.sessionId, "\r\nNARROW_OUTPUT\r\n");
  await expect.poll(() => bufferText(terminalNumber(page, 3))).toContain("NARROW_OUTPUT");
  const beforeMove = await panePositions(page);
  await beginPaneDrag(page, 3);
  await previewPaneEdge(page, 1, "right", false);
  await page.mouse.up();
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
  expect(await panePositions(page)).toEqual(beforeMove);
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

test("a disconnected split retains its close button without stopping its sibling", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  const connections = await sshCalls(page, "ssh_connect");
  await outputSsh(page, connections[0].args.sessionId, "\r\nSURVIVING_SIBLING\r\n");
  await emitSsh(page, connections[1].args.sessionId, { type: "status", status: "disconnected", message: "Synthetic connection ended" });
  const stoppedPane = paneNumber(page, 2);
  await expect(stoppedPane.locator(".disconnected-overlay")).toBeVisible();
  await paneClose(page, 2).click();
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

for (const side of ["left", "right", "top", "bottom"] as const) {
  test(`dragging a pane to the ${side} edge keeps its output, font size and connection`, async ({ page }) => {
    await seed(page);
    await split(page, "左右", 2);
    const connections = await sshCalls(page, "ssh_connect");
    await outputSsh(page, connections[0].args.sessionId, "\r\nFIRST_DOCK_OUTPUT\r\n");
    await outputSsh(page, connections[1].args.sessionId, "\r\nSECOND_DOCK_OUTPUT\r\n");
    await terminalNumber(page, 2).locator("textarea").focus();
    await page.keyboard.press("Control+Equal");
    const sourceId = (await terminalNumber(page, 2).getAttribute("data-session-id"))!;
    await expect.poll(() => page.evaluate(id =>
      (window as SplitTestWindow).__splitTerminals[id].options.fontSize, sourceId)).toBe(15);
    await rememberTerminals(page);
    await expect(page.getByRole("dialog", { name: "面板操作", exact: true })).toHaveCount(0);
    await dragPaneToEdge(page, 2, 1, side);

    const first = (await paneNumber(page, 1).boundingBox())!;
    const second = (await paneNumber(page, 2).boundingBox())!;
    if (side === "left") expect(second.x + second.width).toBeLessThanOrEqual(first.x);
    if (side === "right") expect(first.x + first.width).toBeLessThanOrEqual(second.x);
    if (side === "top") expect(second.y + second.height).toBeLessThanOrEqual(first.y);
    if (side === "bottom") expect(first.y + first.height).toBeLessThanOrEqual(second.y);
    await expect(paneNumber(page, 2)).toHaveAttribute("data-primary", "true");
    await expect(terminalNumber(page, 2).locator("textarea")).toBeFocused();
    await expectRememberedTerminals(page);
    await expect.poll(() => bufferText(terminalNumber(page, 1))).toContain("FIRST_DOCK_OUTPUT");
    await expect.poll(() => bufferText(terminalNumber(page, 2))).toContain("SECOND_DOCK_OUTPUT");
    expect(await page.evaluate(id => (window as SplitTestWindow).__splitTerminals[id].options.fontSize, sourceId)).toBe(15);
    expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
    await page.keyboard.insertText(`DOCK_${side}_INPUT`);
    await expect.poll(async () => (await sshCalls(page, "ssh_write"))
      .filter(call => call.args.sessionId === connections[1].args.sessionId).map(call => call.args.data).join(""))
      .toBe(`DOCK_${side}_INPUT`);
    expect((await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === connections[0].args.sessionId)).toHaveLength(0);
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  });
}

test("pane dragging cancels cleanly on Escape, pointer cancellation, lost capture and window blur", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await rememberTerminals(page);
  const positions = await panePositions(page);
  for (const cancellation of ["Escape", "pointercancel", "lostcapture", "blur"]) {
    await beginPaneDrag(page, 2);
    await expect(page.getByRole("group", { name: "拖放分屏布局", exact: true })).toBeVisible();
    await previewPaneEdge(page, 1, "left");
    if (cancellation === "Escape") await page.keyboard.press("Escape");
    if (cancellation === "pointercancel") {
      await paneHandle(page, 2).evaluate(element => element.dispatchEvent(
        new PointerEvent("pointercancel", { pointerId: 1, pointerType: "mouse", bubbles: true })));
    }
    if (cancellation === "lostcapture") {
      await page.evaluate(() => {
        const capture = document.documentElement;
        if (capture.hasPointerCapture(1)) capture.releasePointerCapture(1);
      });
      await page.mouse.move(40, 100);
    }
    if (cancellation === "blur") await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(page.locator(".pane-drop-preview, .pane-docking-guide")).toHaveCount(0);
    await page.mouse.up();
    if (cancellation === "blur") await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect(await panePositions(page)).toEqual(positions);
    await expectRememberedTerminals(page);
  }
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("central pane layouts stay fixed while dragging and preview the exact unequal placement", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  const connections = await sshCalls(page, "ssh_connect");
  await outputSsh(page, connections[0].args.sessionId, "\r\nCENTRAL_FIRST_OUTPUT\r\n");
  await outputSsh(page, connections[1].args.sessionId, "\r\nCENTRAL_MOVED_OUTPUT\r\n");
  await rememberTerminals(page);
  await paneNumber(page, 2).locator(".pane-heading").hover();
  const handle = (await paneHandle(page, 2).boundingBox())!;
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 3, y);
  await expect(page.locator(".pane-docking-guide")).toHaveCount(0);
  await page.mouse.move(x + 10, y);
  const guide = page.getByRole("group", { name: "拖放分屏布局", exact: true });
  await expect(guide).toBeVisible();
  await expect(guide).toHaveCSS("position", "fixed");
  await expect(guide.locator("[data-dock-guide-zone]")).toHaveCount(8);
  await expect(guide.locator('[data-disabled="true"]')).toHaveCount(0);
  const viewport = (await page.locator(".terminal-stage-viewport").boundingBox())!;
  const guideBounds = (await guide.boundingBox())!;
  expect(guideBounds.x + guideBounds.width / 2).toBeCloseTo(viewport.x + viewport.width / 2, 0);
  expect(guideBounds.y + guideBounds.height / 2).toBeCloseTo(viewport.y + viewport.height / 2, 0);
  const zone = guide.locator('[data-dock-guide-zone="wide-left-right"]');
  const zoneBounds = (await zone.boundingBox())!;
  await page.mouse.move(zoneBounds.x + zoneBounds.width / 2, zoneBounds.y + zoneBounds.height / 2, { steps: 12 });
  await expect(zone).toHaveAttribute("data-active", "true");
  const preview = page.locator('.pane-drop-preview[data-guide-zone="wide-left-right"]');
  await expect(preview).toHaveAttribute("data-valid", "true");
  await expect(preview).toHaveAttribute("data-target-session-id", (await terminalNumber(page, 1).getAttribute("data-session-id"))!);
  expect(await guide.boundingBox()).toEqual(guideBounds);
  const previewBounds = (await preview.boundingBox())!;
  await page.mouse.up();
  await expect(page.locator(".pane-docking-guide, .pane-drop-preview")).toHaveCount(0);
  await expect(page.getByRole("separator", { name: "左右分屏比例", exact: true })).toHaveAttribute("aria-valuenow", "67");
  const placed = (await paneNumber(page, 2).boundingBox())!;
  for (const key of ["x", "y", "width", "height"] as const) expect(placed[key]).toBeCloseTo(previewBounds[key], 0);
  const other = (await paneNumber(page, 1).boundingBox())!;
  expect(placed.width / (other.width + placed.width)).toBeCloseTo(1 / 3, 2);
  await expectRememberedTerminals(page);
  await expect.poll(() => bufferText(terminalNumber(page, 1))).toContain("CENTRAL_FIRST_OUTPUT");
  await expect.poll(() => bufferText(terminalNumber(page, 2))).toContain("CENTRAL_MOVED_OUTPUT");
  await expect(terminalNumber(page, 2).locator("textarea")).toBeFocused();
  await page.keyboard.insertText("CENTRAL_MOVED_INPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => [call.args.sessionId, call.args.data]))
    .toEqual([[connections[1].args.sessionId, "CENTRAL_MOVED_INPUT"]]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("central layouts reject a sole pane and disappear if the dragged source closes", async ({ page }) => {
  await seed(page);
  const initial = await panePositions(page);
  await beginPaneDrag(page, 1);
  const guide = page.getByRole("group", { name: "拖放分屏布局", exact: true });
  await expect(guide.locator('[data-dock-guide-zone][data-disabled="true"]')).toHaveCount(8);
  const zone = guide.locator('[data-dock-guide-zone="columns-left"]');
  const bounds = (await zone.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 8 });
  await expect(zone).toHaveAttribute("data-active", "true");
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
  await page.mouse.up();
  await expect(guide).toHaveCount(0);
  expect(await panePositions(page)).toEqual(initial);
  await split(page, "左右", 2);
  const connections = await sshCalls(page, "ssh_connect");
  await beginPaneDrag(page, 2);
  await expect(guide).toBeVisible();
  await page.keyboard.press("Control+Shift+w");
  await expect(paneNumber(page, 2)).toHaveCount(0);
  await expect(page.locator(".pane-docking-guide, .pane-drop-preview")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-pane-dragging");
  await page.mouse.up();
  await expect(paneNumber(page, 1)).toBeVisible();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  await expect.poll(async () => new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)))
    .toEqual(new Set([connections[1].args.sessionId]));
});

test("a central placement previews the clamped scroll position when an overflowing layout becomes smaller", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await seed(page);
  await split(page, "左右", 2);
  await terminalNumber(page, 2).locator("textarea").focus();
  await split(page, "左右", 3);
  await page.setViewportSize({ width: 920, height: 620 });
  await setConnectionPanelOpen(page, true);
  const viewport = page.locator(".terminal-stage-viewport");
  await expect.poll(() => viewport.evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);
  await viewport.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await beginPaneDrag(page, 3);
  expect(await viewport.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  const zone = page.locator('[data-dock-guide-zone="rows-bottom"]');
  await expect(zone).not.toHaveAttribute("data-disabled");
  const bounds = (await zone.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 12 });
  const preview = page.locator('.pane-drop-preview[data-guide-zone="rows-bottom"]');
  await expect(preview).toHaveAttribute("data-valid", "true");
  const previewBounds = (await preview.boundingBox())!;
  await page.mouse.up();
  await expect(page.locator(".pane-docking-guide, .pane-drop-preview")).toHaveCount(0);
  await expect.poll(() => viewport.evaluate(element => element.scrollLeft)).toBe(0);
  const placed = (await paneNumber(page, 3).boundingBox())!;
  for (const key of ["x", "y", "width", "height"] as const) expect(placed[key]).toBeCloseTo(previewBounds[key], 0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("dropping in a pane center, its own pane or outside the workspace keeps the layout", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await rememberTerminals(page);
  const positions = await panePositions(page);
  for (const destination of ["center", "self", "outside"]) {
    await beginPaneDrag(page, 2);
    const target = (await paneNumber(page, destination === "self" ? 2 : 1).boundingBox())!;
    const point = destination === "outside" ? { x: -20, y: -20 }
      : { x: target.x + target.width / 2, y: target.y + target.height / 2 };
    await page.mouse.move(point.x, point.y, { steps: 10 });
    await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
    await page.mouse.up();
    expect(await panePositions(page)).toEqual(positions);
    await expectRememberedTerminals(page);
  }
  const handle = paneHandle(page, 2);
  await handle.focus();
  await handle.press("Enter");
  await expect(page.getByRole("menuitem", { name: "移至独立标签", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("pane drop feedback stays on the hovered edge and clears when the pointer leaves or the button is released", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await seed(page);
  await split(page, "上下", 2);
  await rememberTerminals(page);
  const positions = await panePositions(page);
  const target = (await paneNumber(page, 1).boundingBox())!;
  const source = (await paneNumber(page, 2).boundingBox())!;
  const centerX = target.x + target.width / 2;
  await beginPaneDrag(page, 2);
  await page.mouse.move(centerX, target.y + target.height - 80, { steps: 10 });
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
  await previewPaneEdge(page, 1, "bottom");
  await page.mouse.move(centerX, target.y + target.height / 2, { steps: 10 });
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
  await page.mouse.move(source.x + 12, source.y + source.height / 2, { steps: 10 });
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
  await previewPaneEdge(page, 1, "bottom");
  await page.evaluate(({ x, y }) => document.dispatchEvent(new PointerEvent("pointermove", {
    pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 0, clientX: x, clientY: y, bubbles: true,
  })), { x: centerX, y: target.y + target.height - 12 });
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-pane-dragging");
  expect(await page.evaluate(() => document.documentElement.hasPointerCapture(1))).toBe(false);
  await page.mouse.up();
  expect(await panePositions(page)).toEqual(positions);
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("a pane dragged to a tab insertion line creates its new tab at that position without a text overlay", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await rememberTerminals(page);
  await beginPaneDrag(page, 2);
  const target = page.getByRole("button", { name: `切换到 ${host.name} 会话 3`, exact: true });
  const bounds = (await target.boundingBox())!;
  await page.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2, { steps: 10 });
  await expectQuietDropPreview(page, "tab", true);
  await expect(page.getByText("移至独立标签", { exact: true })).toHaveCount(0);
  const marker = (await page.locator(".pane-drop-preview").boundingBox())!;
  expect(marker.x).toBeLessThanOrEqual(bounds.x + 4);
  await page.mouse.up();
  await expect(page.locator(".session-tab")).toHaveCount(3);
  const order = await page.locator(".session-tab-trigger").evaluateAll(elements => elements.map(element =>
    Number(element.getAttribute("aria-label")!.match(/会话 (\d+)$/u)![1])));
  expect(order).toEqual([1, 2, 3]);
  await expect(terminalNumber(page, 2).locator("textarea")).toBeFocused();
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("hovering another tab during a drag exposes its panes and cancellation restores the source tab", async ({ page }) => {
  await seed(page);
  await split(page, "左右", 2);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  await expect(paneNumber(page, 3)).toBeVisible();
  await rememberTerminals(page);
  const source = await terminalNumber(page, 3).elementHandle();
  const targetTab = page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true });
  let tabBounds = (await targetTab.boundingBox())!;
  await beginPaneDrag(page, 3);
  await page.mouse.move(tabBounds.x + tabBounds.width / 2, tabBounds.y + tabBounds.height / 2, { steps: 12 });
  await expect(paneNumber(page, 1)).toBeVisible();
  await expect(paneNumber(page, 3)).not.toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(paneNumber(page, 3)).toBeVisible();
  await expect(paneNumber(page, 1)).not.toBeVisible();
  await expect(page.locator(".pane-drop-preview")).toHaveCount(0);

  tabBounds = (await targetTab.boundingBox())!;
  await beginPaneDrag(page, 3);
  await page.mouse.move(tabBounds.x + tabBounds.width / 2, tabBounds.y + tabBounds.height / 2, { steps: 12 });
  await expect(paneNumber(page, 2)).toBeVisible();
  await previewPaneEdge(page, 2, "top");
  await page.mouse.up();
  await expect(page.locator(".session-tab")).toHaveCount(1);
  await expect(page.locator(".session-pane:visible")).toHaveCount(3);
  await expect(terminalNumber(page, 3).locator("textarea")).toBeFocused();
  expect(await terminalNumber(page, 3).evaluate((element, original) => element === original, source)).toBe(true);
  const moved = (await paneNumber(page, 3).boundingBox())!;
  const sibling = (await paneNumber(page, 2).boundingBox())!;
  expect(moved.y + moved.height).toBeLessThanOrEqual(sibling.y);
  await expectRememberedTerminals(page);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});
