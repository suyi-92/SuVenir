import { expect, test } from "@playwright/test";
import { activeBackendId, chooseHostRowAction, emitSsh, hostRowConnect, installSshMock, setConnectionPanelOpen, sshCalls } from "./ssh-fixture";

const hosts = ["left", "right"].map((id, index) => ({
  id, name: "dev-api", address: `192.0.2.${10 + index}`, port: 22, user: "demo", group: "开发", note: "",
}));

test("the activity rail previews an IP and only forgets all ports after explicit confirmation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installSshMock(page);
  await page.addInitScript(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), hosts);
  await page.goto("/");
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const original = runtime.invoke;
    const calls: Array<{ command: string; args: Record<string, string> }> = [];
    const fixture = { calls, revision: "revision-1", count: 3, holdPreview: false, holdForget: false,
      finishPreview: null as (() => void) | null, finishForget: null as (() => void) | null };
    (window as any).__forgetHost = fixture;
    runtime.invoke = async (command: string, args: Record<string, string>) => {
      if (command === "ssh_known_hosts_preview") {
        calls.push({ command, args });
        const ip = args.ip === "2001:0DB8:0:0:0:0:0:0041" ? "2001:db8::41" : args.ip;
        if (!["192.0.2.10", "2001:db8::41"].includes(ip)) throw new Error("请输入不带端口的 IPv4 或 IPv6 地址。");
        if (fixture.holdPreview) await new Promise<void>(resolve => { fixture.finishPreview = resolve; });
        return { ip, count: fixture.count, revision: fixture.revision };
      }
      if (command === "ssh_known_hosts_forget") {
        calls.push({ command, args });
        if (args.revision !== fixture.revision) throw new Error("主机指纹文件已被修改，请重新查找。");
        if (fixture.holdForget) await new Promise<void>(resolve => { fixture.finishForget = resolve; });
        const count = fixture.count;
        fixture.count = 0;
        return { count, errors: [] };
      }
      return original(command, args);
    };
  });

  const rail = page.getByRole("navigation", { name: "活动栏", exact: true });
  const entry = rail.getByRole("button", { name: "忘记主机", exact: true });
  const theme = rail.getByRole("button", { name: /^切换[深浅]色模式$/u });
  const settings = rail.getByRole("button", { name: "应用设置", exact: true });
  const tip = page.getByRole("tooltip", { name: "忘记主机", exact: true });
  const panel = page.getByRole("complementary", { name: "连接面板", exact: true });
  const popup = page.getByRole("dialog", { name: "忘记主机", exact: true });
  const ip = popup.getByRole("textbox", { name: "主机 IP", exact: true });
  const forget = popup.getByRole("button", { name: "忘记所有端口", exact: true });
  const lookUp = popup.getByRole("button", { name: "查找指纹", exact: true });
  const writes = () => page.evaluate(() => (window as any).__forgetHost.calls.filter((call: any) => call.command === "ssh_known_hosts_forget"));
  const listArea = panel.locator(".connection-browser-results-area");
  await expect(page.getByRole("button", { name: "忘记主机", exact: true })).toHaveCount(1);
  await expect(entry).toHaveAttribute("data-icon-only", "true");
  await expect(panel.getByRole("button", { name: "忘记主机", exact: true })).toHaveCount(0);
  const configSummary = panel.locator(":scope > .connection-config > summary");
  await expect(configSummary).toHaveText("SSH config 主机");
  expect((await configSummary.boundingBox())?.height).toBe(28);
  const dividers = await rail.locator(".activity-group-divider").evaluateAll(groups => groups.map(group => {
    const { borderTopWidth, borderTopStyle, borderTopColor } = getComputedStyle(group);
    return { borderTopWidth, borderTopStyle, borderTopColor, width: group.getBoundingClientRect().width };
  }));
  expect(dividers).toHaveLength(2);
  expect(dividers[0]).toMatchObject({ borderTopWidth: "1px", borderTopStyle: "solid", width: 22 });
  expect(dividers[1]).toEqual(dividers[0]);
  const [railBox, entryBox, themeBox, settingsBox] = await Promise.all([rail, entry, theme, settings].map(control => control.boundingBox()));
  expect(railBox?.width).toBe(48);
  expect(entryBox).toMatchObject({ x: themeBox!.x, width: themeBox!.width, height: themeBox!.height });
  expect(themeBox!.y).toBe(entryBox!.y + entryBox!.height + 15);
  expect(settingsBox!.y).toBe(themeBox!.y + themeBox!.height + 4);
  expect(settingsBox!.y + settingsBox!.height).toBe(railBox!.y + railBox!.height - 8);
  const listBounds = await listArea.boundingBox();
  await entry.hover();
  await expect(tip).toBeVisible();
  await entry.press("Enter");
  await expect(ip).toBeFocused();
  await expect(tip).toBeHidden();
  await expect(popup).toHaveAttribute("data-side", "right");
  await expect(popup).toHaveAttribute("data-align", "end");
  await expect(popup).toHaveAttribute("aria-modal", "false");
  expect(await listArea.boundingBox()).toEqual(listBounds);
  await expect(ip).toHaveValue("");
  await ip.fill("192.0.2.10:2222");
  await lookUp.click();
  await expect(popup.getByText(/请输入不带端口的 IPv4 或 IPv6 地址/)).toBeVisible();
  await expect(forget).toHaveCount(0);

  await ip.fill("192.0.2.10");
  await ip.press("Enter");
  await expect(popup.getByText(/找到 192\.0\.2\.10 的 3 条主机指纹记录/)).toBeVisible();
  expect(await writes()).toHaveLength(0);
  await ip.press("Escape");
  await expect(popup).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(entry).toBeFocused();
  await expect(tip).toBeHidden();
  await entry.press("Enter");
  await expect(ip).toHaveValue("");
  await expect(forget).toHaveCount(0);
  await ip.fill("2001:0DB8:0:0:0:0:0:0041");
  await lookUp.click();
  await expect(popup.getByText(/找到 2001:db8::41 的 3 条主机指纹记录/)).toBeVisible();
  await ip.fill("2001:db8::41");
  await expect(forget).toHaveCount(0);
  await ip.fill("2001:0DB8:0:0:0:0:0:0041");
  await lookUp.click();
  await expect(forget).toBeVisible();
  await page.evaluate(() => { (window as any).__forgetHost.revision = "revision-2"; });
  await forget.click();
  await expect(popup.getByText(/主机指纹文件已被修改，请重新查找/)).toBeVisible();
  await expect(forget).toHaveCount(0);

  await page.evaluate(() => { (window as any).__forgetHost.holdPreview = true; });
  await lookUp.click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__forgetHost.finishPreview))).toBe(true);
  await setConnectionPanelOpen(page, false);
  await expect(popup).toBeHidden();
  await expect(panel).toBeHidden();
  await expect(entry).toBeEnabled();
  await entry.click();
  await expect(panel).toBeHidden();
  await expect(ip).toHaveValue("");
  await expect(ip).not.toBeEditable();
  await page.evaluate(() => {
    const fixture = (window as any).__forgetHost;
    fixture.holdPreview = false;
    fixture.finishPreview();
  });
  await expect(ip).toBeEditable();
  await expect(forget).toHaveCount(0);

  await ip.fill("2001:0DB8:0:0:0:0:0:0041");
  await lookUp.click();
  await page.evaluate(() => { (window as any).__forgetHost.holdForget = true; });
  await forget.click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__forgetHost.finishForget))).toBe(true);
  await settings.evaluate((button: HTMLButtonElement) => button.click());
  const center = page.getByRole("dialog", { name: "应用设置", exact: true });
  await expect(center).toBeVisible();
  await expect(popup).toBeHidden();
  await center.getByRole("textbox", { name: "搜索设置" }).fill("忘记主机");
  await expect(center.getByText("没有匹配设置")).toBeVisible();
  await center.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(popup).toBeHidden();
  await entry.click();
  await expect(ip).toHaveValue("");
  await expect(forget).toHaveCount(0);
  await expect(popup.getByRole("status").filter({ hasText: "正在清除 2001:db8::41 的主机指纹记录" })).toBeVisible();
  await ip.press("Escape");
  await expect(popup).toBeHidden();
  await page.evaluate(() => (window as any).__forgetHost.finishForget());
  const forward = rail.getByRole("button", { name: "端口转发", exact: true });
  await forward.click();
  await expect(forward).toHaveAttribute("aria-expanded", "true");
  await entry.click();
  await expect(forward).toHaveAttribute("aria-expanded", "true");
  await expect(popup.getByRole("status").filter({ hasText: "2001:db8::41 · 已清除 3 条主机指纹记录" })).toBeVisible();
  expect(await writes()).toEqual([
    { command: "ssh_known_hosts_forget", args: { ip: "2001:db8::41", revision: "revision-1" } },
    { command: "ssh_known_hosts_forget", args: { ip: "2001:db8::41", revision: "revision-2" } },
  ]);
  await ip.fill("2001:db8::41");
  await lookUp.click();
  await expect(popup.getByText("未找到 2001:db8::41 的主机指纹记录。", { exact: true })).toBeVisible();
  await expect(forget).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!))).toEqual(hosts);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

test("a host row context menu forgets an IP or hostname host after automatic preview", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const mixedHosts = [
    { id: "ip-host", name: "Dmit-US-LA-EB", address: "192.0.2.10", port: 22, user: "root", group: "SSH config", note: "" },
    { id: "domain-host", name: "autodl-vGPU", address: "Connect.Example.COM", port: 31234, user: "root", group: "SSH config", note: "" },
  ];
  await installSshMock(page);
  await page.addInitScript(items => localStorage.setItem("suterm.hosts.v1", JSON.stringify(items)), mixedHosts);
  await page.goto("/");
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const original = runtime.invoke;
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const counts: Record<string, number> = { "192.0.2.10": 2, "connect.example.com": 3 };
    const ctl = { holdForget: true, finishForget: null as (() => void) | null };
    (window as any).__hostRowForgetCalls = calls;
    (window as any).__hostRowForgetCtl = ctl;
    runtime.invoke = async (command: string, args: Record<string, unknown>) => {
      if (command === "ssh_known_hosts_preview") {
        calls.push({ command, args });
        const raw = String(args.ip ?? "").trim();
        const canonical = args.allowHostname ? raw.toLowerCase() : raw;
        return { ip: canonical, count: counts[canonical] ?? 0, revision: `rev-${canonical}` };
      }
      if (command === "ssh_known_hosts_forget") {
        calls.push({ command, args });
        if (ctl.holdForget) await new Promise<void>(resolve => { ctl.finishForget = resolve; });
        const key = String(args.ip ?? "").toLowerCase();
        const count = counts[key] ?? 0;
        counts[key] = 0;
        return { count, errors: [] };
      }
      return original(command, args);
    };
  });

  await chooseHostRowAction(page, "Dmit-US-LA-EB", "忘记主机");
  const dialog = page.getByRole("dialog", { name: "忘记主机", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("找到 192.0.2.10 的 2 条主机指纹记录，确认后将清除。", { exact: true })).toBeVisible();

  // Drag the dialog left/up and verify clicking "忘记所有端口" neither stacks Notices nor resets/shifts dialog position
  const beforeBox = (await dialog.boundingBox())!;
  const header = dialog.locator(".sk-dialog-header");
  const headerBox = (await header.boundingBox())!;
  await page.mouse.move(headerBox.x + 80, headerBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(headerBox.x - 40, headerBox.y - 16, { steps: 4 });
  await page.mouse.up();
  const draggedBox = (await dialog.boundingBox())!;
  expect(Math.round(draggedBox.x - beforeBox.x)).toBe(-120);
  expect(Math.round(draggedBox.y - beforeBox.y)).toBe(-36);

  await dialog.getByRole("button", { name: "忘记所有端口", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__hostRowForgetCtl.finishForget))).toBe(true);
  await expect(dialog.getByRole("status").filter({ hasText: "正在清除 192.0.2.10 的主机指纹记录。" })).toBeVisible();
  await expect(dialog.locator('[role="status"], [role="alert"]')).toHaveCount(1);
  const inFlightBox = (await dialog.boundingBox())!;
  expect(Math.round(inFlightBox.x)).toBe(Math.round(draggedBox.x));
  expect(Math.round(inFlightBox.y)).toBe(Math.round(draggedBox.y));

  await page.evaluate(() => {
    const ctl = (window as any).__hostRowForgetCtl;
    ctl.holdForget = false;
    ctl.finishForget();
  });
  await expect(dialog.getByRole("status").filter({ hasText: "192.0.2.10 · 已清除 2 条主机指纹记录。" })).toBeVisible();
  await expect(dialog.locator('[role="status"], [role="alert"]')).toHaveCount(1);
  const afterBox = (await dialog.boundingBox())!;
  expect(Math.round(afterBox.x)).toBe(Math.round(draggedBox.x));
  expect(Math.round(afterBox.y)).toBe(Math.round(draggedBox.y));

  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(hostRowConnect(page.getByRole("article", { name: "Dmit-US-LA-EB" }))).toBeFocused();

  await chooseHostRowAction(page, "autodl-vGPU", "忘记主机");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("找到 connect.example.com 的 3 条主机指纹记录，确认后将清除。", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "忘记所有端口", exact: true }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "connect.example.com · 已清除 3 条主机指纹记录。" })).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toBeHidden();

  expect(await page.evaluate(() => (window as any).__hostRowForgetCalls)).toEqual([
    { command: "ssh_known_hosts_preview", args: { ip: "192.0.2.10" } },
    { command: "ssh_known_hosts_forget", args: { ip: "192.0.2.10", revision: "rev-192.0.2.10" } },
    { command: "ssh_known_hosts_preview", args: { ip: "Connect.Example.COM", allowHostname: true } },
    { command: "ssh_known_hosts_forget", args: { ip: "connect.example.com", revision: "rev-connect.example.com", allowHostname: true } },
  ]);
});

test("the browser activity rail omits the desktop-only forget host control", async ({ page }) => {
  await page.addInitScript(items => localStorage.setItem("suterm.hosts.v1", JSON.stringify(items)), hosts.slice(0, 1));
  await page.goto("/");
  const rail = page.getByRole("navigation", { name: "活动栏", exact: true });
  await expect(rail.getByRole("button", { name: "应用设置", exact: true })).toBeVisible();
  await expect(rail.getByRole("button", { name: "忘记主机", exact: true })).toHaveCount(0);
  await expect(rail.locator(".activity-group-divider")).toHaveCount(1);
  await hostRowConnect(page.getByRole("article", { name: "dev-api" })).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "忘记主机", exact: true })).toHaveCount(0);
});

test("recording settings can be saved offline, compare the read revision and keep a conflicting draft", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    const policy = { status: "ready", raw: "before", message: "", settings: { fileBytes: 64 * 1024 ** 2,
      totalBytes: 256 * 1024 ** 2, retentionDays: 30, retentionCount: 100, rotate: false, autoPrune: false } };
    (window as any).__settingsPolicy = policy;
    runtime.invoke = async (command: string, args: any) => {
      if (command === "terminal_recording_settings") return structuredClone(policy);
      if (command === "terminal_recording_list") return [];
      if (command === "terminal_recording_settings_save") {
        if (args.sourceRaw !== policy.raw) throw new Error("录制策略已在其他窗口修改");
        policy.settings = args.settings; policy.raw = JSON.stringify(args.settings);
        return structuredClone(policy);
      }
      return previous(command, args);
    };
  });
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const center = page.getByRole("dialog", { name: "应用设置" });
  await center.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "终端录制" }).click();
  const days = center.getByRole("spinbutton", { name: "保留天数" });
  await expect(center.getByRole("spinbutton", { name: "单条录制限额 (MiB)" })).toHaveValue("64");
  await days.fill("22");
  await page.evaluate(() => { (window as any).__settingsPolicy.raw = "external-change"; });
  await center.getByRole("button", { name: "保存录制策略" }).click();
  await expect(center.getByText(/录制策略已在其他窗口修改/)).toBeVisible();
  await expect(days).toHaveValue("22");
  await center.getByRole("button", { name: "重新读取策略" }).click();
  await expect(days).toHaveValue("30");
  await days.fill("24"); await center.getByRole("button", { name: "保存录制策略" }).click();
  await expect(center.getByText("录制策略已保存")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__settingsPolicy.settings.retentionDays)).toBe(24);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

test("global search keeps global preferences and host-specific settings are edited on their host", async ({ page }) => {
  await installSshMock(page);
  await page.addInitScript(hosts => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
  }, hosts);
  await page.goto("/");
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const center = page.getByRole("dialog", { name: "应用设置" });
  const search = center.getByRole("textbox", { name: "搜索设置" });
  const nav = center.getByRole("navigation", { name: "设置分类" });
  await center.getByLabel("默认字号", { exact: true }).fill("17");
  await search.fill("GBK");
  await expect(center.getByText("没有匹配设置")).toBeVisible();
  await expect(center.getByRole("combobox", { name: "选择主机" })).toHaveCount(0);
  await search.fill("录制");
  await search.press("ArrowDown"); await search.press("Enter");
  await expect(center.getByRole("spinbutton", { name: "全局录制限额 (MiB)" })).toBeFocused();
  await search.fill("重连");
  await expect(center.getByText("没有匹配设置")).toBeVisible();
  await search.press("Escape");
  await nav.getByRole("button", { name: "终端录制" }).press("Home");
  await expect(center.getByLabel("默认字号", { exact: true })).toHaveValue("17");
  await search.fill("Shell 集成");
  await expect(center.getByRole("button", { name: "终端增强", exact: true })).toHaveCount(2);
  await search.press("Enter");
  const enhancements = center.getByRole("region", { name: "终端增强", exact: true });
  await expect(enhancements).toContainText("连接 SSH 终端后可使用终端增强。");
  await expect(enhancements.getByRole("button", { name: "高级", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("button", { name: "终端增强", exact: true })).toBeFocused();
  await expect(enhancements.locator(".terminal-enhancement")).not.toBeFocused();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect((await sshCalls(page, "ssh_connect")).length).toBe(0);
  await center.getByRole("button", { name: "使用帮助" }).click();
  const help = page.getByRole("dialog", { name: "SuTerm 使用帮助" });
  await expect(help).toBeVisible(); await help.press("Escape");
  await expect(help).toBeHidden();
  await expect(center.getByRole("button", { name: "使用帮助" })).toBeFocused();
  await nav.getByRole("button", { name: "终端外观", exact: true }).click();
  await expect(center.getByLabel("默认字号", { exact: true })).toHaveValue("17");
  await center.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(center).toBeHidden();
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  await expect(center.getByLabel("默认字号", { exact: true })).toHaveValue("14");
  await center.getByRole("button", { name: "关闭", exact: true }).click();
  const row = page.getByRole("article", { name: "dev-api" }).filter({ hasText: "192.0.2.11" });
  await hostRowConnect(row).press("Shift+F10");
  await page.getByRole("menuitem", { name: "编辑主机" }).click();
  const editor = page.getByRole("dialog", { name: "编辑主机", exact: true });
  const preferencesButton = editor.getByRole("button", { name: "主机编码与命令历史", exact: true });
  await preferencesButton.click();
  const preferences = page.getByRole("dialog", { name: "主机编码与命令历史", exact: true });
  await preferences.getByRole("combobox", { name: "主机默认编码" }).click();
  await page.getByRole("option", { name: "GBK", exact: true }).click();
  await preferences.getByRole("button", { name: "保存主机默认编码" }).click();
  await expect.poll(() => page.evaluate(() => [localStorage.getItem("suterm.encoding.left"), localStorage.getItem("suterm.encoding.right")])).toEqual([null, "gbk"]);
  const history = preferences.getByRole("checkbox", { name: "为此主机持久保存命令历史" });
  await history.click();
  await expect(history).toBeChecked();
  await preferences.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(preferences).toBeHidden();
  await expect(preferencesButton).toBeFocused();
  await preferencesButton.click();
  await expect(history).toBeChecked();

});

test("terminal enhancements wait for the original connecting SSH attempt", async ({ page }) => {
  await installSshMock(page, false);
  await page.addInitScript(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), hosts[0]);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 dev-api 终端", exact: true }).click();
  const backendId = await activeBackendId(page);
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await settings.getByRole("button", { name: "终端增强", exact: true }).click();
  const section = settings.getByRole("region", { name: "终端增强", exact: true });
  await expect(section).toContainText("demo@192.0.2.10:22");
  await expect(section.getByRole("status")).toContainText("正在连接");
  const enable = section.getByRole("button", { name: "开启当前会话" });
  await expect(enable).toHaveCount(0);
  await expect(section.getByRole("button", { name: "高级" })).toHaveCount(0);

  await emitSsh(page, backendId, { type: "status", status: "running", phase: "shared-channel" });
  await expect(section.getByRole("status")).toContainText("正在连接");
  await expect(enable).toHaveCount(0);
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  await settings.getByRole("button", { name: "终端增强", exact: true }).click();
  await expect(section.getByRole("status")).toContainText("正在连接");

  await emitSsh(page, backendId, { type: "status", status: "connected" });
  await expect(section.getByRole("status")).toContainText("未开启");
  await expect(enable).toBeDisabled();
  const shell = section.getByRole("combobox", { name: "当前会话 Shell" });
  const search = settings.getByRole("textbox", { name: "搜索设置" });
  await search.fill("鼠标");
  await search.press("Enter");
  await expect(shell).toBeFocused();
  const advanced = section.getByRole("button", { name: "高级", exact: true });
  await advanced.click();
  await expect(advanced).toBeFocused();
  await expect(section.locator(".terminal-enhancement")).not.toBeFocused();
  await shell.click();
  await page.getByRole("option", { name: "Bash", exact: true }).click();
  await expect(enable).toBeEnabled();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
});

test("switching theme mode repeatedly inside settings dialog keeps the dialog open", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 880 });
  await page.goto("/");
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await expect(settings).toBeVisible();
  await settings.getByRole("radio", { name: /空气玻璃/u }).click();
  const modeCombo = settings.getByRole("combobox", { name: "界面主题", exact: true });
  for (const [label, expectedTheme] of [["深色", "dark"], ["浅色", "light"], ["深色", "dark"], ["浅色", "light"]] as const) {
    await modeCombo.click();
    const listbox = page.getByRole("listbox");
    await expect(listbox).toBeVisible();
    await listbox.getByRole("option", { name: label, exact: true }).click();
    await expect(listbox).toBeHidden();
    await expect(page.locator("html")).toHaveAttribute("data-theme", expectedTheme);
    await expect(settings).toBeVisible();
  }
  await settings.getByRole("radio", { name: /人文纸墨/u }).click();
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(settings).toBeHidden();
});

test("host key conflict status bar clears offending fingerprint and reconnects, sidebars share one width, and tab menu edits host", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const targetHost = {
    id: "shandun",
    name: "ShanDun-US-9929-GTT",
    address: "216.36.89.73",
    port: 22,
    user: "root",
    group: "VPS",
    note: "",
  };
  await installSshMock(page);
  await page.addInitScript(item => localStorage.setItem("suterm.hosts.v1", JSON.stringify([item])), targetHost);
  await page.goto("/");
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const original = runtime.invoke;
    let remaining = 1;
    runtime.invoke = async (command: string, args: Record<string, unknown>) => {
      if (command === "ssh_known_hosts_preview") {
        return { ip: String(args.ip), count: remaining, revision: "rev-conflict-1" };
      }
      if (command === "ssh_known_hosts_forget") {
        const deleted = remaining;
        remaining = 0;
        return { count: deleted, errors: [] };
      }
      return original(command, args);
    };
  });

  const rail = page.getByRole("navigation", { name: "活动栏", exact: true });
  const connectionPanel = page.getByRole("complementary", { name: "连接面板", exact: true });
  const initialWidth = Math.round((await connectionPanel.boundingBox())!.width);

  await page.getByRole("separator", { name: "调整侧栏宽度", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  const resizedWidth = initialWidth + 16;
  await expect.poll(async () => Math.round((await connectionPanel.boundingBox())!.width)).toBe(resizedWidth);
  expect(await page.evaluate(() => localStorage.getItem("suterm.sidebar-width.v1"))).toBe(String(resizedWidth));

  for (const label of ["常用指令", "Linux 主机监控", "端口转发"] as const) {
    await rail.getByRole("button", { name: label, exact: true }).click();
    const panel = page.locator(".workbench-body > aside:visible");
    await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(resizedWidth);
  }

  await rail.getByRole("button", { name: "主机", exact: true }).click();
  await expect.poll(async () => Math.round((await connectionPanel.boundingBox())!.width)).toBe(resizedWidth);

  await hostRowConnect(page.getByRole("article", { name: "ShanDun-US-9929-GTT" })).click();
  const firstBackendId = await activeBackendId(page);
  await emitSsh(page, firstBackendId, {
    type: "status",
    status: "error",
    message: "SSH transport 已断开: @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@ @ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@ Offending ED25519 key in C:\\\\Users\\\\suyi/.ssh/known_hosts:273 Host key for 216.36.89.73 has changed and you have requested strict checking. Host key verification failed.",
  });

  const statusOverlay = page.locator('.session-pane[data-primary="true"] .terminal-connection-status');
  await expect(statusOverlay).toContainText("远端主机密钥已变更（known_hosts:273 指纹冲突），请核实后清除旧指纹再重连");
  await expect(statusOverlay).not.toContainText("@@@@@@");

  await statusOverlay.getByRole("button", { name: "清除旧指纹", exact: true }).click();
  const forgetDialog = page.getByRole("dialog", { name: "忘记主机", exact: true });
  await expect(forgetDialog).toBeVisible();
  await expect(forgetDialog.getByText("找到 216.36.89.73 的 1 条主机指纹记录，确认后将清除。", { exact: true })).toBeVisible();
  await forgetDialog.getByRole("button", { name: "忘记所有端口", exact: true }).click();
  await expect(forgetDialog.getByText("216.36.89.73 · 已清除 1 条主机指纹记录。", { exact: true })).toBeVisible();
  await forgetDialog.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(forgetDialog).toBeHidden();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);

  await rail.getByRole("button", { name: "文件", exact: true }).click();
  const sftpPanel = page.locator("#sftp-panel");
  await expect.poll(async () => Math.round((await sftpPanel.boundingBox())!.width)).toBe(resizedWidth);

  const tabButton = page.getByRole("button", { name: "切换到 ShanDun-US-9929-GTT 会话 1", exact: true });
  await tabButton.click({ button: "right" });
  await page.getByRole("menuitem", { name: "编辑主机", exact: true }).click();
  const editDialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
  await expect(editDialog).toBeVisible();
  await expect(editDialog.getByRole("textbox", { name: "连接名称", exact: true })).toHaveValue("ShanDun-US-9929-GTT");
});
