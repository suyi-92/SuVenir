import { expect, type Locator, type Page } from "@playwright/test";
import type { SshConfigHost } from "../../src/hosts";

export interface SshCall {
  command: string;
  args: Record<string, any>;
}

export async function enableMultilinePasteConfirmation(page: Page) {
  await page.addInitScript(() => localStorage.setItem("suterm.paste.confirm-multiline.v1", "true"));
}

export async function installSshMock(page: Page, autoConnect = true, configHosts: SshConfigHost[] = []) {
  // This transport exists only in isolated browser tests. Production uses the
  // Tauri commands, including the real Channel ordering callback below.
  await page.addInitScript(({ autoConnect, configHosts }) => {
    const callbacks = new Map<number, (value: unknown) => void>();
    const channels = new Map<string, { id: number; index: number; sequence: number }>();
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const controls = { failAck: false, holdConnect: false, holdWrite: false, echoStringWrites: true, holdToolCancel: false,
      localShells: ["powerShell7", "windowsPowerShell", "cmd", "gitBash"].map(id => ({
        id,
        available: true,
        ...(id === "powerShell7" ? { version: "7.6.9" } : id === "windowsPowerShell" ? { version: "5.1.22621.4111" } : {}),
      })),
      configHosts, configComplete: true, configDefaults: { user: "inherited-user", port: 2217, identityFile: "~/.ssh/inherited-key" },
      targetRevisions: {} as Record<string, string> };
    const fixturePath = "C:\\fixture-user\\.ssh\\config";
    const fixtureKey = "mock.openssh." + JSON.stringify(configHosts);
    const saved = sessionStorage.getItem(fixtureKey);
    if (saved) controls.configHosts = JSON.parse(saved);
    function configSnapshot(targets: readonly string[] = []) {
      const hosts = controls.configHosts.map(host => ({editable:true,sourcePaths:[fixturePath],
        localIdentities:host.identityFile ? [host.identityFile] : [], ...host}));
      const raw = JSON.stringify(hosts);
      let digest = 0;
      for (const char of raw) digest = Math.imul(digest + char.charCodeAt(0), 31);
      const targetRevisions = Object.fromEntries(targets.map(target => [
        target, controls.targetRevisions[target] ?? `host-${"a".repeat(64)}`,
      ]));
      return {path:fixturePath,hosts,message:`从 config 检测到 ${hosts.length} 台主机`,complete:controls.configComplete,revision:String(digest),writable:true,sourceDigests:{[fixturePath]:String(digest)},targetRevisions};
    }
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
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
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
          if (command === "terminal_read_clipboard") return navigator.clipboard.readText();
          if (command === "terminal_write_clipboard") {
            await navigator.clipboard.writeText(args.text);
            return null;
          }
          if (["ssh_shared_auth_state", "ssh_shared_transport_state", "terminal_recording_list"].includes(command)) return [];
          if (command === "ssh_pick_identity") return "C:\\fixture-user\\.ssh\\server-specific";
          if (command === "ssh_config_snapshot") return configSnapshot(args.targets ?? []);
          if (command === "ssh_config_write" || command === "ssh_config_prepare") {
            const original=controls.configHosts.slice();
            const edit = args.edit;
            const config = configSnapshot();
            if (config.revision !== edit.expectedRevision) throw new Error("SSH 配置已在外部更改");
            if (edit.originalAlias !== edit.alias && controls.configHosts.some(item => item.alias === edit.alias)) throw new Error("SSH 别名已经存在");
            const index = controls.configHosts.findIndex(host => host.alias === edit.originalAlias);
            if (edit.remove) controls.configHosts.splice(index,1);
            else {
              const previous = config.hosts[index];
              const keys = previous?.localIdentities.slice() ?? [];
              if (edit.identity !== null) keys.splice(edit.identityIndex ?? keys.length, edit.identityIndex === null ? 0 : 1, ...(edit.identity ? [edit.identity] : []));
              const next = {...previous,alias:edit.alias,address:edit.address,
                port:edit.inheritPort ? controls.configDefaults.port : edit.port,
                user:edit.inheritUser ? controls.configDefaults.user : edit.user,
                route:edit.route ?? previous?.route,
                localProxyConfigured:edit.route ? edit.route.mode === "proxy" : edit.writeConfigProxy ?? previous?.localProxyConfigured,
                localIdentities:keys,identityFile:keys[0] ?? controls.configDefaults.identityFile};
              if (index >= 0) controls.configHosts[index] = next; else controls.configHosts.push(next);
            }
            if (command === "ssh_config_prepare") {
              const candidate=configSnapshot();
              const target = candidate.hosts.find(host => host.alias === edit.alias);
              controls.configHosts=original;
              return {path:fixturePath,diff:`fixture candidate\n+Host ${edit.alias}\n+    HostName ${edit.address}\n${edit.route?.mode === "jump" ? "+    ProxyJump "+edit.route.chain.join(",") : edit.route?.mode === "proxy" ? "+    ProxyCommand "+edit.route.command : ""}`,digest:candidate.revision,
                target: !edit.remove && target ? { user: target.user, port: target.port } : undefined};
            }
            sessionStorage.setItem(fixtureKey, JSON.stringify(controls.configHosts));
            return configSnapshot();
          }
          if (command === "ssh_local_shells") return controls.localShells;
          if (command === "ssh_environment") {
            const config = configSnapshot(args.targets ?? []);
            return {
              available: true,
              sshDirectory: "C:\\fixture-user\\.ssh",
              keys: [
                { name: "id_ed25519", path: "C:\\fixture-user\\.ssh\\id_ed25519" },
                { name: "server-specific", path: "C:\\fixture-user\\.ssh\\server-specific" },
              ],
              message: "已检测到 OpenSSH 和 2 个私钥文件",
              configPath: config.path,
              hosts: config.hosts,
              configRevision: config.revision,
              configTargetRevisions: config.targetRevisions,
              configSourceDigests: config.sourceDigests,
              configMessage: config.message,
              configComplete: config.complete,
            };
          }
          if (command === "ssh_connect" || command === "local_powershell_connect") {
            const local = command === "local_powershell_connect";
            channels.set(args.sessionId, { id: onEvent.id, index: 0, sequence: 0 });
            emit(args.sessionId, { type: "status", status: "connecting" });
            if (controls.holdConnect) {
              await new Promise<void>(resolve => pendingConnects.set(args.sessionId, resolve));
              pendingConnects.delete(args.sessionId);
            }
            if (autoConnect) {
              setTimeout(() => {
                emit(args.sessionId, { type: "status", status: "connected",
                  ...(local ? { phase: "process", message: "本地终端已启动", windowsPty: { backend: "conpty", buildNumber: 22621 } } : {}) });
                if (local && args.shell !== "cmd" && args.shell !== "gitBash") emit(args.sessionId, {
                  type: "localShellInfo", shellVersion: args.shell === "windowsPowerShell" ? "5.1.22621.4111" : "7.6.9",
                });
                output(args.sessionId, local ? "fixture-local PS> " : "fixture-remote$ ");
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
            if (controls.echoStringWrites && typeof args.data === "string") output(args.sessionId, args.data);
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
        dispatchEvent: (handler: number, payload: unknown) => callbacks.get(handler)?.({ payload }),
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
  await page.getByRole("radiogroup", { name: "主机范围" }).getByRole("radio", { name, exact: true }).click();
}

export function hostRowConnect(row: Locator) {
  return row.getByRole("button", { name: /^(打开|切换到|在右侧打开) /u });
}

export async function chooseHostRowAction(page: Page, host: string, name: string) {
  await setConnectionPanelOpen(page, true);
  await hostRowConnect(page.getByRole("article", { name: host, exact: true })).click({ button: "right" });
  await page.getByRole("menuitem", { name, exact: true }).click();
}

export async function chooseApplicationAction(page: Page, name: string) {
  const tool = name.replace(/ · \d+$/u, "");
  if (["文件", "Linux 主机监控", "端口转发"].includes(tool)) {
    await page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: tool, exact: true }).click();
    return;
  }
  if (tool === "主机诊断") {
    await setConnectionPanelOpen(page, true);
    await hostRowConnect(page.getByRole("article").first()).click({ button: "right" });
    await page.getByRole("menuitem", { name: "编辑主机", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "主机诊断", exact: true }).click();
    return;
  }
  const center = page.getByRole("dialog", { name: "应用设置", exact: true });
  if (!await center.isVisible()) await page.getByRole("button", { name: "应用设置", exact: true }).click();
  if (name === "使用帮助") {
    await center.getByRole("button", { name, exact: true }).click();
    return;
  }
  const section = name === "SSH 设置" ? "SSH 与主机" : name === "备份与迁移" ? name : "终端外观";
  await center.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: section, exact: true }).click();
}

export async function chooseTerminalAction(page: Page, name: string) {
  const tab = page.locator('.session-tab-trigger[aria-pressed="true"]');
  if (["另开会话", "左右分屏", "上下分屏", "重连", "关闭标签"].includes(name)) {
    await tab.click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
    return;
  }
  await tab.press("Alt+F10");
  const palette = page.getByRole("dialog", { name: "终端命令", exact: true });
  await palette.getByRole("combobox", { name: "搜索终端命令" }).fill(name);
  await palette.getByRole("option", { name, exact: true }).click();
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
  const dialog = page.getByRole("dialog", { name: "命令", exact: true });
  await dialog.getByRole("button", { name, exact: true }).click();
  await dialog.getByRole("button", { name: "填入终端", exact: true }).click();
}
