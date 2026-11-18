import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { activeBackendId, installSshMock, outputSsh, setConnectionPanelOpen, sshCalls, chooseTerminalAction } from "./ssh-fixture";

const storageKey = "suterm.hosts.v1";
const host = {
  id: "test-host",
  name: "original-host",
  address: "192.0.2.12",
  port: 22,
  user: "original-user",
  group: "开发环境",
  note: "Isolated regression fixture",
};

async function seed(page: Page, raw = JSON.stringify([host])) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), {
    key: storageKey,
    raw,
  });
  await page.reload();
}

async function savedRaw(page: Page) {
  return page.evaluate((key) => localStorage.getItem(key), storageKey);
}

async function importRepair(page: Page, raw = JSON.stringify([host])) {
  await page.getByLabel("导入修复存档", { exact: true }).setInputFiles({
    name: "repaired-hosts.json",
    mimeType: "application/json",
    buffer: Buffer.from(raw, "utf8"),
  });
}

async function deferRepairReads(page: Page) {
  await page.evaluate(() => {
    const read = File.prototype.text;
    const pending = new Map<string, { resolve: () => Promise<void>; reject: () => void }>();
    File.prototype.text = function () {
      const file = this;
      return new Promise<string>((resolve, reject) => {
        pending.set(file.name, {
          resolve: async () => { resolve(await read.call(file)); },
          reject: () => reject(new Error("Synthetic file read failure")),
        });
      });
    };
    Object.assign(window, {
      async finishRepairRead(name: string, fail: boolean) {
        const request = pending.get(name);
        if (!request) throw new Error(`No pending read for ${name}`);
        pending.delete(name);
        await request[fail ? "reject" : "resolve"]();
        await new Promise(requestAnimationFrame);
      },
    });
  });
}

async function selectDeferredRepair(page: Page, name: string, raw: string) {
  await page.getByLabel("导入修复存档", { exact: true }).setInputFiles({
    name,
    mimeType: "application/json",
    buffer: Buffer.from(raw, "utf8"),
  });
  await expect(page.getByRole("status").filter({ hasText: "正在读取修复文件" })).toContainText(name);
}

async function finishRepairRead(page: Page, name: string, fail = false) {
  await page.evaluate(({ name, fail }) => {
    return (window as typeof window & { finishRepairRead: (name: string, fail: boolean) => Promise<void> })
      .finishRepairRead(name, fail);
  }, { name, fail });
}

async function recoveryCopies(page: Page) {
  return page.evaluate((key) => Object.keys(localStorage)
    .filter((item) => item.startsWith(`${key}.recovery.`))
    .map((item) => localStorage.getItem(item)), storageKey);
}

async function editHost(page: Page, name = host.name) {
  const menu = page.getByRole("button", { name: `${name} 操作`, exact: true });
  if (await menu.isVisible()) {
    await menu.click();
    await page.getByRole("menuitem", { name: "编辑连接", exact: true }).click();
  } else {
    await page.getByRole("button", { name: `编辑 ${name}`, exact: true }).click();
  }
  return page.getByRole("dialog", { name: "编辑连接", exact: true });
}

async function save(dialog: Locator) {
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).not.toBeVisible();
}

async function showTerminal(page: Page) {
  await setConnectionPanelOpen(page, false);
}

test("mixed invalid records can be exported and restored from a repair file with the original backed up", async ({ page }) => {
  const raw = JSON.stringify([host, { ...host, id: "broken-host", port: "22" }], null, 2);
  await seed(page, raw);
  await expect(page.getByText("主机配置需要处理", { exact: true })).toBeVisible();
  expect(await savedRaw(page)).toBe(raw);
  await expect(page.getByRole("article", { name: "mesh-dev", exact: true })).toHaveCount(0);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出原始存档", exact: true }).click();
  const download = await downloadPromise;
  const downloadedPath = await download.path();
  expect(downloadedPath).not.toBeNull();
  expect(await readFile(downloadedPath!, "utf8")).toBe(raw);
  expect(await savedRaw(page)).toBe(raw);

  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(page.getByText("主机配置需要处理", { exact: true })).toBeVisible();
  expect(await savedRaw(page)).toBe(raw);

  await expect(page.getByRole("button", { name: "导入修复存档", exact: true })).toBeVisible();
  await importRepair(page);
  const dialog = page.getByRole("dialog", { name: "恢复主机配置", exact: true });
  await expect(dialog).toBeVisible();
  expect(await savedRaw(page)).toBe(raw);
  expect(await recoveryCopies(page)).toEqual([]);
  await dialog.getByRole("button", { name: "确认恢复", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText("主机配置需要处理", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("article", { name: host.name, exact: true })).toBeVisible();
  expect(JSON.parse((await savedRaw(page))!)).toEqual([host]);
  expect(await recoveryCopies(page)).toEqual([raw]);
  await page.reload();
  await expect(page.getByRole("article", { name: host.name, exact: true })).toBeVisible();
  expect(await recoveryCopies(page)).toEqual([raw]);
});

test("an invalid repair file is rejected without replacing or backing up the original", async ({ page }) => {
  const raw = "{ malformed original";
  await seed(page, raw);
  await importRepair(page, JSON.stringify([{ ...host, port: "22" }]));
  await expect(page.getByText("修复文件不是有效的主机列表", { exact: false })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "恢复主机配置", exact: true })).toHaveCount(0);
  expect(await savedRaw(page)).toBe(raw);
  expect(await recoveryCopies(page)).toEqual([]);
});

for (const oldReadFails of [false, true]) {
  test(`only the latest repair file is confirmed when an older read ${oldReadFails ? "fails" : "succeeds"} later`, async ({ page }) => {
    const original = "{ original malformed archive";
    const latest = { ...host, name: "latest-repair-host", address: "198.51.100.57" };
    await seed(page, original);
    await deferRepairReads(page);
    await selectDeferredRepair(page, "older.json", JSON.stringify([host]));
    await selectDeferredRepair(page, "latest.json", JSON.stringify([latest]));
    await finishRepairRead(page, "latest.json");
    const dialog = page.getByRole("dialog", { name: "恢复主机配置", exact: true });
    await expect(dialog).toContainText("latest.json");
    await expect(dialog.getByRole("list", { name: "待恢复主机", exact: true }))
      .toContainText(`${latest.name} · ${latest.user}@${latest.address}:${latest.port}`);
    await finishRepairRead(page, "older.json", oldReadFails);
    await expect(dialog).toContainText("latest.json");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await dialog.getByRole("button", { name: "确认恢复", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    expect(JSON.parse((await savedRaw(page))!)).toEqual([latest]);
    expect(await recoveryCopies(page)).toEqual([original]);
  });
}

test("canceling a repair confirmation or pending read invalidates every older file read", async ({ page }) => {
  const original = "{ original malformed archive";
  await seed(page, original);
  await deferRepairReads(page);
  await selectDeferredRepair(page, "older.json", JSON.stringify([host]));
  await selectDeferredRepair(page, "latest.json", JSON.stringify([host]));
  await finishRepairRead(page, "latest.json");
  const dialog = page.getByRole("dialog", { name: "恢复主机配置", exact: true });
  await expect(dialog).toContainText("latest.json");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await finishRepairRead(page, "older.json");
  await expect(dialog).not.toBeVisible();

  await selectDeferredRepair(page, "canceled.json", JSON.stringify([host]));
  await page.getByRole("button", { name: "取消读取", exact: true }).click();
  await finishRepairRead(page, "canceled.json", true);
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText("无法读取修复文件", { exact: false })).toHaveCount(0);
  expect(await savedRaw(page)).toBe(original);
  expect(await recoveryCopies(page)).toEqual([]);
});

test("a completed restore ignores a still-pending older file read", async ({ page }) => {
  const original = "{ original malformed archive";
  const latest = { ...host, name: "completed-repair-host" };
  await seed(page, original);
  await deferRepairReads(page);
  await selectDeferredRepair(page, "older.json", JSON.stringify([host]));
  await selectDeferredRepair(page, "latest.json", JSON.stringify([latest]));
  await finishRepairRead(page, "latest.json");
  const dialog = page.getByRole("dialog", { name: "恢复主机配置", exact: true });
  await dialog.getByRole("button", { name: "确认恢复", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await finishRepairRead(page, "older.json");
  await expect(dialog).not.toBeVisible();
  expect(JSON.parse((await savedRaw(page))!)).toEqual([latest]);
  expect(await recoveryCopies(page)).toEqual([original]);
});

test("an invalid latest repair file cannot be replaced by an older successful read", async ({ page }) => {
  const original = "{ original malformed archive";
  await seed(page, original);
  await deferRepairReads(page);
  await selectDeferredRepair(page, "older.json", JSON.stringify([host]));
  await selectDeferredRepair(page, "latest-invalid.json", "{ invalid repair");
  await finishRepairRead(page, "latest-invalid.json");
  await expect(page.getByText("修复文件不是有效的主机列表，原始存档未改动。", { exact: true })).toBeVisible();
  await finishRepairRead(page, "older.json");
  await expect(page.getByRole("dialog", { name: "恢复主机配置", exact: true })).toHaveCount(0);
  await expect(page.getByText("修复文件不是有效的主机列表，原始存档未改动。", { exact: true })).toBeVisible();
  expect(await savedRaw(page)).toBe(original);
  expect(await recoveryCopies(page)).toEqual([]);
});

test("restoring a repair file refuses to overwrite an archive changed by another tab", async ({ page, context }) => {
  const original = "{ original malformed archive";
  await seed(page, original);
  await importRepair(page);
  const dialog = page.getByRole("dialog", { name: "恢复主机配置", exact: true });
  await expect(dialog).toBeVisible();
  const other = await context.newPage();
  await other.goto("/");
  const newer = "{ newer malformed archive from another tab";
  await other.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: storageKey,
    value: newer,
  });
  await dialog.getByRole("button", { name: "确认恢复", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("存档已在其他窗口改变，恢复未执行");
  await expect(dialog).toBeVisible();
  expect(await savedRaw(page)).toBe(newer);
  expect(await recoveryCopies(page)).toEqual([]);
});

test("an unavailable read never seeds or overwrites host storage", async ({ page }) => {
  await page.addInitScript((key) => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name === key) throw new DOMException("Synthetic read denial", "SecurityError");
      return original.call(this, name);
    };
  }, storageKey);
  await page.goto("/");
  await expect(page.getByText("主机配置需要处理", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "重新读取", exact: true })).toBeVisible();
  expect(await page.evaluate((key) => Object.prototype.hasOwnProperty.call(localStorage, key), storageKey)).toBe(false);
});

test("a failed write keeps the draft, reports no success, and can be retried", async ({ page }) => {
  await seed(page);
  const before = await savedRaw(page);
  await page.evaluate((key) => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && sessionStorage.getItem("deny-host-save") === "yes") {
        throw new DOMException("Synthetic quota failure", "QuotaExceededError");
      }
      return original.call(this, name, value);
    };
    sessionStorage.setItem("deny-host-save", "yes");
  }, storageKey);
  const dialog = await editHost(page);
  await dialog.getByLabel("主机地址", { exact: true }).fill("192.0.2.77");
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog.getByText("连接尚未保存", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("主机地址", { exact: true })).toHaveValue("192.0.2.77");
  await expect(page.getByText("连接配置已保存", { exact: true })).toHaveCount(0);
  expect(await savedRaw(page)).toBe(before);

  await page.evaluate(() => sessionStorage.removeItem("deny-host-save"));
  await save(dialog);
  await expect(page.getByText("连接配置已保存", { exact: true })).toBeVisible();
  expect(JSON.parse((await savedRaw(page))!)[0].address).toBe("192.0.2.77");
  await page.reload();
  await expect(page.getByRole("article", { name: host.name, exact: true })).toContainText("192.0.2.77");
});

test("an older tab edits by identity without dropping a host added by another tab", async ({ page, context }) => {
  await seed(page);
  const oldDialog = await editHost(page);
  await oldDialog.getByLabel("主机地址", { exact: true }).fill("192.0.2.77");
  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: "新建连接", exact: true }).click();
  const newDialog = other.getByRole("dialog", { name: "新建连接", exact: true });
  await newDialog.getByLabel("连接名称", { exact: true }).fill("added-in-other-tab");
  await newDialog.getByLabel("主机地址", { exact: true }).fill("198.51.100.45");
  await save(newDialog);
  await save(oldDialog);
  await expect(other.getByRole("article", { name: host.name, exact: true })).toContainText("192.0.2.77");
  await expect(page.getByRole("article", { name: "added-in-other-tab", exact: true })).toBeVisible();
  const saved = JSON.parse((await savedRaw(page))!);
  expect(saved).toHaveLength(2);
  expect(saved.find((item: typeof host) => item.id === host.id).address).toBe("192.0.2.77");
  expect(saved.find((item: typeof host) => item.name === "added-in-other-tab").address).toBe("198.51.100.45");
});

test("simultaneous tabs preserve edits to different host identities", async ({ page, context }) => {
  const second = { ...host, id: "second-host", name: "second-host", address: "198.51.100.22" };
  await seed(page, JSON.stringify([host, second]));
  const other = await context.newPage();
  await other.goto("/");
  const firstDialog = await editHost(page);
  const secondDialog = await editHost(other, second.name);
  await firstDialog.getByLabel("备注", { exact: true }).fill("first parallel edit");
  await secondDialog.getByLabel("备注", { exact: true }).fill("second parallel edit");
  await Promise.all([save(firstDialog), save(secondDialog)]);
  const saved = JSON.parse((await savedRaw(page))!);
  expect(saved.find((item: typeof host) => item.id === host.id).note).toBe("first parallel edit");
  expect(saved.find((item: typeof host) => item.id === second.id).note).toBe("second parallel edit");
});

test("same-host conflict keeps the losing draft until the user loads the current version", async ({ page, context }) => {
  await seed(page);
  const other = await context.newPage();
  await other.goto("/");
  const oldDialog = await editHost(page);
  const newDialog = await editHost(other);
  await oldDialog.getByLabel("主机地址", { exact: true }).fill("192.0.2.66");
  await newDialog.getByLabel("主机地址", { exact: true }).fill("192.0.2.77");
  await save(newDialog);
  await oldDialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(oldDialog.getByText("连接尚未保存", { exact: true })).toBeVisible();
  await expect(oldDialog.getByLabel("主机地址", { exact: true })).toHaveValue("192.0.2.66");
  await expect(page.getByText("连接配置已保存", { exact: true })).toHaveCount(0);
  expect(JSON.parse((await savedRaw(page))!)[0].address).toBe("192.0.2.77");
  await oldDialog.getByRole("button", { name: "载入最新配置", exact: true }).click();
  await expect(oldDialog.getByLabel("主机地址", { exact: true })).toHaveValue("192.0.2.77");
  await oldDialog.getByLabel("备注", { exact: true }).fill("edit after resolving conflict");
  await save(oldDialog);
  expect(JSON.parse((await savedRaw(page))!)[0]).toMatchObject({ address: "192.0.2.77", note: "edit after resolving conflict" });
});

test("a running session retains its connection snapshot and new sessions use saved authentication", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  const originalId = await activeBackendId(page);
  await setConnectionPanelOpen(page, true);
  const dialog = await editHost(page);
  await dialog.getByLabel("连接名称", { exact: true }).fill("updated-host");
  await dialog.getByLabel("主机地址", { exact: true }).fill("192.0.2.77");
  await dialog.getByLabel("用户名", { exact: true }).fill("updated-user");
  await dialog.getByLabel("端口", { exact: true }).fill("2202");
  await dialog.getByRole("combobox", { name: "认证方式", exact: true }).click();
  await page.getByRole("option", { name: "专用密钥", exact: true }).click();
  await dialog.getByLabel("专用私钥路径", { exact: true }).fill("C:\\fixture-user\\.ssh\\server-specific");
  await save(dialog);
  await showTerminal(page);
  expect((await sshCalls(page, "ssh_connect")).find(call => call.args.sessionId === originalId)!.args.host)
    .toMatchObject({ address: "192.0.2.12", user: "original-user", port: 22 });
  expect((await sshCalls(page, "ssh_connect")).at(-1)!.args.sessionId).toBe(originalId);
  await chooseTerminalAction(page, "打开新的 SSH 会话");
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)!.args.host).toMatchObject({
    address: "192.0.2.77", user: "updated-user", port: 2202,
    auth: "dedicated", keyPath: "C:\\fixture-user\\.ssh\\server-specific",
  });
});

test("a newly created split pane reads the latest host configuration", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await setConnectionPanelOpen(page, true);
  const dialog = await editHost(page);
  await dialog.getByLabel("连接名称", { exact: true }).fill("split-host");
  await dialog.getByLabel("用户名", { exact: true }).fill("split-user");
  await save(dialog);
  await showTerminal(page);
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
  await expect(page.getByRole("region", { name: "original-host 终端面板", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "split-host 终端面板", exact: true })).toBeVisible();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)!.args.host.user).toBe("split-user");
});

for (const reconnectFrom of ["details", "overlay"] as const) {
  test(`reconnecting from ${reconnectFrom} preserves output and uses a fresh backend session with updated configuration`, async ({ page }) => {
    await seed(page);
    await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
    const originalId = await activeBackendId(page);
    await outputSsh(page, originalId, "\r\nBUFFER_SURVIVES\r\n");
    await chooseTerminalAction(page, "连接信息");
    let details = page.getByRole("dialog", { name: "连接信息", exact: true });
    await details.getByRole("button", { name: "断开连接", exact: true }).click();
    await details.getByRole("button", { name: "编辑配置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "编辑连接", exact: true });
    await dialog.getByLabel("连接名称", { exact: true }).fill("reconnected-host");
    await dialog.getByLabel("主机地址", { exact: true }).fill("192.0.2.88");
    await dialog.getByLabel("用户名", { exact: true }).fill("reconnected-user");
    await dialog.getByLabel("端口", { exact: true }).fill("2222");
    await save(dialog);
    if (reconnectFrom === "details") {
      await chooseTerminalAction(page, "连接信息");
      details = page.getByRole("dialog", { name: "连接信息", exact: true });
      await details.getByRole("button", { name: "重新连接", exact: true }).click();
      await details.getByRole("button", { name: "关闭", exact: true }).click();
    } else {
      await page.locator(".disconnected-overlay").getByRole("button", { name: "重新连接", exact: true }).click();
    }
    await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
    const pane = page.getByRole("region", { name: "reconnected-host 终端面板", exact: true });
    await expect.poll(() => pane.locator(".xterm-rows").innerText()).toContain("BUFFER_SURVIVES");
    await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)!.args.host).toMatchObject({
      address: "192.0.2.88", user: "reconnected-user", port: 2222,
    });
    expect(await activeBackendId(page)).not.toBe(originalId);
    await expect(pane.locator("textarea.xterm-helper-textarea")).toHaveAttribute("aria-label", "reconnected-host SSH 终端");
    expect((await sshCalls(page, "ssh_disconnect")).some(call => call.args.sessionId === originalId)).toBe(true);
  });
}
