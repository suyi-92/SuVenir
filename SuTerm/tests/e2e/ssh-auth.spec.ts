import { expect, test, type Page } from "@playwright/test";
import { chooseHostRowAction, activeBackendId, installSshMock, sshCalls, chooseApplicationAction, chooseTerminalAction } from "./ssh-fixture";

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
  await expect(page.locator(".host-row")).toHaveCount(0);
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
  await chooseApplicationAction(page, "SSH 设置");
  let settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await expect(settings).toContainText("C:\\fixture-user\\.ssh");
  await settings.getByRole("combobox", { name: "检测到的私钥", exact: true }).click();
  await page.getByRole("option", { name: "id_ed25519", exact: true }).click();
  await expect(settings.getByLabel("通用私钥路径", { exact: true })).toHaveValue(commonKey);
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(settings.getByText("SSH 设置已保存", { exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(settings).not.toBeVisible();
  await page.reload();
  await chooseApplicationAction(page, "SSH 设置");
  settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await expect(settings.getByLabel("通用私钥路径", { exact: true })).toHaveValue(commonKey);
  expect(await page.evaluate(() => localStorage.getItem("suterm.ssh.common-key.v1"))).toBe(commonKey);
});

test("common authentication requires a saved identity and passes it to SSH", async ({ page }) => {
  await seed(page, "common");
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.getByText("此主机使用通用密钥，请先在 SSH 设置中保存通用私钥路径。", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "ssh_connect")).toEqual([]);
  await chooseApplicationAction(page, "SSH 设置");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await settings.getByLabel("通用私钥路径", { exact: true }).fill(commonKey);
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(settings.getByText("SSH 设置已保存", { exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await activeBackendId(page);
  expect((await sshCalls(page, "ssh_connect")).at(-1)!.args).toMatchObject({ host: { auth: "common" }, commonKeyPath: commonKey });
});

test("dedicated authentication persists the selected private-key path and uses it for this host", async ({ page }) => {
  await seed(page);
  await chooseHostRowAction(page, host.name, "编辑主机");
  const dialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
  await dialog.getByRole("combobox", { name: "认证方式", exact: true }).click();
  await page.getByRole("option", { name: "专用密钥", exact: true }).click();
  await dialog.getByRole("button", {name:"选择私钥文件",exact:true}).click();
  await expect(dialog.getByLabel("专用私钥路径", { exact: true })).toHaveValue(dedicatedKey);
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!)[0])).toMatchObject({ auth: "dedicated", keyPath: dedicatedKey });
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await activeBackendId(page);
  expect((await sshCalls(page, "ssh_connect")).at(-1)!.args.host).toMatchObject({ auth: "dedicated", keyPath: dedicatedKey });
});

test("saved hosts can clear their local proxy preference before reconnecting", async ({ page }) => {
  await seed(page);
  await chooseHostRowAction(page, host.name, "编辑主机");
  const editor = page.getByRole("dialog", { name: "编辑主机", exact: true });
  const proxy = editor.getByRole("combobox", { name: "SSH 路由", exact: true });
  const save = editor.getByRole("button", { name: "保存连接", exact: true });
  await expect(proxy).toContainText("沿用 SSH 配置");
  await proxy.click();
  await page.getByRole("option", { name: "强制使用本地 7890", exact: true }).click();
  await save.click();
  await expect(editor).toBeHidden();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect"))[0]?.args.host.useLocalProxy).toBe(true);

  await chooseHostRowAction(page, host.name, "编辑主机");
  await expect(proxy).toContainText("强制使用本地 7890");
  await proxy.click();
  await page.getByRole("option", { name: "沿用 SSH 配置", exact: true }).click();
  await save.click();
  await expect(editor).toBeHidden();
  await chooseTerminalAction(page, "连接信息");
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect"))[1]?.args.host.useLocalProxy).toBe(false);
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);
});

test("changing the common identity leaves the running connection intact and applies on reconnect", async ({ page }) => {
  await seed(page, "common");
  await page.evaluate(commonKey => localStorage.setItem("suterm.ssh.common-key.v1", commonKey), commonKey);
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  const originalId = await activeBackendId(page);
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  await chooseApplicationAction(page, "SSH 设置");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await settings.getByLabel("通用私钥路径", { exact: true }).fill(dedicatedKey);
  await settings.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(settings.getByText("SSH 设置已保存", { exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  expect(await activeBackendId(page)).toBe(originalId);
  await chooseTerminalAction(page, "连接信息");
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await details.getByRole("button", { name: "断开连接", exact: true }).click();
  await details.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)!.args.commonKeyPath).toBe(dedicatedKey);
  expect(await activeBackendId(page)).not.toBe(originalId);
});
