import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import { activeBackendId, emitSsh, installSshMock, outputSsh, sshCalls } from "./ssh-fixture";

const host = {
  id: "terminal-input-host", name: "terminal-host", address: "192.0.2.20",
  port: 22, user: "developer", group: "开发环境", note: "Isolated SSH transport fixture",
};
type TestWindow = Window & {
  __testTerminals: Record<string, Terminal>;
  __releaseParsedOutput?: () => void;
};

async function openTerminal(page: Page, autoConnect = true) {
  await installSshMock(page, autoConnect);
  await page.route("**/src/TerminalPane.tsx*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\n(globalThis.__testTerminals ??= {})[element.dataset.sessionId] = terminal;`) });
  });
  await page.goto("/");
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), host);
  await page.reload();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  const pane = page.locator(".session-pane[data-primary=true] .terminal-emulator");
  await expect(pane.locator("textarea")).toBeVisible();
  await activeBackendId(page);
  if (autoConnect) await expect(page.locator(".terminal-title")).toContainText("已连接");
  return pane;
}

async function terminalBuffer(pane: Locator) {
  return pane.evaluate(element => {
    const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
    const buffer = terminal.buffer.active;
    const lines = Array.from({ length: buffer.length }, (_, row) => buffer.getLine(row)!.translateToString(true));
    return { text: lines.join("\n"), cols: terminal.cols, rows: terminal.rows, disabled: terminal.options.disableStdin };
  });
}

async function writes(page: Page, sessionId: string) {
  return (await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === sessionId).map(call => call.args.data).join("");
}

test("terminal forwards Unicode, escape sequences and Ctrl-C to SSH without local command parsing", async ({ page }) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  const input = pane.locator("textarea");
  await input.focus();
  await page.keyboard.insertText("echo 中文 Unicode");
  await input.press("Enter");
  await input.press("ArrowUp");
  await input.press("Control+c");
  await expect.poll(() => writes(page, backendId)).toContain("echo 中文 Unicode\r\u001b[A\u0003");
  await expect(pane.locator("textarea")).toHaveAttribute("aria-label", "terminal-host SSH 终端");
});

test("a running SSH process accepts input and snippets and can disconnect before authentication is known", async ({ page }) => {
  const pane = await openTerminal(page, false);
  const backendId = await activeBackendId(page);
  await emitSsh(page, backendId, { type: "status", status: "running" });
  await expect(page.locator(".terminal-title")).toContainText("运行中");
  await expect(page.locator(".terminal-title")).not.toContainText("已连接");
  await expect(page.locator(".sidebar-sessions .session-dot")).toHaveAttribute("data-connected", "true");
  const input = pane.locator("textarea");
  await input.focus();
  await page.keyboard.insertText("pending-auth-input");
  await expect.poll(() => writes(page, backendId)).toBe("pending-auth-input");
  await page.getByRole("button", { name: "命令片段", exact: true }).click();
  await page.getByRole("button", { name: "填入命令 ls -la", exact: true }).click();
  await expect.poll(() => writes(page, backendId)).toBe("pending-auth-inputls -la");
  await page.getByRole("navigation", { name: "主要导航" })
    .getByRole("button", { name: "主机连接", exact: true }).click();
  await expect(page.locator(".hosts-page-footer")).toContainText("1 个会话已打开 · 1 个运行中");
  await page.getByRole("navigation", { name: "主要导航" })
    .getByRole("button", { name: "终端", exact: true }).click();
  await page.getByRole("button", { name: "连接信息", exact: true }).click();
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await expect(details).toContainText("运行中");
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.locator(".terminal-title")).toContainText("已断开");
  expect((await sshCalls(page, "ssh_disconnect")).some(call => call.args.sessionId === backendId)).toBe(true);
});

test("large multiline paste reaches SSH in full and in order", async ({ page }) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  const text = Array.from({ length: 1600 }, (_, index) => `echo paste${index}`).join("\n") + "\n";
  expect(text.length).toBeGreaterThan(16000);
  const input = pane.locator("textarea");
  await input.focus();
  await input.evaluate((element, text) => {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", text);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, text);
  await expect.poll(() => writes(page, backendId)).toBe(text.replaceAll("\n", "\r"));
});

test("split UTF-8 output and ANSI screen controls render through the real xterm parser", async ({ page }) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  await emitSsh(page, backendId, { type: "data", data: [0xe6] });
  await emitSsh(page, backendId, { type: "data", data: [0xb5, 0x8b, 0xe8, 0xaf] });
  await emitSsh(page, backendId, { type: "data", data: [0x95] });
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("测试");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === backendId).map(call => call.args.sequence)).toEqual([1, 2, 3, 4]);
  await outputSsh(page, backendId, "\u001b[2J\u001b[H\u001b[32mREMOTE_SCREEN\u001b[0m");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("REMOTE_SCREEN");
  expect((await terminalBuffer(pane)).text).not.toContain("测试");
});

async function holdParsedOutput(pane: Locator, marker: string) {
  await pane.evaluate((element, marker) => {
    const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
    const original = terminal.write.bind(terminal);
    terminal.write = (data, callback) => original(data, () => {
      if (typeof data === "string" && data.includes(marker) && callback) {
        (window as TestWindow).__releaseParsedOutput = () => {
          terminal.write = original;
          callback();
        };
      } else callback?.();
    });
  }, marker);
}

test("SSH output is acknowledged only after xterm finishes parsing the corresponding chunk", async ({ page }) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === backendId).length).toBe(1);
  await holdParsedOutput(pane, "HELD_PARSED_OUTPUT");
  await outputSsh(page, backendId, "HELD_PARSED_OUTPUT");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("HELD_PARSED_OUTPUT");
  await expect.poll(() => page.evaluate(() => typeof (window as TestWindow).__releaseParsedOutput)).toBe("function");
  expect((await sshCalls(page, "ssh_ack")).filter(call => call.args.sessionId === backendId).map(call => call.args.sequence)).toEqual([1]);
  await page.evaluate(() => (window as TestWindow).__releaseParsedOutput!());
  await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === backendId).map(call => call.args.sequence)).toEqual([1, 2]);
});

test("a parsed output callback from the previous connection cannot acknowledge the replacement session", async ({ page }) => {
  const pane = await openTerminal(page);
  const originalId = await activeBackendId(page);
  await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === originalId).length).toBe(1);
  await holdParsedOutput(pane, "OLD_HELD_OUTPUT");
  await outputSsh(page, originalId, "OLD_HELD_OUTPUT");
  await expect.poll(() => page.evaluate(() => typeof (window as TestWindow).__releaseParsedOutput)).toBe("function");
  await page.getByRole("button", { name: "连接信息", exact: true }).click();
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "重新连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(() => activeBackendId(page)).not.toBe(originalId);
  const newId = await activeBackendId(page);
  await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === newId).map(call => call.args.sequence)).toEqual([1]);
  await page.evaluate(() => (window as TestWindow).__releaseParsedOutput!());
  await outputSsh(page, originalId, "STALE_IGNORED_OUTPUT");
  await outputSsh(page, newId, "CURRENT_ACKED_OUTPUT");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === newId).map(call => call.args.sequence)).toEqual([1, 2]);
  expect((await sshCalls(page, "ssh_ack")).filter(call => call.args.sessionId === originalId).map(call => call.args.sequence)).toEqual([1]);
});

test("output acknowledgement failure reports a connection error and disconnects its backend", async ({ page }) => {
  await openTerminal(page);
  const backendId = await activeBackendId(page);
  await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === backendId).length).toBe(1);
  await page.evaluate(() => { (window as any).__sshTest.controls.failAck = true; });
  await outputSsh(page, backendId, "ACK_FAILURE_FIXTURE");
  await expect(page.locator(".terminal-title")).toContainText("连接失败");
  await expect.poll(async () => (await sshCalls(page, "ssh_disconnect"))
    .some(call => call.args.sessionId === backendId)).toBe(true);
});

test("window resize and splitting send current terminal dimensions to the correct SSH PTY", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  const original = await terminalBuffer(pane);
  await page.setViewportSize({ width: 920, height: 620 });
  await expect.poll(async () => (await terminalBuffer(pane)).cols).toBeLessThan(original.cols);
  await expect.poll(async () => {
    const last = (await sshCalls(page, "ssh_resize")).filter(call => call.args.sessionId === backendId).at(-1);
    const buffer = await terminalBuffer(pane);
    return { cols: last?.args.cols, rows: last?.args.rows };
  }).toEqual({ cols: (await terminalBuffer(pane)).cols, rows: (await terminalBuffer(pane)).rows });
  const singleCols = (await terminalBuffer(pane)).cols;
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
  await expect.poll(async () => (await terminalBuffer(pane)).cols).toBeLessThan(singleCols);
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).some(call => call.args.sessionId !== backendId)).toBe(true);
});

test("authentication prompts accept input while the connection is still pending", async ({ page }) => {
  const pane = await openTerminal(page, false);
  const backendId = await activeBackendId(page);
  await outputSsh(page, backendId, "Enter passphrase for key fixture-key: ");
  await expect(page.locator(".terminal-title")).toContainText("连接中");
  await expect.poll(async () => (await terminalBuffer(pane)).disabled).toBe(false);
  await pane.locator("textarea").focus();
  await page.keyboard.insertText("synthetic-passphrase");
  await pane.locator("textarea").press("Enter");
  await expect.poll(() => writes(page, backendId)).toContain("synthetic-passphrase\r");
  await expect(page.getByRole("button", { name: "填入命令 ls -la", exact: true })).toHaveCount(0);
  await emitSsh(page, backendId, { type: "status", status: "connected" });
  await expect(page.locator(".terminal-title")).toContainText("已连接");
});

test("disconnect blocks input and reconnect ignores stale channel events while retaining output", async ({ page }) => {
  const pane = await openTerminal(page);
  const originalId = await activeBackendId(page);
  await outputSsh(page, originalId, "\r\nOUTPUT_BEFORE_RECONNECT\r\n");
  await page.getByRole("button", { name: "连接信息", exact: true }).click();
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await expect.poll(async () => (await terminalBuffer(pane)).disabled).toBe(true);
  await details.getByRole("button", { name: "重新连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(() => activeBackendId(page)).not.toBe(originalId);
  const newId = await activeBackendId(page);
  await emitSsh(page, originalId, { type: "status", status: "error", message: "STALE_FAILURE" });
  await outputSsh(page, originalId, "STALE_REMOTE_OUTPUT");
  await outputSsh(page, newId, "NEW_REMOTE_OUTPUT");
  await expect(page.locator(".terminal-title")).toContainText("已连接");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("OUTPUT_BEFORE_RECONNECT");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("NEW_REMOTE_OUTPUT");
  expect((await terminalBuffer(pane)).text).not.toContain("STALE_REMOTE_OUTPUT");
});

test("closing a terminal tears down its backend session", async ({ page }) => {
  await openTerminal(page);
  const backendId = await activeBackendId(page);
  await page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_disconnect")).some(call => call.args.sessionId === backendId)).toBe(true);
  await expect(page.locator(".terminal-emulator")).toHaveCount(0);
});
