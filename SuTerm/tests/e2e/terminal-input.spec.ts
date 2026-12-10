import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { Terminal } from "@xterm/xterm";
import type { SessionRuntime } from "../../src/session-runtime";
import {
  activeBackendId,
  emitSsh,
  enableMultilinePasteConfirmation,
  installSshMock,
  outputSsh,
  setConnectionPanelOpen,
  sshCalls,
  chooseTerminalAction,
  fillSavedCommand,
} from "./ssh-fixture";

const host = {
  id: "terminal-input-host",
  name: "terminal-host",
  address: "192.0.2.20",
  port: 22,
  user: "developer",
  group: "开发环境",
  note: "Isolated SSH transport fixture",
};

const conptyResize = JSON.parse(
  readFileSync(
    new URL("../fixtures/conpty-resize.json", import.meta.url),
    "utf8",
  ),
) as {
  windowsPty: { backend: "conpty"; buildNumber: number };
  initial: { cols: number; rows: number; data: string };
  frames: Array<{ cols: number; rows: number; data: string }>;
};
type TestWindow = Window & {
  __testTerminals: Record<string, Terminal>;
  __testRuntimes: Record<string, SessionRuntime>;
  __resizeBarrierCalls?: number;
  __resizeParserBlocked?: boolean;
  __releaseResizeParser?: () => void;
  __releaseParsedOutput?: () => void;
  __releaseInputParser?: () => void;
  __inputParserBlocked?: boolean;
  __releaseReplacementParser?: () => void;
  __replacementParserBlocked?: boolean;
};

async function openTerminal(
  page: Page,
  autoConnect = true,
  holdConnect = false,
  remountable = false,
) {
  await installSshMock(page, autoConnect);
  if (remountable) {
    await page.route("**/src/App.tsx*", async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      // Change only the terminal pane's React key to exercise a genuine view
      // unmount/remount while the application still owns the same runtime.
      const paneKey =
        /(className: "session-pane"[\s\S]*?\},\s*)session\.id(\s*,)/u;
      expect(source).toMatch(paneKey);
      await route.fulfill({
        response,
        body: source.replace(
          paneKey,
          "$1session.id + ':' + (globalThis.__terminalMountVersion ?? 0)$2",
        ),
      });
    });
  }
  await page.route("**/src/session-runtime.ts*", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({
      response,
      body: source.replace(
        open,
        `${open}\n(globalThis.__testTerminals ??= {})[element.dataset.sessionId] = terminal;\n(globalThis.__testRuntimes ??= {})[element.dataset.sessionId] = this;`,
      ),
    });
  });
  await page.goto("/");
  await page.evaluate(
    (host) => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])),
    host,
  );
  await page.reload();
  if (holdConnect) {
    await page.evaluate(() => {
      (window as any).__sshTest.controls.holdConnect = true;
    });
  }
  await page
    .getByRole("button", { name: `打开 ${host.name} 终端`, exact: true })
    .click();
  const pane = page.locator(
    ".session-pane[data-primary=true] .terminal-emulator",
  );
  await expect(pane.locator("textarea")).toBeVisible();
  await activeBackendId(page);
  if (autoConnect) {
    await expect(
      page.locator('.session-tab-trigger[aria-pressed="true"]'),
    ).toHaveAttribute("aria-description", /^已连接/u);
    // Exact wrap/scrollback fixtures require the initial viewport fit to commit.
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => pane.evaluate(element => {
      const id = element.getAttribute("data-session-id")!;
      const runtime = (window as TestWindow).__testRuntimes[id] as any;
      const size = runtime.fitAddon.proposeDimensions();
      const terminal = (window as TestWindow).__testTerminals[id];
      return size?.cols === terminal.cols && size.rows === terminal.rows;
    })).toBe(true);
  }
  return pane;
}

async function terminalBuffer(pane: Locator) {
  return pane.evaluate((element) => {
    const terminal = (window as TestWindow).__testTerminals[
      element.getAttribute("data-session-id")!
    ];
    const buffer = terminal.buffer.active;
    const lines = Array.from({ length: buffer.length }, (_, row) =>
      buffer.getLine(row)!.translateToString(true),
    );
    return {
      text: lines.join("\n"),
      cols: terminal.cols,
      rows: terminal.rows,
      disabled: terminal.options.disableStdin,
    };
  });
}

async function writes(page: Page, sessionId: string) {
  return (await sshCalls(page, "ssh_write"))
    .filter((call) => call.args.sessionId === sessionId)
    .map((call) => call.args.data)
    .join("");
}

function inverseTerminalText(pane: Locator) {
  return pane.evaluate(element => {
    const buffer = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].buffer.active;
    const cells: string[] = [];
    for (let row = 0; row < buffer.length; row++) {
      const line = buffer.getLine(row)!;
      for (let column = 0; column < line.length; column++) {
        const cell = line.getCell(column);
        if (cell?.isInverse()) cells.push(cell.getChars());
      }
    }
    return cells.join("");
  });
}

test("normal Bash paste suppresses only its matching reverse-video echo without enhancement", async ({ page }) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await emitSsh(page, backend, { type: "transport", transportId: "paste-echo-test", epoch: "1", pid: 1,
    channelId: 1, backend: "raw", securityContext: "isolated" });
  await outputSsh(page, backend, "\r\n\x1b[7mprior output\x1b[27m\r\n\x1b[?2004hroot@suyelle:~# ");
  const inverse = () => inverseTerminalText(pane);
  await expect.poll(inverse).toBe("prior output");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack")).length).toBeGreaterThan(0);
  const typed = "uptime";
  const accepted = await pane.evaluate((element, text) => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].pasteText(text), typed);
  expect(accepted).toBe(true);
  const frame = Array.from(new TextEncoder().encode("\x1b[200~" + typed + "\x1b[201~"));
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual([frame]);
  await outputSsh(page, backend, "\x1b[7mup");
  await outputSsh(page, backend, "time\x1b[27m");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("root@suyelle:~# uptime");
  await expect.poll(inverse).toBe("prior output");
  expect(await pane.evaluate((element, text) => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].pasteText(text), typed)).toBe(true);
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual([frame, frame]);
  // Actual Readline redisplay when it removes the previous paste's highlight.
  await outputSsh(page, backend, "\b\b\b\b\b\b\x1b[");
  await outputSsh(page, backend, "6@uptime\x1b[7mup");
  await outputSsh(page, backend, "time\x1b[27m\r\n\x1b[7mnext output\x1b[27m");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("root@suyelle:~# uptimeuptime");
  await expect.poll(inverse).toBe("prior outputnext output");
  expect((await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual([frame, frame]);
});

test("multiline quick fill removes only the exact Bash inverse echo without executing", async ({ page }) => {
  const lines = ["printf first", "printf second"];
  await page.addInitScript(template => localStorage.setItem("suterm.commands.v1", JSON.stringify({ version: 1, commands: [{
    id: "multiline-echo", name: "多行回显测试", group: "", description: "", pinned: true, hostIds: [], hostGroups: [], parameters: [], template,
  }] })), lines.join("\n"));
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await emitSsh(page, backend, { type: "transport", transportId: "multiline-echo-test", epoch: "1", pid: 1,
    channelId: 1, backend: "raw", securityContext: "isolated" });
  const prompt = "fixture@node:~$ ";
  await outputSsh(page, backend, `\r\n\x1b[7mprior output\x1b[27m\r\n\x1b[?2004h${prompt}`);
  await expect.poll(() => inverseTerminalText(pane)).toBe("prior output");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack")).length).toBeGreaterThan(0);

  await page.getByRole("button", { name: "快捷指令", exact: true }).click();
  await page.getByRole("menuitem", { name: "多行回显测试", exact: true }).click();
  const frame = Array.from(new TextEncoder().encode(`\x1b[200~${lines.join("\r")}\x1b[201~`));
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual([frame]);
  // Readline 8.2 emits CR LF CR for a pasted hard break, with an inverse segment on each line.
  await outputSsh(page, backend, `\x1b[7m${lines[0]}\x1b[27m\r\n`);
  await outputSsh(page, backend, `\r\x1b[7m${lines[1]}\x1b[27m\r\n\x1b[7mnext output\x1b[27m`);
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain(`${prompt}${lines[0]}\n${lines[1]}\nnext output`);
  await expect.poll(() => inverseTerminalText(pane)).toBe("prior outputnext output");
  expect(await pane.evaluate(element =>
    (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].hasSelection())).toBe(false);
  expect((await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual([frame]);
});

test("long multiline clipboard paste over 512 chars strips Bash Readline inverse across wraps and blank lines", async ({ page }) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await emitSsh(page, backend, { type: "transport", transportId: "long-multiline-paste-test", epoch: "1", pid: 1,
    channelId: 1, backend: "raw", securityContext: "isolated" });
  const prompt = "root@RakSmartUSCN2:~# ";
  await outputSsh(page, backend, `\r\n\x1b[7mprior output\x1b[27m\r\n\x1b[?2004h${prompt}`);
  await expect.poll(() => inverseTerminalText(pane)).toBe("prior output");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack")).length).toBeGreaterThan(0);

  const cols = await pane.evaluate(element => (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].cols);
  const longLine = "journalctl -u qemu-guest-agent --since \"2026-11-18\" --no-pager | grep -Ei " + "x".repeat(Math.max(cols + 18, 96));
  const lines = [
    "# 1. 检查 qemu-ga 运行状态",
    "ps aux | grep -i '[q]emu-ga'",
    "systemctl status qemu-guest-agent --no-pager",
    "",
    "# 2. 检查日志与关键词（包含长行自动折行）",
    longLine,
    "grep -Eai 'qemu-ga|guest-exec' /var/log/syslog* 2>/dev/null | tail -n 50",
    "",
    "# 3. 检查临时目录隐藏文件残留与 SHA-256",
    "ls -la /dev/shm /tmp /var/tmp",
    "sha256sum /dev/shm/.i3p /tmp/.i3p /dev/shm/.i5q 2>/dev/null " + "a".repeat(220),
    "",
  ];
  const clipboard = lines.join("\n");
  expect(clipboard.length).toBeGreaterThan(512);
  const accepted = await pane.evaluate((element, text) =>
    (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].pasteText(text), clipboard);
  expect(accepted).toBe(true);
  const frame = Array.from(new TextEncoder().encode(`\x1b[200~${lines.join("\r")}\x1b[201~`));
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual([frame]);

  // Simulate Bash 5.2 Readline echo with wrapped segments + NUL terminator on wrapped hard breaks.
  const wrapLine = (text: string, hardBreak: boolean) => {
    const out: string[] = [];
    let pos = 0;
    let available = cols;
    let wrapped = false;
    while (pos < text.length) {
      const part = text.slice(pos, pos + available);
      pos += part.length;
      if (pos < text.length) {
        out.push(`\x1b[7m${part}\x1b[27m\x1b[7m${text[pos]}\x1b[27m`);
        pos += 1;
        available = cols - 1;
        wrapped = true;
        if (pos === text.length && hardBreak) out.push("\x1b[7m\0\x1b[27m");
      } else {
        out.push(`\x1b[7m${part}${hardBreak && wrapped ? "\0" : ""}\x1b[27m`);
      }
    }
    return out.join("");
  };
  const parts = lines.map((line, index) => {
    const sep = index === 0 ? "" : lines[index - 1] === "" ? "\n\r" : "\r\n\r";
    if (!line) return sep;
    const hardBreak = index < lines.length - 1;
    const body = index > 0 && line.length > cols ? wrapLine(line, hardBreak) : `\x1b[7m${line}\x1b[27m`;
    return sep + body;
  });
  const echoed = parts.join("");
  await outputSsh(page, backend, echoed.slice(0, 180));
  await outputSsh(page, backend, echoed.slice(180) + "\r\n\x1b[7mnext output\x1b[27m");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("next output");
  await expect.poll(() => inverseTerminalText(pane)).toBe("prior outputnext output");
});

for (const transport of ["raw", "legacy"] as const) {
  test(`wrapped Bash paste keeps cursor and input through split ${transport} output at full scrollback`, async ({ page }) => {
    const pane = await openTerminal(page);
    const backend = await activeBackendId(page);
    if (transport === "raw") await emitSsh(page, backend, { type: "transport", transportId: "wrapped-paste-test", epoch: "1",
      pid: 1, channelId: 1, backend: "raw", securityContext: "isolated" });
    await pane.evaluate(element => {
      const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
      terminal.options.scrollback = 1;
      (window as any).__sshTest.controls.echoStringWrites = false;
    });
    const prompt = "root@isolated-lab:~# ";
    const screen = () => pane.evaluate(element => {
      const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
      const buffer = terminal.buffer.active;
      const row = buffer.baseY + buffer.cursorY;
      const line = buffer.getLine(row)!;
      return { cols: terminal.cols, rows: terminal.rows, row, column: buffer.cursorX, text: line.translateToString(true), wrapped: line.isWrapped,
        previous: buffer.getLine(row - 1)?.translateToString(true), inverse: Boolean(line.getCell(0)?.isInverse()) };
    });
    const beforePrompt = (await sshCalls(page, "ssh_ack")).length;
    await outputSsh(page, backend, "\r\n".repeat((await screen()).rows + 10) + "\x1b[?2004h\x1b[32m" + prompt + "\x1b[0m");
    await expect.poll(async () => {
      const { row, rows, column, text } = await screen();
      return { offsetFromBottom: row - rows, column, text: text.trimEnd() };
    }).toEqual({ offsetFromBottom: 0, column: prompt.length, text: prompt.trimEnd() });
    await expect.poll(async () => (await sshCalls(page, "ssh_ack")).length).toBeGreaterThan(beforePrompt);
    const { cols, rows } = await screen();
    const firstRow = ": " + "a".repeat(cols - prompt.length - 2);
    const text = firstRow + "x";
    expect(await pane.evaluate((element, text) => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].pasteText(text), text)).toBe(true);
    const writeData = (value: string) => transport === "raw" ? Array.from(new TextEncoder().encode(value)) : value;
    const frame = writeData("\x1b[200~" + text + "\x1b[201~");
    const sent = async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data);
    await expect.poll(sent).toEqual([frame]);

    const firstEcho = "\x1b[7m" + firstRow + "\x1b[27m\x1b[7mx\x1b[27m";
    const replay = "\r\x1b[7mx\x1b[27m";
    const expected = { cols, rows, row: rows, column: 1, text: "x", wrapped: true, previous: prompt + firstRow, inverse: false };
    const beforeEcho = (await sshCalls(page, "ssh_ack")).length;
    if (transport === "raw") {
      await outputSsh(page, backend, firstEcho);
      await expect.poll(screen).toEqual(expected);
      await outputSsh(page, backend, replay);
    } else {
      await page.evaluate(({ backend, firstEcho, replay }) => {
        (window as any).__sshTest.output(backend, firstEcho);
        (window as any).__sshTest.output(backend, replay);
      }, { backend, firstEcho, replay });
    }
    await expect.poll(async () => (await sshCalls(page, "ssh_ack")).length).toBeGreaterThanOrEqual(beforeEcho + 2);
    await expect.poll(screen).toEqual(expected);
    expect(await sent()).toEqual([frame]);
    await pane.locator("textarea").press("Enter");
    await expect.poll(sent).toEqual([frame, writeData("\r")]);
    await outputSsh(page, backend, "\r\n\x1b[7mprogram output\x1b[27m");
    await expect.poll(screen).toMatchObject({ text: "program output", inverse: true });
  });
}

test("same-task Bash paste bursts suppress coalesced echoes before the first acknowledgement", async ({ page }) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await emitSsh(page, backend, { type: "transport", transportId: "paste-burst-test", epoch: "1", pid: 1,
    channelId: 1, backend: "raw", securityContext: "isolated" });
  await outputSsh(page, backend, "\r\n\x1b[?2004hroot@suyelle:~# ");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("root@suyelle:~# ");
  const beforeAck = (await sshCalls(page, "ssh_ack")).length;
  expect(await pane.evaluate(element => {
    const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
    return [runtime.pasteText(" Nov"), runtime.pasteText(" Nov"), runtime.pasteText(" Nov")];
  })).toEqual([true, true, true]);
  expect((await sshCalls(page, "ssh_ack")).length).toBe(beforeAck);
  const frame = Array.from(new TextEncoder().encode("\x1b[200~ Nov\x1b[201~"));
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual([frame, frame, frame]);
  await outputSsh(page, backend, "\x1b[7m Nov\x1b[27m" + "\b\b\b\b Nov\x1b[7m Nov\x1b[27m".repeat(2)
    + "\r\n\x1b[7mprogram output\x1b[27m");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("root@suyelle:~#  Nov Nov Nov");
  const inverted = await pane.evaluate(element => {
    const buffer = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].buffer.active;
    let text = "";
    for (let row = 0; row < buffer.length; row++) {
      const line = buffer.getLine(row)!;
      for (let column = 0; column < line.length; column++) {
        const cell = line.getCell(column);
        if (cell?.isInverse()) text += cell.getChars();
      }
    }
    return text;
  });
  expect(inverted).toBe("program output");
});

for (const scenario of ["parsed escape", "parsed text", "queued text"] as const) {
  test(`Bash paste appends after ${scenario} from the first echo`, async ({ page }) => {
    const pane = await openTerminal(page);
    const backend = await activeBackendId(page);
    await emitSsh(page, backend, { type: "transport", transportId: "interleaved-paste", epoch: "1", pid: 1,
      channelId: 1, backend: "raw", securityContext: "isolated" });
    await outputSsh(page, backend, "\r\n\x1b[?2004hroot@suyelle:~# ");
    await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("root@suyelle:~# ");
    expect(await pane.evaluate(element => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].pasteText(" Nov"))).toBe(true);
    const partial = scenario === "parsed escape" ? "\x1b[" : "\x1b[7m N";
    if (scenario === "queued text") {
      expect(await pane.evaluate((element, { backend, partial }) => {
        (window as any).__sshTest.output(backend, partial);
        return (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].pasteText(" Nov");
      }, { backend, partial })).toBe(true);
    } else {
      const acknowledgements = (await sshCalls(page, "ssh_ack")).length;
      await outputSsh(page, backend, partial);
      await expect.poll(async () => (await sshCalls(page, "ssh_ack")).length).toBeGreaterThan(acknowledgements);
      expect(await pane.evaluate(element => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].pasteText(" Nov"))).toBe(true);
    }
    await outputSsh(page, backend, (scenario === "parsed escape" ? "7m Nov" : "ov") + "\x1b[27m\b\b\b\b Nov\x1b[7m Nov\x1b[27m");
    await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("root@suyelle:~#  Nov Nov");
    expect(await pane.evaluate(element => {
      const buffer = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].buffer.active;
      const line = buffer.getLine(buffer.baseY + buffer.cursorY)!;
      return Array.from({ length: line.length }, (_, column) => line.getCell(column)?.isInverse()).some(Boolean);
    })).toBe(false);
  });
}

test("reconnect cancels an incomplete buffered paste escape before replacement output", async ({ page }) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await emitSsh(page, backend, { type: "transport", transportId: "incomplete-paste", epoch: "1", pid: 1,
    channelId: 1, backend: "raw", securityContext: "isolated" });
  await outputSsh(page, backend, "\r\n\x1b[?2004hroot@suyelle:~# ");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("root@suyelle:~# ");
  await pane.evaluate(element => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].pasteText(" Nov"));
  const acknowledgements = (await sshCalls(page, "ssh_ack")).length;
  await outputSsh(page, backend, "\x1b[");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack")).length).toBeGreaterThan(acknowledgements);
  await pane.evaluate(element => {
    const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
    const snapshot = runtime.getSnapshot();
    runtime.reconnect(snapshot.host, snapshot.commonKeyPath);
  });
  await expect.poll(() => activeBackendId(page)).not.toBe(backend);
  const replacement = await activeBackendId(page);
  await outputSsh(page, replacement, "\r\nREPLACEMENT_INTACT\r\n");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("REPLACEMENT_INTACT");
  expect(await pane.evaluate(element => {
    const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
    return { buffer: terminal.buffer.active.type, disabled: terminal.options.disableStdin };
  })).toEqual({ buffer: "normal", disabled: false });
});

test("prepared multiline and Tab commands use one bracketed paste followed by an explicit Enter", async ({ page }) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await outputSsh(page, backend, "\x1b[?2004h");
  await expect.poll(() => pane.evaluate(element => (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].modes.bracketedPasteMode)).toBe(true);
  const text = "printf 'first'\nprintf 'tab\tvalue'";
  await pane.evaluate((element, text) => {
    const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
    runtime.sendPrepared({ text, redactedText: text, secretValues: [] }, false);
  }, text);
  const frame = "\x1b[200~" + text.replace(/\n/gu, "\r") + "\x1b[201~";
  await expect.poll(() => writes(page, backend)).toBe(frame);
  await pane.evaluate((element, text) => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].sendPrepared({ text, redactedText: text, secretValues: [] }, true), text);
  await expect.poll(() => writes(page, backend)).toBe(frame + frame + "\r");
});

test("prepared unsafe controls and unavailable bracketed paste reject before sending", async ({ page }) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  const errors = await pane.evaluate(element => {
    const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
    return ["secret\x1b[201~\rhidden", "secret\x03", "secret\x85", "tab\tvalue", "line\nnext"].map(text => {
      try { runtime.sendPrepared({ text, redactedText: "<secret>", secretValues: [text] }, true); return ""; }
      catch (error) { return String(error); }
    });
  });
  expect(errors.every(error => error.length > 0 && !error.includes("secret"))).toBe(true);
  expect(await writes(page, backend)).toBe("");
  await outputSsh(page, backend, "\x1b[?2004h");
  await expect.poll(() => pane.evaluate(element => (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].modes.bracketedPasteMode)).toBe(true);
  const rejected = await pane.evaluate(element => {
    const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
    try { runtime.sendPrepared({ text: "secret\x1b[201~\rhidden", redactedText: "<secret>", secretValues: [] }, true); return false; }
    catch { return true; }
  });
  expect(rejected).toBe(true);
  expect(await writes(page, backend)).toBe("");
});

test("prepared paste and Enter reserve their complete queue budget atomically", async ({ page }) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await outputSsh(page, backend, "\x1b[?2004h");
  await expect.poll(() => pane.evaluate(element => (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!].modes.bracketedPasteMode)).toBe(true);
  const result = await pane.evaluate(element => {
    const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
    const connection = (runtime as unknown as { connection: { pendingInputBytes: number } }).connection;
    const before = 256 * 1024 - ("\x1b[200~READY\x1b[201~".length);
    connection.pendingInputBytes = before;
    let rejected = false;
    try { runtime.sendPrepared({ text: "READY", redactedText: "READY", secretValues: [] }, true); }
    catch { rejected = true; }
    const after = connection.pendingInputBytes;
    connection.pendingInputBytes = 0;
    return { rejected, before, after };
  });
  expect(result.rejected).toBe(true);
  expect(result.after).toBe(result.before);
  expect(await writes(page, backend)).toBe("");
  await pane.evaluate(element => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].sendPrepared({ text: "READY", redactedText: "READY", secretValues: [] }, true));
  await expect.poll(() => writes(page, backend)).toBe("\x1b[200~READY\x1b[201~\r");
});

test("runtime recording checkpoints preserve a split VT sequence prefix", async ({ page }) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await outputSsh(page, backend, "plain\x1b[31");
  const checkpoint = await pane.evaluate(async element => {
    const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
    await runtime.flushRecordingOutput();
    return runtime.recordingCheckpoint();
  });
  expect(checkpoint.endsWith("\x1b[31")).toBe(true);
});

for (const earlyAttach of [true, false]) {
  test(`managed runtime retains its attach frame when raw output arrives ${earlyAttach ? "before" : "after"} trusted readiness`, async ({ page }) => {
    if (!earlyAttach) await enableMultilinePasteConfirmation(page);
    const pane = await openTerminal(page, false);
    await pane.evaluate(element => {
      const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
      runtime.configureRecovery({ action: "create", sessionId: "fixture-managed", controlMode: true }, "fixture-managed-record");
      const snapshot = runtime.getSnapshot();
      runtime.reconnect(snapshot.host, snapshot.commonKeyPath);
    });
    const backend = await activeBackendId(page);
    await page.evaluate(backend => {
      const fixture = (window as any).__sshTest;
      const original = (window as any).__TAURI_INTERNALS__.invoke;
      fixture.localInputAlive = true;
      fixture.localDelivered = [];
      fixture.localDiscarded = [];
      let response = 10;
      (window as any).__TAURI_INTERNALS__.invoke = async (command: string, args: any = {}) => {
        const result = await original(command, args);
        if (command !== "ssh_write" || args.sessionId !== backend || !Array.isArray(args.data)) return result;
        const control = new TextDecoder().decode(Uint8Array.from(args.data));
        if (args.localCommandOnly) {
          (fixture.localInputAlive ? fixture.localDelivered : fixture.localDiscarded).push(control);
          return result;
        }
        let lines: string[] = [];
        if (control.startsWith("display-message -p '#{session_id}")) lines = ["$1\tfixture-managed"];
        else if (control.startsWith("list-windows")) lines = ["@1\t0\t1\tabcd,80x24,0,0{39x24,0,0,3,40x24,40,0,4}\tfixture-window"];
        else if (control.startsWith("list-panes")) lines = ["%3\t@1\t39\t24\t0\t0\t1\tfixture-pane", "%4\t@1\t40\t24\t40\t0\t0\tother-pane"];
        else if (control.startsWith("display-message -p -t")) lines = ["6,0,0,1,0,0,0,0,0,0,0,0,,0,1,,0,23,-1,-1"];
        else if (control.startsWith("capture-pane")) lines = ["pane$ "];
        const id = response++;
        queueMicrotask(() => fixture.output(backend, `%begin 1 ${id} 0\n${lines.length ? lines.join("\n") + "\n" : ""}%end 1 ${id} 0\n`));
        return result;
      };
    }, backend);
    await emitSsh(page, backend, { type: "transport", transportId: "fixture-transport", epoch: "fixture-epoch", channelId: 3, pid: 1, backend: "raw" });
    await emitSsh(page, backend, { type: "status", status: "running", phase: "local-command" });
    await emitSsh(page, backend, { type: "data", origin: "localCommand", data: Array.from(new TextEncoder().encode("LocalCommand prompt\r\n%begin ordinary local text\r\n\x1bP1000p%begin 1 999 0\n%end 1 999 0\n\x1b\\LocalCommand tail\r\n\x1b[6n\x1b_Ga=q,i=321,f=24,s=1,v=1;AAAA\x1b\\")) });
    const attach = "\x1bP1000p%begin 1 1 0\n%end 1 1 0\n%output %3 pane$ \\033[?2004h\n";
    const controlWrites = async () => (await sshCalls(page, "ssh_write"))
      .filter(call => call.args.sessionId === backend && !call.args.localCommandOnly)
      .map(call => typeof call.args.data === "string" ? call.args.data : new TextDecoder().decode(Uint8Array.from(call.args.data)));
    await expect.poll(() => page.evaluate(() => (window as any).__sshTest.localDelivered.some((data: string) => data.includes("i=321;OK")))).toBe(true);
    expect(await page.evaluate(() => (window as any).__sshTest.localDelivered.some((data: string) => /^\x1b\[\d+;\d+R$/u.test(data)))).toBe(true);
    if (earlyAttach) {
      await page.evaluate(() => { (window as any).__sshTest.controls.holdWrite = true; });
      await pane.locator(':scope > .xterm textarea.xterm-helper-textarea').focus();
      await page.keyboard.type("queued-local");
      await expect.poll(async () => (await sshCalls(page, "ssh_write")).some(call => call.args.sessionId === backend && call.args.localCommandOnly === true && new TextDecoder().decode(Uint8Array.from(call.args.data)) === "q")).toBe(true);
    }
    await page.evaluate(() => { (window as any).__sshTest.localInputAlive = false; });
    await emitSsh(page, backend, { type: "data", origin: "localCommand", data: Array.from(new TextEncoder().encode("silent handoff\x1b[6n\x1b_Ga=q,i=322,f=24,s=1,v=1;AAAA\x1b\\")) });
    if (earlyAttach) {
      for (const part of [attach.slice(0, 4), attach.slice(4, 11), attach.slice(11)]) await outputSsh(page, backend, part);
      await pane.evaluate(async element => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].flushRecordingOutput());
      expect(await controlWrites()).toEqual([]);
      const ordinary = await terminalBuffer(pane);
      expect(ordinary.text).toContain("%begin ordinary local text");
      expect(ordinary.text).not.toContain("%begin 1 1 0");
      expect(ordinary.text).not.toContain("%output %3");
      await emitSsh(page, backend, { type: "data", origin: "localCommand", data: Array.from(new TextEncoder().encode("early remote handoff\x1b[6n\x1b_Ga=q,i=323,f=24,s=1,v=1;AAAA\x1b\\")) });
      await pane.evaluate(element => {
        const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
        const handler = terminal.parser.registerOscHandler(991, () => {
          handler.dispose();
          (window as any).__tmuxLocalParserBlocked = true;
          return new Promise<boolean>(resolve => { (window as any).__releaseTmuxLocalParser = () => resolve(true); });
        });
      });
      await emitSsh(page, backend, { type: "data", origin: "localCommand", data: Array.from(new TextEncoder().encode("\x1b]991;hold-local-parser\x07")) });
      await expect.poll(() => page.evaluate(() => (window as any).__tmuxLocalParserBlocked)).toBe(true);
    }
    await emitSsh(page, backend, { type: "status", status: "connected", phase: "session-ready" });
    if (earlyAttach) {
      const blocked = await pane.evaluate(async element => {
        const runtime = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!];
        const terminal = (window as TestWindow).__testTerminals[element.getAttribute("data-session-id")!];
        const result = { input: runtime.sendInput("bad raw\r", "command"), paste: runtime.pasteText("bad paste"), preparedRejected: false, shellRejected: false, disabled: terminal.options.disableStdin };
        try { runtime.sendPrepared({ text: "bad prepared", redactedText: "bad prepared", secretValues: [] }, true); } catch { result.preparedRejected = true; }
        try { await runtime.enableShell("bash"); } catch { result.shellRejected = true; }
        return result;
      });
      expect(blocked).toEqual({ input: false, paste: false, preparedRejected: true, shellRejected: true, disabled: true });
      expect(await controlWrites()).toEqual([]);
      await page.evaluate(backend => {
        (window as any).__releaseTmuxLocalParser();
        (window as any).__sshTest.controls.holdWrite = false;
        (window as any).__sshTest.releaseWrite(backend);
      }, backend);
    }
    if (!earlyAttach) {
      await pane.evaluate(async element => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].flushRecordingOutput());
      expect(await controlWrites()).toEqual([]);
      await outputSsh(page, backend, attach);
    }
    await expect.poll(() => pane.evaluate(element => {
      const state = (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].tmux?.getSnapshot();
      return state?.windows.length === 1 && state?.activePaneId === "%3";
    })).toBe(true);
    await emitSsh(page, backend, { type: "data", origin: "localCommand", data: Array.from(new TextEncoder().encode("late LocalCommand\r\n%output %99 local-only\r\n\x1b[6n\x1b_Ga=q,i=123,f=24,s=1,v=1;AAAA\x1b\\")) });
    await pane.evaluate(async element => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].flushRecordingOutput());
    expect((await terminalBuffer(pane)).text).toContain("late LocalCommand");
    expect(await pane.evaluate(element => (window as TestWindow).__testRuntimes[element.getAttribute("data-session-id")!].tmux?.getPaneTerminal("%99") === null)).toBe(true);
    expect((await controlWrites()).some(control => control.startsWith("send-keys"))).toBe(false);
    await expect.poll(() => page.evaluate(() => (window as any).__sshTest.localDiscarded.some((data: string) => data.includes("i=123;OK")))).toBe(true);
    const discarded = await page.evaluate(() => (window as any).__sshTest.localDiscarded as string[]);
    expect(discarded.some(data => data.includes("i=322;OK"))).toBe(true);
    expect(discarded.some(data => data.includes("i=123;OK"))).toBe(true);
    if (earlyAttach) {
      expect(discarded.some(data => data.includes("i=323;OK"))).toBe(true);
      expect(discarded.filter(data => "queued-local".includes(data)).join("")).toBe("queued-local");
    }
    const target = pane.locator('.tmux-control-pane[data-tmux-pane-id="%3"][data-active="true"] textarea.xterm-helper-textarea');
    await expect(target).toBeVisible();
    await target.focus(); await page.keyboard.type("echo managed"); await page.keyboard.press("Enter");
    await expect.poll(async () => (await controlWrites()).some(control => control.startsWith("send-keys -H -t %3"))).toBe(true);
    expect((await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === backend && !call.args.localCommandOnly).every(call => !("localCommandOnly" in call.args))).toBe(true);
    await expect(pane.locator('.tmux-control-window-tabs')).toContainText('fixture-window');
    if (!earlyAttach) {
      const sentKeys = async () => (await controlWrites()).filter(line => line.startsWith("send-keys -H -t ")).map(line => {
        const [,target,hex] = /^send-keys -H -t (%\d+) (.+)$/u.exec(line.trim())!;
        return {target, text:Buffer.from(hex.replaceAll(" ",""),"hex").toString("utf8")};
      });
      await expect.poll(async () => (await sentKeys()).map(it => it.text).join("")).toBe("echo managed\r");
      const count = (await sentKeys()).length;
      await page.context().grantPermissions(["clipboard-read","clipboard-write"]);
      await page.evaluate(() => navigator.clipboard.writeText("pane-four\nsecond line"));
      await pane.locator('[data-tmux-pane-id="%4"] .xterm-screen').click({button:"right",position:{x:14,y:18}});
      const confirm = page.getByRole("dialog",{name:"确认多行粘贴"});
      await expect(confirm).toContainText("pane-four");
      expect((await sentKeys()).slice(count)).toEqual([]);
      await confirm.getByRole("button",{name:"粘贴",exact:true}).click();
      await expect.poll(async () => (await sentKeys()).slice(count)).toEqual([{target:"%4",text:"pane-four\rsecond line"}]);
    }

  });
}

async function expectNativeBannerOnce(pane: Locator) {
  const markers = [
    "SYNTHETIC_WELCOME_ONCE",
    "SYNTHETIC_LAST_LOGIN_ONCE",
    "synthetic1$",
    ...Array.from(
      { length: 7 },
      (_, index) => `SHORT_LOGO_LINE_${String(index + 1).padStart(2, "0")}`,
    ),
  ];
  await expect
    .poll(async () => {
      const { text } = await terminalBuffer(pane);
      return markers.map((marker) => text.split(marker).length - 1);
    })
    .toEqual(markers.map(() => 1));
}

async function openNativeTerminal(page: Page) {
  await page.setViewportSize({ width: 1600, height: 1100 });
  const opened = await openTerminal(page, false);
  const sessionId = await opened.getAttribute("data-session-id");
  const pane = page.locator(
    `.terminal-emulator[data-session-id="${sessionId}"]`,
  );
  const backendId = await activeBackendId(page);
  await expect
    .poll(() =>
      pane.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const screen = element
          .querySelector(".xterm-screen")!
          .getBoundingClientRect();
        return (
          Math.abs(bounds.width - screen.width) < 32 &&
          Math.abs(bounds.height - screen.height) < 30
        );
      }),
    )
    .toBe(true);
  expect(
    (await sshCalls(page, "ssh_resize"))
      .filter((call) => call.args.sessionId === backendId)
      .some((call) => call.args.cols === 24 && call.args.rows === 2),
  ).toBe(false);
  const metrics = await pane.evaluate((element) => {
    const terminal = (window as TestWindow).__testTerminals[
      element.getAttribute("data-session-id")!
    ];
    const screen = element
      .querySelector(".xterm-screen")!
      .getBoundingClientRect();
    return {
      cellWidth: screen.width / terminal.cols,
      cellHeight: screen.height / terminal.rows,
      gutter: element.querySelector(".scrollbar.vertical")?.getBoundingClientRect().width ?? 0,
      height: element.getBoundingClientRect().height,
      stageHeight: element.closest(".terminal-stage")!.getBoundingClientRect()
        .height,
    };
  });
  // Hold columns at the real native capture's width while the actual split
  // control changes heights. This keeps every recorded cursor position valid.
  const width = Math.ceil(metrics.gutter + (conptyResize.initial.cols + 0.5) * metrics.cellWidth);
  await page.addStyleTag({
    content: `.terminal-emulator { width: ${width}px !important; min-width: ${width}px !important; max-width: ${width}px !important; }`,
  });
  const viewport = page.viewportSize()!;
  const stageHeight =
    conptyResize.initial.rows * metrics.cellHeight +
    metrics.stageHeight -
    metrics.height +
    metrics.cellHeight / 2;
  await page.setViewportSize({
    width: viewport.width,
    height: Math.round(viewport.height + stageHeight - metrics.stageHeight),
  });
  await expect
    .poll(async () => {
      const buffer = await terminalBuffer(pane);
      return { cols: buffer.cols, rows: buffer.rows };
    })
    .toEqual({
      cols: conptyResize.initial.cols,
      rows: conptyResize.initial.rows,
    });
  await emitSsh(page, backendId, {
    type: "status",
    status: "connected",
    phase: "session-ready",
    windowsPty: conptyResize.windowsPty,
  });
  expect(
    await pane.evaluate(
      (element) =>
        (window as TestWindow).__testTerminals[
          element.getAttribute("data-session-id")!
        ].options.windowsPty,
    ),
  ).toEqual(conptyResize.windowsPty);
  await outputSsh(page, backendId, conptyResize.initial.data);
  await expectNativeBannerOnce(pane);
  return { pane, backendId, cellHeight: metrics.cellHeight };
}

async function pasteDuringReconnect(
  page: Page,
  pane: Locator,
  texts: string[],
) {
  const backendId = await activeBackendId(page);
  await pane.locator("textarea").focus();
  await expect
    .poll(async () => (await terminalBuffer(pane)).disabled)
    .toBe(false);
  await pane.evaluate(
    (element, { backendId, texts }) => {
      const current = window as TestWindow;
      const terminal =
        current.__testTerminals[element.getAttribute("data-session-id")!];
      const parser = terminal.parser.registerCsiHandler(
        { prefix: "?", final: "z" },
        () => {
          parser.dispose();
          current.__inputParserBlocked = true;
          return new Promise<boolean>((resolve) => {
            current.__releaseInputParser = () => resolve(true);
          });
        },
      );
      // Hold old output parsing deterministically, including an old query reply.
      // Reconnect and paste run in the same task before the reset can complete.
      (window as any).__sshTest.output(
        backendId,
        "x".repeat(250000) + "\u001b[?777z\u001b[6n",
      );
      element.querySelector("textarea")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "R",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      element.querySelector("textarea")!.dispatchEvent(
        new KeyboardEvent("keyup", {
          key: "R",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { backendId, texts },
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as TestWindow).__inputParserBlocked),
    )
    .toBe(true);
  await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
  await expect
    .poll(async () => (await terminalBuffer(pane)).disabled)
    .toBe(true);
  // SSH readiness is independent of the held old xterm parser. A paste may
  // queue behind that reset after the replacement channel is trusted ready.
  await expect(
    page.locator('.session-tab-trigger[aria-pressed="true"]'),
  ).toHaveAttribute("aria-description", /^已连接/u);
  await pane.evaluate((element, texts) => {
    for (const text of texts) {
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", text);
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: clipboard,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  }, texts);
  return { originalId: backendId, replacementId: await activeBackendId(page) };
}

async function holdResize(page: Page) {
  await page.evaluate(() => {
    const internals = (window as any).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    let held = true;
    let release = () => {};
    internals.invoke = async (
      command: string,
      args: Record<string, unknown>,
    ) => {
      const result = await invoke(command, args);
      if (command === "ssh_resize" && held)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return result;
    };
    (window as any).__releaseHeldResize = () => {
      held = false;
      release();
    };
  });
}

test("terminal forwards Unicode, escape sequences and Ctrl-C to SSH without local command parsing", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  const input = pane.locator("textarea");
  await input.focus();
  await page.keyboard.insertText("echo 中文 Unicode");
  await input.press("Enter");
  await input.press("ArrowUp");
  await input.press("Control+c");
  await expect
    .poll(() => writes(page, backendId))
    .toContain("echo 中文 Unicode\r\u001b[A\u0003");
  await expect(pane.locator("textarea")).toHaveAttribute(
    "aria-label",
    "terminal-host SSH 终端",
  );
});

test("a raw LocalCommand captures keyboard input as a local-only target through readiness", async ({ page }) => {
  const pane = await openTerminal(page, false);
  const backend = await activeBackendId(page);
  await emitSsh(page, backend, { type: "transport", transportId: "local-transport", epoch: "local-epoch", channelId: 4, pid: 1, backend: "raw" });
  await emitSsh(page, backend, { type: "status", status: "running", phase: "local-command" });
  await page.evaluate(() => { (window as any).__sshTest.controls.holdWrite = true; });
  await pane.locator('textarea.xterm-helper-textarea').focus();
  await page.keyboard.insertText("queued local input");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === backend).length).toBe(1);
  await emitSsh(page, backend, { type: "status", status: "connected", phase: "session-ready" });
  await page.evaluate(backend => { (window as any).__sshTest.controls.holdWrite = false; (window as any).__sshTest.releaseWrite(backend); }, backend);
  await page.keyboard.insertText("remote input");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === backend).length).toBe(2);
  const calls = (await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === backend);
  expect(calls[0].args.localCommandOnly).toBe(true);
  expect(new TextDecoder().decode(Uint8Array.from(calls[0].args.data))).toBe("queued local input");
  expect("localCommandOnly" in calls[1].args).toBe(false);
  expect(new TextDecoder().decode(Uint8Array.from(calls[1].args.data))).toBe("remote input");
});

test("a trusted LocalCommand accepts keyboard input while SSH readiness and command snippets remain gated", async ({
  page,
}) => {
  const pane = await openTerminal(page, false);
  const backendId = await activeBackendId(page);
  await emitSsh(page, backendId, {
    type: "status",
    status: "running",
    phase: "local-command",
  });
  await expect(
    page.locator('.session-tab-trigger[aria-pressed="true"]'),
  ).toHaveAttribute("aria-description", /^运行中/u);
  await expect(
    page.locator('.session-tab-trigger[aria-pressed="true"]'),
  ).not.toHaveAttribute("aria-description", /^已连接/u);
  await expect(page.locator(".session-tabs .session-dot")).toHaveAttribute(
    "data-connected",
    "true",
  );
  const input = pane.locator("textarea");
  await input.focus();
  await page.keyboard.insertText("pending-auth-input");
  await expect.poll(() => writes(page, backendId)).toBe("pending-auth-input");
  await chooseTerminalAction(page, "命令片段");
  const commands = page.getByRole("dialog", {
    name: "命令",
    exact: true,
  });
  await commands.getByRole("button", { name: "查看目录", exact: true }).click();
  await expect(
    commands.getByRole("button", { name: "填入终端", exact: true }),
  ).toBeDisabled();
  await commands
    .getByRole("button", { name: "关闭命令窗口", exact: true })
    .click();
  expect(await writes(page, backendId)).toBe("pending-auth-input");
  await setConnectionPanelOpen(page, true);
  await expect(page.locator(".hosts-page-footer")).toContainText(
    "1 个会话已打开 · 1 个运行中",
  );
  await setConnectionPanelOpen(page, false);
  await chooseTerminalAction(page, "连接信息");
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await expect(details).toContainText("运行中");
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(
    page.locator(
      '.session-pane[data-primary="true"] .terminal-connection-status',
    ),
  ).toContainText("已断开");
  expect(
    (await sshCalls(page, "ssh_disconnect")).some(
      (call) => call.args.sessionId === backendId,
    ),
  ).toBe(true);
});

test("large multiline paste reaches SSH in full and in order", async ({
  page,
}) => {
  await enableMultilinePasteConfirmation(page);
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  const text =
    Array.from({ length: 1600 }, (_, index) => `echo paste${index}`).join(
      "\n",
    ) + "\n";
  expect(text.length).toBeGreaterThan(16000);
  const input = pane.locator("textarea");
  await input.focus();
  await input.evaluate((element, text) => {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", text);
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: clipboard,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
  const confirmation = page.getByRole("dialog", {
    name: "确认多行粘贴",
    exact: true,
  });
  await expect(confirmation).toBeVisible();
  expect(await writes(page, backendId)).toBe("");
  await confirmation.getByRole("button", { name: "粘贴", exact: true }).click();
  await expect
    .poll(() => writes(page, backendId))
    .toBe(text.replaceAll("\n", "\r"));
});

test("small multiline clipboard can be edited and strips fences only on request", async ({ page }) => {
  await enableMultilinePasteConfirmation(page);
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  await pane.locator("textarea").evaluate(element => {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", ["```sh", "echo original", "printf original", "```"].join("\n"));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  });
  const dialog = page.getByRole("dialog", { name: "确认多行粘贴" });
  const field = dialog.getByRole("textbox", { name: "粘贴内容" });
  await expect(field).toHaveValue("```sh\necho original\nprintf original\n```");
  await dialog.getByRole("button", { name: "去除 Markdown 代码围栏" }).click();
  await expect(field).toHaveValue("echo original\nprintf original");
  await field.fill("echo edited\nprintf edited");
  expect(await writes(page, backendId)).toBe("");
  await dialog.getByRole("button", { name: "粘贴", exact: true }).click();
  await expect.poll(() => writes(page, backendId)).toBe("echo edited\rprintf edited");
});

test("command editor suggests locally and fills the captured SSH session without Enter", async ({ page }) => {
  await openTerminal(page);
  const backendId = await activeBackendId(page);
  await page.getByRole("button", { name: "工作台命令", exact: true }).click();
  await page.getByRole("option", { name: "编辑命令", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "编辑命令" });
  const field = editor.getByRole("textbox", { name: "命令内容" });
  await expect(editor).toContainText(host.name);
  await field.fill("docker ");
  await editor.getByRole("button", { name: "docker ps", exact: true }).click();
  await expect(field).toHaveValue("docker ps");
  expect(await writes(page, backendId)).toBe("");
  await editor.getByRole("button", { name: "填入终端" }).click();
  await expect.poll(() => writes(page, backendId)).toBe("docker ps");
});

test("host tab scope keeps background output, then reveals and clears its unread surface", async ({ page }) => {
  await openTerminal(page);
  const originalBackend = await activeBackendId(page);
  const otherHost = { ...host, id: "scope-host", name: "Scope host", address: "192.0.2.24", tags: ["scope-tag"] };
  await page.evaluate(other => {
    const key = "suterm.hosts.v1";
    const oldValue = localStorage.getItem(key);
    const newValue = JSON.stringify([...JSON.parse(oldValue!), other]);
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue, storageArea: localStorage }));
  }, otherHost);
  const sidebar = page.getByRole("complementary", { name: "连接面板" });
  const search = sidebar.getByRole("searchbox");
  await search.fill("scope-tag");
  await expect(sidebar.getByRole("article")).toHaveCount(1);
  await sidebar.getByRole("button", { name: "打开 Scope host 终端" }).click();
  await expect(page.locator(".session-tab-trigger[aria-pressed=true]")).toHaveAttribute("aria-description", /^已连接/u);
  await chooseTerminalAction(page, "只显示当前主机的会话");
  await expect(page.locator(".session-tab-trigger")).toHaveCount(1);
  await outputSsh(page, originalBackend, "\r\nscope-baseline-output");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === originalBackend).at(-1)?.args.sequence).toBe(2);
  await page.getByRole("button", { name: "显示全部会话" }).click();
  const original = page.getByRole("button", { name: /切换到 terminal-host 会话/u });
  await expect(original).toHaveAttribute("data-unread-output", "true");
  await original.click();
  await expect(original).not.toHaveAttribute("data-unread-output", "true");
  const pane = page.locator(".session-pane[data-primary=true] .terminal-emulator");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("scope-baseline-output");
});

test("split UTF-8 output and ANSI screen controls render through the real xterm parser", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  await emitSsh(page, backendId, { type: "data", data: [0xe6] });
  await emitSsh(page, backendId, {
    type: "data",
    data: [0xb5, 0x8b, 0xe8, 0xaf],
  });
  await emitSsh(page, backendId, { type: "data", data: [0x95] });
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("测试");
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_ack"))
        .filter((call) => call.args.sessionId === backendId)
        .map((call) => call.args.sequence),
    )
    .toEqual([1, 2, 3, 4]);
  await outputSsh(
    page,
    backendId,
    "\u001b[2J\u001b[H\u001b[32mREMOTE_SCREEN\u001b[0m",
  );
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("REMOTE_SCREEN");
  expect((await terminalBuffer(pane)).text).not.toContain("测试");
});

async function holdParsedOutput(pane: Locator, marker: string) {
  await pane.evaluate((element, marker) => {
    const terminal = (window as TestWindow).__testTerminals[
      element.getAttribute("data-session-id")!
    ];
    const original = terminal.write.bind(terminal);
    terminal.write = (data, callback) =>
      original(data, () => {
        if (typeof data === "string" && data.includes(marker) && callback) {
          (window as TestWindow).__releaseParsedOutput = () => {
            terminal.write = original;
            callback();
          };
        } else callback?.();
      });
  }, marker);
}

test("SSH output is acknowledged only after xterm finishes parsing the corresponding chunk", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  await expect
    .poll(
      async () =>
        (await sshCalls(page, "ssh_ack")).filter(
          (call) => call.args.sessionId === backendId,
        ).length,
    )
    .toBe(1);
  await holdParsedOutput(pane, "HELD_PARSED_OUTPUT");
  await outputSsh(page, backendId, "HELD_PARSED_OUTPUT");
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("HELD_PARSED_OUTPUT");
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as TestWindow).__releaseParsedOutput),
    )
    .toBe("function");
  expect(
    (await sshCalls(page, "ssh_ack"))
      .filter((call) => call.args.sessionId === backendId)
      .map((call) => call.args.sequence),
  ).toEqual([1]);
  await page.evaluate(() => (window as TestWindow).__releaseParsedOutput!());
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_ack"))
        .filter((call) => call.args.sessionId === backendId)
        .map((call) => call.args.sequence),
    )
    .toEqual([1, 2]);
});

test("delayed acknowledgements do not hold rendering and newer parsed sequences are coalesced", async ({ page }) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  const acknowledgements = async () => (await sshCalls(page, "ssh_ack"))
    .filter(call => call.args.sessionId === backendId).map(call => call.args.sequence);
  await expect.poll(acknowledgements).toEqual([1]);
  await emitSsh(page, backendId, { type: "transport", transportId: "pipeline-ack", epoch: "1",
    pid: 1, channelId: 1, backend: "raw", securityContext: "isolated" });
  await page.evaluate(() => {
    const internals = (window as any).__TAURI_INTERNALS__;
    const invoke = internals.invoke.bind(internals);
    internals.invoke = async (command: string, args: Record<string, unknown>) => {
      const result = invoke(command, args);
      if (command === "ssh_ack" && args.sequence === 2)
        await new Promise<void>(resolve => { (window as any).__releaseFirstAck = resolve; });
      return result;
    };
  });
  await outputSsh(page, backendId, "\r\nheld-ack");
  await expect.poll(acknowledgements).toEqual([1, 2]);
  await holdParsedOutput(pane, "third-output");
  await outputSsh(page, backendId, "\r\nsecond-output");
  await outputSsh(page, backendId, "\r\nthird-output");
  await expect.poll(async () => (await terminalBuffer(pane)).text).toContain("third-output");
  expect(await acknowledgements()).toEqual([1, 2]);
  await page.evaluate(() => (window as TestWindow).__releaseParsedOutput!());
  await page.evaluate(() => (window as any).__releaseFirstAck());
  await expect.poll(acknowledgements).toEqual([1, 2, 4]);
});

test("a parsed output callback from the previous connection cannot acknowledge the replacement session", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const originalId = await activeBackendId(page);
  await expect
    .poll(
      async () =>
        (await sshCalls(page, "ssh_ack")).filter(
          (call) => call.args.sessionId === originalId,
        ).length,
    )
    .toBe(1);
  await holdParsedOutput(pane, "OLD_HELD_OUTPUT");
  await outputSsh(page, originalId, "OLD_HELD_OUTPUT");
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as TestWindow).__releaseParsedOutput),
    )
    .toBe("function");
  await chooseTerminalAction(page, "连接信息");
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "重新连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(() => activeBackendId(page)).not.toBe(originalId);
  const newId = await activeBackendId(page);
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_ack"))
        .filter((call) => call.args.sessionId === newId)
        .map((call) => call.args.sequence),
    )
    .toEqual([1]);
  await page.evaluate(() => (window as TestWindow).__releaseParsedOutput!());
  await outputSsh(page, originalId, "STALE_IGNORED_OUTPUT");
  await outputSsh(page, newId, "CURRENT_ACKED_OUTPUT");
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_ack"))
        .filter((call) => call.args.sessionId === newId)
        .map((call) => call.args.sequence),
    )
    .toEqual([1, 2]);
  expect(
    (await sshCalls(page, "ssh_ack"))
      .filter((call) => call.args.sessionId === originalId)
      .map((call) => call.args.sequence),
  ).toEqual([1]);
});

test("queued terminal query replies stay out of a replacement connection while new queries and input still work", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const originalId = await activeBackendId(page);
  await expect
    .poll(
      async () =>
        (await sshCalls(page, "ssh_ack")).filter(
          (call) => call.args.sessionId === originalId,
        ).length,
    )
    .toBe(1);
  await pane.locator("textarea").focus();
  await pane.evaluate((element, backendId) => {
    // Both actions run in the same task, before xterm's asynchronous output
    // parser can answer the old connection's cursor-position query.
    (window as any).__sshTest.output(backendId, "OLD_QUERY_HISTORY\u001b[6n");
    element.querySelector("textarea")!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "R",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    element.querySelector("textarea")!.dispatchEvent(
      new KeyboardEvent("keyup", {
        key: "R",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, originalId);
  await expect.poll(() => activeBackendId(page)).not.toBe(originalId);
  const replacementId = await activeBackendId(page);
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_ack"))
        .filter((call) => call.args.sessionId === replacementId)
        .map((call) => call.args.sequence),
    )
    .toEqual([1]);
  expect(await writes(page, originalId)).toBe("");
  expect(await writes(page, replacementId)).toBe("");
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("OLD_QUERY_HISTORY");

  await outputSsh(page, replacementId, "\u001b[6n");
  await expect
    .poll(() => writes(page, replacementId))
    .toMatch(/^\u001b\[\d+;\d+R$/u);
  const queryReply = await writes(page, replacementId);
  await pane.locator("textarea").focus();
  await page.keyboard.insertText("new-connection-input");
  await expect
    .poll(() => writes(page, replacementId))
    .toBe(`${queryReply}new-connection-input`);
});

test("paste during the reconnect parser barrier waits and reaches the captured connection in order", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const texts = ["FIRST_中文", "SECOND_🧪"];
  const { originalId, replacementId } = await pasteDuringReconnect(
    page,
    pane,
    texts,
  );
  expect(await writes(page, originalId)).toBe("");
  expect(await writes(page, replacementId)).toBe("");
  await page.evaluate(() => (window as TestWindow).__releaseInputParser!());
  await expect.poll(() => writes(page, replacementId)).toBe(texts.join(""));
  await expect
    .poll(async () => (await terminalBuffer(pane)).disabled)
    .toBe(false);
  expect(await writes(page, originalId)).toBe("");
});

test("paste and a later command snippet keep their order while the reconnect parser is blocked", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const { replacementId } = await pasteDuringReconnect(page, pane, [
    "PASTE_BEFORE_SNIPPET",
  ]);
  await chooseTerminalAction(page, "命令片段");
  await fillSavedCommand(page);
  expect(await writes(page, replacementId)).toBe("");
  await page.evaluate(() => (window as TestWindow).__releaseInputParser!());
  await expect
    .poll(() => writes(page, replacementId))
    .toBe("PASTE_BEFORE_SNIPPETls -la");
});

test("deferred paste precedes newer input even while replacement output parsing is blocked", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  await pane.evaluate((element) => {
    const current = window as TestWindow;
    const terminal =
      current.__testTerminals[element.getAttribute("data-session-id")!];
    const parser = terminal.parser.registerCsiHandler(
      { prefix: "?", final: "y" },
      () => {
        parser.dispose();
        current.__replacementParserBlocked = true;
        return new Promise<boolean>((resolve) => {
          current.__releaseReplacementParser = () => resolve(true);
        });
      },
    );
    const internals = (window as any).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = (command: string, args: Record<string, unknown>) => {
      const result = invoke(command, args);
      if (command === "ssh_connect")
        (window as any).__sshTest.output(args.sessionId, "\u001b[?778y");
      return result;
    };
  });
  const { replacementId } = await pasteDuringReconnect(page, pane, [
    "FIRST_PASTE",
  ]);
  await page.evaluate(() => (window as TestWindow).__releaseInputParser!());
  await expect
    .poll(() =>
      page.evaluate(() => (window as TestWindow).__replacementParserBlocked),
    )
    .toBe(true);
  await expect
    .poll(async () => (await terminalBuffer(pane)).disabled)
    .toBe(false);
  await expect.poll(() => writes(page, replacementId)).toBe("FIRST_PASTE");
  await pane.locator("textarea").focus();
  await page.keyboard.insertText("SECOND_INPUT");
  await expect
    .poll(() => writes(page, replacementId))
    .toBe("FIRST_PASTESECOND_INPUT");
  await page.evaluate(() =>
    (window as TestWindow).__releaseReplacementParser!(),
  );
});

for (const action of ["disconnect", "reconnect", "close"] as const) {
  test(`paste waiting for the reconnect parser barrier is cancelled on ${action}`, async ({
    page,
  }) => {
    const pane = await openTerminal(page);
    await pasteDuringReconnect(page, pane, ["CANCELLED_BARRIER_PASTE"]);
    if (action === "close") {
      await page
        .getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true })
        .click();
      await expect(page.locator(".terminal-emulator")).toHaveCount(0);
    } else if (action === "reconnect") {
      await pane.locator("textarea").press("Control+Shift+r");
      await expect
        .poll(async () => (await sshCalls(page, "ssh_connect")).length)
        .toBe(3);
    } else {
      await chooseTerminalAction(page, "连接信息");
      await page
        .getByRole("dialog", { name: "连接信息", exact: true })
        .getByRole("button", { name: "断开连接", exact: true })
        .click();
      await expect(
        page.locator(
          '.session-pane[data-primary="true"] .terminal-connection-status',
        ),
      ).toContainText("已断开");
    }
    await page.evaluate(async () => {
      (window as TestWindow).__releaseInputParser!();
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  });
}

test("output acknowledgement failure reports a connection error and disconnects its backend", async ({
  page,
}) => {
  await openTerminal(page);
  const backendId = await activeBackendId(page);
  await expect
    .poll(
      async () =>
        (await sshCalls(page, "ssh_ack")).filter(
          (call) => call.args.sessionId === backendId,
        ).length,
    )
    .toBe(1);
  await page.evaluate(() => {
    (window as any).__sshTest.controls.failAck = true;
  });
  await outputSsh(page, backendId, "ACK_FAILURE_FIXTURE");
  await expect(
    page.locator(
      '.session-pane[data-primary="true"] .terminal-connection-status',
    ),
  ).toContainText("连接失败");
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_disconnect")).some(
        (call) => call.args.sessionId === backendId,
      ),
    )
    .toBe(true);
});

test("window resize and splitting send current terminal dimensions to the correct SSH PTY", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  const original = await terminalBuffer(pane);
  await page.setViewportSize({ width: 920, height: 620 });
  await expect
    .poll(async () => (await terminalBuffer(pane)).cols)
    .toBeLessThan(original.cols);
  await expect
    .poll(async () => {
      const last = (await sshCalls(page, "ssh_resize"))
        .filter((call) => call.args.sessionId === backendId)
        .at(-1);
      const buffer = await terminalBuffer(pane);
      return { cols: last?.args.cols, rows: last?.args.rows };
    })
    .toEqual({
      cols: (await terminalBuffer(pane)).cols,
      rows: (await terminalBuffer(pane)).rows,
    });
  const singleCols = (await terminalBuffer(pane)).cols;
  await chooseTerminalAction(page, "左右分屏");
  await expect
    .poll(async () => (await terminalBuffer(pane)).cols)
    .toBeLessThan(singleCols);
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_connect")).some(
        (call) => call.args.sessionId !== backendId,
      ),
    )
    .toBe(true);
});

test("resizing two live panes preserves native ConPTY output and commits dimensions after each gesture", async ({
  page,
}) => {
  const {
    pane: upper,
    backendId: upperId,
    cellHeight,
  } = await openNativeTerminal(page);

  await chooseTerminalAction(page, "上下分屏");
  const lower = page.locator(
    '.session-pane[data-pane-number="2"] .terminal-emulator',
  );
  await expect(lower).toBeVisible();
  const lowerId = await activeBackendId(page);
  await emitSsh(page, lowerId, {
    type: "status",
    status: "connected",
    phase: "session-ready",
    windowsPty: conptyResize.windowsPty,
  });
  await outputSsh(page, lowerId, conptyResize.initial.data);
  await expectNativeBannerOnce(lower);
  await expectNativeBannerOnce(upper);
  for (const pane of [upper, lower]) {
    const rows = await pane.evaluate(
      (element, height) => Math.floor(element.clientHeight / height),
      cellHeight,
    );
    await expect.poll(async () => (await terminalBuffer(pane)).rows).toBe(rows);
  }
  await page.locator(".terminal-emulator").evaluateAll((elements) => {
    (window as any).__nativeResizeNodes = elements.map((element) => ({
      element,
      pane: element.closest(".session-pane"),
      xterm: element.querySelector(".xterm"),
      terminal: (window as TestWindow).__testTerminals[
        element.getAttribute("data-session-id")!
      ],
    }));
  });

  const divider = page.getByRole("separator", {
    name: "上下分屏比例",
    exact: true,
  });
  const endings = [
    "pointerup",
    "Escape",
    "blur",
    "pointercancel",
    "lostcapture",
    "buttons0",
    "hidden",
    "pointerup",
  ] as const;
  for (const [index, frame] of conptyResize.frames.entries()) {
    const before = await terminalBuffer(upper);
    const lowerBefore = await terminalBuffer(lower);
    const callsBefore = (await sshCalls(page, "ssh_resize")).filter(
      (call) => call.args.sessionId === upperId,
    ).length;
    const bounds = (await divider.boundingBox())!;
    const layout = await upper.evaluate((element) => {
      const pane = element.closest<HTMLElement>(".session-pane")!;
      const style = getComputedStyle(pane);
      const heading = pane
        .querySelector(".pane-heading")!
        .getBoundingClientRect();
      return {
        top: pane.getBoundingClientRect().top,
        insets:
          heading.height +
          Number.parseFloat(style.paddingTop) +
          Number.parseFloat(style.paddingBottom),
      };
    });
    const y =
      layout.top + frame.rows * cellHeight + layout.insets + cellHeight / 2 + 3;
    const x = bounds.x + bounds.width / 2;
    await page.mouse.move(x, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y + cellHeight, { steps: 4 });
    await page.mouse.move(x, y, { steps: 4 });
    await expect(divider.locator("..")).toHaveAttribute(
      "data-dragging",
      "true",
    );
    expect((await terminalBuffer(upper)).rows).toBe(before.rows);
    expect((await terminalBuffer(lower)).rows).toBe(lowerBefore.rows);
    expect(
      (await sshCalls(page, "ssh_resize")).filter(
        (call) => call.args.sessionId === upperId,
      ),
    ).toHaveLength(callsBefore);
    if (index === 0) {
      const acksBefore = (await sshCalls(page, "ssh_ack")).filter(
        (call) => call.args.sessionId === upperId,
      ).length;
      await outputSsh(page, upperId, "\u001b]0;resizing-output-active\u0007");
      await expect
        .poll(
          async () =>
            (await sshCalls(page, "ssh_ack")).filter(
              (call) => call.args.sessionId === upperId,
            ).length,
        )
        .toBeGreaterThan(acksBefore);
    }

    const ending = endings[index];
    if (ending === "Escape") await page.keyboard.press("Escape");
    if (ending === "blur")
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    if (ending === "pointercancel")
      await divider.dispatchEvent("pointercancel", {
        pointerId: 1,
        bubbles: true,
      });
    if (ending === "lostcapture")
      await divider.evaluate((element) => element.releasePointerCapture(1));
    if (ending === "buttons0")
      await divider.dispatchEvent("pointermove", {
        pointerId: 1,
        buttons: 0,
        clientX: x,
        clientY: y,
        bubbles: true,
      });
    if (ending === "hidden")
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          value: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
    await page.mouse.up();
    if (ending === "blur")
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    if (ending === "hidden")
      await page.evaluate(() => {
        delete (document as unknown as { hidden?: boolean }).hidden;
      });
    await expect(divider.locator("..")).not.toHaveAttribute("data-dragging");
    await expect
      .poll(async () => (await terminalBuffer(upper)).rows)
      .toBe(frame.rows);
    await expect
      .poll(async () =>
        (await sshCalls(page, "ssh_resize"))
          .filter((call) => call.args.sessionId === upperId)
          .slice(callsBefore)
          .map((call) => ({ cols: call.args.cols, rows: call.args.rows })),
      )
      .toEqual([{ cols: frame.cols, rows: frame.rows }]);
    await outputSsh(page, upperId, frame.data);
    await expectNativeBannerOnce(upper);
    await expectNativeBannerOnce(lower);
  }
  await divider.evaluate((element) => {
    Object.defineProperty(element, "setPointerCapture", {
      configurable: true,
      value: () => {
        throw new DOMException(
          "Synthetic pointer capture failure",
          "InvalidStateError",
        );
      },
    });
  });
  const captureBounds = (await divider.boundingBox())!;
  await page.mouse.move(
    captureBounds.x + captureBounds.width / 2,
    captureBounds.y + captureBounds.height / 2,
  );
  await page.mouse.down();
  await page.mouse.up();
  await expect(divider.locator("..")).not.toHaveAttribute("data-dragging");
  await expect(page.locator("html")).not.toHaveAttribute("data-split-resizing");
  await divider.evaluate((element) => {
    delete (element as unknown as { setPointerCapture?: unknown })
      .setPointerCapture;
  });
  const rowsBeforeKeyboard = (await terminalBuffer(upper)).rows;
  await divider.press("ArrowDown");
  await expect
    .poll(async () => (await terminalBuffer(upper)).rows)
    .toBeGreaterThan(rowsBeforeKeyboard);
  await divider.press("ArrowUp");
  await expect
    .poll(async () => (await terminalBuffer(upper)).rows)
    .toBe(rowsBeforeKeyboard);
  expect(
    await page.locator(".terminal-emulator").evaluateAll((elements) =>
      elements.every((element, index) => {
        const saved = (window as any).__nativeResizeNodes[index];
        return (
          element === saved.element &&
          element.closest(".session-pane") === saved.pane &&
          element.querySelector(".xterm") === saved.xterm &&
          (window as TestWindow).__testTerminals[
            element.getAttribute("data-session-id")!
          ] === saved.terminal
        );
      }),
    ),
  ).toBe(true);
  await lower.locator("textarea").focus();
  await page.keyboard.insertText("LOWER_PANE_INPUT_AFTER_RESIZE");
  expect(
    (await sshCalls(page, "ssh_write"))
      .filter((call) => call.args.data === "LOWER_PANE_INPUT_AFTER_RESIZE")
      .map((call) => call.args.sessionId),
  ).toEqual([lowerId]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("adjacent ConPTY split gestures settle into one final character-grid resize", async ({
  page,
}) => {
  const { pane, backendId, cellHeight } = await openNativeTerminal(page);
  await chooseTerminalAction(page, "上下分屏");
  const initialRows = await pane.evaluate(
    (element, height) => Math.floor(element.clientHeight / height),
    cellHeight,
  );
  await expect
    .poll(async () => (await terminalBuffer(pane)).rows)
    .toBe(initialRows);
  const callsBefore = (await sshCalls(page, "ssh_resize")).filter(
    (call) => call.args.sessionId === backendId,
  ).length;
  const divider = page.getByRole("separator", {
    name: "上下分屏比例",
    exact: true,
  });
  const clockTime = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: clockTime });
  await page.clock.pauseAt(new Date(clockTime.valueOf() + 1000));

  for (const rows of [22, 18]) {
    const bounds = (await divider.boundingBox())!;
    const layout = await pane.evaluate((element) => {
      const parent = element.closest<HTMLElement>(".session-pane")!;
      const style = getComputedStyle(parent);
      return {
        top: parent.getBoundingClientRect().top,
        insets:
          parent.querySelector(".pane-heading")!.getBoundingClientRect()
            .height +
          Number.parseFloat(style.paddingTop) +
          Number.parseFloat(style.paddingBottom),
      };
    });
    const x = bounds.x + bounds.width / 2;
    const y =
      layout.top + rows * cellHeight + layout.insets + cellHeight / 2 + 3;
    await page.mouse.move(x, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y);
    await page.mouse.up();
    await page.clock.runFor(16);
    expect((await terminalBuffer(pane)).rows).toBe(initialRows);
    expect(
      (await sshCalls(page, "ssh_resize")).filter(
        (call) => call.args.sessionId === backendId,
      ),
    ).toHaveLength(callsBefore);
  }
  await page.clock.runFor(80);
  expect((await terminalBuffer(pane)).rows).toBe(initialRows);
  await page.clock.runFor(40);
  await expect.poll(async () => (await terminalBuffer(pane)).rows).toBe(18);
  await page.clock.resume();
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_resize"))
        .filter((call) => call.args.sessionId === backendId)
        .slice(callsBefore)
        .map((call) => ({ cols: call.args.cols, rows: call.args.rows })),
    )
    .toEqual([{ cols: 120, rows: 18 }]);
  await outputSsh(page, backendId, conptyResize.frames[0].data);
  await expectNativeBannerOnce(pane);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("a queued native redraw parses before the latest settled fit and an obsolete barrier cannot resize early", async ({
  page,
}) => {
  const { pane, backendId, cellHeight } = await openNativeTerminal(page);
  async function fitRows(rows: number) {
    await pane.evaluate(
      (element, height) => {
        element.style.flex = "none";
        element.style.height = `${height}px`;
        (window as TestWindow).__testRuntimes[
          element.getAttribute("data-session-id")!
        ].fitToContainer();
      },
      (rows + 0.25) * cellHeight,
    );
    await expect.poll(async () => (await terminalBuffer(pane)).rows).toBe(rows);
  }
  for (const frame of conptyResize.frames.slice(0, 4)) {
    await fitRows(frame.rows);
    await outputSsh(page, backendId, frame.data);
    await expectNativeBannerOnce(pane);
  }
  await fitRows(25);
  await pane.evaluate((element) => {
    const current = window as TestWindow;
    const terminal =
      current.__testTerminals[element.getAttribute("data-session-id")!];
    const originalWrite = terminal.write.bind(terminal);
    current.__resizeBarrierCalls = 0;
    terminal.write = (data, callback) => {
      if (data === "") current.__resizeBarrierCalls!++;
      originalWrite(data, callback);
    };
    const parser = terminal.parser.registerOscHandler(777, () => {
      parser.dispose();
      current.__resizeParserBlocked = true;
      return new Promise<boolean>((resolve) => {
        current.__releaseResizeParser = () => resolve(true);
      });
    });
  });
  // Hold a genuine 25-row ConPTY repaint in xterm's asynchronous parser while
  // the container requests 12 rows. Every resize must stay behind that repaint.
  await outputSsh(
    page,
    backendId,
    "\u001b]777;hold-native-paint\u0007" + conptyResize.frames[4].data,
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as TestWindow).__resizeParserBlocked),
    )
    .toBe(true);
  await pane.evaluate(
    (element, height) => {
      element.style.height = `${height}px`;
      (window as TestWindow).__testRuntimes[
        element.getAttribute("data-session-id")!
      ].fitToContainer();
    },
    (12 + 0.25) * cellHeight,
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as TestWindow).__resizeBarrierCalls),
    )
    .toBeGreaterThan(0);
  expect((await terminalBuffer(pane)).rows).toBe(25);

  const clockTime = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: clockTime });
  await page.clock.pauseAt(new Date(clockTime.valueOf() + 1000));
  await pane.evaluate((element) => {
    const current = window as TestWindow;
    const runtime =
      current.__testRuntimes[element.getAttribute("data-session-id")!];
    runtime.setResizing(true);
    runtime.setResizing(false);
    current.__releaseResizeParser!();
  });
  await page.clock.runFor(16);
  expect((await terminalBuffer(pane)).rows).toBe(25);
  await page.clock.runFor(80);
  expect((await terminalBuffer(pane)).rows).toBe(25);
  await page.clock.runFor(40);
  await expect.poll(async () => (await terminalBuffer(pane)).rows).toBe(12);
  await page.clock.resume();
  await outputSsh(page, backendId, conptyResize.frames[5].data);
  await expectNativeBannerOnce(pane);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("transient layout sizes settle before resizing a terminal that has no PTY metadata yet", async ({
  page,
}) => {
  const pane = await openTerminal(page, false);
  const backendId = await activeBackendId(page);
  await expect
    .poll(() =>
      pane.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const screen = element
          .querySelector(".xterm-screen")!
          .getBoundingClientRect();
        return (
          Math.abs(bounds.width - screen.width) < 32 &&
          Math.abs(bounds.height - screen.height) < 30
        );
      }),
    )
    .toBe(true);
  expect(
    await pane.evaluate(
      (element) =>
        (window as TestWindow).__testTerminals[
          element.getAttribute("data-session-id")!
        ].options.windowsPty?.backend,
    ),
  ).toBeUndefined();
  const before = await terminalBuffer(pane);
  const callsBefore = (await sshCalls(page, "ssh_resize")).filter(
    (call) => call.args.sessionId === backendId,
  ).length;
  const originalStyle = await pane.getAttribute("style");
  const clockTime = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: clockTime });
  await page.clock.pauseAt(new Date(clockTime.valueOf() + 1000));
  await pane.evaluate((element) => {
    Object.assign(element.style, {
      flex: "none",
      width: "240px",
      minWidth: "240px",
      maxWidth: "240px",
      height: "140px",
    });
    (window as TestWindow).__testRuntimes[
      element.getAttribute("data-session-id")!
    ].fitToContainer();
  });
  await page.clock.runFor(16);
  expect({
    cols: (await terminalBuffer(pane)).cols,
    rows: (await terminalBuffer(pane)).rows,
  }).toEqual({ cols: before.cols, rows: before.rows });
  await pane.evaluate((element, style) => {
    element.setAttribute("style", style!);
    (window as TestWindow).__testRuntimes[
      element.getAttribute("data-session-id")!
    ].fitToContainer();
  }, originalStyle);
  await page.clock.runFor(16);
  await page.clock.runFor(80);
  expect(
    (await sshCalls(page, "ssh_resize")).filter(
      (call) => call.args.sessionId === backendId,
    ),
  ).toHaveLength(callsBefore);
  await page.clock.runFor(40);
  await page.clock.resume();
  expect({
    cols: (await terminalBuffer(pane)).cols,
    rows: (await terminalBuffer(pane)).rows,
  }).toEqual({ cols: before.cols, rows: before.rows });
  expect(
    (await sshCalls(page, "ssh_resize")).filter(
      (call) => call.args.sessionId === backendId,
    ),
  ).toHaveLength(callsBefore);
});

test("slow PTY resize keeps only the latest dimensions and skips unchanged sizes", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  await expect
    .poll(async () => (await sshCalls(page, "ssh_resize")).length)
    .toBeGreaterThan(0);
  const baseline = (await sshCalls(page, "ssh_resize")).length;
  await holdResize(page);
  await page.setViewportSize({ width: 1240, height: 880 });
  await expect
    .poll(async () => (await sshCalls(page, "ssh_resize")).length)
    .toBe(baseline + 1);
  for (const width of [1160, 1080, 1000, 960]) {
    const before = (await terminalBuffer(pane)).cols;
    await page.setViewportSize({ width, height: 880 });
    await expect
      .poll(async () => (await terminalBuffer(pane)).cols)
      .toBeLessThan(before);
  }
  expect((await sshCalls(page, "ssh_resize")).length).toBe(baseline + 1);
  const final = await terminalBuffer(pane);
  await page.evaluate(() => (window as any).__releaseHeldResize());
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_resize"))
        .slice(baseline)
        .map((call) => ({ cols: call.args.cols, rows: call.args.rows })),
    )
    .toHaveLength(2);
  const calls = (await sshCalls(page, "ssh_resize")).slice(baseline);
  expect(calls.at(-1)!.args).toEqual({
    sessionId: backendId,
    cols: final.cols,
    rows: final.rows,
  });
  await page.setViewportSize({ width: 961, height: 881 });
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  expect({
    cols: (await terminalBuffer(pane)).cols,
    rows: (await terminalBuffer(pane)).rows,
  }).toEqual({ cols: final.cols, rows: final.rows });
  expect((await sshCalls(page, "ssh_resize")).length).toBe(baseline + 2);
});

for (const action of ["close", "reconnect"] as const) {
  test(`${action} cancels obsolete dimensions while a PTY resize is pending`, async ({
    page,
  }) => {
    const pane = await openTerminal(page);
    const backendId = await activeBackendId(page);
    await expect
      .poll(async () => (await sshCalls(page, "ssh_resize")).length)
      .toBeGreaterThan(0);
    const baseline = (await sshCalls(page, "ssh_resize")).filter(
      (call) => call.args.sessionId === backendId,
    ).length;
    await holdResize(page);
    await page.setViewportSize({ width: 1200, height: 880 });
    await expect
      .poll(
        async () =>
          (await sshCalls(page, "ssh_resize")).filter(
            (call) => call.args.sessionId === backendId,
          ).length,
      )
      .toBe(baseline + 1);
    const firstCols = (await terminalBuffer(pane)).cols;
    await page.setViewportSize({ width: 960, height: 620 });
    await expect
      .poll(async () => (await terminalBuffer(pane)).cols)
      .toBeLessThan(firstCols);
    if (action === "close") {
      await page
        .getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true })
        .click();
      await expect(page.locator(".terminal-emulator")).toHaveCount(0);
    } else {
      await pane.locator("textarea").focus();
      await pane.locator("textarea").press("Control+Shift+r");
      await expect.poll(() => activeBackendId(page)).not.toBe(backendId);
      await expect(
        page.locator('.session-tab-trigger[aria-pressed="true"]'),
      ).toHaveAttribute("aria-description", /^已连接/u);
    }
    await page.evaluate(async () => {
      (window as any).__releaseHeldResize();
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    expect(
      (await sshCalls(page, "ssh_resize")).filter(
        (call) => call.args.sessionId === backendId,
      ),
    ).toHaveLength(baseline + 1);
    if (action === "reconnect") {
      const newId = await activeBackendId(page);
      const connection = (await sshCalls(page, "ssh_connect")).find(
        (call) => call.args.sessionId === newId,
      )!;
      const lastResize = (await sshCalls(page, "ssh_resize"))
        .filter((call) => call.args.sessionId === newId)
        .at(-1);
      const current = await terminalBuffer(pane);
      expect(lastResize?.args ?? connection.args).toMatchObject({
        cols: current.cols,
        rows: current.rows,
      });
    }
  });
}

test("password-looking terminal output leaves input disabled until trusted SSH readiness", async ({
  page,
}) => {
  const pane = await openTerminal(page, false);
  const backendId = await activeBackendId(page);
  await outputSsh(page, backendId, "Enter passphrase for key fixture-key: ");
  await expect(
    page.locator('.session-tab-trigger[aria-pressed="true"]'),
  ).toHaveAttribute("aria-description", /^连接中/u);
  await expect
    .poll(async () => (await terminalBuffer(pane)).disabled)
    .toBe(true);
  await pane.locator("textarea").focus();
  await page.keyboard.insertText("synthetic-passphrase");
  await pane.locator("textarea").press("Enter");
  expect(await writes(page, backendId)).toBe("");
  await emitSsh(page, backendId, { type: "status", status: "connected" });
  await expect(
    page.locator('.session-tab-trigger[aria-pressed="true"]'),
  ).toHaveAttribute("aria-description", /^已连接/u);
  await expect
    .poll(async () => (await terminalBuffer(pane)).disabled)
    .toBe(false);
});

test("disconnect blocks input and reconnect ignores stale channel events while retaining output", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const originalId = await activeBackendId(page);
  await outputSsh(page, originalId, "\r\nOUTPUT_BEFORE_RECONNECT\r\n");
  await chooseTerminalAction(page, "连接信息");
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await expect
    .poll(async () => (await terminalBuffer(pane)).disabled)
    .toBe(true);
  await details.getByRole("button", { name: "重新连接", exact: true }).click();
  await details.getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(() => activeBackendId(page)).not.toBe(originalId);
  const newId = await activeBackendId(page);
  await emitSsh(page, originalId, {
    type: "status",
    status: "error",
    message: "STALE_FAILURE",
  });
  await outputSsh(page, originalId, "STALE_REMOTE_OUTPUT");
  await outputSsh(page, newId, "NEW_REMOTE_OUTPUT");
  await expect(
    page.locator('.session-tab-trigger[aria-pressed="true"]'),
  ).toHaveAttribute("aria-description", /^已连接/u);
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("OUTPUT_BEFORE_RECONNECT");
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("NEW_REMOTE_OUTPUT");
  expect((await terminalBuffer(pane)).text).not.toContain(
    "STALE_REMOTE_OUTPUT",
  );

  await outputSsh(page, newId, "\r\nNORMAL_HISTORY_BEFORE_ALT");
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("NORMAL_HISTORY_BEFORE_ALT");
  await outputSsh(
    page,
    newId,
    "\u001b[?1049h\u001b[2J\u001b[HLOST_ALT_SCREEN\u001b[?1000h\u001b[?1006h\u001b[?2004h",
  );
  await expect
    .poll(() =>
      pane.evaluate(
        (element) =>
          (window as TestWindow).__testTerminals[
            element.getAttribute("data-session-id")!
          ].buffer.active.type,
      ),
    )
    .toBe("alternate");
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("LOST_ALT_SCREEN");
  await pane.locator("textarea").focus();
  await pane.locator("textarea").press("Control+Shift+r");
  await expect.poll(() => activeBackendId(page)).not.toBe(newId);
  await expect
    .poll(() =>
      pane.evaluate((element) => {
        const terminal = (window as TestWindow).__testTerminals[
          element.getAttribute("data-session-id")!
        ];
        return {
          buffer: terminal.buffer.active.type,
          mouse: terminal.modes.mouseTrackingMode,
          paste: terminal.modes.bracketedPasteMode,
        };
      }),
    )
    .toEqual({ buffer: "normal", mouse: "none", paste: false });
  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toMatch(
      /NORMAL_HISTORY_BEFORE_ALT\n\[正在连接 developer@192\.0\.2\.20:22\]/u,
    );
  expect((await terminalBuffer(pane)).text).toContain(
    "OUTPUT_BEFORE_RECONNECT",
  );
  expect((await terminalBuffer(pane)).text).not.toContain("LOST_ALT_SCREEN");
});

test("closing a terminal tears down its backend session", async ({ page }) => {
  await openTerminal(page);
  const backendId = await activeBackendId(page);
  await page
    .getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true })
    .click();
  await expect
    .poll(async () =>
      (await sshCalls(page, "ssh_disconnect")).some(
        (call) => call.args.sessionId === backendId,
      ),
    )
    .toBe(true);
  await expect(page.locator(".terminal-emulator")).toHaveCount(0);
});

test("StrictMode, view remounts, hiding and layout switches preserve terminal instances and connections", async ({
  page,
}) => {
  const primary = await openTerminal(page, true, false, true);
  const backendId = await activeBackendId(page);
  const sessionId = await primary.getAttribute("data-session-id");
  const pane = page.locator(
    `.terminal-emulator[data-session-id="${sessionId}"]`,
  );
  await pane.evaluate((element) => {
    Object.assign(window, {
      __savedTerminal: (window as TestWindow).__testTerminals[
        element.getAttribute("data-session-id")!
      ],
      __savedXtermElement: element.querySelector(".xterm"),
      __savedPaneElement: element.closest(".session-pane"),
    });
  });
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  await page.evaluate(() => {
    (window as any).__terminalMountVersion = 1;
  });
  await chooseTerminalAction(page, "命令片段");
  await page.getByRole("dialog", { name: "命令" }).getByRole("button", { name: "关闭命令窗口" }).click();
  await expect(pane.locator("textarea")).toBeVisible();
  expect(
    await pane.evaluate(
      (element) =>
        element.closest(".session-pane") === (window as any).__savedPaneElement,
    ),
  ).toBe(false);

  for (let index = 0; index < 2; index++) {
    await setConnectionPanelOpen(page, true);
    await outputSsh(page, backendId, `\r\nPANEL_TOGGLE_OUTPUT_${index}\r\n`);
    await setConnectionPanelOpen(page, false);
    await chooseTerminalAction(page, "命令片段");
    await page.getByRole("dialog", { name: "命令" }).getByRole("button", { name: "关闭命令窗口" }).click();
  }
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  await chooseTerminalAction(page, "左右分屏");
  await expect
    .poll(async () => (await sshCalls(page, "ssh_connect")).length)
    .toBe(2);
  await chooseTerminalAction(page, "退出分屏");
  await page
    .getByRole("button", { name: `切换到 ${host.name} 会话 2`, exact: true })
    .click();
  await outputSsh(page, backendId, "\r\nBACKGROUND_TAB_OUTPUT\r\n");
  await page
    .getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true })
    .click();
  await chooseTerminalAction(page, "左右分屏");
  await chooseTerminalAction(page, "退出分屏");

  await expect
    .poll(async () => (await terminalBuffer(pane)).text)
    .toContain("BACKGROUND_TAB_OUTPUT");
  expect((await terminalBuffer(pane)).text).toContain("PANEL_TOGGLE_OUTPUT_1");
  expect(
    await pane.evaluate((element) => {
      const current = window as TestWindow & {
        __savedTerminal: Terminal;
        __savedXtermElement: Element;
      };
      return (
        current.__testTerminals[element.getAttribute("data-session-id")!] ===
          current.__savedTerminal &&
        element.querySelector(".xterm") === current.__savedXtermElement
      );
    }),
  ).toBe(true);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});

test("closing during backend startup cancels queued input and cleans up the late connection", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const pane = await openTerminal(page, false, true);
  const backendId = await activeBackendId(page);
  await pane.locator("textarea").focus();
  await page.keyboard.insertText("INPUT_QUEUED_DURING_STARTUP");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await page
    .getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true })
    .click();
  await expect(page.locator(".terminal-emulator")).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await sshCalls(page, "ssh_disconnect")).filter(
          (call) => call.args.sessionId === backendId,
        ).length,
    )
    .toBeGreaterThan(0);
  await page.evaluate(async (backendId) => {
    (window as any).__sshTest.releaseConnect(backendId);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  }, backendId);
  await expect
    .poll(
      async () =>
        (await sshCalls(page, "ssh_disconnect")).filter(
          (call) => call.args.sessionId === backendId,
        ).length,
    )
    .toBeGreaterThan(1);
  await emitSsh(page, backendId, { type: "status", status: "connected" });
  await outputSsh(page, backendId, "LATE_OUTPUT_AFTER_CLOSE");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_resize")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("closing while a write is pending cancels remaining paste chunks and subsequent input", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const backendId = await activeBackendId(page);
  await page.evaluate(() => {
    (window as any).__sshTest.controls.holdWrite = true;
  });
  await pane.locator("textarea").focus();
  await page.keyboard.insertText("x".repeat(40000));
  await expect
    .poll(async () => (await sshCalls(page, "ssh_write")).length)
    .toBe(1);
  await page.keyboard.insertText("QUEUED_AFTER_PASTE");
  await page
    .getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true })
    .click();
  await expect(page.locator(".terminal-emulator")).toHaveCount(0);
  await page.evaluate(async (backendId) => {
    (window as any).__sshTest.controls.holdWrite = false;
    (window as any).__sshTest.releaseWrite(backendId);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  }, backendId);
  const calls = await sshCalls(page, "ssh_write");
  expect(calls).toHaveLength(1);
  expect(calls[0].args.data).toBe("x".repeat(16384));
});

test("canonical TTY backspace erases across multi-line soft-wrapped ASCII and CJK input and survives resets", async ({
  page,
}) => {
  const pane = await openTerminal(page);
  const backend = await activeBackendId(page);
  await emitSsh(page, backend, {
    type: "transport",
    transportId: "reverse-wrap-test",
    epoch: "1",
    pid: 1,
    channelId: 1,
    backend: "raw",
    securityContext: "isolated",
  });
  const cols = (await terminalBuffer(pane)).cols;
  const prompt = "  swap 大小 GB [2]: ";
  const asciiInput = "wget -qO- https://example.com/install.sh | sudo bash -s -- -t token ".repeat(
    Math.ceil((cols * 2.4) / 68),
  );
  await outputSsh(page, backend, `\r\n${prompt}${asciiInput}`);
  const wrappedRows = await pane.evaluate((element) => {
    const terminal = (window as TestWindow).__testTerminals[
      element.getAttribute("data-session-id")!
    ];
    const buf = terminal.buffer.active;
    const row = buf.baseY + buf.cursorY;
    return {
      reverseWrap: terminal.modes.reverseWraparoundMode,
      curWrapped: Boolean(buf.getLine(row)?.isWrapped),
      prevWrapped: Boolean(buf.getLine(row - 1)?.isWrapped),
    };
  });
  expect(wrappedRows).toEqual({
    reverseWrap: true,
    curWrapped: true,
    prevWrapped: true,
  });

  // Linux n_tty canonical ECHOE sends "\b \b" per erased ASCII character.
  await outputSsh(page, backend, "\x08 \x08".repeat(asciiInput.length));
  await outputSsh(page, backend, "2");
  expect((await terminalBuffer(pane)).text.trimEnd().endsWith(`${prompt}2`)).toBe(true);

  // Odd-column early wrap for 2-cell CJK characters: pad with 1 space if needed so remaining width is odd.
  const prompt2 = (cols - 20) % 2 === 1 ? "\r\n  swap 大小 GB [2]: " : "\r\n   swap 大小 GB [2]: ";
  const cjkCount = Math.floor(cols * 0.8);
  const cjkInput = "测".repeat(cjkCount);
  await outputSsh(page, backend, `${prompt2}${cjkInput}`);
  await outputSsh(page, backend, "\x08 \x08\x08 \x08".repeat(cjkCount));
  await outputSsh(page, backend, "4");
  expect((await terminalBuffer(pane)).text.trimEnd().endsWith(`${prompt2.slice(2)}4`)).toBe(true);

  // Explicit DECRST 45 disables reverse-wrap until DECSTR / RIS restores default.
  await outputSsh(page, backend, "\x1b[?45l");
  expect(
    await pane.evaluate(
      (el) =>
        (window as TestWindow).__testTerminals[el.getAttribute("data-session-id")!]
          .modes.reverseWraparoundMode,
    ),
  ).toBe(false);
  await outputSsh(page, backend, "\x1b[!p");
  expect(
    await pane.evaluate(
      (el) =>
        (window as TestWindow).__testTerminals[el.getAttribute("data-session-id")!]
          .modes.reverseWraparoundMode,
    ),
  ).toBe(true);
  await outputSsh(page, backend, "\x1b[?45l\x1bc");
  expect(
    await pane.evaluate(
      (el) =>
        (window as TestWindow).__testTerminals[el.getAttribute("data-session-id")!]
          .modes.reverseWraparoundMode,
    ),
  ).toBe(true);
});
