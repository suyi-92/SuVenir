import { expect, test, type Page } from "@playwright/test";

async function installOwner(page: Page) {
  await page.route("**/__native-owner-test", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body>Native owner contract fixture</body></html>" }));
  await page.goto("/__native-owner-test");
  await page.evaluate(async () => {
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners = new Map<string, number>();
    const claims = new Map<number, unknown>();
    const replies = new Map<number, any>();
    const calls: Array<{ command: string; args: any }> = [];
    const executed: Array<{ operation: string; args: unknown[] }> = [];
    let callbackId = 0, requestId = 0;
    const session = { ownerEpoch: 7, clientEpoch: 2 };
    const host = { id: "recover-host", name: "恢复原主机", address: "192.0.2.40", port: 22, user: "tester", group: "测试", note: "" };
    const record = { id: "recovery-one", jobId: "old-job", taskId: "old-task", updatedAt: 10, state: "interrupted", active: false, retired: false,
      target: { hostId: host.id, label: host.name, address: host.address, port: host.port, user: host.user, sshAlias: null } };
    const pageData = { records: [record], next: null, issues: [] };
    const context: any = { hosts: [host], commonKeyPath: null, blocked: false, theme: "dark", authHead: null };
    const controls = { holdRead: false, pending: [] as Array<() => void> };
    const connections: any[] = [{ jobId: "current-job", host, ready: true, finalizing: false, job: { id: "current-job", status: "running" }, entries: [], path: "/original", tasks: [] }];
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener(event: string) { listeners.delete(event); } },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback(callback: (event: unknown) => void) { const id = ++callbackId; callbacks.set(id, callback); return id; },
        unregisterCallback(id: number) { callbacks.delete(id); },
        async invoke(command: string, args: any = {}) {
          calls.push({ command, args: structuredClone(args) });
          if (command === "plugin:event|listen") { listeners.set(args.event, args.handler); return args.handler; }
          if (command === "native_sftp_owner_register") return session.ownerEpoch;
          if (command === "native_sftp_owner_status") return session;
          if (command === "native_sftp_owner_claim") { const claim = claims.get(args.id) ?? null; claims.delete(args.id); return claim; }
          if (command === "native_sftp_owner_respond") { replies.set(args.id, args); return; }
          if (command === "sftp_recoveries") { if (controls.holdRead) await new Promise<void>(resolve => controls.pending.push(resolve)); return structuredClone(pageData); }
          if (command === "sftp_tree_recovery_entries") return { recoveryId: args.recoveryId, entries: [], next: null, differences: args.differences };
          return null;
        },
      },
    });
    const { createNativeSftpOwner } = await import("/src/native-sftp-window.ts");
    const manager = {
      getSnapshot: () => connections, subscribe: () => () => {},
      recover: async (...args: unknown[]) => { executed.push({ operation: "recover", args }); },
    };
    const owner = await createNativeSftpOwner({ manager: manager as any, tools: { getSnapshot: () => [], subscribe: () => () => {} } as any,
      getContext: () => context, onPresented: () => {}, onModalChange: () => {} });
    Object.assign(window, { __nativeOwnerTest: { owner, host, context, connections, controls, calls, replies, executed,
      request(operation: string, args: unknown) {
        const id = ++requestId;
        claims.set(id, { session, command: { operation, args } });
        const handler = listeners.get("native-sftp-request");
        if (handler) callbacks.get(handler)?.({ event: "native-sftp-request", id: handler, payload: id });
        return id;
      },
      release: () => controls.pending.shift()?.(),
    } });
  });
}
async function seedRecoveryLease(page: Page) {
  const id = await page.evaluate(() => (window as any).__nativeOwnerTest.request("recoveries", { cursor: 0 }));
  await expect.poll(() => page.evaluate(id => (window as any).__nativeOwnerTest.replies.has(id), id)).toBe(true);
}
async function beginRecovery(page: Page) {
  return page.evaluate(() => {
    const test = (window as any).__nativeOwnerTest; test.controls.holdRead = true;
    return test.request("recover", { jobId: "current-job", hostId: test.host.id, host: test.host, values: ["recovery-one", false, false, null] });
  });
}

test("owner rejects recovery when the saved host is deleted during the authoritative record read", async ({ page }) => {
  await installOwner(page); await seedRecoveryLease(page);
  const id = await beginRecovery(page);
  await expect.poll(() => page.evaluate(() => (window as any).__nativeOwnerTest.controls.pending.length)).toBe(1);
  await page.evaluate(() => { const test = (window as any).__nativeOwnerTest; test.context.hosts = []; test.release(); });
  await expect.poll(() => page.evaluate(id => (window as any).__nativeOwnerTest.replies.has(id), id)).toBe(true);
  expect(await page.evaluate(id => (window as any).__nativeOwnerTest.replies.get(id).error, id)).toContain("恢复记录的目标与当前连接不一致");
  expect(await page.evaluate(() => (window as any).__nativeOwnerTest.executed)).toEqual([]);
});

test("owner allows recovery when only an unrelated progress snapshot is replaced during the read", async ({ page }) => {
  await installOwner(page); await seedRecoveryLease(page);
  const id = await beginRecovery(page);
  await expect.poll(() => page.evaluate(() => (window as any).__nativeOwnerTest.controls.pending.length)).toBe(1);
  await page.evaluate(() => { const test = (window as any).__nativeOwnerTest; test.connections[0] = { ...test.connections[0], tasks: [{ id: "unrelated-task", bytes: 42 }] }; test.release(); });
  await expect.poll(() => page.evaluate(id => (window as any).__nativeOwnerTest.replies.has(id), id)).toBe(true);
  expect(await page.evaluate(id => (window as any).__nativeOwnerTest.replies.get(id).error, id)).toBeNull();
  expect(await page.evaluate(() => (window as any).__nativeOwnerTest.executed)).toEqual([{ operation: "recover", args: ["current-job", "recovery-one", false, false, null] }]);
});

test("owner reads active tree details without requiring a second list snapshot lease", async ({ page }) => {
  await installOwner(page);
  const id = await page.evaluate(() => (window as any).__nativeOwnerTest.request("treeRecoveryEntries", { recoveryId: "active-attempt", cursor: 0, differences: false }));
  await expect.poll(() => page.evaluate(id => (window as any).__nativeOwnerTest.replies.has(id), id)).toBe(true);
  expect(await page.evaluate(id => (window as any).__nativeOwnerTest.replies.get(id).error, id)).toBeNull();
  expect(await page.evaluate(() => (window as any).__nativeOwnerTest.calls.filter((call: any) => call.command === "sftp_tree_recoveries").length)).toBe(0);
  expect(await page.evaluate(() => (window as any).__nativeOwnerTest.calls.filter((call: any) => call.command === "sftp_tree_recovery_entries").length)).toBe(1);
});
