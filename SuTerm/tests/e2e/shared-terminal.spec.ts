import { expect, test, type Page } from "@playwright/test";
import { activeBackendId, chooseTerminalAction, installSshMock, outputSsh, sshCalls, terminalShortcut } from "./ssh-fixture";

const host = { id: "shared-entry", name: "Shared entry", address: "192.0.2.207", port: 22, user: "tester", group: "test", note: "Synthetic shared terminal entry" };
async function open(page: Page, template = "printf first\nprintf second", secret = false, pinned = false) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(({ host, template, secret, pinned }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("suterm.commands.v1", JSON.stringify({ version: 1, commands: [{ id: "test-command", name: "合成命令", group: "test", description: "", template,
      pinned, hostIds: [], hostGroups: [], parameters: secret ? [{ name: "value", label: "临时参数", kind: "secret", required: true }] : [] }] }));
  }, { host, template, secret, pinned });
  await page.reload();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.locator(".session-tab-trigger[aria-pressed=true]")).toHaveAttribute("aria-description", /^已连接/u);
  return activeBackendId(page);
}

async function selectQuickCommand(page: Page) {
  await page.getByRole("button", { name: "常用指令", exact: true }).click();
  await page.getByRole("menuitem", { name: "合成命令", exact: true }).click();
}

test("workbench actions can open a saved host from its address with no active session", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), host);
  await page.reload();
  await page.getByRole("button", { name: "工作台命令", exact: true }).click();
  const search = page.getByRole("combobox", { name: "搜索工作台命令", exact: true });
  await search.fill(host.address);
  await expect(page.getByRole("option", { name: host.name })).toBeVisible();
  await search.press("Enter");
  await expect(page.locator(".session-tab-trigger[aria-pressed=true]")).toHaveAttribute("aria-description", /^已连接/u);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
});

for (const fillFrom of ["shortcut", "button"] as const) {
test(`the docked command draft stays bound to its original split when using the ${fillFrom}`, async ({ page }) => {
  const first = await open(page, "printf hello");
  await terminalShortcut(page, "Control+Shift+E");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  const second = (await sshCalls(page, "ssh_connect"))[1].args.sessionId;
  await chooseTerminalAction(page, "打开底部命令栏");
  const dock = page.getByRole("region", { name: "底部命令栏" });
  const input = dock.getByRole("textbox", { name: "命令内容" });
  const submit = dock.getByRole("button", { name: "填入终端" });
  await input.fill("prin");
  await input.press("Alt+ArrowDown");
  await input.press("Tab");
  await expect(input).toHaveValue("printf hello");
  const other = page.locator('.session-pane:not([data-primary="true"]):visible textarea.xterm-helper-textarea');
  await other.focus();
  await expect(submit).toBeDisabled();
  await expect(input).toHaveValue("printf hello");
  await page.locator('.session-pane:not([data-primary="true"]):visible textarea.xterm-helper-textarea').focus();
  await expect(submit).toBeEnabled();
  await (fillFrom === "shortcut" ? input : submit).focus();
  if (fillFrom === "shortcut") await page.keyboard.down("Control");
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await expect(dock).toBeVisible();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await page.keyboard.up("Enter");
  if (fillFrom === "shortcut") await page.keyboard.up("Control");
  await expect(dock).not.toBeVisible();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).length).toBe(1);
  expect(second).not.toBe(first);
  expect((await sshCalls(page, "ssh_write"))[0].args).toMatchObject({ sessionId: second, data: "printf hello" });
});
}

test("a pinned instruction fills only the active SSH split and returns focus without sending Enter", async ({ page }) => {
  const first = await open(page, "printf hello", false, true);
  await terminalShortcut(page, "Control+Shift+E");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  const second = (await sshCalls(page, "ssh_connect"))[1].args.sessionId;
  const right = page.locator('.session-pane[data-primary="true"]:visible textarea.xterm-helper-textarea');
  await expect(right).toBeFocused();
  await expect(page.locator(".session-pane:visible")).toHaveCount(2);
  await selectQuickCommand(page);
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).length).toBe(1);
  expect(second).not.toBe(first);
  expect((await sshCalls(page, "ssh_write"))[0].args).toMatchObject({ sessionId: second, data: "printf hello" });
  await expect(right).toBeFocused();

  await chooseTerminalAction(page, "在右侧打开本地 PowerShell");
  await expect(page.locator('.session-pane[data-primary="true"]:visible')).toContainText("fixture-local");
  await page.getByRole("button", { name: "常用指令", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "请选择已连接的 SSH 分屏" })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: "合成命令", exact: true })).toHaveCount(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(1);
});

test("quick multiline preview cannot retarget after focus changes to another connected split", async ({ page }) => {
  await open(page, "printf first\nprintf second", false, true);
  await terminalShortcut(page, "Control+Shift+E");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  const second = (await sshCalls(page, "ssh_connect"))[1].args.sessionId;
  await outputSsh(page, second, "\x1b[?2004h");
  await selectQuickCommand(page);
  const preview = page.getByRole("dialog", { name: "填入常用指令", exact: true });
  const fill = preview.getByRole("button", { name: "填入终端", exact: true });
  await expect(fill).toBeEnabled();
  await expect(preview.getByRole("button", { name: "执行命令", exact: true })).toHaveCount(0);
  await page.locator('.session-pane:not([data-primary="true"]):visible textarea.xterm-helper-textarea').focus();
  await expect(fill).toBeDisabled();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("a quick multiline preview fills via bracketed paste without Enter", async ({ page }) => {
  const backend = await open(page, "printf first\nprintf second", false, true);
  await outputSsh(page, backend, "\x1b[?2004h");
  await selectQuickCommand(page);
  const preview = page.getByRole("dialog", { name: "填入常用指令", exact: true });
  await preview.getByRole("button", { name: "填入终端", exact: true }).click();
  await expect(preview).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).length).toBe(1);
  expect((await sshCalls(page, "ssh_write"))[0].args).toMatchObject({ sessionId: backend, data: "\x1b[200~printf first\rprintf second\x1b[201~" });
});
async function selectCommand(page: Page) {
  await chooseTerminalAction(page, "命令片段");
  const dialog = page.getByRole("dialog", { name: "命令", exact: true });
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
