import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeBackendId, chooseTerminalAction, emitSsh, installSshMock, outputSsh, setConnectionPanelOpen, sshCalls, terminalShortcut } from "./ssh-fixture";

const host = { id: "shared-entry", name: "Shared entry", address: "192.0.2.207", port: 22, user: "tester", group: "test", note: "Synthetic shared terminal entry" };
async function connectSharedHost(page: Page) {
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.locator(".session-tab-trigger[aria-pressed=true]")).toHaveAttribute("aria-description", /^已连接/u);
}
async function open(page: Page, template = "printf first\nprintf second", secret = false, pinned = false) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(({ host, template, secret, pinned }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("suterm.commands.v1", JSON.stringify({ version: 1, commands: [{ id: "test-command", name: "合成命令", group: "test", description: "", template,
      pinned, hostIds: [], hostGroups: [], parameters: secret ? [{ name: "value", label: "临时参数", kind: "secret", required: true }] : [] }] }));
  }, { host, template, secret, pinned });
  await page.reload();
  await connectSharedHost(page);
  return activeBackendId(page);
}

async function selectQuickCommand(page: Page) {
  await page.getByRole("button", { name: "快捷指令", exact: true }).click();
  await page.getByRole("menuitem", { name: "合成命令", exact: true }).click();
}

async function openCommandSidebar(page: Page) {
  const toggle = page.getByRole("navigation", { name: "活动栏", exact: true }).getByRole("button", { name: "常用指令", exact: true });
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const sidebar = page.getByRole("complementary", { name: "常用指令面板", exact: true });
  await expect(sidebar).toBeVisible();
  return sidebar;
}

async function setQuickCommandPreview(page: Page, enabled: boolean) {
  await page.evaluate(next => {
    localStorage.setItem("suterm.quick-command-preview.v1", String(next));
    window.dispatchEvent(new StorageEvent("storage", { key: "suterm.quick-command-preview.v1", newValue: String(next) }));
  }, enabled);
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
  await page.setViewportSize({ width: 1360, height: 800 });
  const first = await open(page, "printf hello", false, true);
  await terminalShortcut(page, "Control+Shift+E");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  const second = (await sshCalls(page, "ssh_connect"))[1].args.sessionId;
  const right = page.locator('.session-pane[data-primary="true"]:visible textarea.xterm-helper-textarea');
  await expect(right).toBeFocused();
  await expect(page.locator(".session-pane:visible")).toHaveCount(2);
  const quick = page.getByRole("button", { name: "快捷指令", exact: true });
  const menu = page.getByRole("menu", { name: "快捷指令", exact: true });
  const instruction = menu.getByRole("menuitem", { name: "合成命令", exact: true });
  await quick.focus();
  await page.keyboard.down("Enter");
  await expect(instruction).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(menu).toBeVisible();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await expect(menu).toBeVisible();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await page.keyboard.up("Enter");
  await expect(menu).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).length).toBe(1);
  expect(second).not.toBe(first);
  expect((await sshCalls(page, "ssh_write"))[0].args).toMatchObject({ sessionId: second, data: "printf hello" });
  await expect(right).toBeFocused();

  await chooseTerminalAction(page, "在右侧打开本地 PowerShell");
  await expect(page.locator('.session-pane[data-primary="true"]:visible')).toContainText("fixture-local");
  await quick.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "请选择已连接的 SSH 分屏" })).toBeDisabled();
  await expect(menu.getByRole("menuitem")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(quick).toBeFocused();
  await (await openCommandSidebar(page)).getByRole("button", { name: "管理命令", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "命令", exact: true })).toBeVisible();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(1);
});

test("quick multiline preview cannot retarget after focus changes to another connected split", async ({ page }) => {
  await open(page, "printf first\nprintf second", false, true);
  await setQuickCommandPreview(page, true);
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

test("a quick multiline command fills only the current split without preview or Enter by default", async ({ page }) => {
  await open(page, "printf first\nprintf second", false, true);
  await terminalShortcut(page, "Control+Shift+E");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  const backend = (await sshCalls(page, "ssh_connect"))[1].args.sessionId;
  await outputSsh(page, backend, "\x1b[?2004h");
  await selectQuickCommand(page);
  const preview = page.getByRole("dialog", { name: "填入常用指令", exact: true });
  await expect(preview).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).length).toBe(1);
  expect((await sshCalls(page, "ssh_write"))[0].args).toMatchObject({ sessionId: backend, data: "\x1b[200~printf first\rprintf second\x1b[201~" });
  await expect(page.locator('.session-pane[data-primary="true"]:visible textarea.xterm-helper-textarea')).toBeFocused();
});

test("quick command preview defaults off and the setting survives reload", async ({ page }) => {
  await open(page, "printf fixture", false, true);
  await setQuickCommandPreview(page, true);
  await page.reload();
  await connectSharedHost(page);
  await selectQuickCommand(page);
  const preview = page.getByRole("dialog", { name: "填入常用指令", exact: true });
  await expect(preview).toBeVisible();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await preview.getByRole("button", { name: "填入终端", exact: true }).click();
  await expect(preview).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual(["printf fixture"]);

  await setQuickCommandPreview(page, false);
  await selectQuickCommand(page);
  await expect(preview).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual(["printf fixture", "printf fixture"]);
});

test("quick fill still prompts for required parameters with preview disabled", async ({ page }) => {
  await open(page, "printf '%s' {{value}}", true, true);
  await selectQuickCommand(page);
  const dialog = page.getByRole("dialog", { name: "填入常用指令", exact: true });
  const fill = dialog.getByRole("button", { name: "填入终端", exact: true });
  await expect(fill).toBeDisabled();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await dialog.getByLabel("临时参数", { exact: true }).fill("fixture");
  await expect(dialog.getByLabel("脱敏命令预览", { exact: true })).toContainText("<secret>");
  await fill.click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual(["printf '%s' 'fixture'"]);
});

test("quick multiline fill sends nothing if the active shell lacks bracketed paste", async ({ page }) => {
  await open(page, "printf first\nprintf second", false, true);
  await selectQuickCommand(page);
  await expect(page.getByRole("dialog", { name: "填入常用指令", exact: true })).toBeHidden();
  await expect(page.locator(".sk-toast-msg")).toContainText("未填入「合成命令」。当前Shell尚未启用括号粘贴");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("a saved one-line command with outer line breaks fills without bracketed paste or Enter", async ({ page }) => {
  const text = "bash <(printf '%s' fixture)";
  const backend = await open(page, `\r\n${text}\r\n\n`, false, true);
  await selectQuickCommand(page);
  const preview = page.getByRole("dialog", { name: "填入常用指令", exact: true });
  await expect(preview).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(({ args }) => ({ sessionId: args.sessionId, data: args.data }))).toEqual([
    { sessionId: backend, data: text },
  ]);
  await expect(page.locator(".session-pane:visible textarea.xterm-helper-textarea")).toBeFocused();

  await setQuickCommandPreview(page, true);
  await selectQuickCommand(page);
  await expect(preview.getByLabel("脱敏命令预览", { exact: true })).toHaveText(text);
  await preview.getByRole("button", { name: "填入终端", exact: true }).click();
  await expect(preview).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual([text, text]);
});

test("the command sidebar merges and collapses groups, edits offline, and controls the pinned shortcut order", async ({ page }) => {
  await installSshMock(page);
  await page.addInitScript(host => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("suterm.sidebar-width.v1.commands-panel", "180");
    if (localStorage.getItem("suterm.commands.v1")) return;
    const bundle = [
      { id: "one", name: "指令 1", group: "操作", pinned: false, template: "printf one" },
      { id: "two", name: "指令 2", group: "例行", pinned: false, template: "printf two" },
      { id: "ten", name: "指令 10", group: " 操作 ", pinned: true, template: "printf ten" },
      ...Array.from({ length: 38 }, (_, index) => ({ id: `archive-${index}`, name: `历史指令 ${index + 1}`,
        group: "归档", pinned: false, template: "printf archived" })),
    ].map(row => ({ ...row, description: "", hostIds: [], hostGroups: [], parameters: [] }));
    localStorage.setItem("suterm.commands.v1", JSON.stringify({ version: 1, commands: bundle }));
  }, host);
  await page.goto("/");
  const sidebar = await openCommandSidebar(page);
  const names = (name: string) => sidebar.getByRole("button", { name, exact: true });
  const label = (name: string) => sidebar.getByText(name, { exact: true });
  const category = names("操作");
  await expect(sidebar).toHaveCSS("width", "180px");
  expect(await sidebar.locator("header").evaluate(header => header.scrollWidth <= header.clientWidth)).toBe(true);
  await expect(category).toHaveCount(1);
  await expect(category).toHaveAttribute("aria-expanded", "true");
  await expect(label("指令 10")).toBeVisible();
  await expect(label("指令 1")).toBeVisible();
  await expect(names("指令 1")).toHaveCount(0);
  expect(await label("指令 1").evaluate(element => element.closest("button") === null)).toBe(true);
  const list = sidebar.locator(".connection-browser-list");
  await expect.poll(() => list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await list.evaluate(element => { element.scrollTop = 350; });
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBe(350);
  await page.getByRole("navigation", { name: "活动栏", exact: true }).getByRole("button", { name: "常用指令", exact: true }).click();
  await expect(sidebar).toBeHidden();
  await openCommandSidebar(page);
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBe(350);
  await names("归档").click();
  await category.click();
  await expect(label("指令 1")).toBeHidden();
  const search = sidebar.getByRole("searchbox", { name: "搜索命令", exact: true });
  await search.fill("指令 1");
  await expect(label("指令 1")).toBeVisible();
  await search.clear();
  await expect(category).toHaveAttribute("aria-expanded", "false");
  await category.click();
  await names("置顶「指令 1」").click();
  await expect(names("取消置顶「指令 1」")).toBeVisible();

  await names("新建命令").click();
  const create = page.getByRole("dialog", { name: "新建命令", exact: true });
  await create.getByRole("textbox", { name: "命令名称", exact: true }).fill("离线创建");
  await create.getByRole("textbox", { name: "分组", exact: true }).fill("操作");
  await create.getByRole("textbox", { name: "多行命令模板", exact: true }).fill("printf created");
  await create.getByRole("button", { name: "保存命令", exact: true }).click();
  await expect(create).toBeHidden();
  await expect(names("新建命令")).toBeFocused();
  await expect(label("离线创建")).toBeVisible();
  await names("编辑「离线创建」").click();
  const edit = page.getByRole("dialog", { name: "编辑命令", exact: true });
  await expect(edit.getByRole("textbox", { name: "命令名称", exact: true })).toHaveValue("离线创建");
  await edit.getByRole("button", { name: "取消编辑", exact: true }).click();
  await expect(edit).toBeHidden();
  await expect(names("编辑「离线创建」")).toBeFocused();
  await names("管理命令").click();
  await page.getByRole("dialog", { name: "命令", exact: true }).getByRole("button", { name: "关闭命令窗口", exact: true }).click();
  await expect(names("管理命令")).toBeFocused();

  const readSidebarTextGeometry = () => sidebar.evaluate(panel => {
    const scroller = panel.querySelector<HTMLElement>(".connection-browser-list")!;
    scroller.scrollTop = 0;
    return Array.from(
      panel.querySelectorAll<HTMLElement>(".command-group-heading .connection-group-label > span, .command-sidebar-row .host-row-name"),
      el => {
        const rect = el.getBoundingClientRect();
        return { text: el.textContent, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      },
    );
  });
  await names("排序命令").click();
  await page.getByRole("menuitemradio", { name: "名称（降序）", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("suterm.command-sort.v1"))).toBe("name-desc");
  const idleGeometry = await readSidebarTextGeometry();
  expect(idleGeometry.length).toBeGreaterThan(3);
  await page.getByRole("navigation", { name: "活动栏", exact: true }).getByRole("button", { name: "主机", exact: true }).click();
  await connectSharedHost(page);
  await openCommandSidebar(page);
  expect(await readSidebarTextGeometry()).toEqual(idleGeometry);
  const quick = page.getByRole("button", { name: "快捷指令", exact: true });
  const menu = page.getByRole("menu", { name: "快捷指令", exact: true });
  await quick.click();
  await expect(menu.getByRole("menuitem")).toHaveText(["指令 10", "指令 1"]);
  await page.keyboard.press("Escape");

  await names("指令 2").focus();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await page.keyboard.up("Enter");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual(["printf two"]);
  await expect(page.locator(".session-pane:visible textarea.xterm-helper-textarea")).toBeFocused();

  await names("取消置顶「指令 1」").click();
  await quick.click();
  await expect(menu.getByRole("menuitem")).toHaveText(["指令 10"]);
  await page.keyboard.press("Escape");
  const connectedGeometry = await readSidebarTextGeometry();
  await page.locator(".session-tab-close button").first().click();
  await expect(page.locator(".session-tab")).toHaveCount(0);
  expect(await readSidebarTextGeometry()).toEqual(connectedGeometry);
  await page.reload();
  await expect(sidebar).toBeVisible();
  await expect(names("置顶「指令 1」")).toBeVisible();
});

test("right-click and Escape leave no persistent command focus while Tab still reaches the command", async ({ page }) => {
  await open(page, "printf pointer");
  const sidebar = await openCommandSidebar(page);
  const command = sidebar.getByRole("button", { name: "合成命令", exact: true });
  await command.click({ button: "right" });
  await page.keyboard.press("Escape");
  await expect(command).not.toBeFocused();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  await sidebar.getByRole("button", { name: "test", exact: true }).focus();
  await page.keyboard.press("Tab");
  if (!await command.evaluate(element => element === document.activeElement)) await page.keyboard.press("Tab");
  await expect(command).toBeFocused();
  expect(await command.evaluate(element => element.matches(":focus-visible"))).toBe(true);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual(["printf pointer"]);
});

test("sidebar commands and groups drag freely across groups, share order with shortcuts, and create commands in group", async ({ page }) => {
  await installSshMock(page);
  await page.addInitScript(host => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    if (localStorage.getItem("suterm.commands.v1")) return;
    const commands = [
      { id: "one", name: "运维 1", group: "操作", pinned: true, description: "筛选词" },
      { id: "hidden", name: "运维 2", group: "操作", pinned: true, description: "" },
      { id: "other", name: "运维 4", group: "例行", pinned: true, description: "筛选词" },
      { id: "three", name: "运维 3", group: " 操作 ", pinned: true, description: "筛选词" },
      { id: "unpinned", name: "运维 5", group: "操作", pinned: false, description: "筛选词" },
      { id: "solo", name: "独立指令", group: "独立组", pinned: false, description: "筛选词" },
    ].map(command => ({ ...command, template: "printf synthetic", hostIds: [], hostGroups: [], parameters: [] }));
    localStorage.setItem("suterm.commands.v1", JSON.stringify({ version: 1, commands }));
  }, host);
  await page.goto("/");
  const sidebar = await openCommandSidebar(page);
  await expect(sidebar.locator("[data-command-group-reorder], [data-shell-command-reorder]")).toHaveCount(0);
  const thirdRow = sidebar.locator('[data-command-id="three"]');
  const soloRow = sidebar.locator('[data-command-id="solo"]');
  await expect(thirdRow).toBeVisible();
  await expect(soloRow).toBeVisible();

  const readState = () => page.evaluate(() => JSON.parse(localStorage.getItem("suterm.commands.v1") ?? "{}").commands
    .map((command: { id: string; group: string }) => `${command.id}:${command.group.trim()}`));

  // Cancel drag with Escape leaves order unchanged and slides displaced peers smoothly back.
  const first = sidebar.locator('[data-command-id="one"]');
  const firstBefore = await first.boundingBox();
  if (!firstBefore) throw new Error("First row must be visible");
  const dragRow = async (sourceHandle: Locator, targetLocator: Locator, yRatio: number) => {
    const src = await sourceHandle.boundingBox();
    const dst = await targetLocator.boundingBox();
    if (!src || !dst) throw new Error("Drag sources and targets must be visible");
    await page.mouse.move(src.x + 28, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(dst.x + 28, dst.y + dst.height * yRatio, { steps: 10 });
  };
  await dragRow(thirdRow, first, 0.25);
  await expect(first).toHaveAttribute("data-command-drop", "before");
  await expect.poll(async () => (await first.boundingBox())?.y ?? 0).toBeGreaterThan(firstBefore.y + 10);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(first).not.toHaveAttribute("data-command-drop");
  await expect.poll(async () => Math.round((await first.boundingBox())?.y ?? 0)).toBe(Math.round(firstBefore.y));
  expect(await page.evaluate(() => localStorage.getItem("suterm.command-sort.v1"))).toBeNull();

  // Drag lone unpinned command from 独立组 into 操作 before pinned 运维 1 (opens live gap & auto-switches to manual).
  await dragRow(soloRow, first, 0.25);
  await expect(first).toHaveAttribute("data-command-drop", "before");
  await expect(sidebar.locator('[data-command-group="操作"]')).toHaveAttribute("data-group-drop", "inside");
  await expect.poll(async () => (await first.boundingBox())?.y ?? 0).toBeGreaterThan(firstBefore.y + 10);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("suterm.command-sort.v1"))).toBe("manual");
  await expect.poll(readState).toEqual([
    "solo:操作", "one:操作", "hidden:操作", "three:操作", "unpinned:操作", "other:例行",
  ]);
  await expect(sidebar.locator('[data-command-group="独立组"]')).toHaveCount(0);

  // Drag unpinned 运维 5 onto collapsed 例行 group header to move it into 例行.
  await sidebar.getByRole("button", { name: "例行", exact: true }).click();
  await expect(sidebar.locator('[data-command-id="other"]')).toBeHidden();
  const unpinnedRow = sidebar.locator('[data-command-id="unpinned"]');
  const routineHeader = sidebar.locator('[data-command-group="例行"] .command-group-heading');
  await dragRow(unpinnedRow, routineHeader, 0.5);
  await expect(sidebar.locator('[data-command-group="例行"]')).toHaveAttribute("data-group-drop", "inside");
  await page.mouse.up();
  await expect.poll(readState).toEqual([
    "solo:操作", "one:操作", "hidden:操作", "three:操作", "other:例行", "unpinned:例行",
  ]);

  // Drag group 例行 above group 操作 (displaces 操作 smoothly) and verify order persists & propagates to 快捷指令.
  const routineToggle = sidebar.locator('[data-command-group="例行"] .command-group-toggle button');
  const opsHeader = sidebar.locator('[data-command-group="操作"] .command-group-heading');
  const opsGroup = sidebar.locator('[data-command-group="操作"]');
  const routineGroup = sidebar.locator('[data-command-group="例行"]');
  const opsBefore = await opsGroup.boundingBox();
  if (!opsBefore) throw new Error("Group must be visible");
  await dragRow(routineHeader, opsGroup, 0.2);
  await expect(opsGroup).toHaveAttribute("data-group-drop", "before");
  await expect.poll(async () => (await opsGroup.boundingBox())?.y ?? 0).toBeGreaterThan(opsBefore.y + 10);
  await page.mouse.up();
  await expect.poll(readState).toEqual([
    "other:例行", "unpinned:例行", "solo:操作", "one:操作", "hidden:操作", "three:操作",
  ]);

  // Keyboard Alt+ArrowDown on group toggle moves 例行 back after 操作, then drag taller top group 操作 down past 例行 (including below card bottom).
  await routineToggle.focus();
  await routineToggle.press("Alt+ArrowDown");
  await expect.poll(readState).toEqual([
    "solo:操作", "one:操作", "hidden:操作", "three:操作", "other:例行", "unpinned:例行",
  ]);
  await expect(routineToggle).toBeFocused();
  const routineBefore = await routineGroup.boundingBox();
  const opsHeadBox = await opsHeader.boundingBox();
  if (!routineBefore || !opsHeadBox) throw new Error("Groups must be visible");
  await page.mouse.move(opsHeadBox.x + 28, opsHeadBox.y + opsHeadBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(routineBefore.x + routineBefore.width / 2, routineBefore.y + routineBefore.height + 24, { steps: 10 });
  await expect(routineGroup).toHaveAttribute("data-group-drop", "after");
  await expect.poll(async () => (await routineGroup.boundingBox())?.y ?? routineBefore.y).toBeLessThan(routineBefore.y - 20);
  await page.mouse.up();
  await expect.poll(readState).toEqual([
    "other:例行", "unpinned:例行", "solo:操作", "one:操作", "hidden:操作", "three:操作",
  ]);
  await routineToggle.focus();
  await routineToggle.press("Alt+ArrowDown");
  await expect.poll(readState).toEqual([
    "solo:操作", "one:操作", "hidden:操作", "three:操作", "other:例行", "unpinned:例行",
  ]);
  await expect(routineToggle).toBeFocused();
  const thirdPin = thirdRow.locator('[data-command-action="pin"]');
  await thirdPin.focus();
  await thirdPin.press("Alt+ArrowUp");
  await expect.poll(readState).toEqual([
    "solo:操作", "one:操作", "three:操作", "hidden:操作", "other:例行", "unpinned:例行",
  ]);

  // Create command directly from group 例行 pre-fills its group and restores focus.
  const addInRoutine = sidebar.getByRole("button", { name: "在「例行」中新建命令", exact: true });
  await addInRoutine.click();
  const create = page.getByRole("dialog", { name: "新建命令", exact: true });
  const nameField = create.getByRole("textbox", { name: "命令名称", exact: true });
  const groupField = create.getByRole("textbox", { name: "分组", exact: true });
  await expect(groupField).toHaveValue("例行");
  // Toggling "参数与适用范围" never selects its label text or shifts the form horizontally when overflow toggles.
  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: originalViewport?.width ?? 1280, height: 680 });
  await create.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)));
  const optionsSummary = create.locator(".shell-command-editor-options > summary");
  const editorBody = create.locator(".sk-scroll:has(> #shell-command-editor)");
  await expect(editorBody).toHaveCSS("scrollbar-gutter", "stable");
  await expect(optionsSummary).toHaveCSS("user-select", "none");
  const overflowBefore = await editorBody.evaluate(el => el.scrollHeight > el.clientHeight);
  expect(overflowBefore).toBe(false);
  const nameBeforeToggle = await nameField.boundingBox();
  const groupBeforeToggle = await groupField.boundingBox();
  if (!nameBeforeToggle || !groupBeforeToggle) throw new Error("Editor fields must be visible");
  await optionsSummary.click();
  await expect(create.getByRole("textbox", { name: "适用主机 ID", exact: true })).toBeVisible();
  const overflowAfter = await editorBody.evaluate(el => el.scrollHeight > el.clientHeight);
  expect(overflowAfter).toBe(true);
  const nameAfterOpen = await nameField.boundingBox();
  const groupAfterOpen = await groupField.boundingBox();
  expect(nameAfterOpen?.x).toBe(nameBeforeToggle.x);
  expect(nameAfterOpen?.width).toBe(nameBeforeToggle.width);
  expect(groupAfterOpen?.x).toBe(groupBeforeToggle.x);
  expect(groupAfterOpen?.width).toBe(groupBeforeToggle.width);
  const summaryBox = await optionsSummary.boundingBox();
  if (!summaryBox) throw new Error("Summary must be visible");
  await page.mouse.move(summaryBox.x + 4, summaryBox.y + summaryBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(summaryBox.x + summaryBox.width - 4, summaryBox.y + summaryBox.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await expect(create.getByRole("textbox", { name: "适用主机 ID", exact: true })).toBeHidden();
  const nameAfterClose = await nameField.boundingBox();
  const groupAfterClose = await groupField.boundingBox();
  expect(nameAfterClose?.x).toBe(nameBeforeToggle.x);
  expect(nameAfterClose?.width).toBe(nameBeforeToggle.width);
  expect(groupAfterClose?.x).toBe(groupBeforeToggle.x);
  expect(groupAfterClose?.width).toBe(groupBeforeToggle.width);
  if (originalViewport) await page.setViewportSize(originalViewport);
  await nameField.fill("例行检查");
  await create.getByRole("textbox", { name: "多行命令模板", exact: true }).fill("printf check");
  await create.getByRole("button", { name: "保存命令", exact: true }).click();
  await expect(create).toBeHidden();
  await expect(addInRoutine).toBeFocused();
  await sidebar.getByRole("button", { name: "例行", exact: true }).click();
  await expect(sidebar.getByText("例行检查", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  await page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: "主机", exact: true }).click();
  await connectSharedHost(page);
  await page.getByRole("button", { name: "快捷指令", exact: true }).click();
  await expect(page.getByRole("menu", { name: "快捷指令", exact: true }).getByRole("menuitem")).toHaveText(["运维 1", "运维 3", "运维 2", "运维 4"]);
});

test("an unpinned sidebar command can request parameters without entering the terminal early", async ({ page }) => {
  await open(page, "printf '%s' {{value}}", true);
  const sidebar = await openCommandSidebar(page);
  const command = sidebar.getByRole("button", { name: "合成命令", exact: true });
  await command.click();
  const preview = page.getByRole("dialog", { name: "填入常用指令", exact: true });
  await preview.getByRole("button", { name: "关闭命令窗口", exact: true }).click();
  await expect(command).toBeFocused();
  await command.click();
  await preview.getByLabel("临时参数", { exact: true }).fill("fixture");
  const fill = preview.getByRole("button", { name: "填入终端", exact: true });
  await fill.focus();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await page.keyboard.up("Enter");
  await expect(preview).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).map(call => call.args.data)).toEqual(["printf '%s' 'fixture'"]);
});

test("command sorting persists across the library and quick menu while editing uses dialogs", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(host => {
    const fields = { description: "", template: "printf fixture", pinned: true, hostIds: [], hostGroups: [], parameters: [] };
    const commands = [
      { ...fields, id: "ten", name: "指令 10", group: "Beta", addedAt: 1_000 },
      { ...fields, id: "two", name: "指令 2", group: "Alpha", addedAt: 2_000 },
      { ...fields, id: "twelve", name: "指令 12", group: " Alpha ", addedAt: 1_500 },
      { ...fields, id: "one", name: "指令 1", group: "" },
      { ...fields, id: "zero", name: "指令 0", group: "Alpha", addedAt: 3_000, pinned: false },
      { ...fields, id: "three", name: "指令 3", group: "Alpha", addedAt: 4_000, hostIds: ["other-host"] },
    ];
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("suterm.commands.v1", JSON.stringify({ version: 1, commands }));
  }, host);
  await page.reload();
  await connectSharedHost(page);

  const handleAppearance = (handle: Locator) => handle.evaluate(async button => {
    const style = getComputedStyle(button);
    // Resolve the hover transition before comparing two handles.
    const cursor = style.cursor;
    await Promise.allSettled(button.getAnimations().map(animation => animation.finished));
    return { cursor, width: style.width, height: style.height, radius: style.borderRadius,
      background: style.backgroundColor, color: style.color, dots: button.querySelector("svg")?.innerHTML };
  });
  await page.locator(".pane-heading:visible").hover();
  const paneGrip = page.getByRole("button", { name: `拖动 ${host.name} 会话 1`, exact: true });
  await paneGrip.hover();
  const paneGripAppearance = await handleAppearance(paneGrip);
  expect(paneGripAppearance.cursor).toBe("pointer");
  await chooseTerminalAction(page, "命令片段");

  const library = page.getByRole("dialog", { name: "命令", exact: true });
  const commandNames = library.getByLabel("已保存命令").locator("[data-shell-command-select]");
  const quick = page.getByRole("button", { name: "快捷指令", exact: true });
  const menu = page.getByRole("menu", { name: "快捷指令", exact: true });
  const commandLabels = (order: number[]) => order.map(number => `指令 ${number}`);
  const expectLibraryOrder = (order: number[]) => expect(commandNames).toHaveText(commandLabels(order));
  async function expectQuickGroups(sections: Array<[string, number[]]>) {
    const groups = menu.getByRole("group");
    await expect(groups).toHaveCount(sections.length);
    for (const [index, [caption, order]] of sections.entries()) {
      const group = groups.nth(index);
      await expect(group).toHaveAccessibleName(caption);
      await expect(group.getByText(caption, { exact: true })).toBeVisible();
      await expect(group.getByRole("menuitem")).toHaveText(commandLabels(order));
    }
    await expect(menu.getByRole("menuitem")).toHaveText(commandLabels(sections.flatMap(([, order]) => order)));
    await expect(menu.getByRole("separator")).toHaveCount(0);
  }

  await expectLibraryOrder([1, 2, 3, 10, 12, 0]);
  await library.getByRole("button", { name: "关闭命令窗口", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 260 });
  await quick.press("ArrowDown");
  await expectQuickGroups([["未分组", [1]], ["Alpha", [2]], ["Beta", [10]], ["Alpha", [12]]]);
  await expect(menu.getByRole("menuitem", { name: "指令 1", exact: true })).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "指令 2", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "指令 1", exact: true })).toBeFocused();
  await page.keyboard.up("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "指令 12", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 880 });
  await chooseTerminalAction(page, "命令片段");
  await expectLibraryOrder([1, 2, 3, 10, 12, 0]);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  const sorts: [string, number[]][] = [
    ["名称（降序）", [12, 10, 3, 2, 1, 0]],
    ["加入时间（最新优先）", [3, 2, 12, 10, 1, 0]],
    ["加入时间（最早优先）", [1, 10, 12, 2, 3, 0]],
    ["分组", [2, 3, 12, 10, 1, 0]],
  ];
  for (const [label, order] of sorts) {
    await library.getByRole("button", { name: "命令排序", exact: true }).click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
    await expectLibraryOrder(order);
  }
  await library.getByRole("button", { name: "关闭命令窗口", exact: true }).click();
  await quick.click();
  await expectQuickGroups([["Alpha", [2, 12]], ["Beta", [10]], ["未分组", [1]]]);
  await page.keyboard.press("Escape");
  await chooseTerminalAction(page, "命令片段");
  await expectLibraryOrder([2, 3, 12, 10, 1, 0]);

  await library.getByRole("button", { name: "新建命令", exact: true }).click();
  const create = page.getByRole("dialog", { name: "新建命令", exact: true });
  await create.getByRole("textbox", { name: "命令名称", exact: true }).fill("指令 4");
  await create.getByRole("textbox", { name: "多行命令模板", exact: true }).fill("printf created");
  await create.getByRole("button", { name: "保存命令", exact: true }).click();
  await expect(create).toBeHidden();
  await expectLibraryOrder([2, 3, 12, 10, 1, 0, 4]);

  const card = library.locator(".shell-command-card").filter({
    has: page.getByRole("button", { name: "指令 10", exact: true }),
  });
  await card.getByRole("button", { name: "编辑", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑命令", exact: true });
  const name = edit.getByRole("textbox", { name: "命令名称", exact: true });
  await expect(name).toHaveValue("指令 10");
  await name.fill("指令 11");
  await edit.getByRole("textbox", { name: "分组", exact: true }).fill("Gamma");
  await edit.getByRole("button", { name: "保存命令", exact: true }).click();
  await expect(edit).toBeHidden();
  await expectLibraryOrder([2, 3, 12, 11, 1, 0, 4]);

  await page.reload();
  await connectSharedHost(page);
  await quick.click();
  await expectQuickGroups([["Alpha", [2, 12]], ["Gamma", [11]], ["未分组", [1]]]);
  await page.keyboard.press("Escape");
  await chooseTerminalAction(page, "命令片段");
  await expectLibraryOrder([2, 3, 12, 11, 1, 0, 4]);

  const tools = library.getByRole("group", { name: "命令仓库操作" });
  for (const label of ["命令排序", "新建命令", "重新读取", "导入命令", "导出命令"]) {
    const button = tools.getByRole("button", { name: label, exact: true });
    await expect(button).toHaveAttribute("data-icon-only", "true");
    await button.hover();
    await expect.poll(() => page.getByRole("tooltip").allTextContents(), { timeout: 750 }).toEqual([label]);
  }
  const search = library.getByRole("searchbox", { name: "搜索命令", exact: true });
  await search.fill("Alpha");
  await expectLibraryOrder([2, 3, 12, 0]);
  const grip = library.getByRole("button", { name: "调整「指令 12」的顺序", exact: true });
  await grip.hover();
  await expect.poll(() => handleAppearance(grip)).toEqual(paneGripAppearance);
  const from = await grip.boundingBox();
  const to = await library.locator('[data-command-id="two"]').boundingBox();
  const summary = await library.locator('[data-command-id="twelve"] .shell-command-summary').boundingBox();
  if (!from || !to || !summary) throw new Error("The command grips and cards must be visible");
  expect(from.x + from.width).toBeLessThan(summary.x);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 16, to.y + 8, { steps: 10 });
  await expect(grip).toHaveCSS("cursor", "default");
  await page.mouse.up();
  await expectLibraryOrder([12, 2, 3, 0]);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("suterm.command-sort.v1"))).toBe("manual");
  await search.fill("");
  await expectLibraryOrder([12, 2, 3, 11, 1, 0, 4]);
  await library.getByRole("button", { name: "关闭命令窗口", exact: true }).click();
  await page.reload();
  await connectSharedHost(page);
  await quick.click();
  await expectQuickGroups([["Alpha", [12, 2]], ["Gamma", [11]], ["未分组", [1]]]);
  await page.keyboard.press("Escape");
  await chooseTerminalAction(page, "命令片段");
  await expectLibraryOrder([12, 2, 3, 11, 1, 0, 4]);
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

test("closing the command library clears unsent text and secret drafts across distinct hosts sharing channelId 1", async ({ page }) => {
  const hostAlpha = { id: "host-alpha", name: "Host Alpha", address: "192.0.2.211", port: 22, user: "tester", group: "test", note: "" };
  const hostBeta = { id: "host-beta", name: "Host Beta", address: "192.0.2.212", port: 22, user: "tester", group: "test", note: "" };
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(({ hostAlpha, hostBeta }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([hostAlpha, hostBeta]));
    localStorage.setItem("suterm.commands.v1", JSON.stringify({
      version: 1,
      commands: [{
        id: "scoped-secret-cmd",
        name: "合成命令",
        group: "test",
        description: "",
        template: "printf '%s:%s' {{env}} {{token}}",
        pinned: false,
        hostIds: [],
        hostGroups: [],
        parameters: [
          { name: "env", label: "环境名", kind: "text", required: true },
          { name: "token", label: "密钥口令", kind: "secret", required: true },
        ],
      }],
    }));
  }, { hostAlpha, hostBeta });
  await page.reload();

  await page.getByRole("button", { name: "打开 Host Alpha 终端", exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  await setConnectionPanelOpen(page, true);
  await page.getByRole("button", { name: "打开 Host Beta 终端", exact: true }).click();
  await expect(page.locator(".session-tab")).toHaveCount(2);

  const connects = await sshCalls(page, "ssh_connect");
  expect(connects).toHaveLength(2);
  // Both independent transports assign channelId = 1 on attempt 0.
  await emitSsh(page, connects[0]!.args.sessionId as string, {
    type: "transport",
    transportId: "transport-alpha",
    epoch: "1",
    pid: 3101,
    channelId: 1,
    backend: "raw",
    securityContext: "ctx-alpha",
  });
  await emitSsh(page, connects[1]!.args.sessionId as string, {
    type: "transport",
    transportId: "transport-beta",
    epoch: "1",
    pid: 3102,
    channelId: 1,
    backend: "raw",
    securityContext: "ctx-beta",
  });

  await page.getByRole("button", { name: "切换到 Host Alpha 会话 1", exact: true }).click();
  const alphaDialog = await selectCommand(page);
  await alphaDialog.getByLabel("环境名", { exact: true }).fill("prod-alpha");
  await alphaDialog.getByLabel("密钥口令", { exact: true }).fill("alpha-top-secret");
  await expect(alphaDialog.getByLabel("脱敏命令预览", { exact: true })).toContainText("prod-alpha");
  await expect(alphaDialog.getByLabel("脱敏命令预览", { exact: true })).toContainText("<secret>");
  await expect(alphaDialog.getByRole("button", { name: "填入终端", exact: true })).toBeEnabled();

  // Close without sending, switch to Host Beta (also channelId = 1, attempt = 0, bash), and reopen.
  await alphaDialog.getByRole("button", { name: "关闭命令窗口", exact: true }).click();
  await expect(alphaDialog).not.toBeVisible();

  await page.getByRole("button", { name: "切换到 Host Beta 会话 1", exact: true }).click();
  const betaDialog = await selectCommand(page);
  await expect(betaDialog.getByLabel("环境名", { exact: true })).toHaveValue("");
  await expect(betaDialog.getByLabel("密钥口令", { exact: true })).toHaveValue("");
  await expect(betaDialog.getByRole("button", { name: "填入终端", exact: true })).toBeDisabled();

  // Switching back to Host Alpha also starts clean after closing the unsent secret draft.
  await betaDialog.getByRole("button", { name: "关闭命令窗口", exact: true }).click();
  await page.getByRole("button", { name: "切换到 Host Alpha 会话 1", exact: true }).click();
  const reopenedAlpha = await selectCommand(page);
  await expect(reopenedAlpha.getByLabel("环境名", { exact: true })).toHaveValue("");
  await expect(reopenedAlpha.getByLabel("密钥口令", { exact: true })).toHaveValue("");
  await expect(reopenedAlpha.getByRole("button", { name: "填入终端", exact: true })).toBeDisabled();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});
