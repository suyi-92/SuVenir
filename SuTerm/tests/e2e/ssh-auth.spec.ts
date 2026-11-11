import { expect, test, type Page } from "@playwright/test";
import { activeBackendId, installSshMock, sshCalls } from "./ssh-fixture";

const host = {
  id: "auth-host", name: "auth-host", address: "192.0.2.61", port: 22,
  user: "tester", group: "开发环境", note: "Synthetic authentication fixture",
};
const commonKey = "C:\\fixture-user\\.ssh\\id_ed25519";
const dedicatedKey = "C:\\fixture-user\\.ssh\\server-specific";

async function seed(page: Page, auth = "default", keyPath?: string) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), { ...host, auth, keyPath });
  await page.reload();
}

test("first use has no sample hosts or automatically opened sessions", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".host-card")).toHaveCount(0);
  await expect(page.locator(".session-tab")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBeNull();
  await expect(page.getByRole("button", { name: "新建连接", exact: true })).toBeVisible();
  await expect(page.getByText("演示环境", { exact: true })).toHaveCount(0);
});

test("browser-only use reports desktop requirement without opening a fake session", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), host);
  await page.reload();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.getByText("请在 SuTerm 桌面应用中建立 SSH 连接。浏览器可管理连接配置。", { exact: true })).toBeVisible();
  await expect(page.locator(".session-tab")).toHaveCount(0);
});

test("desktop scans .ssh by default and saves a detected common identity across reload", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  await expect.poll(async () => (await sshCalls(page, "ssh_environment")).length).toBeGreaterThan(0);
  await page.getByRole("button", { name: "SSH 设置", exact: true }).click();
  let settings = page.getByRole("dialog", { name: "SSH 设置", exact: true });
  await expect(settings).toContainText("C:\\fixture-user\\.ssh");
  await settings.getByRole("combobox", { name: "检测到的私钥", exact: true }).click();
  await page.getByRole("option", { name: "id_ed25519", exact: true }).click();
  await expect(settings.getByLabel("通用私钥路径", { exact: true })).toHaveValue(commonKey);
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(settings).not.toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "SSH 设置", exact: true }).click();
  settings = page.getByRole("dialog", { name: "SSH 设置", exact: true });
  await expect(settings.getByLabel("通用私钥路径", { exact: true })).toHaveValue(commonKey);
  expect(await page.evaluate(() => localStorage.getItem("suterm.ssh.common-key.v1"))).toBe(commonKey);
});

test("common authentication requires a saved identity and passes it to SSH", async ({ page }) => {
  await seed(page, "common");
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.getByText("此主机使用通用密钥，请先在 SSH 设置中保存通用私钥路径。", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "ssh_connect")).toEqual([]);
  await page.getByRole("button", { name: "SSH 设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "SSH 设置", exact: true });
  await settings.getByLabel("通用私钥路径", { exact: true }).fill(commonKey);
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await activeBackendId(page);
  expect((await sshCalls(page, "ssh_connect")).at(-1)!.args).toMatchObject({ host: { auth: "common" }, commonKeyPath: commonKey });
});

test("dedicated authentication persists the selected private-key path and uses it for this host", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: `编辑 ${host.name}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑连接", exact: true });
  await dialog.getByRole("combobox", { name: "认证方式", exact: true }).click();
  await page.getByRole("option", { name: "专用密钥", exact: true }).click();
  await dialog.getByRole("combobox", { name: "检测到的私钥", exact: true }).click();
  await page.getByRole("option", { name: "server-specific", exact: true }).click();
  await expect(dialog.getByLabel("专用私钥路径", { exact: true })).toHaveValue(dedicatedKey);
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!)[0])).toMatchObject({ auth: "dedicated", keyPath: dedicatedKey });
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await activeBackendId(page);
  expect((await sshCalls(page, "ssh_connect")).at(-1)!.args.host).toMatchObject({ auth: "dedicated", keyPath: dedicatedKey });
});

test("changing the common identity leaves the running connection intact and applies on reconnect", async ({ page }) => {
  await seed(page, "common");
  await page.evaluate(commonKey => localStorage.setItem("suterm.ssh.common-key.v1", commonKey), commonKey);
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  const originalId = await activeBackendId(page);
  await expect(page.locator(".terminal-title")).toContainText("已连接");
  await page.getByRole("button", { name: "SSH 设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "SSH 设置", exact: true });
  await settings.getByLabel("通用私钥路径", { exact: true }).fill(dedicatedKey);
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  expect(await activeBackendId(page)).toBe(originalId);
  await page.getByRole("button", { name: "连接信息", exact: true }).click();
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)!.args.commonKeyPath).toBe(dedicatedKey);
  expect(await activeBackendId(page)).not.toBe(originalId);
});
