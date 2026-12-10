import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseApplicationAction, chooseHostRowAction, chooseTerminalAction, emitSsh, installSshMock, outputSsh, readWorkspaceAfterConflict, setConnectionPanelOpen, sshCalls, terminalShortcut } from "./ssh-fixture";

const panes = (page: Page) => page.locator(".session-pane:visible");
const primary = (page: Page) => page.locator('.session-pane[data-primary="true"]:visible');
const localConnect = "local_powershell_connect";

test("local shell menus start detected shells directly and preserve the choice when splitting and restoring", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  const shells = [
    ["PowerShell 7 (7.6.9)", "PowerShell 7", "powerShell7"],
    ["Windows PowerShell (5.1.22621.4111)", "Windows PowerShell", "windowsPowerShell"],
    ["Git Bash", "Git Bash", "gitBash"],
  ] as const;
  const setInstalled = (bash: boolean) => page.evaluate(bash => {
    (window as any).__sshTest.controls.localShells = ["powerShell7", "windowsPowerShell", "cmd", "gitBash"]
      .map(id => ({
        id,
        available: id !== "gitBash" || bash,
        ...(id === "powerShell7" ? { version: "7.6.9" } : id === "windowsPowerShell" ? { version: "5.1.22621.4111" } : {}),
        reason: "fixture missing",
      }));
  }, bash);
  await setInstalled(false);
  const homeTrigger = page.getByRole("button", { name: "选择本地终端", exact: true });
  const homeMenu = page.getByRole("menu", { name: "选择本地终端", exact: true });
  await homeTrigger.press("ArrowDown");
  await expect(homeMenu.getByRole("menuitem", { name: "Git Bash（不可用：fixture missing）", exact: true })).toBeDisabled();
  await homeMenu.getByRole("menuitem", { name: "CMD", exact: true }).click();
  await expect(primary(page)).toHaveAccessibleName("本地 CMD 终端面板");
  await expect(primary(page).getByRole("textbox", { name: "本地 CMD 终端", exact: true })).toBeFocused();
  const cmd = (await sshCalls(page, localConnect))[0].args;
  expect(cmd.shell).toBe("cmd");
  expect(Object.keys(cmd).sort()).toEqual(["cols", "rows", "sessionId", "shell"]);

  await setInstalled(true);
  const tabTrigger = page.getByRole("button", { name: "新建终端", exact: true });
  const tabMenu = page.getByRole("menu", { name: "新建终端", exact: true });
  for (const [menuLabel, baseName, shell] of shells) {
    await tabTrigger.click();
    await tabMenu.getByRole("menuitem", { name: menuLabel, exact: true }).click();
    await expect(primary(page)).toHaveAccessibleName(`本地 ${baseName} 终端面板`);
    await expect(primary(page)).toContainText("fixture-local");
    expect((await sshCalls(page, localConnect)).at(-1)!.args.shell).toBe(shell);
  }
  await terminalShortcut(page, "Control+Shift+O");
  await expect(panes(page)).toHaveCount(2);
  await expect.poll(() => sshCalls(page, localConnect)).toHaveLength(5);
  expect((await sshCalls(page, localConnect)).at(-1)!.args.shell).toBe("gitBash");
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);

  const archive = () => page.evaluate(() => localStorage.getItem("suterm.workspace.v1") ?? "{}");
  await expect.poll(async () => JSON.parse(await archive()).sessions?.filter((session: { localShell?: string }) => session.localShell === "gitBash").length).toBe(2);
  const raw = await archive();
  await page.reload();
  await readWorkspaceAfterConflict(page, raw);
  await expect(primary(page)).toHaveAccessibleName("本地 Git Bash 终端面板");
  expect(await sshCalls(page, localConnect)).toHaveLength(0);
  await primary(page).getByRole("button", { name: "启动 Git Bash", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-local");
  expect((await sshCalls(page, localConnect))[0].args.shell).toBe("gitBash");
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

test("terminal toolbar dismisses its switch menu when shared SSH authentication takes focus", async ({ page }) => {
  await installSshMock(page, true, [{ alias: "project", address: "192.0.2.81", user: "ops", port: 22 }]);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 project 终端", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-remote");
  const trigger = page.getByRole("button", { name: "切换终端", includeHidden: true });
  await trigger.press("ArrowDown");
  const menu = page.locator('[data-ui-primitive="dropdown-menu"][role="menu"]');
  await expect(menu.getByRole("menuitem", { name: "CMD", exact: true })).toBeVisible();

  await page.evaluate(() => {
    const { __TAURI_INTERNALS__: tauri } = window as Window & {
      __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
    };
    const invoke = tauri.invoke;
    let promptActive = true;
    window.addEventListener("suterm-fixture-clear-auth", () => { promptActive = false; }, { once: true });
    tauri.invoke = async (command, args) => command === "ssh_shared_auth_state" ? (promptActive ? [{
      transportId: "fixture-transport", epoch: "fixture-epoch", promptId: "fixture-prompt", text: "测试密钥口令", target: "project",
      waitingConsumers: ["fixture-consumer"], consumerLabels: { "fixture-consumer": "project" },
    }] : []) : invoke(command, args);
  });
  const auth = page.getByRole("dialog", { name: "共享 SSH 认证", exact: true });
  await expect(auth).toBeVisible();
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(trigger).toBeDisabled();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);

  await page.evaluate(() => window.dispatchEvent(new Event("suterm-fixture-clear-auth")));
  await expect(auth).toBeHidden();
  await expect(trigger).toBeEnabled();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.press("ArrowDown");
  await expect(menu).toBeVisible();
});

test("terminal toolbar connects to the same SSH host through each local terminal", async ({ page }) => {
  await installSshMock(page, true, [{ alias: "project", address: "192.0.2.81", user: "ops", port: 22 }]);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 project 终端", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-remote");
  const original = (await sshCalls(page, "ssh_connect"))[0].args;
  expect(original.localShell).toBeUndefined();
  const trigger = page.getByRole("button", { name: "切换终端", exact: true });
  expect(await trigger.getAttribute("title")).toBeNull();
  const menu = page.getByRole("menu", { name: "切换终端", exact: true });
  await trigger.press("ArrowDown");
  await expect(page.locator('.workspace-terminal-actions button[aria-label="切换终端"]')).toHaveAttribute("aria-expanded", "true");
  await expect(menu.getByRole("menuitem", { name: "SuTerm 内置 SSH（默认 · 当前）", exact: true })).toBeDisabled();
  await expect(menu.getByRole("menuitem", { name: "PowerShell 7 (7.6.9)", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();

  for (const [menuLabel, tabLabel, localShell] of [
    ["PowerShell 7 (7.6.9)", "PowerShell 7", "powerShell7"],
    ["Windows PowerShell (5.1.22621.4111)", "Windows PowerShell", "windowsPowerShell"],
    ["CMD", "CMD", "cmd"],
    ["Git Bash", "Git Bash", "gitBash"],
  ] as const) {
    await trigger.press("ArrowDown");
    await menu.getByRole("menuitem", { name: menuLabel, exact: true }).click();
    await expect(page.getByRole("button", { name: new RegExp(`切换到 project · ${tabLabel} 会话`) })).toHaveAttribute("aria-pressed", "true");
    await expect(primary(page).locator("textarea.xterm-helper-textarea")).toBeFocused();
    const request = (await sshCalls(page, "ssh_connect")).at(-1)!.args;
    expect(request).toMatchObject({ host: original.host, commonKeyPath: original.commonKeyPath, localShell });
    expect(request.sessionId).not.toBe(original.sessionId);
  }
  await trigger.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Git Bash（当前）", exact: true })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "SuTerm 内置 SSH（默认）", exact: true }).click();
  await expect(primary(page).locator("textarea.xterm-helper-textarea")).toBeFocused();
  await expect.poll(() => sshCalls(page, "ssh_connect")).toHaveLength(6);
  const builtin = (await sshCalls(page, "ssh_connect")).at(-1)!.args;
  expect(builtin).toMatchObject({ host: original.host, commonKeyPath: original.commonKeyPath });
  expect(builtin.localShell).toBeUndefined();
  expect(builtin.sessionId).not.toBe(original.sessionId);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await sshCalls(page, localConnect)).toHaveLength(0);
  await expect(page.getByRole("button", { name: "切换到 project 会话 1", exact: true })).toBeVisible();
});

test("terminal toolbar keeps unavailable launchers visible with reasons and refreshes availability", async ({ page }) => {
  await installSshMock(page, true, [{ alias: "project", address: "192.0.2.81", user: "ops", port: 22 }]);
  await page.goto("/");
  const setInstalled = (ids: string[]) => page.evaluate(ids => {
    (window as any).__sshTest.controls.localShells = ["powerShell7", "windowsPowerShell", "cmd", "gitBash"]
      .map(id => ({
        id,
        available: ids.includes(id),
        ...(ids.includes(id)
          ? (id === "powerShell7" ? { version: "7.6.9" } : id === "windowsPowerShell" ? { version: "5.1.22621.4111" } : {})
          : {}),
        reason: `${id} fixture unavailable`,
      }));
  }, ids);
  await setInstalled(["windowsPowerShell", "cmd"]);
  await page.getByRole("button", { name: "打开 project 终端", exact: true }).click();
  const trigger = page.getByRole("button", { name: "切换终端", exact: true });
  const menu = page.getByRole("menu", { name: "切换终端", exact: true });
  await trigger.click();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "SuTerm 内置 SSH（默认 · 当前）",
    "PowerShell 7（不可用：powerShell7 fixture unavailable）",
    "Windows PowerShell (5.1.22621.4111)",
    "CMD",
    "Git Bash（不可用：gitBash fixture unavailable）",
  ]);
  await expect(menu.getByRole("menuitem", { name: /^PowerShell 7/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  await setInstalled(["cmd", "gitBash"]);
  await trigger.click();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "SuTerm 内置 SSH（默认 · 当前）",
    "PowerShell 7（不可用：powerShell7 fixture unavailable）",
    "Windows PowerShell（不可用：windowsPowerShell fixture unavailable）",
    "CMD",
    "Git Bash",
  ]);
  await expect(menu.getByRole("menuitem", { name: /^Windows PowerShell/ })).toBeDisabled();
  await expect(menu.getByRole("menuitem", { name: "Git Bash", exact: true })).toBeEnabled();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
});

test("terminal toolbar uses square icon buttons and explains enabled and disabled actions", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await installSshMock(page, true, [{ alias: "project", address: "192.0.2.81", user: "ops", port: 22 }]);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 project 终端", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-remote");
  await setConnectionPanelOpen(page, true);
  await page.getByRole("separator", { name: "调整侧栏宽度" }).press("End");
  await expect.poll(() => page.locator(".workspace-content").evaluate(element => element.clientWidth)).toBeLessThanOrEqual(325);
  await expect(page.locator(".workspace-topbar")).toHaveCSS("height", "42px");
  const terminal = (await sshCalls(page, "ssh_connect"))[0].args.sessionId;
  await emitSsh(page, terminal, { type: "transport", transportId: "toolbar-fixture", epoch: "toolbar-epoch", channelId: 3,
    securityContext: "toolbar-context", pid: 10, backend: "raw" });
  const actions = page.getByRole("group", { name: "终端工具", exact: true });
  const quick = actions.getByRole("button", { name: "快捷指令", exact: true });
  const enhancement = actions.getByRole("button", { name: "终端增强", exact: true });
  const switchTerminal = actions.getByRole("button", { name: "切换终端", exact: true });
  await expect(enhancement).toBeEnabled();
  await expect(actions.getByRole("button")).toHaveCount(3);
  for (const button of [quick, enhancement, switchTerminal]) {
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(button).toHaveAttribute("data-icon-only", "true");
    await expect(button).toHaveAttribute("data-size", "sm");
    await expect(button).toHaveAttribute("data-variant", "secondary");
    await expect(button).not.toHaveAttribute("title");
    await expect(button).toHaveText("");
    const box = await button.boundingBox();
    expect(box?.width).toBe(box?.height);
  }

  const tooltip = page.getByRole("tooltip");
  const moveTo = async (button: Locator, text: string) => {
    const bounds = await button.boundingBox();
    if (!bounds) throw new Error("Tooltip trigger is outside the rendered toolbar");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect.poll(() => tooltip.allTextContents(), { timeout: 300, intervals: [16, 32, 50] }).toEqual([text]);
  };
  const activity = page.getByRole("navigation", { name: "活动栏" });
  for (const name of ["常用指令", "文件", "Linux 主机监控", "端口转发"]) {
    await moveTo(activity.getByRole("button", { name, exact: true }), name);
  }
  await moveTo(quick, "快捷指令 · 填入置顶指令");
  await moveTo(enhancement, "终端增强 · 未开启，在空闲提示符处点击开启");
  await moveTo(switchTerminal, "切换终端 · 当前为 SuTerm 内置 SSH，可为同一主机另开标签");
  await moveTo(quick, "快捷指令 · 填入置顶指令");
  await quick.focus();
  await page.keyboard.press("Tab");
  await expect(enhancement).toBeFocused();
  await expect(tooltip).toContainText("未开启，在空闲提示符处点击开启");
  await switchTerminal.hover();
  await expect(tooltip).toContainText("当前为 SuTerm 内置 SSH");
  await switchTerminal.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "切换终端", exact: true });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "CMD", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-remote");
  await expect(enhancement).toBeDisabled();
  await moveTo(enhancement, "终端增强 · 本机终端启动的 SSH 可在应用设置中手动启停增强");
  await quick.focus();
  await page.keyboard.press("Tab");
  await expect(enhancement).toBeFocused();
  await expect(tooltip).toContainText("本机终端启动的 SSH 可在应用设置中手动启停增强");
  await page.keyboard.press("Enter");
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("new-terminal menu and both right splits preserve SSH and local PowerShell ownership", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await installSshMock(page, true, [{ alias: "project", address: "192.0.2.81", user: "ops", port: 22 }]);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 project 终端", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-remote");
  await page.getByRole("button", { name: "新建终端", exact: true }).click();
  await page.getByRole("menuitem", { name: "本地 PowerShell", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-local");
  for (const name of ["文件", "Linux 主机监控", "端口转发"]) {
    await chooseApplicationAction(page, name);
    await expect(page.getByRole("complementary", { name, exact: true })).toBeVisible();
  }
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  await chooseApplicationAction(page, "端口转发");
  await chooseTerminalAction(page, "Linux 主机监控");
  await expect(page.getByRole("complementary", { name: "Linux 主机监控" })).toBeVisible();
  await expect(page.locator(".session-tab-name").filter({ hasText: "PowerShell 7.6.9" })).toBeVisible();
  await expect(page.locator(".session-tab")).toHaveCount(2);
  const firstLocal = (await sshCalls(page, localConnect))[0].args;
  expect(Object.keys(firstLocal).sort()).toEqual(["cols", "rows", "sessionId"]);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);

  await chooseTerminalAction(page, "在右侧打开 SSH 会话…");
  await expect(page.getByText("选择右侧 SSH 面板", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "在右侧打开 project 终端", exact: true }).click();
  await expect(panes(page)).toHaveCount(2);
  await expect(primary(page)).toContainText("fixture-remote");
  await expect(page.locator(".session-tab")).toHaveCount(2);
  const ssh = await sshCalls(page, "ssh_connect");
  expect(ssh).toHaveLength(2);
  expect(ssh[1].args.host).toMatchObject({ sshAlias: "project", address: "192.0.2.81" });
  await outputSsh(page, firstLocal.sessionId, "OLD-LOCAL-PANE");
  await expect(panes(page).filter({ hasText: "OLD-LOCAL-PANE" })).toHaveCount(1);

  await chooseTerminalAction(page, "在右侧打开本地 PowerShell");
  await expect(primary(page)).toContainText("fixture-local");
  await expect(panes(page)).toHaveCount(3);
  await terminalShortcut(page, "Control+Shift+O");
  await expect(panes(page)).toHaveCount(4);
  await expect(primary(page)).toContainText("fixture-local");
  const local = await sshCalls(page, localConnect);
  expect(local).toHaveLength(3);
  const id = local[2].args.sessionId;
  await emitSsh(page, id, { type: "localShellInfo", shellVersion: "5.1.22621.4111" });
  await expect(primary(page).getByText("Windows PowerShell 5.1.22621.4111", { exact: true })).toBeVisible();
  await primary(page).locator("textarea.xterm-helper-textarea").press("A");
  await expect.poll(async () => (await sshCalls(page, "ssh_write")).filter(call => call.args.sessionId === id)).not.toEqual([]);
  await terminalShortcut(page, "Control+Shift+W");
  await expect(panes(page)).toHaveCount(3);
  const disconnected = (await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId);
  expect(new Set(disconnected)).toEqual(new Set([id]));
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
});

test("temporary split opens SFTP on its own host and saves once without replacing either backend", async ({ page }) => {
  await installSshMock(page, true, [{ alias: "other", address: "192.0.2.9", user: "other", port: 22 }]);
  await page.goto("/");
  await page.getByRole("button", { name: "快速连接 SSH", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
  await search.fill("ssh -p 2222 dev@203.0.113.55");
  await search.press("Enter");
  await expect(primary(page)).toContainText("fixture-remote");
  await terminalShortcut(page, "Control+Shift+E");
  await expect(panes(page)).toHaveCount(2);
  await expect(primary(page)).toContainText("fixture-remote");
  const calls = await sshCalls(page, "ssh_connect");
  expect(calls).toHaveLength(2);
  const host = calls[0].args.host;
  expect(host).toMatchObject({ address: "203.0.113.55", user: "dev", port: 2222 });
  expect(calls[1].args.host).toEqual(host);
  expect(calls[1].args.sessionId).not.toBe(calls[0].args.sessionId);
  for (const [index, call] of calls.entries()) await outputSsh(page, call.args.sessionId, `PRESERVED-PANE-${index}`);
  const before = await page.evaluate(() => [localStorage.getItem("suterm.hosts.v1"), localStorage.getItem("suterm.workspace.v1")].join(" "));
  expect(before).not.toContain(host.id);
  expect(before).not.toContain(host.address);
  expect(await sshCalls(page, "ssh_config_prepare")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);

  await chooseTerminalAction(page, "文件");
  const files = page.getByRole("complementary", { name: "文件", exact: true });
  await expect(files.getByRole("combobox", { name: "文件主机", exact: true })).toContainText(host.address);
  await files.getByRole("button", { name: "连接", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "tool_start")).at(-1)?.args.request.host)
    .toMatchObject({ id: host.id, address: host.address, port: host.port, user: host.user });
  await files.getByRole("button", { name: "收起文件侧栏", exact: true }).click();

  await chooseTerminalAction(page, "保存为主机");
  const dialog = page.getByRole("dialog", { name: "保存为主机", exact: true });
  await dialog.getByLabel("连接名称", { exact: true }).fill("已保存的临时节点");
  const alias = dialog.getByLabel("SSH 别名", { exact: true });
  await expect(alias).not.toHaveValue("");
  await alias.fill("saved-sftp");
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!));
  expect(saved).toEqual([expect.objectContaining({
    address: host.address, name: "已保存的临时节点", sshAlias: "saved-sftp", configLinked: true,
  })]);
  for (const [index, call] of calls.entries()) {
    const pane = panes(page).filter({ hasText: `PRESERVED-PANE-${index}` });
    await outputSsh(page, call.args.sessionId, `STILL-LIVE-${index}`);
    await expect(pane).toContainText(`STILL-LIVE-${index}`);
  }
  expect(await sshCalls(page, "ssh_connect")).toEqual(calls);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_config_prepare")).toHaveLength(1);
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(1);
  const comparisons = (await sshCalls(page, "ssh_config_snapshot")).filter(call =>
    call.args.targets?.includes(host.address) && call.args.targets.includes("saved-sftp"));
  expect(comparisons).toHaveLength(1);

  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("suterm.workspace.v1")!).recentHostIds)).toEqual([saved[0].id]);
  await page.reload();
  await expect(panes(page)).toHaveCount(0);
  await page.getByRole("button", { name: /继续连接 已保存的临时节点/ }).click();
  await expect(primary(page)).toContainText("fixture-remote");
  const reopened = await sshCalls(page, "ssh_connect");
  expect(reopened).toHaveLength(1);
  expect(reopened[0].args.host).toMatchObject({ id: saved[0].id, sshAlias: "saved-sftp", address: host.address });
});

test("explicit layout restore waits for a manual local launch and omits the temporary sibling", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "本地 PowerShell", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-local");
  await chooseTerminalAction(page, "在右侧打开 SSH 会话…");
  const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
  await search.fill("dev@198.51.100.7");
  await search.press("Enter");
  await expect(panes(page)).toHaveCount(2);
  await expect(primary(page)).toContainText("fixture-remote");
  const archive = () => page.evaluate(() => localStorage.getItem("suterm.workspace.v1") ?? "{}");
  await expect.poll(async () => JSON.parse(await archive()).sessions).toEqual([
    expect.objectContaining({ kind: "local-powershell" }),
  ]);
  const raw = await archive();
  expect(raw).not.toContain("198.51.100.7");
  expect(JSON.parse(raw).recentHostIds).toEqual([]);
  await page.reload();
  await expect(panes(page)).toHaveCount(0);
  await readWorkspaceAfterConflict(page, raw);
  await expect(panes(page)).toHaveCount(1);
  await expect(page.locator(".session-tab-trigger")).toHaveAttribute("aria-description", "等待启动");
  expect(await sshCalls(page, localConnect)).toHaveLength(0);
  await primary(page).getByRole("button", { name: "启动 PowerShell", exact: true }).click();
  await expect(primary(page)).toContainText("fixture-local");
  expect(await sshCalls(page, localConnect)).toHaveLength(1);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

const jumpHost = { alias: "through_jump", address: "192.0.2.37", user: "primary", port: 2200 };

test("editing an inherited SSH profile overrides only the changed login or port and leaves its source alias intact", async ({ page }) => {
  const profile = { id: "saved-override", name: "分组跳板", address: jumpHost.alias, configTarget: jumpHost.alias,
    user: "former-user", port: 2020, useConfigUser: true, useConfigPort: true, group: "测试", note: "", auth: "default" };
  await installSshMock(page, true, [jumpHost]);
  await page.goto("/");
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), profile);
  await page.reload();
  await expect(page.getByRole("article", { name: jumpHost.alias, exact: true })).toBeVisible();
  const savedProfile = () => page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!)[0]);
  const editor = page.getByRole("dialog", { name: "编辑主机", exact: true });
  const user = editor.getByLabel("用户名", { exact: true });
  const port = editor.getByLabel("端口", { exact: true });
  await chooseHostRowAction(page, profile.name, "编辑主机");
  await expect(user).toHaveValue(jumpHost.user);
  await expect(port).toHaveValue(String(jumpHost.port));
  await user.fill("new-operator");
  await editor.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(editor).not.toBeVisible();
  let record = await savedProfile();
  expect(record).toMatchObject({ configTarget: jumpHost.alias, user: "new-operator", useConfigPort: true });
  expect(record.useConfigUser).toBeUndefined();

  await chooseHostRowAction(page, profile.name, "编辑主机");
  await expect(user).toHaveValue("new-operator");
  await port.fill("2233");
  await editor.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(editor).not.toBeVisible();
  record = await savedProfile();
  const explicit = { id: profile.id, configTarget: jumpHost.alias, address: jumpHost.alias, user: "new-operator", port: 2233 };
  expect(record).toMatchObject(explicit);
  expect(record.useConfigUser).toBeUndefined();
  expect(record.useConfigPort).toBeUndefined();
  expect(record.sshAlias).toBeUndefined();
  expect(await sshCalls(page, "ssh_config_prepare")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);

  await page.reload();
  await page.getByRole("button", { name: `打开 ${profile.name} 终端`, exact: true }).click();
  await expect(primary(page)).toContainText("fixture-remote");
  await page.getByRole("button", { name: `打开 ${jumpHost.alias} 终端`, exact: true }).click();
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  const opened = (await sshCalls(page, "ssh_connect")).map(call => call.args.host);
  expect(opened[0]).toMatchObject(explicit);
  expect(opened[0].useConfigUser).toBeUndefined();
  expect(opened[0].useConfigPort).toBeUndefined();
  expect(opened[1]).toMatchObject({ sshAlias: jumpHost.alias, user: jumpHost.user, address: jumpHost.address, port: jumpHost.port });
});

test("saving SSH alias overrides reuses its original config and keeps explicit connection arguments after restart", async ({ page }) => {
  await installSshMock(page, true, [jumpHost]);
  await page.goto("/");
  await page.getByRole("button", { name: "快速连接 SSH", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
  await search.fill("ssh -p 2222 other@through_jump");
  await search.press("Enter");
  await expect(primary(page)).toContainText("fixture-remote");
  const opened = await sshCalls(page, "ssh_connect");
  expect(opened).toHaveLength(1);
  const endpoint = { address: "through_jump", user: "other", port: 2222 };
  expect(opened[0].args.host).toMatchObject(endpoint);
  expect(opened[0].args.host.sshAlias).toBeUndefined();

  await chooseTerminalAction(page, "保存为主机");
  const editor = page.getByRole("dialog", { name: "保存为主机", exact: true });
  await expect(editor).toContainText("沿用原 SSH 配置");
  await editor.getByLabel("连接名称", { exact: true }).fill("跳板备用账户");
  await editor.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(editor).not.toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!));
  expect(saved).toEqual([expect.objectContaining({ ...endpoint, name: "跳板备用账户", configTarget: "through_jump" })]);
  expect(saved[0].sshAlias).toBeUndefined();
  expect(await sshCalls(page, "ssh_config_prepare")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_connect")).toEqual(opened);
  await page.reload();
  await expect(panes(page)).toHaveCount(0);
  await page.getByRole("button", { name: /继续连接 跳板备用账户/ }).click();
  await expect(primary(page)).toContainText("fixture-remote");
  const reopened = await sshCalls(page, "ssh_connect");
  expect(reopened).toHaveLength(1);
  expect(reopened[0].args.host).toMatchObject({ ...endpoint, id: saved[0].id, configTarget: "through_jump" });
  expect(reopened[0].args.host.sshAlias).toBeUndefined();
  expect(reopened[0].args.host.useConfigPort).toBeUndefined();
  await expect(page.getByRole("article", { name: "through_jump", exact: true })).toBeVisible();
});

test("implicit config port and explicit port 22 have distinct temporary host identities", async ({ page }) => {
  await installSshMock(page, true, [jumpHost]);
  await page.goto("/");
  await page.getByRole("button", { name: "快速连接 SSH", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
  for (const input of ["ssh other@through_jump", "ssh -p 22 other@through_jump"]) {
    await search.fill(input);
    await search.press("Enter");
    await expect(primary(page)).toContainText("fixture-remote");
  }
  await expect(page.locator(".session-tab")).toHaveCount(2);
  const hosts = (await sshCalls(page, "ssh_connect")).map(call => call.args.host);
  expect(hosts).toHaveLength(2);
  for (const host of hosts) {
    expect(host).toMatchObject({ user: "other", address: "through_jump", port: 22 });
    expect(host.sshAlias).toBeUndefined();
  }
  expect(hosts[0].useConfigPort).toBe(true);
  expect(hosts[1].useConfigPort).toBeUndefined();
  expect(hosts[1].id).not.toBe(hosts[0].id);
});
