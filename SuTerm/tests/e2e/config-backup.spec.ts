import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { decryptHostBackup, encryptHostBackup } from "../../src/config-backup";
import { chooseApplicationAction, installSshMock } from "./ssh-fixture";

const host = { id: "backup-example", name: "备份测试主机", address: "192.0.2.41", user: "tester",
  port: 2222, group: "备份测试", tags: ["标签"], note: "测试说明" };
const storageKey = "suterm.hosts.v1";
const passphrase = "local fixture passphrase";

async function openBackup(page: Page, action = "导出主机资料") {
  await chooseApplicationAction(page, "备份与迁移");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await settings.getByRole("button", { name: action, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "连接备份与迁移", exact: true });
  await expect(settings).toHaveCount(0);
  await expect(dialog).toBeVisible();
  return dialog;
}

test("finds backup in settings search and returns keyboard focus to the settings button", async ({ page }) => {
  await page.goto("/");
  const settingsButton = page.getByRole("button", { name: "应用设置", exact: true });
  await settingsButton.press("Enter");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  const search = settings.getByRole("textbox", { name: "搜索设置", exact: true });
  for (const [query, action] of [
    ["连接备份与迁移", "导出主机资料"],
    ["全量备份与恢复", "导出全量备份"],
    ["备份", "导出全量备份"],
  ]) {
    await search.fill(query);
    await search.press("Enter");
    await expect(settings.getByRole("button", { name: action, exact: true })).toBeFocused();
  }
  await page.keyboard.press("Enter");
  const backup = page.getByRole("dialog", { name: "连接备份与迁移", exact: true });
  await expect(settings).toHaveCount(0);
  await expect(backup).toBeFocused();
  await expect(backup.getByRole("tab", { selected: true })).toHaveText("全量备份");
  await page.keyboard.press("Escape");
  await expect(backup).toHaveCount(0);
  await expect(settingsButton).toBeFocused();
});

test("opens both backup scopes from Alt+F10 and returns focus to the launcher", async ({ page }) => {
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "工作台命令", exact: true });
  for (const [query, tab] of [["连接备份与迁移", "仅主机导出"], ["全量备份与恢复", "全量备份"]]) {
    await trigger.press("Alt+F10");
    const picker = page.getByRole("dialog", { name: "工作台命令", exact: true });
    await picker.getByRole("combobox").fill(query);
    await page.keyboard.press("Enter");
    const backup = page.getByRole("dialog", { name: "连接备份与迁移", exact: true });
    await expect(picker).toHaveCount(0);
    await expect(backup).toBeFocused();
    await expect(backup.getByRole("tab", { selected: true })).toHaveText(tab);
    await page.keyboard.press("Escape");
    await expect(backup).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
});

test("keeps all six tabs fully visible without changing width at minimum window size", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await page.goto("/");
  const dialog = await openBackup(page);
  const tabs = dialog.getByRole("tab");
  await expect(tabs).toHaveText(["全量备份", "全量恢复", "仅主机导出", "仅主机恢复", "迁移连接", "WebDAV 同步"]);
  const width = () => dialog.evaluate(node => getComputedStyle(node).width);
  const initialWidth = await width();
  for (const tab of await tabs.all()) {
    await expect(tab).toBeInViewport({ ratio: 1 });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    expect(await width()).toBe(initialWidth);
    expect(await dialog.getByRole("tablist").evaluate(list => list.scrollWidth <= list.clientWidth)).toBe(true);
    expect(await tabs.evaluateAll(items => items.every(tab => tab.scrollWidth <= tab.clientWidth))).toBe(true);
  }
});

test("encrypts a portable file and adds restored hosts only after approval", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(({ storageKey, host }) => localStorage.setItem(storageKey, JSON.stringify([host])), { storageKey, host });
  await page.reload();
  let dialog = await openBackup(page);
  await dialog.getByLabel("备份口令", { exact: true }).fill(passphrase);
  await dialog.getByLabel("确认备份口令", { exact: true }).fill(passphrase);
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "加密并下载", exact: true }).click();
  const download = await pending;
  const encrypted = await readFile(await download.path());
  expect(encrypted.toString("utf8")).not.toContain(host.address);
  expect(encrypted.toString("utf8")).not.toContain(passphrase);

  await page.evaluate(key => localStorage.removeItem(key), storageKey);
  await page.reload();
  dialog = await openBackup(page, "恢复主机资料");
  await expect(dialog.getByRole("tab", { selected: true })).toHaveText("仅主机恢复");
  await dialog.getByLabel("加密备份文件", { exact: true }).setInputFiles({
    name: download.suggestedFilename(), mimeType: "application/json", buffer: encrypted,
  });
  await dialog.getByLabel("备份口令", { exact: true }).fill(passphrase);
  await dialog.getByRole("button", { name: "解密并预览", exact: true }).click();
  await expect(dialog.getByText("可新增 1 台，跳过 0 台。", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/备份测试主机 · tester@192\.0\.2\.41/u)).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(null);

  await dialog.getByRole("button", { name: "确认新增主机", exact: true }).click();
  await expect(dialog.getByText("已导入 1 台主机。", { exact: true })).toBeVisible();
  const [saved] = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), storageKey);
  expect(saved.id).not.toBe(host.id);
  expect({ ...saved, id: host.id }).toEqual(host);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("article", { name: host.name, exact: true })).toBeVisible();
});

test("migrates allowlisted PuTTY connection fields after preview approval", async ({ page }) => {
  await page.goto("/");
  const dialog = await openBackup(page, "从 PuTTY / CSV 迁移");
  await expect(dialog.getByRole("tab", { selected: true })).toHaveText("迁移连接");
  const file = ["Windows Registry Editor Version 5.00", "",
    "[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\Test%20session]",
    '"HostName"="putty.example.test"', '"UserName"="alice"', '"PortNumber"=dword:000008ae',
    '"ProxyPassword"="private-proxy-password"', '"RemoteCommand"="hidden-command"', "",
  ].join("\r\n");
  await dialog.getByLabel("连接迁移文件", { exact: true }).setInputFiles({
    name: "sessions.reg", mimeType: "application/octet-stream", buffer: Buffer.from(file),
  });
  await dialog.getByRole("button", { name: "读取并预览", exact: true }).click();
  await expect(dialog.getByText("Test session · alice@putty.example.test · 2222", { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("private-proxy-password");
  await expect(dialog).not.toContainText("hidden-command");
  expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(null);

  await dialog.getByRole("button", { name: "确认新增主机", exact: true }).click();
  await expect(dialog.getByText("已导入 1 台主机。", { exact: true })).toBeVisible();
  const raw = await page.evaluate(key => localStorage.getItem(key), storageKey);
  expect(raw).not.toContain("private-proxy-password");
  expect(raw).not.toContain("hidden-command");
  const [host] = JSON.parse(raw!);
  expect(host).toMatchObject({ name: "Test session", address: "putty.example.test", user: "alice", port: 2222, group: "PuTTY" });
});

test("WebDAV compares an encrypted remote file and publishes additions with the observed ETag", async ({ page }) => {
  const cloudOnly = { ...host, id: "cloud-only", name: "远端独有主机", address: "192.0.2.50" };
  const ciphertext = await encryptHostBackup([cloudOnly], passphrase);
  await installSshMock(page);
  await page.addInitScript(({ initial, key }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify([initial]));
  }, { initial: host, key: storageKey });
  await page.goto("/");
  await page.evaluate(encrypted => {
    const globals = window as typeof window & { __TAURI_INTERNALS__: { invoke(command: string, args: unknown): Promise<unknown> };
      __webdavCalls: { command: string; args: unknown }[] };
    const invoke = globals.__TAURI_INTERNALS__.invoke;
    globals.__webdavCalls = [];
    globals.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === "config_webdav_fetch") {
        globals.__webdavCalls.push({ command, args });
        return { kind: "present", data: encrypted, etag: '"observed"' };
      }
      if (command === "config_webdav_publish") {
        globals.__webdavCalls.push({ command, args });
        return null;
      }
      return invoke(command, args);
    };
  }, ciphertext);
  const dialog = await openBackup(page, "WebDAV 主机同步");
  await expect(dialog.getByRole("tab", { selected: true })).toHaveText("WebDAV 同步");
  await dialog.getByLabel("WebDAV 备份文件网址", { exact: true }).fill("https://dav.example.test/backup.json");
  await dialog.getByLabel("WebDAV 用户名（可选）", { exact: true }).fill("fixture-user");
  await dialog.getByLabel("WebDAV 口令（可选）", { exact: true }).fill("fixture-webdav-password");
  await dialog.getByLabel("加密备份口令", { exact: true }).fill(passphrase);
  await dialog.getByRole("button", { name: "读取并比较", exact: true }).click();
  await expect(dialog.getByText("导入本机 1 台，跳过 0 台。", { exact: true })).toBeVisible();
  await expect(dialog.getByText("发布至 WebDAV 1 台，保留远端已有资料。", { exact: true })).toBeVisible();
  const cloudCalls = () => page.evaluate(() => (window as any).__webdavCalls);
  expect((await cloudCalls()).map((record: { command: string }) => record.command)).toEqual(["config_webdav_fetch"]);

  const footer = dialog.getByRole("group", { name: "备份与迁移操作" });
  await expect(footer.getByRole("button")).toHaveText(["重新选择或读取", "关闭"]);
  const pull = dialog.getByRole("region", { name: "导入本机" });
  const push = dialog.getByRole("region", { name: "发布至 WebDAV" });
  await pull.getByRole("button", { name: "确认导入本机" }).click();
  await expect(dialog.getByText("已从 WebDAV 导入 1 台主机。", { exact: true })).toBeVisible();
  await push.getByRole("button", { name: "确认发布至 WebDAV" }).click();
  await expect(dialog.getByText("已向 WebDAV 发布 1 台新增主机。", { exact: true })).toBeVisible();
  const records = await cloudCalls();
  expect(records).toHaveLength(2);
  expect(records[1].args.precondition).toEqual({ kind: "existing", etag: '"observed"' });
  expect(records[1].args.endpoint.url).toBe("https://dav.example.test/backup.json");
  expect(records[1].args.data).not.toContain(passphrase);
  expect(await decryptHostBackup(records[1].args.data, passphrase)).toEqual([cloudOnly, host]);
  const local = await page.evaluate(key => localStorage.getItem(key), storageKey);
  expect(local).not.toContain(passphrase);
  expect(local).not.toContain("fixture-webdav-password");
  expect(JSON.parse(local!).map((entry: { address: string }) => entry.address)).toEqual([host.address, cloudOnly.address]);
  await footer.getByRole("button", { name: "重新选择或读取" }).click();
  await expect(dialog.getByLabel("WebDAV 备份文件网址")).toHaveValue("");
  await expect(footer.getByRole("button", { name: "读取并比较" })).toBeVisible();
  await expect(push).toHaveCount(0);
});
