import { expect, type Locator, type Page } from "@playwright/test";
import type { SshConfigHost } from "../../src/hosts";

export interface SshCall {
  command: string;
  args: Record<string, any>;
}

export async function installSshMock(page: Page, autoConnect = true, configHosts: SshConfigHost[] = []) {
  // This transport exists only in isolated browser tests. Production uses the
  // Tauri commands, including the real Channel ordering callback below.
  await page.addInitScript(({ autoConnect, configHosts }) => {
    const callbacks = new Map<number, (value: unknown) => void>();
    const channels = new Map<string, { id: number; index: number; sequence: number }>();
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const controls = { failAck: false, holdConnect: false, holdWrite: false, holdToolCancel: false, configHosts, configComplete: true };
    const pendingConnects = new Map<string, () => void>();
    const pendingWrites = new Map<string, () => void>();
    let nextCallback = 1;
    const emit = (sessionId: string, event: unknown) => {
      const channel = channels.get(sessionId);
      if (!channel) return;
      const message = (event as { type?: string }).type === "data"
        ? { ...(event as object), sequence: ++channel.sequence }
        : event;
      callbacks.get(channel.id)?.({ index: channel.index++, message });
    };
    const output = (sessionId: string, text: string) => {
      emit(sessionId, { type: "data", data: Array.from(new TextEncoder().encode(text)) });
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback(callback: (value: unknown) => void) {
          const id = nextCallback++;
          callbacks.set(id, callback);
          return id;
        },
        unregisterCallback(id: number) { callbacks.delete(id); },
        async invoke(command: string, args: Record<string, any> = {}) {
          const { onEvent, ...record } = args;
          calls.push({ command, args: JSON.parse(JSON.stringify(record)) });
          if (command === "ssh_shared_new_generation") return "mock-generation";
          if (command === "terminal_action_epoch") return 1;
          if (["ssh_shared_auth_state", "ssh_shared_transport_state", "terminal_recording_list"].includes(command)) return [];
          if (command === "ssh_environment") {
            return {
              available: true,
              sshDirectory: "C:\\fixture-user\\.ssh",
              keys: [
                { name: "id_ed25519", path: "C:\\fixture-user\\.ssh\\id_ed25519" },
                { name: "server-specific", path: "C:\\fixture-user\\.ssh\\server-specific" },
              ],
              message: "已检测到 OpenSSH 和 2 个私钥文件",
              configPath: "C:\\fixture-user\\.ssh\\config",
              hosts: controls.configHosts,
              configMessage: `从 config 检测到 ${controls.configHosts.length} 台主机`,
              configComplete: controls.configComplete,
            };
          }
          if (command === "ssh_connect") {
            channels.set(args.sessionId, { id: onEvent.id, index: 0, sequence: 0 });
            emit(args.sessionId, { type: "status", status: "connecting" });
            if (controls.holdConnect) {
              await new Promise<void>(resolve => pendingConnects.set(args.sessionId, resolve));
              pendingConnects.delete(args.sessionId);
            }
            if (autoConnect) {
              setTimeout(() => {
                emit(args.sessionId, { type: "status", status: "connected" });
                output(args.sessionId, "fixture-remote$ ");
              }, 0);
            }
          }
          if (command === "tool_start") {
            channels.set(args.request.jobId, { id: onEvent.id, index: 0, sequence: 0 });
            emit(args.request.jobId, { type: "started", pid: 12345 });
          }
          if (command === "sftp_history") return { records: [], next: null, issues: [] };
          if (command === "tool_cancel" && !controls.holdToolCancel) {
            emit(args.jobId, { type: "finished", reason: "cancelled", exitCode: 1, message: "工具作业已取消" });
          }
          if (command === "tool_respond") {
            emit(args.jobId, { type: "promptClosed", id: args.promptId });
          }
          if (command === "ssh_write") {
            if (controls.holdWrite) {
              await new Promise<void>(resolve => pendingWrites.set(args.sessionId, resolve));
              pendingWrites.delete(args.sessionId);
            }
            if (typeof args.data === "string") output(args.sessionId, args.data);
          }
          if (command === "ssh_ack" && controls.failAck) {
            throw new Error("Synthetic SSH acknowledgement failure");
          }
          if (command === "ssh_disconnect") {
            emit(args.sessionId, { type: "status", status: "disconnected" });
          }
          return null;
        },
      },
      __sshTest: {
        calls, emit, output, controls,
        releaseConnect: (sessionId: string) => pendingConnects.get(sessionId)?.(),
        releaseWrite: (sessionId: string) => pendingWrites.get(sessionId)?.(),
      },
    });
  }, { autoConnect, configHosts });
}

export async function sshCalls(page: Page, command?: string): Promise<SshCall[]> {
  return page.evaluate((command) => {
    const calls = (window as any).__sshTest.calls;
    return command ? calls.filter((call: SshCall) => call.command === command) : calls;
  }, command);
}

export async function activeBackendId(page: Page) {
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBeGreaterThan(0);
  const calls = await sshCalls(page, "ssh_connect");
  return calls.at(-1)!.args.sessionId as string;
}

export async function emitSsh(page: Page, sessionId: string, event: unknown) {
  await page.evaluate(({ sessionId, event }) => (window as any).__sshTest.emit(sessionId, event), { sessionId, event });
}

export async function outputSsh(page: Page, sessionId: string, text: string) {
  await page.evaluate(({ sessionId, text }) => (window as any).__sshTest.output(sessionId, text), { sessionId, text });
}

export async function setConnectionPanelOpen(page: Page, open: boolean) {
  const toggle = page.getByRole("button", { name: "主机", exact: true });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute("aria-expanded") !== String(open)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", String(open));
}

export async function chooseHostScope(page: Page, name: "全部" | "已打开" | "最近") {
  await page.getByRole("button", { name: "筛选主机", exact: true }).click();
  await page.getByRole("navigation", { name: "主机范围" }).getByRole("button", { name, exact: true }).click();
}

export async function chooseHostRowAction(page: Page, host: string, name: string) {
  await setConnectionPanelOpen(page, true);
  await page.getByRole("button", { name: `${host} 操作`, exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

export async function openBackground(page: Page) {
  const toggle = page.getByRole("button", { name: "后台", exact: true });
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  return page.getByRole("complementary", { name: "后台", exact: true });
}

export async function chooseApplicationAction(page: Page, name: string) {
  const tool = name.replace(/ · \d+$/u, "");
  if (["SFTP 文件管理", "Linux 主机监控", "端口转发"].includes(tool)) {
    await page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: tool, exact: true }).click();
    return;
  }
  if (tool === "工具连接检查") {
    const panel = await openBackground(page);
    await panel.getByRole("button", { name: tool, exact: true }).click();
    return;
  }
  const center = page.getByRole("dialog", { name: "应用设置", exact: true });
  if (!await center.isVisible()) await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const section = name === "SSH 设置" ? "SSH 与主机" : name === "使用帮助" ? "帮助" : "终端外观";
  await center.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: section, exact: true }).click();
  if (name === "使用帮助") await center.getByRole("button", { name, exact: true }).click();
}

export async function chooseTerminalAction(page: Page, name: string) {
  await page.getByRole("button", { name: "更多终端操作", exact: true }).click();
  const group = /^(增大|减小|重置终端字号|退出分屏|将当前标签)/u.test(name) ? "字号与布局"
    : ["当前终端编码", "广播输入", "输出触发规则", "发送 SSH INT 信号", "发送 SSH break"].includes(name) ? "输入与自动化"
    : ["命令输出", "终端文件传输", "终端录制与回放"].includes(name) ? "输出、传输与录制"
    : ["SFTP 文件管理", "端口转发", "Linux 主机监控"].includes(name) ? "当前主机工具" : "会话与连接";
  await page.getByRole("menuitem", { name: group, exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

export async function terminalShortcut(page: Page, key: string) {
  const input = page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea');
  await input.focus();
  await input.press(key);
}

export async function readWorkspaceAfterConflict(page: Page, raw: string) {
  await chooseApplicationAction(page, "终端设置");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  const fontSize = settings.getByLabel("默认字号", { exact: true });
  const nextFontSize = await fontSize.inputValue() === "14" ? "15" : "14";
  await page.evaluate(raw => localStorage.setItem("suterm.workspace.v1", raw), raw);
  await fontSize.fill(nextFontSize);
  await settings.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await expect(settings).toBeVisible();
  await expect(fontSize).toHaveValue(nextFontSize);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("suterm.workspace.v1"))).toBe(raw);
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "重新读取工作区", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "重新读取工作区", exact: true });
  await confirmation.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(confirmation).not.toBeVisible();
}

export async function expectTabInsideStrip(page: Page, button: Locator) {
  const tab = page.locator(".session-tab").filter({ has: button });
  await expect.poll(() => tab.evaluate(element => {
    const strip = element.closest(".session-tabs")!;
    const stripBox = strip.getBoundingClientRect();
    const left = stripBox.left + strip.clientLeft;
    const top = stripBox.top + strip.clientTop;
    const right = left + strip.clientWidth;
    const bottom = top + strip.clientHeight;
    const tabBox = element.getBoundingClientRect();
    const close = element.querySelector<HTMLButtonElement>(".session-tab-close button")!;
    const closeBox = close.getBoundingClientRect();
    const inside = (box: DOMRect) => box.left >= left - 1 && box.right <= right + 1
      && box.top >= top - 1 && box.bottom <= bottom + 1;
    return {
      tabInside: inside(tabBox),
      closeInside: inside(closeBox),
      closeHit: close.contains(document.elementFromPoint(closeBox.left + closeBox.width / 2, closeBox.top + closeBox.height / 2)),
    };
  })).toEqual({ tabInside: true, closeInside: true, closeHit: true });
}

export async function fillSavedCommand(page: Page, name = "查看目录") {
  const dialog = page.getByRole("dialog", { name: "Shell 与命令", exact: true });
  await dialog.getByRole("button", { name, exact: true }).click();
  await dialog.getByRole("button", { name: "填入终端", exact: true }).click();
}
