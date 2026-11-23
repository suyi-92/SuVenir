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
