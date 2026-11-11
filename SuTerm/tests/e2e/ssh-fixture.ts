import { expect, type Page } from "@playwright/test";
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
    const controls = { failAck: false, holdConnect: false, holdWrite: false, configHosts, configComplete: true };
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
  const toggle = page.getByRole("button", { name: /^(展开|收起)连接面板$/u });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute("aria-expanded") !== String(open)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", String(open));
}

export async function chooseApplicationAction(page: Page, name: string) {
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

export async function chooseTerminalAction(page: Page, name: string) {
  await page.getByRole("button", { name: "更多终端操作", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

export async function terminalShortcut(page: Page, key: string) {
  const input = page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea');
  await input.focus();
  await input.press(key);
}
