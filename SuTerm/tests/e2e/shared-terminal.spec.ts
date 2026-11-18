import { expect, test, type Page } from "@playwright/test";
import { activeBackendId, chooseTerminalAction, installSshMock, outputSsh, sshCalls } from "./ssh-fixture";

const host = { id: "shared-entry", name: "Shared entry", address: "192.0.2.207", port: 22, user: "tester", group: "test", note: "Synthetic shared terminal entry" };
async function open(page: Page, template = "printf first\nprintf second", secret = false) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(({ host, template, secret }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("suterm.commands.v1", JSON.stringify({ version: 1, commands: [{ id: "test-command", name: "合成命令", group: "test", description: "", template,
      pinned: false, hostIds: [], hostGroups: [], parameters: secret ? [{ name: "value", label: "临时参数", kind: "secret", required: true }] : [] }] }));
  }, { host, template, secret });
  await page.reload();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.locator(".session-tab-trigger[aria-pressed=true]")).toHaveAttribute("aria-description", /^已连接/u);
  return activeBackendId(page);
}
async function selectCommand(page: Page) {
  await page.getByRole("button", { name: "命令片段", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Shell 与命令", exact: true });
  await dialog.getByRole("button", { name: "合成命令", exact: true }).click();
  return dialog;
}

test("explicit new physical connection rotates the host before opening another terminal", async ({ page }) => {
  const original = await open(page);
  await outputSsh(page, original, "\r\nORIGINAL_TRANSPORT_VIEW\r\n");
  await chooseTerminalAction(page, "新建物理 SSH 连接");
  await expect.poll(async () => (await sshCalls(page, "ssh_shared_new_generation")).length).toBe(1);
  expect((await sshCalls(page, "ssh_shared_new_generation"))[0].args.hostId).toBe(host.id);
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  await expect(page.locator(".terminal-emulator").first()).toContainText("ORIGINAL_TRANSPORT_VIEW");
});

test("multiline fill remains one bracketed edit and Enter is a separate explicit input", async ({ page }) => {
  const backend = await open(page);
  await outputSsh(page, backend, "\x1b[?2004h");
  const dialog = await selectCommand(page);
  await dialog.getByRole("button", { name: "填入终端", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).length).toBe(1);
  expect((await sshCalls(page, "ssh_write"))[0].args.data).toBe("\x1b[200~printf first\rprintf second\x1b[201~");
  await page.locator(".session-pane:visible textarea.xterm-helper-textarea").press("Enter");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).length).toBe(2);
  expect((await sshCalls(page, "ssh_write"))[1].args.data).toBe("\r");
});

test("unsafe multiline fill and execution both report rejection when bracketed paste is unavailable", async ({ page }) => {
  await open(page);
  const dialog = await selectCommand(page);
  await dialog.getByRole("button", { name: "填入终端", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/bracketed|括号粘贴|粘贴模式/iu);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await dialog.getByRole("button", { name: "执行命令", exact: true }).click();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("a secret Tab is shell-escaped and the prepared paste plus execution Enter share one write", async ({ page }) => {
  const backend = await open(page, "printf '%s' {{value}}", true);
  await outputSsh(page, backend, "\x1b[?2004h");
  const dialog = await selectCommand(page);
  await dialog.getByLabel("临时参数", { exact: true }).fill("a\tb");
  await expect(dialog.getByLabel("脱敏命令预览", { exact: true })).toContainText("<secret>");
  await dialog.getByRole("button", { name: "执行命令", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).length).toBe(1);
  const sent = (await sshCalls(page, "ssh_write"))[0].args.data;
  expect(sent).toMatch(/^\x1b\[200~/u);
  expect(sent).toMatch(/\x1b\[201~\r$/u);
  expect(sent).not.toContain("\t");
  expect(sent).toContain("\\t");
});
