import { expect, test } from "@playwright/test";
import { activeBackendId, chooseTerminalAction, installSshMock, outputSsh, sshCalls } from "./ssh-fixture";

const host = { id: "assistant-fixture", name: "助手测试主机", address: "192.0.2.42", user: "tester",
  port: 22, group: "测试", note: "" };

test("shares only an explicitly previewed terminal excerpt and shows replies as text", async ({ page }) => {
  await installSshMock(page);
  await page.addInitScript(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), host);
  await page.goto("/");
  await page.evaluate(() => {
    const globals = window as typeof window & { __TAURI_INTERNALS__: { invoke(command: string, args: unknown): Promise<unknown> };
      __assistantCalls: unknown[] };
    const invoke = globals.__TAURI_INTERNALS__.invoke;
    globals.__assistantCalls = [];
    globals.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "assistant_chat_complete") return invoke(command, args);
      globals.__assistantCalls.push(args);
      return globals.__assistantCalls.length === 2 ? "仅属于摘要的一次回复" : "<img src=fixture-inert>文字回复";
    };
  });
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).first().click();
  const active = await activeBackendId(page);
  await outputSsh(page, active, "\r\nTERMINAL-FIXTURE-PRIVATE\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("TERMINAL-FIXTURE-PRIVATE");
  await chooseTerminalAction(page, "AI 助手");
  const dialog = page.getByRole("dialog", { name: "AI 助手", exact: true });
  await expect(dialog).toBeVisible();
  const calls = () => page.evaluate(() => (window as any).__assistantCalls);
  expect(await calls()).toHaveLength(0);
  await expect(dialog.getByLabel("发送前核对终端摘要", { exact: true })).toHaveCount(0);

  await dialog.getByLabel("Chat Completions 网址", { exact: true }).fill("https://assistant.example.test/v1/chat/completions");
  await expect(dialog.getByText("发送目标 assistant.example.test", { exact: true })).toBeVisible();
  await dialog.getByLabel("模型名称", { exact: true }).fill("fixture-model");
  await dialog.getByLabel("API 密钥（可选）", { exact: true }).fill("synthetic-credential");
  const question = dialog.getByLabel("要发送的问题", { exact: true });
  const send = dialog.getByRole("button", { name: "发送给助手", exact: true });
  await question.fill("普通问题");
  await dialog.getByLabel("模型名称", { exact: true }).press("Enter");
  expect(await calls()).toHaveLength(0);
  await send.click();
  await expect(dialog.getByRole("log", { name: "助手对话" })).toContainText("<img src=fixture-inert>文字回复");
  await expect(dialog.locator("img")).toHaveCount(0);
  expect((await calls())[0].request.messages).toEqual([{ role: "user", content: "普通问题" }]);

  await dialog.getByRole("button", { name: "读取终端摘要", exact: true }).click();
  const summary = dialog.getByLabel("发送前核对终端摘要", { exact: true });
  await expect(summary).toHaveValue(/TERMINAL-FIXTURE-PRIVATE/u);
  expect(await calls()).toHaveLength(1);
  await summary.fill("明确同意共享的编辑摘录");
  await question.fill("摘录问题");
  await send.click();
  await expect(dialog.getByRole("log", { name: "助手对话" })).toContainText("仅属于摘要的一次回复");
  const second = (await calls())[1].request.messages;
  expect(second.at(-1).content).toContain("明确同意共享的编辑摘录");
  expect(JSON.stringify(second)).not.toContain("TERMINAL-FIXTURE-PRIVATE");

  await question.fill("后续问题");
  await send.click();
  await expect.poll(async () => (await calls()).length).toBe(3);
  const third = (await calls())[2].request.messages;
  expect(third.map((entry: { role: string }) => entry.role)).toEqual(["user", "assistant", "user"]);
  expect(JSON.stringify(third)).not.toContain("编辑摘录");
  expect(JSON.stringify(third)).not.toContain("仅属于摘要的一次回复");
  await dialog.getByLabel("API 密钥（可选）", { exact: true }).evaluate((field: HTMLInputElement) => {
    field.value = "alternate-key-without-change-event";
  });
  await question.fill("新账户问题");
  await send.click();
  await expect.poll(async () => (await calls()).length).toBe(4);
  expect((await calls())[3].request.messages).toEqual([{ role: "user", content: "新账户问题" }]);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await chooseTerminalAction(page, "AI 助手");
  await expect(dialog.getByLabel("API 密钥（可选）", { exact: true })).toHaveValue("");
});
