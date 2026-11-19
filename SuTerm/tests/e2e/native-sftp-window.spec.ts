import { fileMore, fileAction, fileRow, fileTree, fileOptionDialog } from "./sftp-explorer-fixture";
import { expect, test, type Page } from "@playwright/test";

async function installChild(page: Page) {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners = new Map<string, number>();
    const calls: Array<{ command: string; args: any }> = [];
    let next = 1, sequence = 0, revision = 0;
    const session = { ownerEpoch: 5, clientEpoch: 0 };
    const host = { id: "native-host", name: "独立文件主机", address: "192.0.2.12", port: 22, user: "tester", group: "测试", note: "" };
    const job = { id: "native-job", owner: "sftp", host, status: "running", output: [], retainedBytes: 0, truncated: false, markerFound: false, prompts: [], result: null, error: "" };
    const entries = Array.from({ length: 400 }, (_, index) => ({ name: `file-${String(index).padStart(3, "0")}.txt`, kind: "file", size: index, modified: null, permissions: null }));
    const connection = { jobId: job.id, host, job, ready: true, finalizing: false, error: "", path: "/original", entriesRevision: 1,
      more: false, listing: false, directoryValid: true, requestId: "listing-one", hardlink: false, posixRename: false,
      tasks: [], previousTasks: [], pauseState: "running", notices: [], pollingError: "", batch: null, previousBatch: null, previousBatchJobId: null,
      batchPollingError: "", batchStarting: false, batchCursor: null, batchPage: null, batchPageLoading: false, batchPageError: "", batchPageHistory: [] };
    const state = { hosts: [host], connections: [connection], request: { serial: 1, fromHub: false, hostId: host.id }, blocked: false, theme: "dark", auth: null as any, busyJobs: [] };
    const controls = { holdReady: false, ready: [] as Array<() => void>, failOperation: "", busyRecovery: false };
    const emit = (event: string, payload: unknown) => { const id = listeners.get(event); if (id) callbacks.get(id)?.({ event, id, payload: structuredClone(payload) }); };
    const packet = (frame: unknown) => emit("native-sftp-snapshot", { session, sequence: ++sequence, frame });
    const send = (commit = true) => {
      packet({ type: "data", key: job.id, revision: 1, part: 0, total: 1, data: JSON.stringify(entries) });
      const current = ++revision;
      packet({ type: "data", key: "$state", revision: current, part: 0, total: 1, data: JSON.stringify(state) });
      if (commit) packet({ type: "commit", revision: current });
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener(event: string) { listeners.delete(event); } },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "sftp" }, currentWebview: { label: "sftp" } },
        transformCallback(callback: (event: unknown) => void) { const id = next++; callbacks.set(id, callback); return id; },
        unregisterCallback(id: number) { callbacks.delete(id); },
        async invoke(command: string, args: any = {}) {
          calls.push({ command, args: structuredClone(args) });
          if (command === "plugin:event|listen") { listeners.set(args.event, args.handler); return args.handler; }
          if (command === "native_sftp_attach") { session.clientEpoch++; return { ...session }; }
          if (command === "native_sftp_client_ready") { if (controls.holdReady) await new Promise<void>(resolve => controls.ready.push(resolve)); return; }
          if (command === "native_sftp_hide") { session.clientEpoch++; emit("native-sftp-revoked", null); return; }
          if (command === "native_sftp_request") {
            const operation = args.command.operation;
            if (controls.busyRecovery && ["recoveries", "treeRecoveries"].includes(operation)) return { ok: false, error: { code: "storeBusy", message: "资料被占用" } };
            if (controls.failOperation === operation) return { ok: false, error: "合成代理操作失败，请核实结果。" };
            if (["history", "recoveries", "treeRecoveries"].includes(operation)) return { ok: true, value: { records: [], next: null, issues: [] } };
            return { ok: true, value: null };
          }
          return null;
        },
      },
      __nativeSftpTest: { state, entries, calls, controls, send, packet, session,
        show: () => emit("native-sftp-ready", null),
        skip: () => { sequence++; },
        release: (index: number) => controls.ready[index]?.(),
      },
    });
  });
  await page.goto("/?sftpWindow=1");
  await expect.poll(() => page.evaluate(() => (window as any).__nativeSftpTest.calls.filter((call: any) => call.command === "native_sftp_attach").length)).toBe(1);
}
async function send(page: Page) { await page.evaluate(() => (window as any).__nativeSftpTest.send()); }
async function show(page: Page) {
  const before = await page.evaluate(() => (window as any).__nativeSftpTest.session.clientEpoch);
  await page.evaluate(() => (window as any).__nativeSftpTest.show());
  await expect.poll(() => page.evaluate(() => (window as any).__nativeSftpTest.session.clientEpoch)).toBe(before + 1);
  await send(page);
}
const surface = (page: Page) => page.getByRole("main", { name: "文件", exact: true });

test("child waits for handshake, then hiding preserves its DOM, host, draft, selection and scroll", async ({ page }) => {
  await installChild(page);
  await expect(surface(page)).toHaveCount(0);
  await expect(page.getByText("正在连接主窗口文件服务…", { exact: true })).toBeVisible();
  await send(page);
  await expect(surface(page)).toBeVisible();
  await fileMore(page,"前往路径…"); await page.getByRole("textbox", { name: "远端路径", exact: true }).fill("/unsent-draft");
  await fileRow(page, "file-000.txt").click();
  await fileAction(page, "属性");
  const properties = page.getByRole("dialog", { name: "文件属性", exact: true });
  await expect(properties).toContainText("file-000.txt");
  await properties.getByRole("button", { name: "关闭属性", exact: true }).click();
  await expect(properties).toBeHidden();
  await expect(fileTree(page)).toBeFocused();
  await page.evaluate(() => {
    const root = document.querySelector(".sftp-native-surface") as HTMLElement;
    const directory = document.querySelector(".sftp-explorer") as HTMLElement;
    (window as any).__savedSftpRoot = root; directory.scrollTop = 320;
  });
  const scroll = await page.locator(".sftp-explorer").evaluate(element => element.scrollTop);
  await page.getByRole("button", { name: "隐藏文件窗口", exact: true }).click();
  await expect(page.locator("[inert]").filter({ has: page.locator(".sftp-native-surface") })).toHaveCount(1);
  await expect(page.locator(".sftp-native-surface")).toHaveCount(1);
  await show(page);
  await expect(page.getByRole("textbox", { name: "远端路径", exact: true })).toHaveValue("/unsent-draft");

  await expect(page.getByRole("combobox", { name: "文件主机", exact: true })).toContainText("独立文件主机");
  expect(await page.evaluate(() => document.querySelector(".sftp-native-surface") === (window as any).__savedSftpRoot)).toBe(true);
  expect(await page.locator(".sftp-explorer").evaluate(element => element.scrollTop)).toBe(scroll);
  const direct = await page.evaluate(() => (window as any).__nativeSftpTest.calls.filter((call: any) => /^(tool_|ssh_|sftp_)/u.test(call.command)));
  expect(direct).toEqual([]);
});

test("main modal blocks the child, dismisses its idle portal confirmation and does not replay actions", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await installChild(page); await send(page);
  await fileAction(page,"新建目录","directory");
  await expect(page.getByRole("dialog", { name: "新建远端目录", exact: true })).toBeVisible();
  await page.evaluate(() => { const test = (window as any).__nativeSftpTest; test.state.blocked = true; test.send(); });
  await expect(page.getByRole("dialog", { name: "新建远端目录", exact: true })).toHaveCount(0);
  await expect(page.locator("[inert]").filter({ has: page.locator(".sftp-native-surface") })).toHaveCount(1);
  expect(await page.locator(".sftp-native-footer").evaluate(element => {
    const box = element.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight && box.height > 0;
  })).toBe(true);
  await page.evaluate(() => { const test = (window as any).__nativeSftpTest; test.state.blocked = false; test.send(); });
  await expect(page.locator("[inert]").filter({ has: page.locator(".sftp-native-surface") })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "新建远端目录", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__nativeSftpTest.calls.filter((call: any) => call.args.command?.operation === "mutate").length)).toBe(0);
});

test("SFTP authentication survives hide and show as the same prompt without cancel or a new job", async ({ page }) => {
  await installChild(page);
  await page.evaluate(() => {
    const test = (window as any).__nativeSftpTest;
    const job = { ...test.state.connections[0].job, prompts: [{ id: "prompt-one", text: "Password:", order: 1 }] };
    test.state.auth = { job, prompt: job.prompts[0] }; test.send();
  });
  await expect(page.getByRole("dialog", { name: "工具 SSH 认证", exact: true })).toBeVisible();
  await page.getByLabel("认证响应", { exact: true }).fill("never-snapshot-this");
  await page.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke("native_sftp_hide"));
  await expect(page.getByRole("dialog", { name: "工具 SSH 认证", exact: true })).toHaveCount(0);
  await show(page);
  await expect(page.getByRole("dialog", { name: "工具 SSH 认证", exact: true })).toBeVisible();
  await expect(page.getByLabel("认证响应", { exact: true })).toHaveValue("");
  expect(await page.evaluate(() => (window as any).__nativeSftpTest.calls.filter((call: any) => ["authCancel", "start", "disconnect"].includes(call.args.command?.operation)).length)).toBe(0);
  expect(await page.evaluate(() => JSON.stringify((window as any).__nativeSftpTest.state))).not.toContain("never-snapshot-this");
});

test("a held ready response still applies a complete snapshot when newer partial data arrives", async ({ page }) => {
  await installChild(page);
  await page.evaluate(() => { const test = (window as any).__nativeSftpTest; test.controls.holdReady = true; test.send(); });
  await expect.poll(() => page.evaluate(() => (window as any).__nativeSftpTest.controls.ready.length)).toBe(1);
  await page.evaluate(() => { const test = (window as any).__nativeSftpTest; test.state.connections[0].path = "/later-partial"; test.send(false); test.release(0); });
  await expect(surface(page)).toBeVisible();
  await expect(page.locator("[data-sftp-root]")).toHaveText("/original");
});

test("a late old ready response cannot replace a newer complete commit", async ({ page }) => {
  await installChild(page);
  await page.evaluate(() => { const test = (window as any).__nativeSftpTest; test.controls.holdReady = true; test.send(); });
  await expect.poll(() => page.evaluate(() => (window as any).__nativeSftpTest.controls.ready.length)).toBe(1);
  await page.evaluate(() => { const test = (window as any).__nativeSftpTest; test.state.connections[0].path = "/newer"; test.send(); });
  await expect.poll(() => page.evaluate(() => (window as any).__nativeSftpTest.controls.ready.length)).toBe(2);
  await page.evaluate(() => (window as any).__nativeSftpTest.release(1));
  await expect(page.locator("[data-sftp-root]")).toHaveText("/newer");
  await page.evaluate(() => (window as any).__nativeSftpTest.release(0));
  await expect(page.locator("[data-sftp-root]")).toHaveText("/newer");
});

test("packet loss disables the old view until a fresh handshake", async ({ page }) => {
  await installChild(page); await send(page);
  await expect(surface(page)).toBeVisible();
  await page.evaluate(() => { const test = (window as any).__nativeSftpTest; test.skip(); test.send(); });
  await expect(page.getByText("Error: 文件窗口更新有缺失，请重新连接文件视图。", { exact: true })).toBeVisible();
  await expect(page.locator("[inert]").filter({ has: page.locator(".sftp-native-surface") })).toHaveCount(1);
  await show(page);
  await expect(page.locator("[inert]").filter({ has: page.locator(".sftp-native-surface") })).toHaveCount(0);
});

test("native surface Escape keeps composition local and a lost compositionend clears on blur", async ({ page }) => {
  await installChild(page); await send(page);
  await fileMore(page,"前往路径…"); const path = page.getByRole("textbox", { name: "远端路径", exact: true }); await path.focus();
  await path.dispatchEvent("compositionstart", { data: "测" });
  await page.keyboard.press("Escape");
  await path.dispatchEvent("keydown", { key: "Escape", code: "Escape", isComposing: true });
  await path.dispatchEvent("keydown", { key: "Escape", code: "Escape", keyCode: 229 });
  expect(await page.evaluate(() => (window as any).__nativeSftpTest.calls.filter((call: any) => call.command === "native_sftp_hide").length)).toBe(0);
  await page.getByRole("button", { name: "隐藏文件窗口", exact: true }).focus(); await path.focus();
  await page.keyboard.press("Escape");
  await expect(fileOptionDialog(page, "前往路径")).toBeHidden();
  await expect(page.getByRole("button", { name: "更多文件操作", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("[inert]").filter({ has: page.locator(".sftp-native-surface") })).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).__nativeSftpTest.calls.filter((call: any) => call.command === "native_sftp_hide").length)).toBe(1);
});

test("hidden recovery views stop their retry chains and read again after showing", async ({ page }) => {
  await installChild(page); await send(page);
  await expect(surface(page)).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await page.evaluate(() => { (window as any).__nativeSftpTest.controls.busyRecovery = true; });
  await fileMore(page, "继续中断的传输");
  await expect(page.getByText("恢复资料正在更新或被占用，正在等待更新。", { exact: true }).first()).toBeVisible();
  await page.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke("native_sftp_hide"));
  await expect(page.locator("[inert]").filter({ has: page.locator(".sftp-native-surface") })).toHaveCount(1);
  const reads = () => page.evaluate(() => (window as any).__nativeSftpTest.calls.filter((call: any) => ["recoveries", "treeRecoveries"].includes(call.args.command?.operation)).length);
  const before = await reads();
  await page.clock.runFor(7000);
  expect(await reads()).toBe(before);
  await page.evaluate(() => { (window as any).__nativeSftpTest.controls.busyRecovery = false; });
  await show(page);
  await expect.poll(reads).toBeGreaterThan(before);
  await expect(page.getByRole("region", { name: "SFTP 中断传输", exact: true })).toBeVisible();
  await expect(page.getByText("当前没有普通文件恢复资料。", { exact: true })).toBeVisible();
});
