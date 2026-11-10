import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";

const host = {
  id: "terminal-input-host",
  name: "terminal-host",
  address: "192.0.2.20",
  port: 22,
  user: "developer",
  group: "开发环境",
  note: "Isolated terminal input fixture",
};
const prompt = `${host.user}@${host.name} ~/projects $ `;

type TestWindow = Window & {
  __testTerminals: Record<string, Terminal>;
  __releaseTerminalWrite?: () => void;
};

async function openTerminal(page: Page, fixture = host) {
  // Capture the instance only in this isolated browser to inspect the public
  // buffer API, including rows outside the visible viewport.
  await page.route("**/src/TerminalPane.tsx*", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(container.current);";
    expect(source).toContain(open);
    await route.fulfill({
      response,
      body: source.replace(open, `${open}\n(globalThis.__testTerminals ??= {})[container.current.dataset.sessionId] = terminal;`),
    });
  });
  await page.goto("/");
  await page.evaluate((fixture) => localStorage.setItem("suterm.hosts.v1", JSON.stringify([fixture])), fixture);
  await page.reload();
  await page.getByRole("button", { name: `打开 ${fixture.name} 终端`, exact: true }).click();
  const sessionId = await page.locator(".session-pane[data-primary=true] .terminal-emulator").getAttribute("data-session-id");
  const pane = page.locator(`.terminal-emulator[data-session-id="${sessionId}"]`);
  await expect.poll(async () => (await buffer(pane)).lines.at(-1)).toBe(`${fixture.user}@${fixture.name} ~/projects $`.trimEnd());
  return pane;
}

async function buffer(pane: Locator) {
  return pane.evaluate((element) => {
    const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
    const active = terminal.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < active.length; row++) {
      const line = active.getLine(row)!;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    while (lines.at(-1) === "") lines.pop();
    return { lines: lines.map((line) => line.trimEnd()), cols: terminal.cols, rows: terminal.rows, baseY: active.baseY };
  });
}

async function type(pane: Locator, page: Page, command: string) {
  await pane.locator("textarea.xterm-helper-textarea").focus();
  await page.keyboard.insertText(command);
}

async function cursorInput(pane: Locator) {
  return pane.evaluate((element) => {
    const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
    const active = terminal.buffer.active;
    const cursorRow = active.baseY + active.cursorY;
    let startRow = cursorRow;
    while (startRow > 0 && active.getLine(startRow)!.isWrapped) startRow--;
    let text = "";
    // Preserve all columns on wrapped rows and the cells before the cursor:
    // trimming each physical line hides an incorrect cursor's inserted spaces.
    for (let row = startRow; row <= cursorRow; row++) {
      text += active.getLine(row)!.translateToString(false, 0, row === cursorRow ? active.cursorX : terminal.cols);
    }
    return { text, cols: terminal.cols, x: active.cursorX, rows: cursorRow - startRow + 1 };
  });
}

async function expectCursorInput(pane: Locator, text: string) {
  const { cols } = await buffer(pane);
  await expect.poll(async () => {
    const cursor = await cursorInput(pane);
    return { text: cursor.text, x: cursor.x, rows: cursor.rows };
  }).toEqual({
    text,
    x: text.length % cols || cols,
    rows: Math.ceil(text.length / cols),
  });
}

async function openNarrowSplit(page: Page, fixture: typeof host) {
  await page.setViewportSize({ width: 1400, height: 900 });
  const pane = await openTerminal(page, fixture);
  const wideCols = (await buffer(pane)).cols;
  await page.setViewportSize({ width: 920, height: 620 });
  await expect.poll(async () => (await buffer(pane)).cols).toBeLessThan(wideCols);
  const singleCols = (await buffer(pane)).cols;
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
  await expect.poll(async () => (await buffer(pane)).cols).toBeLessThan(singleCols);
  return pane;
}

for (const boundary of ["wrapped prompt", "exact column boundary"]) {
  test(`resizing then splitting keeps the prompt cursor aligned at ${boundary}`, async ({ page }) => {
    let fixture = { ...host, name: "native-round5", user: "tester" };
    let fixturePrompt = `${fixture.user}@${fixture.name} ~/projects $ `;
    let pane = await openNarrowSplit(page, fixture);
    if (boundary === "exact column boundary") {
      const { cols } = await buffer(pane);
      // Calibrate to this browser's font metrics while retaining real window/fit
      // behavior. The adjusted ASCII prompt ends exactly at the last column.
      fixture = { ...fixture, name: fixture.name + "x".repeat((cols - fixturePrompt.length % cols) % cols) };
      fixturePrompt = `${fixture.user}@${fixture.name} ~/projects $ `;
      pane = await openNarrowSplit(page, fixture);
      expect(fixturePrompt.length % (await buffer(pane)).cols).toBe(0);
    }
    await expectCursorInput(pane, fixturePrompt);
    const before = (await buffer(pane)).lines.slice(0, -1);
    await type(pane, page, "pwd");
    await expectCursorInput(pane, fixturePrompt + "pwd");
    await expect.poll(async () => (await buffer(pane)).lines).toEqual([...before, fixturePrompt + "pwd"]);
    await pane.locator("textarea").press("Enter");
    await expectCursorInput(pane, fixturePrompt);
    await expect.poll(async () => (await buffer(pane)).lines)
      .toEqual([...before, fixturePrompt + "pwd", "/home/tester/projects", fixturePrompt.trimEnd()]);
  });
}

async function expectInput(pane: Locator, command: string) {
  await expect.poll(async () => (await buffer(pane)).lines.at(-1)).toBe(`${prompt}${command}`.trimEnd());
}

test("active input reflows through split, narrow window and command panel without losing characters", async ({ page }) => {
  const pane = await openTerminal(page);
  const command = `echo ${"x".repeat(180)}`;
  await type(pane, page, command);
  await expectInput(pane, command);
  const before = (await buffer(pane)).lines;
  const wideCols = (await buffer(pane)).cols;
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
  await expect.poll(async () => (await buffer(pane)).cols).toBeLessThan(wideCols);
  await expect.poll(async () => (await buffer(pane)).lines).toEqual(before);
  await page.setViewportSize({ width: 920, height: 620 });
  await expectInput(pane, command);
  await page.getByRole("button", { name: "退出分屏", exact: true }).click();
  await page.getByRole("button", { name: "命令片段", exact: true }).click();
  await expectInput(pane, command);
  await page.getByRole("button", { name: "关闭命令面板", exact: true }).click();
  await page.setViewportSize({ width: 1400, height: 960 });
  await expectInput(pane, command);
  await pane.locator("textarea").press("Enter");
  await expect.poll(async () => (await buffer(pane)).lines).toContain("x".repeat(180));
});

test("editing a scrolled 3500-character command preserves output and removes all old input", async ({ page }) => {
  const pane = await openTerminal(page);
  await type(pane, page, "echo retained-output");
  await pane.locator("textarea").press("Enter");
  await expect.poll(async () => (await buffer(pane)).lines).toContain("retained-output");
  const before = (await buffer(pane)).lines.slice(0, -1);
  const command = `echo ${"z".repeat(3495)}`;
  await type(pane, page, command);
  await expectInput(pane, command);
  await expect.poll(async () => (await buffer(pane)).baseY).toBeGreaterThan(0);
  await pane.locator("textarea").press("Backspace");
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([...before, prompt + command.slice(0, -1)]);
  await page.getByRole("button", { name: "命令片段", exact: true }).click();
  await page.getByRole("button", { name: "填入命令 ls -la", exact: true }).click();
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([...before, prompt + "ls -la"]);
  await pane.locator("textarea").press("ArrowUp");
  await expectInput(pane, "echo retained-output");
  await pane.locator("textarea").press("ArrowDown");
  await expectInput(pane, "ls -la");
  await page.setViewportSize({ width: 920, height: 620 });
  await expect(page.getByRole("complementary", { name: "命令片段", exact: true })).not.toBeVisible();
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([...before, prompt + "ls -la"]);
  await pane.locator("textarea").press("Control+l");
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([prompt + "ls -la"]);
  await type(pane, page, "q".repeat(3500));
  await pane.locator("textarea").press("Backspace");
  await page.getByRole("button", { name: "命令片段", exact: true }).click();
  await page.getByRole("button", { name: "填入命令 status", exact: true }).click();
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([prompt + "status"]);
  await pane.locator("textarea").press("Control+c");
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([prompt + "status^C", prompt.trimEnd()]);
  await type(pane, page, "clear");
  await pane.locator("textarea").press("Enter");
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([prompt.trimEnd()]);
});

test("wide Unicode and maximum-length input survive resize and replacement", async ({ page }) => {
  const pane = await openTerminal(page);
  const command = `echo ${"中文界".repeat(1363)}AB`;
  expect(command.length).toBe(4096);
  await type(pane, page, command + "ignored");
  await expectInput(pane, command);
  await page.setViewportSize({ width: 920, height: 620 });
  await expectInput(pane, command);
  await pane.locator("textarea").press("Backspace");
  await expectInput(pane, command.slice(0, -1));
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expectInput(pane, command.slice(0, -1));
  await pane.locator("textarea").press("Control+c");
  await expectInput(pane, "");
  await type(pane, page, "echo fresh-input");
  await pane.locator("textarea").press("Enter");
  await expect.poll(async () => (await buffer(pane)).lines).toContain("fresh-input");
});


test("queued multiline paste keeps prompt directories and committed history through long edits", async ({ page }) => {
  const pane = await openTerminal(page);
  await type(pane, page, "echo first-queued-output\r\ncd mesh-pipeline\r\necho second-queued-output\r\n");
  const changedPrompt = `${host.user}@${host.name} ~/projects/mesh-pipeline $ `;
  await expect.poll(async () => (await buffer(pane)).lines.at(-1)).toBe(changedPrompt.trimEnd());
  const before = (await buffer(pane)).lines.slice(0, -1);
  expect(before).toContain("first-queued-output");
  expect(before).toContain("second-queued-output");
  expect(before).toContain(`${changedPrompt}echo second-queued-output`);
  await type(pane, page, "echo " + "m".repeat(3500));
  await pane.locator("textarea").press("Backspace");
  await pane.locator("textarea").press("ArrowUp");
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([...before, changedPrompt + "echo second-queued-output"]);
  await pane.locator("textarea").press("ArrowDown");
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([...before, changedPrompt + "echo " + "m".repeat(3499)]);
  await pane.locator("textarea").press("Control+c");
  await type(pane, page, "cd ..\r\necho after-queued-edit\r\n");
  await expectInput(pane, "");
  await expect.poll(async () => (await buffer(pane)).lines).toContain("after-queued-edit");
  expect((await buffer(pane)).lines).toContain("first-queued-output");
});


test("large multiline paste drains as a batch and retains output through long-input editing", async ({ page }) => {
  const pane = await openTerminal(page);
  const input = pane.locator("textarea");
  await input.focus();
  await input.evaluate((element) => {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", Array.from({ length: 500 }, (_, index) => `echo bulk${index}`).join("\n") + "\n");
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  });
  await expect.poll(async () => (await buffer(pane)).lines, { timeout: 5000 }).toContain("bulk499");
  await expectInput(pane, "");
  const before = (await buffer(pane)).lines.slice(0, -1);
  expect(before.filter((line) => /^bulk\d+$/.test(line))).toHaveLength(500);
  await type(pane, page, "echo " + "b".repeat(3500));
  await input.press("Backspace");
  await expect.poll(async () => (await buffer(pane)).lines).toEqual([...before, prompt + "echo " + "b".repeat(3499)]);
});

for (const newline of ["\n", "\r\n"]) {
  test(`paste beyond 16000 characters executes every command in order (${JSON.stringify(newline)})`, async ({ page }) => {
    const pane = await openTerminal(page);
    // Retain all 3200 command/output rows for inspection in this browser only;
    // the production terminal intentionally limits its scrollback to 3000 rows.
    await pane.evaluate((element) => {
      const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
      terminal.options.scrollback = 5000;
    });
    const before = (await buffer(pane)).lines.slice(0, -1);
    const commands = Array.from({ length: 1600 }, (_, index) => `echo paste${index}`);
    const text = commands.join(newline) + newline;
    expect(text.length).toBeGreaterThan(16000);
    const input = pane.locator("textarea");
    await input.focus();
    await input.evaluate((element, text) => {
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", text);
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
    }, text);
    await expect.poll(async () => (await buffer(pane)).lines.at(-2), { timeout: 15000 }).toBe("paste1599");
    expect((await buffer(pane)).lines).toEqual([
      ...before,
      ...commands.flatMap((command, index) => [prompt + command, `paste${index}`]),
      prompt.trimEnd(),
    ]);
    await expectCursorInput(pane, prompt);
    await type(pane, page, "echo after-large-paste");
    await input.press("Enter");
    await expect.poll(async () => (await buffer(pane)).lines.slice(-3)).toEqual([
      prompt + "echo after-large-paste", "after-large-paste", prompt.trimEnd(),
    ]);
  });
}

test("disconnecting cancels pending paste before a new connection accepts input", async ({ page }) => {
  const pane = await openTerminal(page);
  await pane.evaluate((element) => {
    const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
    const original = terminal.write.bind(terminal);
    let held = false;
    // Hold an actual xterm write acknowledgment so the remaining paste is still
    // queued when the user disconnects, independent of machine/browser speed.
    terminal.write = (data, callback) => original(data, () => {
      if (!held && callback) {
        held = true;
        (window as TestWindow).__releaseTerminalWrite = () => {
          terminal.write = original;
          callback();
        };
      } else callback?.();
    });
    terminal.input(Array.from({ length: 1600 }, (_, index) => `echo abandoned${index}`).join("\n") + "\n", true);
  });
  await expect.poll(() => page.evaluate(() => typeof (window as TestWindow).__releaseTerminalWrite)).toBe("function");
  await page.getByRole("button", { name: "连接信息", exact: true }).click();
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await expect.poll(() => pane.evaluate((element) => {
    return (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].options.disableStdin;
  })).toBe(true);
  await details.getByRole("button", { name: "重新连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(details).toBeHidden();
  await page.evaluate(() => (window as TestWindow).__releaseTerminalWrite!());
  await type(pane, page, "echo new-connection");
  await pane.locator("textarea").press("Enter");
  await expect.poll(async () => (await buffer(pane)).lines.slice(-3)).toEqual([
    prompt + "echo new-connection", "new-connection", prompt.trimEnd(),
  ]);
  const output = (await buffer(pane)).lines;
  const abandoned = output.filter((line) => /^abandoned\d+$/.test(line));
  expect(abandoned.length).toBeGreaterThan(0);
  expect(abandoned.length).toBeLessThan(1600);
  expect(output.slice(output.indexOf("[已建立新的演示会话]") + 1).some((line) => line.includes("abandoned"))).toBe(false);
});
