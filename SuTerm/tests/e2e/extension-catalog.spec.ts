import { expect, test } from "@playwright/test";
import { chooseTerminalAction, installSshMock, setConnectionPanelOpen, sshCalls } from "./ssh-fixture";

test("extension catalog previews and installs local commands without sending SSH input", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  const host = { id: "extension-fixture", name: "扩展测试主机", address: "192.0.2.24", port: 22, user: "test", group: "测试", note: "" };
  await page.evaluate(value => localStorage.setItem("suterm.hosts.v1", JSON.stringify([value])), host);
  await page.reload();
  await setConnectionPanelOpen(page, true);
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  const sshWritesBefore = (await sshCalls(page, "ssh_write")).length;
  await chooseTerminalAction(page, "扩展市场");
  const catalog = page.getByRole("dialog", { name: "扩展市场", exact: true });
  const builtin = catalog.getByRole("region", { name: "Linux 诊断", exact: true });
  await builtin.getByRole("button", { name: "预览 4 条命令", exact: true }).click();
  await expect(builtin).toContainText("ss -lnt");
  await builtin.getByRole("button", { name: "安装", exact: true }).click();
  await expect(builtin.getByText("已安装", { exact: true })).toBeVisible();

  await catalog.getByRole("button", { name: "导入本地 JSON 扩展", exact: true }).click();
  await catalog.getByLabel("扩展 JSON 文件", { exact: true }).setInputFiles({
    name: "test-extension.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
      version: 1, id: "fixture-local", name: "本地终端指令", description: "测试", commands: [
        { id: "term", name: "终端类型", description: "读取 TERM", template: "printenv TERM" },
      ],
    })),
  });
  const preview = catalog.getByRole("region", { name: "本地扩展预览", exact: true });
  await expect(preview).toContainText("printenv TERM");
  await preview.getByRole("button", { name: "导入预览中的命令", exact: true }).click();
  await expect(catalog.getByRole("region", { name: "已导入的本地扩展", exact: true })).toContainText("本地终端指令");

  await page.evaluate(() => {
    const key = "suterm.commands.v1", oldValue = localStorage.getItem(key)!;
    const draft = JSON.parse(oldValue);
    const customized = draft.commands.find((command: { template: string }) => command.template === "ss -lnt");
    customized.template = "ss -lntp";
    const newValue = JSON.stringify(draft);
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  });
  await expect(builtin).toContainText("已自定义 1 条");
  await builtin.getByRole("button", { name: "移除原始命令", exact: true }).click();
  await expect(builtin.getByText("已安装 1/4", { exact: true })).toBeVisible();
  await catalog.getByRole("button", { name: "关闭", exact: true }).click();
  await chooseTerminalAction(page, "编辑命令");
  const editor = page.getByRole("dialog", { name: "编辑命令", exact: true });
  await editor.getByRole("textbox", { name: "命令内容", exact: true }).fill("printenv");
  await expect(editor.getByRole("button", { name: "printenv TERM", exact: true })).toBeVisible();
  await editor.getByRole("textbox", { name: "命令内容", exact: true }).fill("ss");
  await expect(editor.getByRole("button", { name: "ss -lntp", exact: true })).toBeVisible();
  expect((await sshCalls(page, "ssh_write")).length).toBe(sshWritesBefore);
});
