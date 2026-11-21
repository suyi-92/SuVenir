import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import type { SessionRuntime } from "../../src/session-runtime";
import { chooseTerminalAction, activeBackendId, emitSsh, enableMultilinePasteConfirmation, hostRowConnect, installSshMock, outputSsh, setConnectionPanelOpen, sshCalls, terminalShortcut } from "./ssh-fixture";

const host = {
  id: "operations-host", name: "operations-host", address: "192.0.2.77",
  port: 22, user: "tester", group: "开发环境", note: "Isolated terminal operations fixture",
};

type OperationsWindow = Window & {
  __operationsTerminals: Record<string, Terminal>;
  __operationsRuntimes: Record<string, SessionRuntime>;
  __operationsClipboard: {
    text: string;
    writes: string[];
    holdRead: boolean;
    releaseRead?: () => void;
    completedReads: number;
  };
};

async function openTerminal(page: Page, additionalHosts: Array<typeof host> = []) {
  await installSshMock(page);
  await page.addInitScript(hosts => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    const clipboard: OperationsWindow["__operationsClipboard"] = {
      text: "", writes: [], holdRead: false, completedReads: 0,
    };
    Object.assign(window, { __operationsClipboard: clipboard });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => {
          const text = clipboard.text;
          if (clipboard.holdRead) {
            await new Promise<void>(resolve => { clipboard.releaseRead = resolve; });
            delete clipboard.releaseRead;
          }
          clipboard.completedReads++;
          return text;
        },
        writeText: async (text: string) => { clipboard.text = text; clipboard.writes.push(text); },
      },
    });
  }, [host, ...additionalHosts]);
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\n(globalThis.__operationsTerminals ??= {})[element.dataset.sessionId] = terminal;\n(globalThis.__operationsRuntimes ??= {})[element.dataset.sessionId] = this;`) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  await setConnectionPanelOpen(page, false);
  const pane = page.locator(".terminal-emulator").first();
  await expect.poll(() => pane.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const screen = element.querySelector(".xterm-screen")!.getBoundingClientRect();
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    const gutter = element.querySelector(".scrollbar.vertical")?.getBoundingClientRect().width ?? 0;
    const remainingWidth = bounds.width - gutter - screen.width;
    const remainingHeight = bounds.height - screen.height;
    return remainingWidth >= -1 && remainingWidth <= screen.width / terminal.cols + 1
      && remainingHeight >= -1 && remainingHeight <= screen.height / terminal.rows + 1;
  })).toBe(true);
  const id = await pane.getAttribute("data-session-id");
  return { pane: page.locator(`.terminal-emulator[data-session-id="${id}"]`), backendId: await activeBackendId(page) };
}

async function bufferText(pane: Locator) {
  return pane.evaluate(element => {
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    return Array.from({ length: terminal.buffer.active.length }, (_, row) =>
      terminal.buffer.active.getLine(row)!.translateToString(true)).join("\n");
  });
}

async function selection(pane: Locator) {
  return pane.evaluate(element =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].getSelection());
}

async function selectText(pane: Locator, text: string) {
  await pane.evaluate((element, text) => {
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    for (let row = 0; row < terminal.buffer.active.length; row++) {
      const line = terminal.buffer.active.getLine(row)!.translateToString(true);
      const column = line.indexOf(text);
      if (column >= 0) { terminal.select(column, row, text.length); return; }
    }
    throw new Error(`Missing selection fixture: ${text}`);
  }, text);
  await expect.poll(() => selection(pane)).toBe(text);
}

async function terminalSize(pane: Locator) {
  return pane.evaluate(element => {
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    return { cols: terminal.cols, rows: terminal.rows };
  });
}

async function shrinkTerminal(pane: Locator, narrow = false) {
  const before = await pane.evaluate((element, narrow) => {
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    const size = { cols: terminal.cols, rows: terminal.rows };
    const bounds = element.getBoundingClientRect();
    (element as HTMLElement).style.maxHeight = `${bounds.height - 60}px`;
    if (narrow) (element as HTMLElement).style.maxWidth = `${bounds.width - 100}px`;
    return size;
  }, narrow);
  await expect.poll(async () => (await terminalSize(pane)).rows).toBeLessThan(before.rows);
  return before;
}

async function mouseSelectText(page: Page, pane: Locator, text: string, column = false) {
  const points = await pane.evaluate((element, text) => {
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    const bounds = element.querySelector(".xterm-screen")!.getBoundingClientRect();
    for (let row = terminal.buffer.active.viewportY; row < terminal.buffer.active.length; row++) {
      const x = terminal.buffer.active.getLine(row)!.translateToString(true).indexOf(text);
      if (x < 0) continue;
      const cellWidth = bounds.width / terminal.cols;
      return { start: bounds.x + (x + 0.1) * cellWidth, end: bounds.x + (x + text.length + 0.1) * cellWidth,
        y: bounds.y + (row - terminal.buffer.active.viewportY + 0.5) * bounds.height / terminal.rows };
    }
    throw new Error(`Missing mouse selection fixture: ${text}`);
  }, text);
  if (column) await page.keyboard.down("Alt");
  await page.mouse.move(points.start, points.y);
  await page.mouse.down();
  await page.mouse.move(points.end, points.y, { steps: 4 });
  await page.mouse.up();
  if (column) await page.keyboard.up("Alt");
  await expect.poll(() => selection(pane)).toBe(text);
}

async function writes(page: Page, backendId: string) {
  return (await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === backendId)
    .map(call => call.args.data).join("");
}

async function pasteEvent(pane: Locator, text: string) {
  await pane.locator("textarea").evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

async function setClipboard(page: Page, text: string) {
  await page.evaluate(text => { (window as OperationsWindow).__operationsClipboard.text = text; }, text);
}

test("Ctrl+left opens terminal web links without opening on clicks, drags or other schemes", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  const report = "https://example.invalid/report?id=1#summary";
  const destination = "http://example.invalid/osc8";
  const linkedLabel = "Open archived report";
  const fileLabel = "Open local file";
  const oscLink = (url: string, label: string) => `\x1b]8;;${url}\x1b\\${label}\x1b]8;;\x1b\\`;
  await outputSsh(page, backendId, `\r\nReport: ${report}\r\n${oscLink(destination, linkedLabel)}\r\n${oscLink("file:///C:/ignored", fileLabel)}\r\n`);
  await expect.poll(() => bufferText(pane)).toContain(fileLabel);

  const pointAt = (text: string, offset: number) => pane.evaluate((element, { text, offset }) => {
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    const buffer = terminal.buffer.active;
    const screen = element.querySelector(".xterm-screen")!.getBoundingClientRect();
    for (let row = 0; row < terminal.rows; row++) {
      const column = buffer.getLine(buffer.viewportY + row)?.translateToString(false).indexOf(text) ?? -1;
      if (column >= 0) return { x: screen.x + (column + offset + .5) * screen.width / terminal.cols,
        y: screen.y + (row + .5) * screen.height / terminal.rows };
    }
    throw new Error(`Terminal text is outside the viewport: ${text}`);
  }, { text, offset });
  const urlsOpened = async () => (await sshCalls(page, "open_terminal_link")).map(call => call.args.url);
  const plain = await pointAt(report, 12);
  const anotherCell = await pointAt(report, 23);
  const osc = await pointAt(linkedLabel, 4);
  const file = await pointAt(fileLabel, 4);

  await page.mouse.click(plain.x, plain.y);
  await page.mouse.click(osc.x, osc.y);
  expect(await urlsOpened()).toEqual([]);
  await page.keyboard.down("Control");
  await page.mouse.click(plain.x, plain.y, { button: "right" });
  await page.mouse.move(plain.x, plain.y);
  await page.mouse.down();
  await page.mouse.move(anotherCell.x, anotherCell.y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => selection(pane)).not.toBe("");
  expect(await urlsOpened()).toEqual([]);
  await page.keyboard.up("Control");

  await page.keyboard.down("Control");
  await page.mouse.click(plain.x, plain.y);
  await expect.poll(urlsOpened).toEqual([report]);
  await page.mouse.click(osc.x, osc.y);
  await expect.poll(urlsOpened).toEqual([report, destination]);
  await page.mouse.click(file.x, file.y);
  await page.keyboard.up("Control");
  expect(await urlsOpened()).toEqual([report, destination]);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  await outputSsh(page, backendId, "\x1b[?1000h\x1b[?1006h");
  await expect.poll(() => pane.evaluate(element =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].modes.mouseTrackingMode)).toBe("vt200");
  await page.keyboard.down("Control");
  await page.mouse.click(plain.x, plain.y);
  await page.keyboard.up("Control");
  await expect.poll(() => writes(page, backendId)).toMatch(/\x1b\[<16;\d+;\d+M/u);
  expect(await urlsOpened()).toEqual([report, destination]);
});

test("host group combobox and its portaled options retain terminal shortcuts", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await setClipboard(page, "GROUP_CLIPBOARD_TEXT");
  await setConnectionPanelOpen(page, true);
  const groupFilter = page.getByRole("button", { name: "筛选主机", exact: true });
  await groupFilter.click();
  const group = page.getByRole("combobox", { name: "主机分组", exact: true });
  await group.focus();
  for (const shortcut of ["Shift+Insert", "Control+Shift+w", "Control+Shift+e", "Control+Shift+f", "Control+Equal"]) {
    await group.press(shortcut);
    await expect(group).toBeFocused();
    await expect(pane).toBeVisible();
  }

  await group.press("ArrowDown");
  const list = page.getByRole("listbox");
  const option = page.getByRole("option", { name: "开发环境", exact: true });
  await expect(list).toBeVisible();
  // SuKit portals this list outside the connection panel. Both the list and
  // option descendants must keep the same protection as the trigger.
  for (const target of [list, option]) {
    await target.focus();
    await target.press("Shift+Insert");
    await target.press("Control+Shift+w");
    await expect(target).toBeFocused();
    await expect(pane).toBeVisible();
  }
  await option.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(groupFilter).toBeFocused();
  await groupFilter.press("Enter");
  await expect(group).toContainText("开发环境");
  await page.keyboard.press("Escape");
  await expect(page.locator(".terminal-emulator")).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "搜索终端", exact: true })).toHaveCount(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await page.evaluate(() => (window as OperationsWindow).__operationsClipboard.completedReads)).toBe(0);
  expect(await pane.evaluate(element =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].options.fontSize)).toBe(14);

  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Shift+Insert");
  await expect.poll(() => writes(page, backendId)).toBe("GROUP_CLIPBOARD_TEXT");
});

test("search keeps its focus during output and returns to its original split pane", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nFIRST_NEEDLE\r\nSECOND_NEEDLE\r\nTHIRD_NEEDLE\r\n");
  await expect.poll(() => bufferText(pane)).toContain("THIRD_NEEDLE");
  await chooseTerminalAction(page, "左右分屏");
  await expect(page.locator(".terminal-emulator")).toHaveCount(2);
  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Control+Shift+f");
  const search = page.getByRole("textbox", { name: "搜索终端", exact: true });
  await expect(search).toBeFocused();
  await search.fill("NEEDLE");
  await search.press("Enter");
  await expect.poll(() => selection(pane)).toBe("NEEDLE");
  await outputSsh(page, backendId, "BACKGROUND_OUTPUT_WITHOUT_FOCUS_CHANGE\r\n");
  await expect.poll(() => bufferText(pane)).toContain("BACKGROUND_OUTPUT_WITHOUT_FOCUS_CHANGE");
  await expect(search).toBeFocused();
  const selectedRow = () => pane.evaluate(element =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].getSelectionPosition()?.start.y);
  const originalRow = await selectedRow();
  await page.getByRole("button", { name: "下一项", exact: true }).click();
  await expect.poll(() => selection(pane)).toBe("NEEDLE");
  await expect.poll(selectedRow).not.toBe(originalRow);
  const previous = page.getByRole("button", { name: "上一项", exact: true });
  await previous.focus();
  await previous.press("Enter");
  await expect.poll(selectedRow).toBe(originalRow);
  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Control+Shift+f");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("NEEDLE");
  await pane.locator("textarea").focus();
  await terminalShortcut(page, "Control+Shift+f");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("NEEDLE");
  await search.focus();
  await search.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(pane.locator("textarea")).toBeFocused();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
});

test("search supports case sensitivity, regular expressions and invalid expression recovery", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nMiXeD\r\nREGEX_42\r\n");
  await expect.poll(() => bufferText(pane)).toContain("REGEX_42");
  await terminalShortcut(page, "Control+Shift+f");
  const search = page.getByRole("textbox", { name: "搜索终端", exact: true });
  await search.fill("mixed");
  await search.press("Enter");
  await expect.poll(() => selection(pane)).toBe("MiXeD");
  const caseSensitive = page.getByRole("button", { name: "区分大小写", exact: true });
  await caseSensitive.focus();
  await caseSensitive.press("Enter");
  await expect(caseSensitive).toHaveAttribute("aria-pressed", "true");
  await search.press("Enter");
  await expect.poll(() => selection(pane)).toBe("");
  const regex = page.getByRole("button", { name: "正则表达式", exact: true });
  await regex.focus();
  await regex.press("Enter");
  await expect(regex).toHaveAttribute("aria-pressed", "true");
  await search.fill("REGEX_[0-9]+");
  await search.press("Enter");
  await expect.poll(() => selection(pane)).toBe("REGEX_42");
  await search.fill("[");
  await search.press("Enter");
  await expect(page.getByText(/表达式无效/u)).toBeVisible();
  await search.fill("MiXeD");
  await search.press("Enter");
  await expect.poll(() => selection(pane)).toBe("MiXeD");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("IME composition keeps terminal shortcuts inactive and commits its text once", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  const input = pane.locator("textarea");
  await input.focus();
  await input.evaluate(element => {
    element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    // Some IME events omit isComposing. Let xterm process them before applying
    // any workspace action, including after compositionend with keyCode 229.
    for (const key of ["w", "e", "f"]) {
      element.dispatchEvent(new KeyboardEvent("keydown", {
        key, ctrlKey: true, shiftKey: true, keyCode: 229,
        bubbles: true, cancelable: true, isComposing: false,
      }));
    }
    element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "f", ctrlKey: true, shiftKey: true,
      bubbles: true, cancelable: true, isComposing: false,
    }));
    element.value = "中文输入";
    element.dispatchEvent(new CompositionEvent("compositionupdate", { data: element.value, bubbles: true }));
    element.dispatchEvent(new CompositionEvent("compositionend", { data: element.value, bubbles: true }));
    element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "w", ctrlKey: true, shiftKey: true, keyCode: 229,
      bubbles: true, cancelable: true, isComposing: false,
    }));
  });
  await expect(page.locator(".terminal-emulator")).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "搜索终端", exact: true })).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect.poll(() => writes(page, backendId)).toBe("中文输入");
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);

  // A blur can interrupt composition without compositionend. Refocusing the
  // terminal must restore its normal shortcut behavior.
  await input.dispatchEvent("compositionstart", { bubbles: true });
  await chooseTerminalAction(page, "命令片段");
  await page.getByRole("dialog", { name: "命令" }).getByRole("button", { name: "关闭命令窗口" }).click();
  await terminalShortcut(page, "Control+Shift+f");
  const search = page.getByRole("textbox", { name: "搜索终端", exact: true });
  await search.press("Escape");
  await expect(input).toBeFocused();
  await input.press("Control+Shift+f");
  await expect(search).toBeFocused();
});

test("reconnecting during IME composition restores terminal shortcuts without an end event", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  const input = pane.locator("textarea");
  await input.focus();
  await input.dispatchEvent("compositionstart", { bubbles: true });
  await pane.evaluate(element => {
    const runtime = (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!];
    const snapshot = runtime.getSnapshot();
    runtime.reconnect(snapshot.host, snapshot.commonKeyPath);
  });
  await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
  await expect(input).toBeFocused();
  await input.press("Control+Shift+f");
  await expect(page.getByRole("textbox", { name: "搜索终端", exact: true })).toBeFocused();
});

for (const scenario of [
  "stale preedit", "unconfirmed update", "stale edit after confirming gesture",
  "confirmed edit after switch", "confirmed edit before switch",
] as const) {
  test(`native terminal IME activation handles ${scenario}`, async ({ page }) => {
    await page.addInitScript(() => {
      const host = window as unknown as {
        activation: number;
        terminalFocusSnapshots: number[];
        chrome: { webview?: unknown };
      };
      host.activation = 0;
      host.terminalFocusSnapshots = [];
      const webview = {
        hostObjects: { sync: { sutermTerminalFocus: { Snapshot: () => {
          host.terminalFocusSnapshots.push(host.activation);
          return host.activation;
        } } } },
      };
      Object.defineProperty(host, "chrome", { configurable: true, value: { ...host.chrome, webview } });
    });
    const { pane, backendId } = await openTerminal(page);
    const input = pane.locator("textarea");
    await input.focus();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
    expect(await page.evaluate(() => (window as unknown as { terminalFocusSnapshots: number[] }).terminalFocusSnapshots)).toEqual([0]);

    const confirmed = scenario.startsWith("confirmed");
    if (scenario === "confirmed edit before switch") {
      await page.evaluate(() => {
        const host = window as unknown as { activation: number };
        document.addEventListener("compositionend", () => {
          host.activation = -1;
        }, { once: true });
      });
      await cdp.send("Input.insertText", { text: "中文" });
    } else if (scenario === "confirmed edit after switch") {
      await cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown", key: "Process", code: "Space", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 32,
      });
      await page.evaluate(() => { (window as unknown as { activation: number }).activation = -1; });
      await cdp.send("Input.insertText", { text: "中文" });
    } else {
      if (scenario === "unconfirmed update") {
        await page.evaluate(() => { (window as unknown as { activation: number }).activation = -1; });
        await cdp.send("Input.imeSetComposition", { text: "zhongwen", selectionStart: 8, selectionEnd: 8 });
      } else if (scenario === "stale edit after confirming gesture") {
        await cdp.send("Input.dispatchKeyEvent", {
          type: "rawKeyDown", key: "Process", code: "Space", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 32,
        });
        await cdp.send("Input.imeSetComposition", { text: "zhongwen", selectionStart: 8, selectionEnd: 8 });
        // Drain the browser task queued by the provisional edit before losing the window.
        await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
      }
      await input.evaluate(element => {
        const host = window as unknown as { activation: number };
        // Ending a cancelled native composition can leave its old value visible
        // through xterm's deferred read. Keep it until the next protocol step.
        host.activation = 1;
        element.dispatchEvent(new CompositionEvent("compositionend", { data: element.value, bubbles: true }));
      });
      await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    }

    await expect.poll(async () => {
      const value = await writes(page, backendId);
      return value ?? "";
    }).toBe(confirmed ? "中文" : "");
    await page.evaluate(() => {
      const host = window as unknown as { activation: number };
      host.activation = 1;
    });
    await cdp.send("Input.imeSetComposition", { text: "su", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.insertText", { text: "苏" });
    await input.press("Enter");
    await expect.poll(() => writes(page, backendId)).toBe(confirmed ? "中文苏\r" : "苏\r");
  });
}

async function installNativeTerminalFocus(page: Page) {
  await page.addInitScript(() => {
    const host = window as unknown as { chrome: object };
    Object.defineProperty(host, "chrome", { configurable: true, value: {
      ...host.chrome, webview: { hostObjects: { sync: { sutermTerminalFocus: { Snapshot: () => 0 } } } },
    } });
  });
}

test("a native IME end before right-button down drops preedit and suppresses only that clipboard gesture", async ({ page }) => {
  await installNativeTerminalFocus(page);
  const { pane, backendId } = await openTerminal(page);
  const input = pane.locator("textarea"), screen = pane.locator(".xterm-screen");
  const click = () => screen.click({ button: "right", position: { x: 70, y: 35 } });
  await setClipboard(page, "ordinary-paste");
  await input.focus();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "zhong'wen", selectionStart: 9, selectionEnd: 9 });

  // A candidate shortcut with no corresponding final edit is still preedit.
  for (const type of ["rawKeyDown", "keyUp"] as const) {
    await cdp.send("Input.dispatchKeyEvent", { type, key: "Process", code: "Digit9", windowsVirtualKeyCode: 229 });
  }

  // WebView2 ends Microsoft Pinyin on the next native input before it reports
  // the corresponding pointerdown to the renderer. Focus still belongs to main.
  await input.evaluate(element => {
    element.dispatchEvent(new CompositionEvent("compositionend", { data: element.value, bubbles: true }));
  });
  await click();
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => {
    const clipboard = (window as OperationsWindow).__operationsClipboard;
    return [clipboard.completedReads, clipboard.writes.length];
  })).toEqual([0, 0]);
  expect(await writes(page, backendId)).toBe("");
  await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });

  await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await cdp.send("Input.insertText", { text: "中文" });
  await input.press("a");
  await click();
  await expect.poll(() => writes(page, backendId)).toBe("中文aordinary-paste");
});

test("a right-click queued immediately after a trusted preedit update cannot confirm its text", async ({ page }) => {
  await installNativeTerminalFocus(page);
  const { pane, backendId } = await openTerminal(page);
  const input = pane.locator("textarea");
  await input.focus();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await input.evaluate(element => {
    element.addEventListener("beforeinput", () => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        element.dispatchEvent(new CompositionEvent("compositionend", { data: element.value, bubbles: true }));
        element.dataset.preeditEnded = "true";
        channel.port1.close();
        channel.port2.close();
      };
      channel.port2.postMessage(null);
    }, { once: true });
  });
  await cdp.send("Input.imeSetComposition", { text: "zhongwen", selectionStart: 8, selectionEnd: 8 });
  await expect(input).toHaveAttribute("data-preedit-ended", "true");
  await setClipboard(page, "fixture-paste");
  await pane.locator(".xterm-screen").click({ button: "right", position: { x: 80, y: 35 } });
  expect(await page.evaluate(() => (window as OperationsWindow).__operationsClipboard.completedReads)).toBe(0);
  expect(await writes(page, backendId)).toBe("");
});

for (const next of ["idle", "new input", "refocus", "reconnect", "empty end"] as const) {
  test(`an ambiguous native composition end followed by ${next} preserves input ownership and order`, async ({ page }) => {
    await installNativeTerminalFocus(page);
    const { pane, backendId } = await openTerminal(page);
    const input = pane.locator("textarea");
    await input.focus();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "候选", selectionStart: 2, selectionEnd: 2 });
    await input.evaluate((element, next) => {
      element.dispatchEvent(new CompositionEvent("compositionend", { data: next === "empty end" ? "" : element.value, bubbles: true }));
      if (next === "refocus") { element.blur(); element.focus(); }
      if (next === "reconnect") {
        const id = element.closest<HTMLElement>(".terminal-emulator")!.dataset.sessionId!;
        const runtime = (window as OperationsWindow).__operationsRuntimes[id];
        const snapshot = runtime.getSnapshot();
        runtime.reconnect(snapshot.host, snapshot.commonKeyPath);
      }
    }, next);
    // The native end above already happened in WebView2. Release CDP's
    // independent IME before exercising the following ordinary input.
    await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    if (next === "idle") await expect.poll(() => writes(page, backendId)).toBe("候选");
    if (next === "reconnect") await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
    await input.press("x");
    const currentBackend = await activeBackendId(page);
    const keepsText = next === "new input" || next === "idle";
    await expect.poll(() => writes(page, currentBackend)).toBe(keepsText ? "候选x" : "x");
    if (next === "reconnect") expect(await writes(page, backendId)).toBe("");
  });
}

test("right-button down in another split preserves the source preedit and guards that click", async ({ page }) => {
  const { pane: source, backendId } = await openTerminal(page);
  await chooseTerminalAction(page, "左右分屏");
  const terminals = page.locator(".terminal-emulator");
  await expect(terminals).toHaveCount(2);
  const target = terminals.last();
  const otherBackend = await activeBackendId(page);
  expect(otherBackend).not.toBe(backendId);
  const input = source.locator("textarea");
  await input.focus();
  await setClipboard(page, "target-paste");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "zhong", selectionStart: 5, selectionEnd: 5 });
  const click = () => target.locator(".xterm-screen").click({ button: "right", position: { x: 60, y: 25 } });
  await click();
  await expect(input).toBeFocused();
  expect(await page.evaluate(() => (window as OperationsWindow).__operationsClipboard.completedReads)).toBe(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await cdp.send("Input.insertText", { text: "中" });
  await expect.poll(() => writes(page, backendId)).toBe("中");
  await click();
  await expect.poll(() => writes(page, otherBackend)).toBe("target-paste");
  expect(await writes(page, backendId)).toBe("中");
});

test("IME confirmation and cancellation keys leave terminal search open and focused", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nFIRST_NEEDLE\r\nSECOND_NEEDLE\r\n");
  await expect.poll(() => bufferText(pane)).toContain("SECOND_NEEDLE");
  await terminalShortcut(page, "Control+Shift+f");
  const search = page.getByRole("textbox", { name: "搜索终端", exact: true });
  await search.fill("NEEDLE");
  await expect.poll(() => selection(pane)).toBe("NEEDLE");
  const selectedRow = () => pane.evaluate(element =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].getSelectionPosition()?.start.y);
  const originalRow = await selectedRow();
  const prevented = await search.evaluate(element => {
    const results: boolean[] = [];
    const keydown = (key: string, keyCode = 0) => {
      const event = new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true, isComposing: false });
      element.dispatchEvent(event);
      results.push(event.defaultPrevented);
    };
    element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    keydown("Enter");
    keydown("Escape");
    element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    keydown("Enter", 229);
    keydown("Escape", 229);
    return results;
  });
  expect(prevented).toEqual([false, false, false, false]);
  await expect(search).toBeFocused();
  expect(await selectedRow()).toBe(originalRow);
  await search.press("Enter");
  await expect.poll(selectedRow).not.toBe(originalRow);

  await search.dispatchEvent("compositionstart", { bubbles: true });
  await page.getByRole("button", { name: "下一项", exact: true }).click();
  await search.focus();
  await search.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(pane.locator("textarea")).toBeFocused();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("Ctrl-C copies selected text once and sends interrupt only with no selection", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nCOPY_SELECTION\r\n");
  await expect.poll(() => bufferText(pane)).toContain("COPY_SELECTION");
  await pane.locator("textarea").focus();
  await selectText(pane, "COPY_SELECTION");
  await pane.locator("textarea").press("Control+c");
  await expect.poll(() => page.evaluate(() => (window as OperationsWindow).__operationsClipboard.writes))
    .toEqual(["COPY_SELECTION"]);
  expect(await writes(page, backendId)).toBe("");
  await pane.evaluate(element =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].clearSelection());
  await pane.locator("textarea").press("Control+c");
  await expect.poll(() => writes(page, backendId)).toBe("\u0003");
  await pane.locator("textarea").press("Control+Shift+c");
  expect(await writes(page, backendId)).toBe("\u0003");
  await selectText(pane, "COPY_SELECTION");
  await pane.locator("textarea").press("Control+Shift+c");
  await expect.poll(() => page.evaluate(() => (window as OperationsWindow).__operationsClipboard.writes))
    .toEqual(["COPY_SELECTION", "COPY_SELECTION"]);
});

test("right-click copies and clears a selection, then pastes once without sending a mouse report", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nRIGHT_CLICK_TEXT\r\n");
  await expect.poll(() => bufferText(pane)).toContain("RIGHT_CLICK_TEXT");
  await selectText(pane, "RIGHT_CLICK_TEXT");
  const screen = pane.locator(".xterm-screen");
  const click = () => screen.click({ button: "right", position: { x: 20, y: 20 } });
  await click();
  await expect.poll(() => page.evaluate(() => (window as OperationsWindow).__operationsClipboard.writes)).toEqual(["RIGHT_CLICK_TEXT"]);
  await expect.poll(() => selection(pane)).toBe("");
  expect(await writes(page, backendId)).toBe("");
  await outputSsh(page, backendId, "\u001b[?1000h\u001b[?1006h");
  await click();
  await expect.poll(() => writes(page, backendId)).toBe("RIGHT_CLICK_TEXT");
  if (await page.evaluate(() => navigator.platform.startsWith("Win"))) {
    expect(await sshCalls(page,"terminal_read_clipboard")).toHaveLength(1);
  }
  await setClipboard(page, "KEY_PASTE");
  await pane.locator("textarea").press("Control+v");
  await expect.poll(() => writes(page, backendId)).toBe("RIGHT_CLICK_TEXTKEY_PASTE");
  await emitSsh(page, backendId, { type: "status", status: "disconnected", message: "Offline" });
  await selectText(pane, "RIGHT_CLICK_TEXT");
  await click();
  await expect.poll(() => page.evaluate(() => (window as OperationsWindow).__operationsClipboard.writes.length)).toBe(2);
  await click();
  expect(await writes(page, backendId)).toBe("RIGHT_CLICK_TEXTKEY_PASTE");
});

test("execution history links to terminal enhancements and retains captured commands after disabling", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await chooseTerminalAction(page, "命令片段");
  const commands = page.getByRole("dialog", { name: "命令", exact: true });
  await expect(commands.getByRole("tab")).toHaveText(["常用指令", "执行历史"]);
  await commands.getByRole("tab", { name: "执行历史" }).click();
  const link = commands.getByRole("button", { name: "开启终端增强" });
  await expect(link).toHaveCount(1);
  await expect(commands.getByRole("textbox", { name: "搜索当前连接历史" })).toHaveCount(0);
  await expect(commands.getByRole("checkbox", { name: "为当前连接持久保存历史" })).toHaveCount(0);
  await link.click();

  const settings = page.getByRole("dialog", { name: "应用设置" });
  const section = settings.getByRole("region", { name: "终端增强", exact: true });
  await expect(section).toBeVisible();
  await expect(section).toContainText("tester@192.0.2.77:22");
  const shell = section.getByRole("combobox", { name: "当前会话 Shell" });
  const enable = section.getByRole("button", { name: "开启当前会话" });
  const disable = section.getByRole("button", { name: "停用当前会话" });
  await expect(enable).toBeDisabled();
  await shell.click();
  await page.getByRole("option", { name: "Bash", exact: true }).click();
  expect(await writes(page, backendId)).toBe("");
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  await page.clock.install();

  await enable.click();
  await expect(section).toContainText("等待 Shell 响应");
  await expect(disable).toBeEnabled();
  await expect.poll(() => writes(page, backendId)).toContain("SUTERM_CAPTURE_ALL='0'");
  await disable.click();
  await expect(shell).toBeVisible();
  await enable.click();
  await expect(disable).toBeEnabled();
  const binding = await pane.evaluate(element => {
    const runtime = (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!];
    return runtime.getSnapshot().shellIntegration!.binding;
  });
  const osc = (sequence: number, kind: string, text: string) =>
    `\x1b]777;suterm;1;${binding.token};${binding.generation};${sequence};${kind};${Buffer.from(text).toString("base64")}\x07`;
  await outputSsh(page, backendId, osc(1, "ready", "zsh 5.9"));
  await expect(section).toContainText("等待 Shell 响应");
  await page.clock.fastForward(10_001);
  await expect(section).toContainText("未收到 Shell 响应");
  await expect(disable).toBeEnabled();
  await outputSsh(page, backendId, osc(1, "ready", "bash 5.2") + osc(2, "cwd", "/fixture")
    + osc(3, "command", "printf fixture") + osc(4, "finished", "0"));
  await expect(section).toContainText("已就绪");
  await disable.click();
  await expect(shell).toHaveCount(0);
  await expect(enable).toBeEnabled();

  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(commands).toContainText("printf fixture");
  const search = commands.getByRole("textbox", { name: "搜索当前连接历史" });
  await search.fill("unmatched");
  await expect(commands.getByText("printf fixture", { exact: true })).toHaveCount(0);
  await search.clear();
  const persistence = commands.getByRole("checkbox", { name: "为当前连接持久保存历史" });
  await persistence.click();
  await expect(persistence).toBeChecked();
  await commands.getByRole("button", { name: "删除此条" }).click();
  await expect(commands.getByText("printf fixture", { exact: true })).toHaveCount(0);
});

test("a change of connection while loading the Shell script never sends input to the replacement", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/src/shell-scripts/zsh.sh?*", async route => {
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "应用设置" });
  await dialog.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "终端增强" }).click();
  await dialog.getByRole("combobox", { name: "当前会话 Shell" }).click();
  await page.getByRole("option", { name: "Zsh", exact: true }).click();
  try {
    await Promise.all([
      page.waitForRequest(url => url.url().includes("/src/shell-scripts/zsh.sh?")),
      dialog.getByRole("button", { name: "开启当前会话" }).click(),
    ]);
    await pane.evaluate(element => {
      const runtime = (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!];
      runtime.reconnect(runtime.getSnapshot().host, null);
    });
    await expect(dialog).toContainText("原 SSH 终端已变化");
    await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
    expect(await activeBackendId(page)).not.toBe(backendId);
    const loaded = page.waitForResponse(response => response.url().includes("/src/shell-scripts/zsh.sh?"));
    release();
    await loaded;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  } finally { release(); }
  await expect(dialog.getByRole("button", { name: "开启当前会话" })).toHaveCount(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

const foregroundTransport = { type: "transport", transportId: "foreground-fixture", epoch: "epoch-a", securityContext: "ctx-a", pid: 10 };
const remotePrompt = "tester@fixture:~$ ";

async function openForegroundTerminal(page: Page) {
  const terminal = await openTerminal(page);
  await emitSsh(page, terminal.backendId, { ...foregroundTransport, channelId: 3, backend: "raw" });
  await outputSsh(page, terminal.backendId, `\r\n${remotePrompt}`);
  await expect(terminal.pane).toContainText(remotePrompt.trim());
  return terminal;
}

async function returnForegroundProbe(page: Page, index = 0, shell = "bash", options: { mismatch?: boolean; pid?: string } = {}) {
  await expect.poll(async () => (await sshCalls(page, "tool_start")).length).toBe(index + 1);
  const request = (await sshCalls(page, "tool_start"))[index].args.request;
  expect(request.command).toMatch(/^python3 -I -c /u);
  expect(request.expectedSecurityContext).toBe(foregroundTransport.securityContext);
  await emitSsh(page, request.jobId, { ...foregroundTransport, channelId: 7, ...(options.mismatch ? { epoch: "other-epoch" } : {}) });
  const result = JSON.stringify({ shell, process: options.pid ?? "123:456" });
  await emitSsh(page, request.jobId, { type: "output", stream: "stdout", data: Array.from(Buffer.from(result)), sequence: 1 });
  await emitSsh(page, request.jobId, { type: "finished", reason: "completed", exitCode: 0, message: "fixture complete" });
}

async function foregroundWrites(page: Page, backendId: string) {
  return (await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === backendId).map(call =>
    typeof call.args.data === "string" ? call.args.data : Buffer.from(call.args.data).toString("utf8"));
}

const bashDisable = "typeset -f _suterm_disable >/dev/null 2>&1 && _suterm_disable\r";

async function foregroundReadyReply(pane: Locator) {
  const binding = await pane.evaluate(element => (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!]
    .getSnapshot().shellIntegration!.binding);
  return `\x1b]777;suterm;1;${binding.token};${binding.generation};1;ready;${Buffer.from("bash 5.2").toString("base64")}\x07`;
}

test("toolbar enhancement exposes its keyboard state and toggles the matching Shell binding", async ({ page }) => {
  const { pane, backendId } = await openForegroundTerminal(page);
  const trigger = page.getByRole("button", { name: "终端增强", exact: true });
  await expect(trigger).not.toHaveAttribute("title");
  await expect(trigger).toHaveAccessibleDescription(/未开启/u);
  await expect(trigger).toHaveAttribute("aria-pressed", "false");
  await trigger.press("Enter");
  await expect(trigger).toHaveAccessibleDescription(/核对中/u);
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "终端增强", exact: true })).toHaveCount(0);
  expect(await foregroundWrites(page, backendId)).toEqual([]);
  await returnForegroundProbe(page);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN=")]);
  await expect(trigger).toHaveAccessibleDescription(/等待 Shell 回应/u);
  await expect(trigger).toHaveAttribute("aria-pressed", "mixed");
  await expect(pane.locator("textarea.xterm-helper-textarea")).toBeFocused();
  const tooltip = page.getByRole("tooltip");
  await trigger.hover();
  await expect(tooltip).toContainText("等待 Shell 回应");
  await outputSsh(page, backendId, await foregroundReadyReply(pane));
  await expect.poll(() => pane.evaluate(element => (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!]
    .getSnapshot().shellIntegration?.ready)).toBe(true);
  await expect(trigger).toHaveAccessibleDescription(/已开启/u);
  await expect(trigger).toHaveAttribute("aria-pressed", "true");
  await expect(tooltip).toContainText("已开启，在空闲提示符处点击停用");
  await expect(page.getByText("Bash 终端增强已开启。", { exact: true })).toBeVisible();

  await trigger.press("Space");
  await expect(trigger).toHaveAccessibleDescription(/核对中/u);
  await returnForegroundProbe(page, 1);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN="), bashDisable]);
  await expect(trigger).toHaveAccessibleDescription(/未开启/u);
  await expect(trigger).toHaveAttribute("aria-pressed", "false");
  await expect(pane.locator("textarea.xterm-helper-textarea")).toBeFocused();
  await page.getByRole("button", { name: "常用指令", exact: true }).hover();
  await trigger.hover();
  await expect(tooltip).toContainText("未开启，在空闲提示符处点击开启");

  await trigger.click();
  await returnForegroundProbe(page, 2);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([
    expect.stringContaining("SUTERM_TOKEN="), bashDisable, expect.stringContaining("SUTERM_TOKEN="),
  ]);
});

test("toolbar enhancement can start at the prompt after a completed command", async ({ page }) => {
  const { pane, backendId } = await openForegroundTerminal(page);
  const input = pane.locator("textarea.xterm-helper-textarea");
  await input.focus();
  await page.keyboard.type("pwd");
  await outputSsh(page, backendId, "pwd");
  await expect(pane).toContainText(`${remotePrompt}pwd`);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual(["p", "w", "d"]);
  await page.keyboard.press("Enter");
  await outputSsh(page, backendId, `\r\n/home/tester\r\n${remotePrompt}`);
  await expect(pane).toContainText("/home/tester");
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual(["p", "w", "d", "\r"]);

  await page.getByRole("button", { name: "终端增强", exact: true }).click();
  await returnForegroundProbe(page);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual(["p", "w", "d", "\r", expect.stringContaining("SUTERM_TOKEN=")]);
  await expect(input).toBeFocused();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("toolbar stop does not send an old enhancement command to a different Bash process", async ({ page }) => {
  const { pane, backendId } = await openForegroundTerminal(page);
  const trigger = page.getByRole("button", { name: "终端增强", exact: true });
  await trigger.click();
  await returnForegroundProbe(page);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN=")]);
  await outputSsh(page, backendId, await foregroundReadyReply(pane));
  await expect(trigger).toHaveAttribute("aria-pressed", "true");

  await trigger.click();
  await returnForegroundProbe(page, 1, "bash", { pid: "124:457" });
  await expect(page.getByText("当前前台 Shell 与原增强不匹配。请返回原 Shell 后重试。", { exact: true })).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-pressed", "true");
  expect(await foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN=")]);
});

test("toolbar stop abandons its pending check when the original SSH terminal reconnects", async ({ page }) => {
  const { pane, backendId } = await openForegroundTerminal(page);
  const trigger = page.getByRole("button", { name: "终端增强", exact: true });
  await trigger.click();
  await returnForegroundProbe(page);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN=")]);
  await outputSsh(page, backendId, await foregroundReadyReply(pane));
  await expect(trigger).toHaveAttribute("aria-pressed", "true");

  await trigger.click();
  await expect(trigger).toHaveAccessibleDescription(/核对中/u);
  await expect.poll(() => sshCalls(page, "tool_start")).toHaveLength(2);
  await pane.evaluate(element => {
    const terminal = (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!];
    terminal.reconnect(terminal.getSnapshot().host, null);
  });
  await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
  await returnForegroundProbe(page, 1);
  await expect(trigger).toHaveAttribute("aria-pressed", "false");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(1);
});

test("toolbar enhancement allows verified cancellation while waiting for the Shell", async ({ page }) => {
  const { pane, backendId } = await openForegroundTerminal(page);
  const trigger = page.getByRole("button", { name: "终端增强", exact: true });
  await trigger.click();
  await returnForegroundProbe(page);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN=")]);
  await expect(trigger).toHaveAccessibleDescription(/等待 Shell 回应/u);
  const reply = await foregroundReadyReply(pane);
  await trigger.click();
  await returnForegroundProbe(page, 1);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN="), bashDisable]);
  await outputSsh(page, backendId, reply);
  await expect(trigger).toHaveAccessibleDescription(/未开启/u);
  await expect(page.getByText("Bash 终端增强已开启。", { exact: true })).toHaveCount(0);
});

test("toolbar leaves manually enabled Settings enhancement available through Settings to stop", async ({ page }) => {
  const { pane, backendId } = await openForegroundTerminal(page);
  const trigger = page.getByRole("button", { name: "终端增强", exact: true });
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "应用设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "终端增强" }).click();
  await settings.getByRole("combobox", { name: "当前会话 Shell" }).click();
  await page.getByRole("option", { name: "Bash", exact: true }).click();
  await settings.getByRole("button", { name: "开启当前会话" }).click();
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN=")]);
  await outputSsh(page, backendId, await foregroundReadyReply(pane));
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(trigger).toHaveAccessibleDescription(/已开启/u);
  await trigger.click();
  await expect(page.getByText("当前增强没有可核对的前台 Shell 归属，请在应用设置中停用。", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  expect(await foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN=")]);
});

for (const unsafe of ["typed input", "continuation", "interactive read", "delayed echo", "alternate buffer"] as const) {
  test(`toolbar enhancement leaves ${unsafe} unchanged`, async ({ page }) => {
    const { pane, backendId } = await openForegroundTerminal(page);
    await pane.locator("textarea.xterm-helper-textarea").focus();
    if (unsafe === "alternate buffer") {
      await outputSsh(page, backendId, `\x1b[?1049h${remotePrompt}`);
      await expect.poll(() => pane.evaluate(element => (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!]
        .buffer.active.type)).toBe("alternate");
    } else {
      const command = unsafe === "interactive read" || unsafe === "delayed echo" ? "read -e -p fixture" : "typed";
      await page.keyboard.type(command);
      if (unsafe !== "delayed echo") {
        await outputSsh(page, backendId, command);
        await expect(pane).toContainText(`${remotePrompt}${command}`);
      }
      if (unsafe !== "typed input") {
        await page.keyboard.press("Enter");
        const suffix = unsafe === "continuation" ? "> " : remotePrompt;
        await outputSsh(page, backendId, `\r\n${suffix}`);
        await expect.poll(() => foregroundWrites(page, backendId)).toContain("\r");
      }
    }
    const prior = await foregroundWrites(page, backendId);
    await page.getByRole("button", { name: "终端增强", exact: true }).click();
    await expect(page.getByText("请在空闲提示符处使用，当前终端无法确认输入行为空。", { exact: true })).toBeVisible();
    expect(await sshCalls(page, "tool_start")).toHaveLength(0);
    expect(await foregroundWrites(page, backendId)).toEqual(prior);
  });
}

test("toolbar foreground detection rejects a different authenticated transport epoch", async ({ page }) => {
  const { backendId } = await openForegroundTerminal(page);
  await page.getByRole("button", { name: "终端增强", exact: true }).click();
  await returnForegroundProbe(page, 0, "bash", { mismatch: true });
  await expect(page.getByText("无法确认此 SSH 终端的前台 Shell。", { exact: true })).toBeVisible();
  expect(await foregroundWrites(page, backendId)).toEqual([]);
});

test("toolbar foreground inspection rejects another live PTY on the same transport", async ({ page }) => {
  const { backendId } = await openForegroundTerminal(page);
  await terminalShortcut(page, "Control+Shift+E");
  await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
  const other = await activeBackendId(page);
  await emitSsh(page, other, { ...foregroundTransport, channelId: 4, backend: "raw" });
  await outputSsh(page, other, `\r\n${remotePrompt}`);
  await expect(page.locator('.session-pane[data-primary="true"]')).toContainText(remotePrompt.trim());
  await page.getByRole("button", { name: "终端增强", exact: true }).click();
  await expect(page.getByText("同一 SSH 连接有多个终端，无法确认当前前台 Shell。", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("toolbar enhancement reports timeout without claiming activation", async ({ page }) => {
  const { backendId } = await openForegroundTerminal(page);
  const trigger = page.getByRole("button", { name: "终端增强", exact: true });
  await page.clock.install();
  await trigger.click();
  await returnForegroundProbe(page);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN=")]);
  await page.getByRole("button", { name: "常用指令", exact: true }).hover();
  await trigger.hover();
  await expect(page.getByRole("tooltip")).toContainText("等待 Shell 回应");
  await page.clock.fastForward(10_001);
  await expect(trigger).toHaveAccessibleDescription(/Shell 未响应/u);
  await expect(page.getByRole("tooltip")).toContainText("Shell 未响应");
  await expect(page.getByText("未收到 Bash 响应，请回到空闲提示符再试。", { exact: true })).toBeVisible();
  await expect(page.getByText("Bash 终端增强已开启。", { exact: true })).toHaveCount(0);
  await trigger.click();
  await returnForegroundProbe(page, 1);
  await expect.poll(() => foregroundWrites(page, backendId)).toEqual([expect.stringContaining("SUTERM_TOKEN="), bashDisable]);
  await expect(trigger).toHaveAccessibleDescription(/未开启/u);
});

test("toolbar script load cannot write after the original terminal reconnects", async ({ page }) => {
  const { pane, backendId } = await openForegroundTerminal(page);
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const script = "**/src/shell-scripts/bash.sh?*";
  await page.route(script, async route => { await held; await route.continue(); });
  await page.getByRole("button", { name: "终端增强", exact: true }).click();
  try {
    await Promise.all([page.waitForRequest(script), returnForegroundProbe(page)]);
    await pane.evaluate(element => {
      const runtime = (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!];
      runtime.reconnect(runtime.getSnapshot().host, null);
    });
    await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
    const loaded = page.waitForResponse(script);
    release();
    await loaded;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  } finally { release(); }
});

test("folded output copies its visible projection selection and pastes once into the underlying terminal", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  const report = "https://example.invalid/projected-report";
  const binding = await pane.evaluate(async element => {
    const runtime = (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!];
    await runtime.enableShell("bash");
    return runtime.getSnapshot().shellIntegration!.binding;
  });
  await expect.poll(() => writes(page, backendId)).toContain("SUTERM_TOKEN=");
  const osc = (sequence: number, kind: string, text: string) =>
    `\x1b]777;suterm;1;${binding.token};${binding.generation};${sequence};${kind};${Buffer.from(text).toString("base64")}\x07`;
  await outputSsh(page, backendId, "\x1b[2J\x1b[H\x1b[3J" + osc(1, "ready", "bash") + osc(2, "command", "status")
    + "HIDDEN_FIRST\r\nHIDDEN_SECOND\r\n" + osc(3, "finished", "0") + `${report}\r\nfixture$ `);
  await expect.poll(() => bufferText(pane)).toContain("HIDDEN_SECOND");

  await chooseTerminalAction(page, "命令输出");
  const workflow = page.getByRole("dialog", { name: "终端工具" });
  await workflow.getByRole("button", { name: "折叠输出" }).click();
  await workflow.getByRole("button", { name: "关闭弹窗" }).click();

  const screen = pane.locator(".xterm-screen:visible");
  const marker = screen.locator(".xterm-rows > div").filter({ hasText: "[folded 2 rows, exit 0]" });
  await expect(marker).toBeVisible();
  await expect(screen).not.toContainText("HIDDEN_SECOND");
  expect(await bufferText(pane)).not.toContain("[folded");
  const box = (await marker.boundingBox())!;
  const cell = box.width / (await terminalSize(pane)).cols;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1.1 * cell, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 7.1 * cell, y, { steps: 4 });
  await page.mouse.up();
  const displayedSelection = () => pane.evaluate(element =>
    (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!].getSelection());
  await expect.poll(displayedSelection).toBe("folded");
  expect(await selection(pane)).toBe("");

  const before = (await sshCalls(page, "ssh_write")).length;
  const click = () => page.mouse.click(box.x + 3 * cell, y, { button: "right" });
  await click();
  await expect.poll(() => page.evaluate(() => (window as OperationsWindow).__operationsClipboard.writes)).toEqual(["folded"]);
  await expect.poll(displayedSelection).toBe("");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(before);
  await click();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).slice(before).map(call => [call.args.sessionId, call.args.data]))
    .toEqual([[backendId, "folded"]]);
  const projectedLink = screen.locator(".xterm-rows > div").filter({ hasText: report });
  const linkBox = (await projectedLink.boundingBox())!;
  await page.keyboard.down("Control");
  await page.mouse.click(linkBox.x + 3 * cell, linkBox.y + linkBox.height / 2);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await sshCalls(page, "open_terminal_link")).map(call => call.args.url)).toEqual([report]);
});

test("paste shortcuts on a host row never send clipboard data to an open terminal", async ({ page }) => {
  const other = { ...host, id: "clipboard-other", name: "clipboard-other", address: "192.0.2.78" };
  await openTerminal(page, [other]);
  await setConnectionPanelOpen(page, true);
  const otherRow = hostRowConnect(page.getByRole("article", { name: other.name, exact: true }));
  await otherRow.click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await otherRow.focus();
  await setClipboard(page, "PRIVATE_CLIPBOARD");
  for (const keys of ["Control+v", "Control+Shift+v", "Shift+Insert"]) {
    await otherRow.press(keys);
    await expect(otherRow).toBeFocused();
  }
  expect(await page.evaluate(() => (window as OperationsWindow).__operationsClipboard.completedReads)).toBe(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("multiline clipboard paste defaults to direct and the confirmation preference survives reload", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\x1b[?2004h");
  await expect.poll(() => pane.evaluate(element =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].modes.bracketedPasteMode)).toBe(true);
  const confirmation = page.getByRole("dialog", { name: "确认多行粘贴", exact: true });
  await setClipboard(page, "first\nsecond");
  await pane.locator("textarea").press("Control+Shift+v");
  await expect.poll(() => writes(page, backendId)).toBe("\x1b[200~first\rsecond\x1b[201~");
  await expect(confirmation).toBeHidden();
  await pasteEvent(pane, "third\nfourth");
  await expect.poll(() => writes(page, backendId)).toBe("\x1b[200~first\rsecond\x1b[201~\x1b[200~third\rfourth\x1b[201~");
  await expect(confirmation).toBeHidden();

  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  const search = settings.getByRole("textbox", { name: "搜索设置", exact: true });
  await search.fill("多行粘贴确认");
  await search.press("Enter");
  const setting = settings.getByRole("checkbox", { name: "多行粘贴确认", exact: true });
  await expect(setting).toBeFocused();
  await expect(setting).not.toBeChecked();
  await setting.click();
  await expect(setting).toBeChecked();

  await page.reload();
  await page.getByRole("button", { name: `继续连接 ${host.name}，${host.user}@${host.address}:${host.port}`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  await pasteEvent(page.locator(".terminal-emulator:visible"), "WAIT_FOR_CONFIRMATION\nsecond line");
  await expect(confirmation).toBeVisible();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirmation).toBeHidden();
});

test("clipboard paste and native paste share confirmation and bracketed-paste handling", async ({ page }) => {
  await enableMultilinePasteConfirmation(page);
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\u001b[?2004h");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack")).filter(call => call.args.sessionId === backendId).length)
    .toBeGreaterThan(1);
  await setClipboard(page, "echo one\r\necho two\n");
  await pane.locator("textarea").press("Control+Shift+v");
  const confirmation = page.getByRole("dialog", { name: "确认多行粘贴", exact: true });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText("echo one");
  expect(await writes(page, backendId)).toBe("");
  await confirmation.getByRole("button", { name: "粘贴", exact: true }).click();
  await expect.poll(() => writes(page, backendId)).toBe("\u001b[200~echo one\recho two\r\u001b[201~");
  await expect(pane.locator("textarea")).toBeFocused();
  await pasteEvent(pane, "CANCELLED_LINE\nSECOND_CANCELLED_LINE");
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  expect(await writes(page, backendId)).toBe("\u001b[200~echo one\recho two\r\u001b[201~");
  await pasteEvent(pane, "SINGLE_NATIVE_PASTE");
  await expect.poll(() => writes(page, backendId))
    .toBe("\u001b[200~echo one\recho two\r\u001b[201~\u001b[200~SINGLE_NATIVE_PASTE\u001b[201~");
});

test("pending multiline paste belongs to its captured connection and cannot leak after disconnect", async ({ page }) => {
  await enableMultilinePasteConfirmation(page);
  const { pane, backendId } = await openTerminal(page);
  await pasteEvent(pane, "DO_NOT_SEND_AFTER_DISCONNECT\nsecond line");
  const confirmation = page.getByRole("dialog", { name: "确认多行粘贴", exact: true });
  await expect(confirmation).toBeVisible();
  await emitSsh(page, backendId, { type: "status", status: "disconnected", message: "Synthetic disconnected while confirming" });
  await expect(confirmation.getByRole("button", { name: "粘贴", exact: true })).toBeDisabled();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(confirmation).not.toBeVisible();
  expect(await writes(page, backendId)).toBe("");
  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Control+Shift+r");
  await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
  const replacement = await activeBackendId(page);
  await pane.locator("textarea").press("x");
  await expect.poll(() => writes(page, replacement)).toBe("x");
  expect(await writes(page, backendId)).toBe("");
});

test("delayed clipboard reads cancel after reconnect and keep their original split target", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await chooseTerminalAction(page, "左右分屏");
  await expect(page.locator(".terminal-emulator")).toHaveCount(2);
  const second = page.locator(".terminal-emulator").last();
  const secondBackendId = await activeBackendId(page);
  await page.evaluate(() => { (window as OperationsWindow).__operationsClipboard.holdRead = true; });
  await setClipboard(page, "STALE_READ_MUST_NOT_PASTE\nsecond line");
  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Control+Shift+v");
  await expect.poll(() => page.evaluate(() =>
    typeof (window as OperationsWindow).__operationsClipboard.releaseRead)).toBe("function");
  await pane.locator("textarea").press("Control+Shift+r");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(3);
  const replacementId = await activeBackendId(page);
  expect(replacementId).not.toBe(backendId);
  await page.evaluate(() => (window as OperationsWindow).__operationsClipboard.releaseRead!());
  await expect.poll(() => page.evaluate(() => (window as OperationsWindow).__operationsClipboard.completedReads)).toBe(1);
  await expect(page.getByRole("dialog", { name: "确认多行粘贴", exact: true })).toHaveCount(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  await setClipboard(page, "BOUND_TO_ORIGINAL_SPLIT");
  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Control+Shift+v");
  await expect.poll(() => page.evaluate(() =>
    typeof (window as OperationsWindow).__operationsClipboard.releaseRead)).toBe("function");
  await second.locator("textarea").focus();
  await expect(second.locator("textarea")).toBeFocused();
  await page.evaluate(() => (window as OperationsWindow).__operationsClipboard.releaseRead!());
  await expect.poll(() => writes(page, replacementId)).toBe("BOUND_TO_ORIGINAL_SPLIT");
  expect(await writes(page, secondBackendId)).toBe("");
  expect(await writes(page, backendId)).toBe("");
  await expect(pane.locator("textarea")).toBeFocused();
});

test("disconnected history remains searchable, selectable and copyable without covering the terminal", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nDISCONNECTED_HISTORY\r\n");
  await expect.poll(() => bufferText(pane)).toContain("DISCONNECTED_HISTORY");
  await emitSsh(page, backendId, { type: "status", status: "error", message: "Synthetic network ended" });
  await expect(page.locator('.session-pane[data-primary="true"] .terminal-connection-status')).toContainText("连接失败");
  await expect(page.getByText("Synthetic network ended", { exact: true })).toBeVisible();
  const bounds = await pane.boundingBox();
  const middle = await pane.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return hit !== null && element.contains(hit);
  });
  expect(bounds!.height).toBeGreaterThan(140);
  expect(middle).toBe(true);
  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Control+Shift+f");
  const search = page.getByRole("textbox", { name: "搜索终端", exact: true });
  await search.fill("DISCONNECTED_HISTORY");
  await search.press("Enter");
  await expect.poll(() => selection(pane)).toBe("DISCONNECTED_HISTORY");
  await search.press("Escape");
  await selectText(pane, "DISCONNECTED_HISTORY");
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await expect.poll(() => selection(pane)).toBe("DISCONNECTED_HISTORY");
  await expect(pane.locator("textarea")).toBeFocused();
  await pane.locator("textarea").press("Control+c");
  await expect.poll(() => page.evaluate(() => (window as OperationsWindow).__operationsClipboard.text))
    .toBe("DISCONNECTED_HISTORY");
  await pane.locator("textarea").press("x");
  expect(await writes(page, backendId)).toBe("");
});

test("height fits keep a mouse selection copyable when the disconnect footer appears", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nMOUSE_SELECTED_HISTORY\r\n");
  await expect.poll(() => bufferText(pane)).toContain("MOUSE_SELECTED_HISTORY");
  await mouseSelectText(page, pane, "MOUSE_SELECTED_HISTORY");
  const before = await terminalSize(pane);
  await emitSsh(page, backendId, { type: "status", status: "error", message: "Synthetic selection disconnect" });
  await expect.poll(async () => (await terminalSize(pane)).rows).toBeLessThan(before.rows);
  expect((await terminalSize(pane)).cols).toBe(before.cols);
  await expect.poll(() => selection(pane)).toBe("MOUSE_SELECTED_HISTORY");
  await pane.locator("textarea").press("Control+c");
  await expect.poll(() => page.evaluate(() => (window as OperationsWindow).__operationsClipboard.writes))
    .toEqual(["MOUSE_SELECTED_HISTORY"]);
  expect(await writes(page, backendId)).toBe("");
});

test("height fits preserve multiline wide-character selections without advancing search", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\n首行中文Wide\r\n第二行Text\r\nFIRST_NEEDLE\r\nSECOND_NEEDLE\r\n");
  await expect.poll(() => bufferText(pane)).toContain("SECOND_NEEDLE");
  const selected = await pane.evaluate(element => {
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    const buffer = terminal.buffer.active;
    const start = Array.from({ length: buffer.length }, (_, row) => row)
      .find(row => buffer.getLine(row)!.translateToString(true) === "首行中文Wide")!;
    terminal.select(0, start, terminal.cols + 10);
    return terminal.getSelection();
  });
  expect(selected.replace(/\r\n/gu, "\n")).toBe("首行中文Wide\n第二行Text");
  const before = await shrinkTerminal(pane);
  expect((await terminalSize(pane)).cols).toBe(before.cols);
  expect(await selection(pane)).toBe(selected);

  await terminalShortcut(page, "Control+Shift+f");
  const search = page.getByRole("textbox", { name: "搜索终端", exact: true });
  await search.fill("NEEDLE");
  await expect.poll(() => selection(pane)).toBe("NEEDLE");
  const selectedRow = () => pane.evaluate(element =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].getSelectionPosition()?.start.y);
  const row = await selectedRow();
  await shrinkTerminal(pane);
  expect(await selection(pane)).toBe("NEEDLE");
  expect(await selectedRow()).toBe(row);
  await search.press("Escape");
  await expect(pane.locator("textarea")).toBeFocused();
  expect(await selection(pane)).toBe("");
});

test("height fits never convert rectangular selections into linear selections", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nRECTANGLE_HISTORY\r\n");
  await expect.poll(() => bufferText(pane)).toContain("RECTANGLE_HISTORY");
  await mouseSelectText(page, pane, "RECTANGLE_HISTORY", true);
  await shrinkTerminal(pane);
  expect(await selection(pane)).toBe("");
});

test("height fits never restore a trimmed row using duplicate text at its old coordinates", async ({ page }) => {
  const { pane } = await openTerminal(page);
  // Identical text at the old coordinates must not stand in for a trimmed row.
  await pane.evaluate(async element => {
    const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
    terminal.options.scrollback = 100;
    await new Promise<void>(resolve => terminal.write("\r\n" + "DUPLICATE_HISTORY\r\n".repeat(200), resolve));
    terminal.select(0, 1, "DUPLICATE_HISTORY".length);
  });
  expect(await selection(pane)).toBe("DUPLICATE_HISTORY");
  await shrinkTerminal(pane);
  expect(await selection(pane)).toBe("");
});

test("height fits do not restore alternate-screen selections using normal-buffer markers", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\u001b[?1049h\u001b[HALTERNATE_HISTORY");
  await expect.poll(() => bufferText(pane)).toContain("ALTERNATE_HISTORY");
  await selectText(pane, "ALTERNATE_HISTORY");
  await shrinkTerminal(pane);
  expect(await selection(pane)).toBe("");
});

test("pending height fits never revive invalidated selections", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await outputSsh(page, backendId, "\r\nSTALE_SELECTION\r\n");
  await expect.poll(() => bufferText(pane)).toContain("STALE_SELECTION");
  for (const invalidate of ["clear", "input", "hide", "reconnect", "buffer"] as const) {
    await selectText(pane, "STALE_SELECTION");
    const before = await pane.evaluate(async (element, invalidate) => {
      const terminal = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!];
      const runtime = (window as OperationsWindow).__operationsRuntimes[element.getAttribute("data-session-id")!];
      const rows = terminal.rows;
      (element as HTMLElement).style.maxHeight = `${element.getBoundingClientRect().height - 60}px`;
      if (invalidate === "clear") terminal.clearSelection();
      else if (invalidate === "input") terminal.input("x");
      else if (invalidate === "hide") { runtime.setVisible(false); runtime.setVisible(true); }
      else if (invalidate === "reconnect") runtime.reconnect(runtime.getSnapshot().host, runtime.getSnapshot().commonKeyPath);
      else await new Promise<void>(resolve => terminal.write("\u001b[?1049hSTALE_SELECTION", resolve));
      return rows;
    }, invalidate);
    await expect.poll(async () => (await terminalSize(pane)).rows).toBeLessThan(before);
    expect(await selection(pane)).toBe("");
  }
  expect(await writes(page, backendId)).toBe("x");
});

test("fits that reflow columns do not reapply old selection coordinates", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  const cols = (await terminalSize(pane)).cols;
  const longLine = "WIDTH_CHANGED_HISTORY" + "x".repeat(cols * 2 - 24);
  await outputSsh(page, backendId, `\r\n${longLine}\r\n`);
  await expect.poll(() => bufferText(pane)).toContain("WIDTH_CHANGED_HISTORY");
  const wrappedLines = () => pane.evaluate(element => {
    const buffer = (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].buffer.active;
    return Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)!.isWrapped).filter(Boolean).length;
  });
  const wrappedBefore = await wrappedLines();
  expect(wrappedBefore).toBeGreaterThan(0);
  await selectText(pane, "WIDTH_CHANGED_HISTORY");
  const before = await shrinkTerminal(pane, true);
  expect((await terminalSize(pane)).cols).toBeLessThan(before.cols);
  expect(await wrappedLines()).toBeGreaterThan(wrappedBefore);
  expect(await selection(pane)).toBe("");
});

test("font shortcuts apply only to their split terminal, clamp limits and reset without reconnecting", async ({ page }) => {
  const { pane } = await openTerminal(page);
  await chooseTerminalAction(page, "左右分屏");
  await expect(page.locator(".terminal-emulator")).toHaveCount(2);
  const other = page.locator(".terminal-emulator").last();
  const fontSize = (element: Element) =>
    (window as OperationsWindow).__operationsTerminals[element.getAttribute("data-session-id")!].options.fontSize;
  const glyph = pane.locator(".xterm-rows span").filter({ hasText: "fixture-remote$" }).first();
  const glyphMetrics = (element: Element) => {
    const text = element.firstChild;
    if (!(text instanceof Text) || !text.length) throw new Error("Missing rendered terminal glyph");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const bounds = range.getBoundingClientRect();
    return { fontSize: Number.parseFloat(getComputedStyle(element).fontSize), width: bounds.width, height: bounds.height };
  };
  await expect(glyph).toBeVisible();
  await expect.poll(async () => (await glyph.evaluate(glyphMetrics)).fontSize).toBe(14);
  const originalGlyph = await glyph.evaluate(glyphMetrics);
  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Control+Equal");
  await expect.poll(() => pane.evaluate(fontSize)).toBe(15);
  await expect.poll(async () => (await glyph.evaluate(glyphMetrics)).fontSize).toBe(15);
  await expect.poll(async () => (await glyph.evaluate(glyphMetrics)).width).toBeGreaterThan(originalGlyph.width);
  await expect.poll(async () => (await glyph.evaluate(glyphMetrics)).height).toBeGreaterThan(originalGlyph.height);
  expect(await other.evaluate(fontSize)).toBe(14);
  for (let count = 0; count < 15; count++) await pane.locator("textarea").press("Control+Equal");
  await expect.poll(() => pane.evaluate(fontSize)).toBe(24);
  for (let count = 0; count < 20; count++) await pane.locator("textarea").press("Control+Minus");
  await expect.poll(() => pane.evaluate(fontSize)).toBe(10);
  await pane.locator("textarea").press("Control+0");
  await expect.poll(() => pane.evaluate(fontSize)).toBe(14);
  await expect.poll(async () => (await glyph.evaluate(glyphMetrics)).fontSize).toBe(14);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("closing a split pane by keyboard focuses the survivor and clears only its connection", async ({ page }) => {
  const { pane, backendId } = await openTerminal(page);
  await chooseTerminalAction(page, "左右分屏");
  await expect(page.locator(".terminal-emulator")).toHaveCount(2);
  const secondId = await activeBackendId(page);
  const second = page.locator(".terminal-emulator").last();
  await expect(second.locator("textarea")).toBeFocused();
  await second.locator("textarea").press("Control+Shift+w");
  await expect(page.locator(".terminal-emulator")).toHaveCount(1);
  await expect(pane.locator("textarea")).toBeFocused();
  await expect.poll(async () => (await sshCalls(page, "ssh_disconnect")).some(call => call.args.sessionId === secondId)).toBe(true);
  expect((await sshCalls(page, "ssh_disconnect")).some(call => call.args.sessionId === backendId)).toBe(false);
  await pane.locator("textarea").press("x");
  await expect.poll(() => writes(page, backendId)).toBe("x");
});
