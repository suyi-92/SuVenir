import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import {
  chooseApplicationAction,
  chooseTerminalAction,
  emitSsh,
  installSshMock,
  outputSsh,
  setConnectionPanelOpen,
  sshCalls,
} from "./ssh-fixture";

const host = {
  id: "perf-osc52-focus-host",
  name: "perf-focus-host",
  address: "192.0.2.199",
  port: 22,
  user: "tester",
  group: "测试环境",
  note: "Synthetic performance, OSC 52, and focus fixture",
};

type ProbeWindow = Window & {
  __probeTerminals: Record<string, Terminal>;
  __probeWriteCounts: Record<string, number>;
  __probeClipboard: {
    text: string;
    writes: string[];
    completedReads: number;
  };
};

async function setupPage(page: Page) {
  await installSshMock(page);
  await page.addInitScript((seedHost) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([seedHost]));
    localStorage.setItem("mono-theme", "dark");
    const clipboard: ProbeWindow["__probeClipboard"] = {
      text: "INITIAL_HOST_SECRET",
      writes: [],
      completedReads: 0,
    };
    Object.assign(window, { __probeClipboard: clipboard });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => {
          clipboard.completedReads++;
          return clipboard.text;
        },
        writeText: async (text: string) => {
          clipboard.text = text;
          clipboard.writes.push(text);
        },
      },
    });
  }, host);

  await page.route("**/src/session-runtime.ts*", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({
      response,
      body: source.replace(
        open,
        `${open}
(globalThis.__probeTerminals ??= {})[element.dataset.sessionId] = terminal;
(globalThis.__probeWriteCounts ??= {})[element.dataset.sessionId] = 0;
const __origWrite = terminal.write.bind(terminal);
terminal.write = ((data, callback) => {
  if (data && data.length > 0) {
    globalThis.__probeWriteCounts[element.dataset.sessionId] =
      (globalThis.__probeWriteCounts[element.dataset.sessionId] ?? 0) + 1;
  }
  return __origWrite(data, callback);
});`,
      ),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(
    page.locator('.session-tab-trigger[aria-pressed="true"]'),
  ).toHaveAttribute("aria-description", /^已连接/u);
}

function tabButton(page: Page, number: number): Locator {
  return page.getByRole("button", {
    name: `切换到 ${host.name} 会话 ${number}`,
    exact: true,
  });
}

async function bufferText(page: Page, sessionNumber: number): Promise<string> {
  const pane = page.locator(`.session-pane[data-pane-number="${sessionNumber}"] .terminal-emulator`);
  return pane.evaluate((element) => {
    const terminal = (window as unknown as ProbeWindow).__probeTerminals[
      element.getAttribute("data-session-id")!
    ];
    const buffer = terminal.buffer.active;
    return Array.from({ length: buffer.length }, (_, row) =>
      buffer.getLine(row)!.translateToString(true),
    ).join("\n");
  });
}

async function writeCountFor(page: Page, sessionNumber: number): Promise<number> {
  const pane = page.locator(`.session-pane[data-pane-number="${sessionNumber}"] .terminal-emulator`);
  return pane.evaluate((element) => {
    return (window as unknown as ProbeWindow).__probeWriteCounts[
      element.getAttribute("data-session-id")!
    ] ?? 0;
  });
}

test("background tab and unfocused window coalesce high-frequency output without UI lag or byte loss", async ({
  page,
}) => {
  await setupPage(page);
  await chooseTerminalAction(page, "另开会话");
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expect(tabButton(page, 2)).toHaveAttribute("aria-pressed", "true");
  await setConnectionPanelOpen(page, false);

  const connects = await sshCalls(page, "ssh_connect");
  expect(connects).toHaveLength(2);
  const backend1 = connects[0]!.args.sessionId as string;

  await emitSsh(page, backend1, {
    type: "transport",
    transportId: "raw-transport-1",
    epoch: "1",
    pid: 1001,
    channelId: 1,
    backend: "raw",
    securityContext: "isolated",
  });

  const baselineWrites = await writeCountFor(page, 1);

  // Push 240 rapid chunks to background session 1 while session 2 is active.
  await page.evaluate((sessionId) => {
    for (let i = 0; i < 240; i++) {
      (window as any).__sshTest.output(
        sessionId,
        `BG_STREAM_${String(i).padStart(3, "0")}\r\n`,
      );
    }
  }, backend1);

  await expect(tabButton(page, 1)).toHaveAttribute("data-unread-output", "true");

  // Session 2 UI remains immediately interactive during background burst.
  const hostToggle = page.getByRole("button", { name: "主机", exact: true });
  await hostToggle.click();
  await expect(hostToggle).toHaveAttribute("aria-expanded", "true");
  await hostToggle.click();
  await expect(hostToggle).toHaveAttribute("aria-expanded", "false");

  // Switch back to session 1: unread indicator clears and all 240 chunks are intact,
  // while total terminal.write calls were coalesced by over an order of magnitude.
  await tabButton(page, 1).click();
  await expect(tabButton(page, 1)).not.toHaveAttribute("data-unread-output");
  await expect
    .poll(() => bufferText(page, 1))
    .toContain("BG_STREAM_239");
  const fullTextAfterBg = await bufferText(page, 1);
  expect(fullTextAfterBg).toContain("BG_STREAM_000");
  expect(fullTextAfterBg).toContain("BG_STREAM_120");
  expect(fullTextAfterBg).toContain("BG_STREAM_239");

  const writesAfterBg = (await writeCountFor(page, 1)) - baselineWrites;
  expect(writesAfterBg).toBeGreaterThan(0);
  expect(writesAfterBg).toBeLessThan(30);

  // Also verify unfocused-window throttling & focus wakeup on visible session 1.
  const beforeBlurWrites = await writeCountFor(page, 1);
  await page.evaluate((sessionId) => {
    Object.defineProperty(document, "hasFocus", {
      configurable: true,
      value: () => false,
    });
    window.dispatchEvent(new Event("blur"));
    for (let i = 0; i < 120; i++) {
      (window as any).__sshTest.output(
        sessionId,
        `UNFOCUSED_${String(i).padStart(3, "0")}\r\n`,
      );
    }
  }, backend1);

  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", {
      configurable: true,
      value: () => true,
    });
    window.dispatchEvent(new Event("focus"));
  });

  await expect
    .poll(() => bufferText(page, 1))
    .toContain("UNFOCUSED_119");
  const unfocusedWrites = (await writeCountFor(page, 1)) - beforeBlurWrites;
  expect(unfocusedWrites).toBeGreaterThan(0);
  expect(unfocusedWrites).toBeLessThan(20);
});

test("OSC 52 copies standard and tmux-wrapped payloads to host clipboard while blocking ? read queries", async ({
  page,
}) => {
  await setupPage(page);
  await setConnectionPanelOpen(page, false);

  const connects = await sshCalls(page, "ssh_connect");
  const backend1 = connects[0]!.args.sessionId as string;
  await emitSsh(page, backend1, {
    type: "transport",
    transportId: "raw-transport-osc52",
    epoch: "1",
    pid: 1002,
    channelId: 1,
    backend: "raw",
    securityContext: "isolated",
  });

  const vlessUri =
    "vless://2937b528-114b-4b47-a96e-58e49c740f21@203.0.113.42:443?encryption=none&security=reality&sni=www.microsoft.com#SuRelay-HK";
  const vlessB64 = Buffer.from(vlessUri, "utf8").toString("base64");
  await outputSsh(page, backend1, `\x1b]52;c;${vlessB64}\x07`);

  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ProbeWindow).__probeClipboard.text),
    )
    .toBe(vlessUri);
  const clipCalls = await sshCalls(page, "terminal_write_clipboard");
  expect(clipCalls.at(-1)?.args.text).toBe(vlessUri);

  // tmux DCS passthrough OSC 52 with UTF-8 Chinese text
  const tmuxNote = "SuRelay 订阅节点：香港直连 #01";
  const tmuxB64 = Buffer.from(tmuxNote, "utf8").toString("base64");
  await outputSsh(
    page,
    backend1,
    `\x1bPtmux;\x1b\x1b]52;;${tmuxB64}\x07\x1b\\`,
  );
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as ProbeWindow).__probeClipboard.text),
    )
    .toBe(tmuxNote);

  // OSC 52 "?" read queries must never read host clipboard or write back to SSH
  const writesBeforeProbe = (await sshCalls(page, "ssh_write")).length;
  await outputSsh(page, backend1, "\x1b]52;c;?\x07\x1b]52;p; ? \x1b\\AFTER_PROBE\r\n");
  await expect.poll(() => bufferText(page, 1)).toContain("AFTER_PROBE");

  const probeState = await page.evaluate(() => {
    const clip = (window as unknown as ProbeWindow).__probeClipboard;
    return { text: clip.text, completedReads: clip.completedReads };
  });
  expect(probeState.completedReads).toBe(0);
  expect(probeState.text).toBe(tmuxNote);
  expect((await sshCalls(page, "ssh_write")).length).toBe(writesBeforeProbe);
});

test("session tabs and SuKit buttons never retain focus outlines after mouse click, modifiers, typing, or window blur/focus", async ({
  page,
}) => {
  await setupPage(page);
  await chooseTerminalAction(page, "另开会话");
  await expect(page.locator(".session-tab")).toHaveCount(2);

  const tab1 = tabButton(page, 1);
  const tab2 = tabButton(page, 2);

  // 1) Normal mouse click on session tab: no outline on either active or inactive tab.
  await tab1.click();
  await expect(tab1).toHaveCSS("outline-style", "none");
  await expect(tab2).toHaveCSS("outline-style", "none");

  // 2) Pointer drag-reorder of session tab (leaves activeElement right on .session-tab-trigger — Figure 3 scenario).
  const box2 = (await tab2.boundingBox())!;
  const box1 = (await tab1.boundingBox())!;
  await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
  await page.mouse.down();
  await page.mouse.move(box1.x + box1.width * 0.2, box1.y + box1.height / 2, { steps: 8 });
  await page.mouse.up();

  await expect(tab2).toBeFocused();
  await expect(tab2).toHaveAttribute("data-pointer-focus", "");
  await expect(tab2).toHaveCSS("outline-style", "none");

  // Pressing Control / Alt or simulating OS window blur -> focus keeps outline suppressed.
  await page.keyboard.press("Control");
  await page.keyboard.press("Alt");
  await expect(tab2).toHaveCSS("outline-style", "none");

  await tab2.evaluate((el) => {
    el.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    el.dispatchEvent(new FocusEvent("focus", { bubbles: false }));
  });
  await expect(tab2).toBeFocused();
  await expect(tab2).toHaveAttribute("data-pointer-focus", "");
  await expect(tab2).toHaveCSS("outline-style", "none");

  // Clicking a SuKit sidebar IconButton ("主机") also suppresses focus ring across modifiers, window blur/focus, and terminal typing.
  const hostToggle = page.getByRole("button", { name: "主机", exact: true });
  await hostToggle.click();
  await expect(hostToggle).toBeFocused();
  await expect(hostToggle).toHaveCSS("outline-style", "none");
  await expect(hostToggle).toHaveCSS("box-shadow", "none");

  await page.keyboard.press("Control");
  await page.keyboard.press("Shift");
  await hostToggle.evaluate((el) => {
    el.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    el.dispatchEvent(new FocusEvent("focus", { bubbles: false }));
  });
  await expect(hostToggle).toHaveCSS("outline-style", "none");
  await expect(hostToggle).toHaveCSS("box-shadow", "none");

  // Switch to connected session 1 and type in terminal: input modality stays pointer.
  await tab1.click();
  const textarea = page.locator('.session-pane[data-pane-number="1"] textarea.xterm-helper-textarea');
  await expect(textarea).toBeFocused();
  await page.keyboard.type("ls -la");
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveAttribute("data-ui-input-modality", "pointer");
  await expect(tab1).toHaveCSS("outline-style", "none");

  // Deliberate keyboard navigation (ArrowRight / Tab) immediately restores visible focus rings!
  const b2 = (await tab2.boundingBox())!;
  const b1 = (await tab1.boundingBox())!;
  await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
  await page.mouse.down();
  await page.mouse.move(b1.x + b1.width * 0.8, b1.y + b1.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(tab2).toBeFocused();
  await expect(tab2).toHaveCSS("outline-style", "none");

  await page.keyboard.press("ArrowLeft");
  await expect(tab1).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-ui-input-modality", "keyboard");
  await expect(tab1).toHaveCSS("outline-style", "solid");

  await hostToggle.click();
  await expect(hostToggle).toHaveCSS("box-shadow", "none");
  await page.keyboard.press("Tab");
  const focusedRing = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return { outlineStyle: "none", boxShadow: "none" };
    const style = getComputedStyle(active);
    return { outlineStyle: style.outlineStyle, boxShadow: style.boxShadow };
  });
  expect(
    focusedRing.boxShadow !== "none" || focusedRing.outlineStyle === "solid",
  ).toBe(true);

  // P1-1: Closing Tab 2 via mouse click on its close button programmatically returns focus to Tab 1;
  // pressing ArrowUp or Escape afterward must NOT reveal a blue outline on Tab 1.
  await tab2.hover();
  await page.getByRole("button", { name: `关闭 ${host.name} 会话 2`, exact: true }).click();
  await expect(page.locator(".session-tab")).toHaveCount(1);
  await expect(tab1).toBeFocused();
  await expect(tab1).toHaveAttribute("data-pointer-focus", "");
  await expect(tab1).toHaveCSS("outline-style", "none");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator("html")).toHaveAttribute("data-ui-input-modality", "keyboard");
  await expect(tab1).toBeFocused();
  await expect(tab1).toHaveCSS("outline-style", "none");
  await page.keyboard.press("Escape");
  await expect(tab1).toHaveCSS("outline-style", "none");
});

test("SFTP file tree suppresses focus outlines on mouse click, modifiers, and window blur/focus until keyboard navigation", async ({
  page,
}) => {
  await setupPage(page);
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    runtime.invoke = async (command: string, args: any = {}) => {
      if (command === "sftp_tasks") {
        return { tasks: [], operations: [], pauseState: "running", next: null };
      }
      if (command === "sftp_batch_status") {
        return { batch: null };
      }
      return previous(command, args);
    };
  });

  await chooseApplicationAction(page, "文件");
  const filesSidebar = page.getByRole("complementary", { name: "文件", exact: true });
  await filesSidebar.getByRole("button", { name: "连接", exact: true }).click();

  await expect.poll(async () => (await sshCalls(page, "tool_start")).length).toBe(1);
  const jobId = (await sshCalls(page, "tool_start"))[0]!.args.request.jobId as string;
  await emitSsh(page, jobId, {
    type: "sftp",
    sequence: 1,
    event: { type: "ready", path: "/home/tester", hardlink: true, posixRename: true },
  });
  await expect
    .poll(
      async () =>
        (await sshCalls(page, "sftp_action")).filter(
          (call) => call.args.jobId === jobId && call.args.action.type === "list",
        ).length,
    )
    .toBeGreaterThan(0);
  const listAction = (await sshCalls(page, "sftp_action"))
    .filter((call) => call.args.jobId === jobId && call.args.action.type === "list")
    .at(-1)!.args.action;
  await emitSsh(page, jobId, {
    type: "sftp",
    sequence: 2,
    event: {
      type: "directory",
      requestId: listAction.requestId,
      path: "/home/tester",
      more: false,
      append: false,
      entries: [
        { name: "alpha.txt", kind: "file", size: 64, modified: 1_700_000_000, permissions: 0o100644 },
        { name: "beta.txt", kind: "file", size: 128, modified: 1_700_000_001, permissions: 0o100644 },
      ],
    },
  });

  const explorer = filesSidebar.getByRole("tree", { name: "远端文件树", exact: true });
  const alphaRow = explorer.getByRole("treeitem", { name: "alpha.txt", exact: true });
  const betaRow = explorer.getByRole("treeitem", { name: "beta.txt", exact: true });

  await alphaRow.click();
  await expect(explorer).toBeFocused();
  await expect(explorer).toHaveAttribute("data-pointer-focus", "");
  await expect(explorer).toHaveCSS("outline-style", "none");
  await expect(alphaRow).toHaveAttribute("data-current", "true");
  await expect(alphaRow).toHaveCSS("outline-style", "none");

  await page.keyboard.press("Control");
  await page.keyboard.press("Shift");
  await explorer.evaluate((el) => {
    el.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    el.dispatchEvent(new FocusEvent("focus", { bubbles: false }));
  });
  await expect(explorer).toBeFocused();
  await expect(explorer).toHaveCSS("outline-style", "none");
  await expect(alphaRow).toHaveCSS("outline-style", "none");

  await page.keyboard.press("ArrowDown");
  await expect(betaRow).toHaveAttribute("data-current", "true");
  await expect(explorer).toHaveCSS("outline-style", "solid");
  await expect(betaRow).toHaveCSS("outline-style", "solid");
});

test("9 concurrent sessions with 8 high-frequency dataBase64 background streams keep UI interactions <120ms without byte loss or focus ring residue", async ({
  page,
}) => {
  await installSshMock(page);
  const seededHosts = [
    host,
    ...Array.from({ length: 35 }, (_, index) => {
      const num = String(index + 1).padStart(2, "0");
      return {
        id: `perf-extra-host-${num}`,
        name: `node-${num}`,
        address: `198.51.100.${index + 10}`,
        port: 22,
        user: "ops",
        group: index % 3 === 0 ? "生产集群" : index % 3 === 1 ? "计算节点" : "边缘网关",
        note: `Synthetic fleet node ${num}`,
      };
    }),
  ];

  await page.addInitScript((hostsSeed) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hostsSeed));
    localStorage.setItem("mono-theme", "dark");
    localStorage.setItem("suterm.terminal.settings.v1", JSON.stringify({
      fontSize: 14,
      lineHeight: 1.55,
      scrollback: 3000,
      colorScheme: "follow",
    }));
  }, seededHosts);

  await page.route("**/src/session-runtime.ts*", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({
      response,
      body: source.replace(
        open,
        `${open}
(globalThis.__probeTerminals ??= {})[element.dataset.sessionId] = terminal;`,
      ),
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(
    page.locator('.session-tab-trigger[aria-pressed="true"]'),
  ).toHaveAttribute("aria-description", /^已连接/u);

  for (let count = 2; count <= 9; count++) {
    await chooseTerminalAction(page, "另开会话");
    await expect(page.locator(".session-tab")).toHaveCount(count);
  }
  await expect(tabButton(page, 9)).toHaveAttribute("aria-pressed", "true");

  const connects = await sshCalls(page, "ssh_connect");
  expect(connects).toHaveLength(9);
  const backendIds = connects.map((call) => call.args.sessionId as string);

  for (let idx = 0; idx < backendIds.length; idx++) {
    await emitSsh(page, backendIds[idx]!, {
      type: "transport",
      transportId: `raw-transport-9x-${idx + 1}`,
      epoch: "1",
      pid: 2100 + idx,
      channelId: 1,
      backend: "raw",
      securityContext: `ctx-${idx + 1}`,
    });
  }

  // Start simultaneous high-frequency dataBase64 streaming across all 8 background sessions + 1 foreground session.
  await page.evaluate((sessionIds) => {
    const encodeAsciiBase64 = (text: string) => btoa(text);
    const padBlock = "0123456789abcdef".repeat(64);
    const preencodedChunks = sessionIds.map((_, idx) =>
      Array.from({ length: 16 }, (__, slot) =>
        encodeAsciiBase64(`\x1b[32m[S${idx + 1}#${String(slot + 1).padStart(2, "0")}]\x1b[0m ${padBlock}\r\n`),
      ),
    );
    let tick = 0;
    for (let idx = 0; idx < sessionIds.length; idx++) {
      (window as any).__sshTest.emit(sessionIds[idx], {
        type: "data",
        origin: "remote",
        dataBase64: encodeAsciiBase64(`START_B64_S${idx + 1}\r\n`),
      });
    }
    const timer = window.setInterval(() => {
      const slot = tick % 16;
      tick++;
      for (let idx = 0; idx < sessionIds.length; idx++) {
        (window as any).__sshTest.emit(sessionIds[idx], {
          type: "data",
          origin: "remote",
          dataBase64: preencodedChunks[idx]![slot]!,
        });
      }
      (window as any).__perfFloodTicks = tick;
    }, 12);
    (window as any).__stopPerfFlood = () => {
      window.clearInterval(timer);
      const finalTick = tick;
      for (let idx = 0; idx < sessionIds.length; idx++) {
        (window as any).__sshTest.emit(sessionIds[idx], {
          type: "data",
          origin: "remote",
          dataBase64: encodeAsciiBase64(`END_B64_S${idx + 1}_${finalTick}\r\n`),
        });
      }
      return finalTick;
    };
  }, backendIds);

  let finalTick = 0;
  try {
    // Let background queues build up under continuous 9-way streaming.
    await page.waitForTimeout(140);

    // 1) Measure main-thread tab switch latency across multiple tabs under 8+ background streams.
    const tabMetrics = await page.evaluate(async (hostName) => {
      const buttonFor = (num: number) => {
        const btn = document.querySelector<HTMLButtonElement>(
          `button.session-tab-trigger[aria-label="切换到 ${hostName} 会话 ${num}"]`,
        );
        if (!btn) throw new Error(`Missing tab button ${num}`);
        return btn;
      };
      // Warm up V8 JIT on one switch so parallel worker CPU spikes don't measure cold bytecode compilation.
      buttonFor(1).click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      buttonFor(9).click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

      const syncLatencies: number[] = [];
      const macroLatencies: number[] = [];
      for (const num of [1, 2, 3, 1]) {
        const btn = buttonFor(num);
        const t0 = performance.now();
        btn.click();
        await new Promise<void>((resolve) => queueMicrotask(resolve));
        const syncElapsed = performance.now() - t0;
        if (btn.getAttribute("aria-pressed") !== "true") {
          throw new Error(`Tab ${num} did not activate`);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const macroElapsed = performance.now() - t0;
        syncLatencies.push(syncElapsed);
        macroLatencies.push(macroElapsed);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      return { syncLatencies, macroLatencies };
    }, host.name);

    for (const latency of tabMetrics.syncLatencies) {
      expect(latency).toBeLessThan(120);
    }
    const sortedMacro = [...tabMetrics.macroLatencies].sort((a, b) => a - b);
    expect(sortedMacro[1]!).toBeLessThan(120);

    // Real pointer click on Tab 2 verifies responsiveness and zero focus-ring residue.
    await tabButton(page, 2).click();
    await expect(tabButton(page, 2)).toHaveAttribute("aria-pressed", "true");
    await expect(tabButton(page, 2)).toHaveCSS("outline-style", "none");

    // 2) Host list search across 36 hosts while 8 background sessions + 1 foreground session stream.
    await setConnectionPanelOpen(page, true);
    const searchInput = page.locator("#connection-search input");
    await expect(searchInput).toBeVisible();
    const searchLatency = await page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>("#connection-search input")!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      const t0 = performance.now();
      setter.call(input, "node-24");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return performance.now() - t0;
    });
    expect(searchLatency).toBeLessThan(120);
    await expect(page.getByRole("article", { name: "node-24", exact: true })).toBeVisible();
    await expect(page.locator("#connection-panel .connection-host-count")).toHaveText("1 / 36");
    await searchInput.fill("");
    await expect(page.locator("#connection-panel .connection-host-count")).toHaveText("36");

    // 3) Opening and dismissing the workbench command palette ("工作台命令") under load.
    const paletteLatency = await page.evaluate(async () => {
      const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="工作台命令"]')!;
      const t0 = performance.now();
      trigger.click();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return performance.now() - t0;
    });
    expect(paletteLatency).toBeLessThan(120);
    const commandDialog = page.getByRole("dialog", { name: "终端命令", exact: true });
    await expect(commandDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(commandDialog).not.toBeVisible();

    // 4) Window blur -> streaming while unfocused -> focus wakeup without focus-ring residue.
    await tabButton(page, 2).click();
    await expect(tabButton(page, 2)).toHaveCSS("outline-style", "none");
    await page.evaluate(() => {
      Object.defineProperty(document, "hasFocus", {
        configurable: true,
        value: () => false,
      });
      window.dispatchEvent(new Event("blur"));
    });
    await page.waitForTimeout(120);
    const focusWakeLatency = await page.evaluate(async () => {
      const t0 = performance.now();
      Object.defineProperty(document, "hasFocus", {
        configurable: true,
        value: () => true,
      });
      window.dispatchEvent(new Event("focus"));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return performance.now() - t0;
    });
    expect(focusWakeLatency).toBeLessThan(120);
    await expect(tabButton(page, 2)).toHaveCSS("outline-style", "none");
  } finally {
    finalTick = await page.evaluate(() => ((window as any).__stopPerfFlood?.() ?? 0) as number);
  }

  // 5) Verify zero byte loss across foreground & background tabs after stopping the flood.
  expect(finalTick).toBeGreaterThan(10);

  await expect
    .poll(() => bufferText(page, 2))
    .toContain(`END_B64_S2_${finalTick}`);

  await tabButton(page, 1).click();
  await expect(tabButton(page, 1)).toHaveCSS("outline-style", "none");
  await expect
    .poll(() => bufferText(page, 1))
    .toContain(`END_B64_S1_${finalTick}`);

  await tabButton(page, 3).click();
  await expect(tabButton(page, 3)).toHaveCSS("outline-style", "none");
  await expect
    .poll(() => bufferText(page, 3))
    .toContain(`END_B64_S3_${finalTick}`);

  // 6) Scaling font size on Tab 3 must detach before clearing and preserve 14px shared glyph widths on Tab 1.
  const glyphPreserved = await page.evaluate(() => {
    const termFor = (num: number) => {
      const el = document.querySelector(`.session-pane[data-pane-number="${num}"] .terminal-emulator`)!;
      return (window as unknown as ProbeWindow).__probeTerminals[el.getAttribute("data-session-id")!] as any;
    };
    const t1 = termFor(1);
    const t3 = termFor(3);
    const beforeZeroWidth = t1._core._renderService._renderer.value._widthCache._flat[48] as number;
    t3.options.fontSize = (t3.options.fontSize ?? 14) + 2;
    const afterZeroWidth = t1._core._renderService._renderer.value._widthCache._flat[48] as number;
    return { beforeZeroWidth, afterZeroWidth, t3FontSize: t3.options.fontSize };
  });
  expect(glyphPreserved.beforeZeroWidth).toBeGreaterThan(0);
  expect(glyphPreserved.afterZeroWidth).toBe(glyphPreserved.beforeZeroWidth);

  // 7) While Tab 1 is hidden, changing fontSize + growing rows + streaming tail lines must synchronously
  // flush _charSizeService, _pausedResizeTask, and _renderRows on the very first frame when switching back.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.querySelector(`.session-pane[data-pane-number="1"] .terminal-emulator`)!;
        const t1 = (window as unknown as ProbeWindow).__probeTerminals[el.getAttribute("data-session-id")!] as any;
        return Boolean(t1._core._renderService._isPaused);
      }),
    )
    .toBe(true);

  await page.evaluate((sessionId1) => {
    const tailPayload = `${Array.from({ length: 8 }, (_, idx) => `HIDDEN_GROW_LINE_${idx + 1}`).join("\r\n")}\r\nHIDDEN_RESIZE_TAIL_READY`;
    (window as any).__sshTest.emit(sessionId1, {
      type: "data",
      origin: "remote",
      dataBase64: btoa(tailPayload),
    });
  }, backendIds[0]!);

  await expect
    .poll(() => bufferText(page, 1))
    .toContain("HIDDEN_RESIZE_TAIL_READY");

  const firstFrameRestore = await page.evaluate(async (hostName) => {
    const pane1 = document.querySelector<HTMLElement>(`.session-pane[data-pane-number="1"]`)!;
    const el = pane1.querySelector(".terminal-emulator")!;
    const t1 = (window as unknown as ProbeWindow).__probeTerminals[el.getAttribute("data-session-id")!] as any;
    const rowsContainer = pane1.querySelector(".xterm-rows")!;
    const beforeDomRowCount = rowsContainer.children.length;
    const expectedRows = t1.rows + 6;
    // Apply fontSize + row growth while still hidden & paused so _pausedResizeTask is pending right before tab switch.
    t1.options.fontSize = 13;
    t1.resize(t1.cols, expectedRows);
    const queuedBeforeSwitch = rowsContainer.children.length;

    const btn1 = document.querySelector<HTMLButtonElement>(
      `button.session-tab-trigger[aria-label="切换到 ${hostName} 会话 1"]`,
    )!;
    btn1.click();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    return {
      beforeDomRowCount,
      queuedBeforeSwitch,
      expectedRows,
      paneHidden: pane1.hidden,
      domRowCount: rowsContainer.children.length,
      hasValidCharSize: Boolean(t1._core._renderService._charSizeService?.hasValidSize),
      domText: rowsContainer.textContent ?? "",
    };
  }, host.name);

  expect(firstFrameRestore.queuedBeforeSwitch).toBe(firstFrameRestore.beforeDomRowCount);
  expect(firstFrameRestore.paneHidden).toBe(false);
  expect(firstFrameRestore.hasValidCharSize).toBe(true);
  expect(firstFrameRestore.domRowCount).toBe(firstFrameRestore.expectedRows);
  expect(firstFrameRestore.domText).toContain("HIDDEN_RESIZE_TAIL_READY");
});

test("alt-screen TUI popups clear cleanly on exit and redundant CSI ? 1049 l does not jump normal-screen cursor", async ({
  page,
}) => {
  await setupPage(page);
  await setConnectionPanelOpen(page, false);

  const connects = await sshCalls(page, "ssh_connect");
  const backend1 = connects[0]!.args.sessionId as string;
  await emitSsh(page, backend1, {
    type: "transport",
    transportId: "raw-transport-alt-screen",
    epoch: "1",
    pid: 1009,
    channelId: 1,
    backend: "raw",
    securityContext: "isolated",
  });

  // 1) Standard whiptail-style alternate-screen popup enters ?1049h, paints blue,
  // and exits ?1049l: the popup must disappear completely from buffer and DOM.
  await outputSsh(
    page,
    backend1,
    "SHELL_PROMPT_BEFORE_WHIPTAIL\r\n" +
      "\x1b[?1049h\x1b[22;0;0t\x1b[H\x1b[2J\x1b[44m\x1b[37mPackage configuration\r\nConfiguring iperf3\x1b[m" +
      "\x1b[?1049l\x1b[23;0;0tSHELL_PROMPT_AFTER_WHIPTAIL\r\n",
  );

  await expect.poll(() => bufferText(page, 1)).toContain("SHELL_PROMPT_AFTER_WHIPTAIL");
  const afterWhiptail = await page.evaluate(() => {
    const pane = document.querySelector(`.session-pane[data-pane-number="1"] .terminal-emulator`)!;
    const terminal = (window as unknown as ProbeWindow).__probeTerminals[
      pane.getAttribute("data-session-id")!
    ]!;
    const domText = pane.querySelector(".xterm-rows")?.textContent ?? "";
    const blueCells = pane.querySelectorAll(".xterm-rows .xterm-bg-4").length;
    return {
      bufferType: terminal.buffer.active.type,
      domText,
      blueCells,
    };
  });
  expect(afterWhiptail.bufferType).toBe("normal");
  expect(afterWhiptail.domText).toContain("SHELL_PROMPT_BEFORE_WHIPTAIL");
  expect(afterWhiptail.domText).toContain("SHELL_PROMPT_AFTER_WHIPTAIL");
  expect(afterWhiptail.domText).not.toContain("Configuring iperf3");
  expect(afterWhiptail.blueCells).toBe(0);

  // 2) Debian `dialog` without --keep-tite cancels smcup immediately (?1049h -> ?1049l),
  // draws on the normal screen, then exits with `CSI rows;1H CSI ? 1049 l`.
  // The redundant ?1049l on the normal buffer must NOT restore the pre-dialog cursor
  // back up into the middle of the dialog.
  const rows = await page.evaluate(() => {
    const pane = document.querySelector(`.session-pane[data-pane-number="1"] .terminal-emulator`)!;
    return (window as unknown as ProbeWindow).__probeTerminals[
      pane.getAttribute("data-session-id")!
    ]!.rows;
  });
  const bottomRow = Math.max(8, rows);
  await outputSsh(
    page,
    backend1,
    "\x1b[H\x1b[2J\x1b[3;1HPRE_DIALOG_LINE\r\n" +
      "\x1b[?1049h\x1b[22;0;0t\x1b[H\x1b[2J\x1b[?1049l\x1b[23;0;0t" +
      "\x1b[H\x1b[2J\x1b[44m\x1b[36m Package configuration\x1b[5;10HConfiguring iperf3\x1b[m" +
      `\x1b[?1006;1000l\x1b[${bottomRow};1H\x1b[?1049l\x1b[23;0;0t\r` +
      "Selecting previously unselected package libsctp1:amd64.\r\n",
  );

  await expect
    .poll(() => bufferText(page, 1))
    .toContain("Selecting previously unselected package libsctp1:amd64.");

  const dialogLayout = await page.evaluate(() => {
    const pane = document.querySelector(`.session-pane[data-pane-number="1"] .terminal-emulator`)!;
    const terminal = (window as unknown as ProbeWindow).__probeTerminals[
      pane.getAttribute("data-session-id")!
    ]!;
    const buffer = terminal.buffer.active;
    const lines = Array.from({ length: buffer.length }, (_, row) =>
      buffer.getLine(row)?.translateToString(true) ?? "",
    );
    return {
      dialogBoxLine: lines.findIndex((line) => line.includes("Configuring iperf3")),
      dpkgLine: lines.findIndex((line) =>
        line.includes("Selecting previously unselected package libsctp1:amd64."),
      ),
      cursorY: buffer.cursorY,
      rows: terminal.rows,
    };
  });
  expect(dialogLayout.dialogBoxLine).toBeGreaterThanOrEqual(0);
  expect(dialogLayout.dpkgLine).toBeGreaterThan(dialogLayout.dialogBoxLine);
  expect(dialogLayout.cursorY).toBe(dialogLayout.rows - 1);
});
