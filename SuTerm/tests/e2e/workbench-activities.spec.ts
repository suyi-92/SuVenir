import { expect, test } from "@playwright/test";
import { chooseApplicationAction, chooseTerminalAction, hostRowConnect, installSshMock, outputSsh, setConnectionPanelOpen, sshCalls } from "./ssh-fixture";
import { fileOptionDialog } from "./sftp-explorer-fixture";

test("a host row menu accepts pointer clicks beside a wide tool at minimum size", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await installSshMock(page, true, [{ alias: "row-target", address: "192.0.2.49", port: 22, user: "demo" }]);
  await page.goto("/");
  const rail = page.getByRole("navigation", { name: "活动栏" });
  await setConnectionPanelOpen(page, false);
  await rail.getByRole("button", { name: "文件" }).click();
  const files = page.getByRole("complementary", { name: "文件" });
  await expect(files).toBeVisible();
  await setConnectionPanelOpen(page, true);
  const row = page.getByRole("complementary", { name: "连接面板" }).getByRole("article", { name: "row-target" });
  const button = hostRowConnect(row);
  await button.click({button:"right"});
  await expect(page.getByRole("menuitem")).toHaveText(["编辑主机","复制主机名称","复制主机地址","忘记主机","移除主机"]);
  await expect(page.locator('[data-sk-menu-content][data-state="open"] [role="separator"]')).toHaveCount(2);
  await page.keyboard.press("Escape");
  await button.press("Enter");
  await button.press("Shift+F10");
  await expect(page.getByRole("menuitem", {name:"另开会话"})).toBeVisible();
  await page.keyboard.press("Escape");
  await rail.getByRole("button",{name:"文件",exact:true}).click();
  await expect(files.getByRole("combobox", { name: "文件主机" })).toContainText("row-target");
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
});

test("forty hosts share a keyboard-accessible sidebar with background jobs and keep their pane identities", async ({ page }) => {
  const aliases = Array.from({ length: 20 }, (_, i) => ({
    alias: `config-${i}`, address: `192.0.2.${i + 1}`, port: 22, user: "demo", identityFile: "C:/demo/key"
  }));
  const saved = Array.from({ length: 20 }, (_, i) => ({
    id: `saved-${i}`, name: i < 2 ? "同名节点" : `local-long-host-${i}`, address: `198.51.100.${i + 1}`,
    port: 22, user: "demo", group: "构建", note: `测试备注 ${i}`,
  }));
  await installSshMock(page, true, aliases);
  await page.goto("/");
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), saved);
  await page.reload();
  const rail = page.getByRole("navigation", { name: "活动栏" });
  const hosts = page.getByRole("complementary", { name: "连接面板" });
  await expect(rail.getByRole("button", { name: "主机", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(hosts.getByRole("article")).toHaveCount(40);
  const leftEdges = await hosts.locator(".host-row .session-dot").evaluateAll(dots =>
    dots.map(dot => dot.getBoundingClientRect().left));
  expect(Math.max(...leftEdges) - Math.min(...leftEdges)).toBeLessThan(1);
  const duplicates = hosts.getByRole("article", { name: "同名节点", exact: true });
  await expect(duplicates.first()).toContainText("198.51.100.1");
  await expect(duplicates.last()).toContainText("198.51.100.2");
  await duplicates.last().getByRole("button", { name: "打开 同名节点 终端" }).press("Enter");
  expect((await sshCalls(page, "ssh_connect"))[0].args.host.id).toBe("saved-1");
  await chooseTerminalAction(page,"左右分屏");
  const panes = page.locator(".session-pane:visible");
  await expect(panes).toHaveCount(2);
  const paneIds = () => panes.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-pane-session-id")));
  const original = await paneIds();
  const calls = await sshCalls(page, "ssh_connect");
  const currentPane = page.locator('.session-pane[data-primary="true"]');
  const primaryId = await currentPane.getAttribute("data-pane-session-id");
  await duplicates.last().getByRole("button", { name: "切换到 同名节点 终端" }).press("Enter");
  await expect(currentPane).toHaveAttribute("data-pane-session-id", primaryId!);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);

  await expect(rail.getByRole("button", {name:"任务",exact:true})).toHaveCount(0);
  await rail.getByRole("button",{name:"文件",exact:true}).click();
  await expect(hosts).toBeHidden();
  await outputSsh(page,calls[0].args.sessionId,"\r\nSTILL_RUNNING\r\n");
  await expect(panes.first().locator(".xterm-rows")).toContainText("STILL_RUNNING");
  await setConnectionPanelOpen(page,true);
  expect(await paneIds()).toEqual(original);
  expect(await sshCalls(page,"ssh_disconnect")).toHaveLength(0);
  const entry = hostRowConnect(duplicates.first());
  await entry.press("Shift+F10");
  await page.getByRole("menuitem",{name:"编辑主机"}).press("Enter");
  await page.getByRole("dialog").getByRole("button",{name:"主机诊断",exact:true}).click();
  const check=page.getByRole("dialog",{name:"主机诊断",exact:true});
  await check.getByRole("button",{name:"开始检查"}).click();
  expect((await sshCalls(page,"tool_start"))[0].args.request.host.id).toBe("saved-0");
  await rail.getByRole("button", { name: "主机诊断", exact: true }).press("Enter");
  await expect(check).toContainText("已定位此检查作业");
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});
test("matching host names expose different accounts and groups on row actions", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(() => {
    const hosts = [["ops", "生产"], ["ops", "验收"], ["tester", "验收"]].map(([user, group], i) => ({
      id: `same-endpoint-${i}`, name: "网关", address: "192.0.2.6", port: 22, user, group, note: "",
    }));
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
  });
  await page.reload();
  const rows = page.getByRole("article", { name: "网关", exact: true });
  const labels = ["生产 · ops@192.0.2.6:22", "验收 · ops@192.0.2.6:22", "tester@192.0.2.6:22"];
  const visible = ["分组 生产", "验收 · ops", "账号 tester"];
  for (const [index, label] of labels.entries()) {
    await expect(rows.nth(index).locator(".host-row-qualifier")).toHaveText(visible[index]);
    const open = rows.nth(index).getByRole("button", { name: `打开 网关 终端 · ${label}`, exact: true });
    await open.hover();
    await expect(page.getByRole("tooltip", { name: `网关 · ${label}`, exact: true })).toBeVisible();
    await page.mouse.move(500, 120, { steps: 8 });
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await open.press("Shift+F10");
    const menu = page.getByRole("menu", {name:"网关 操作"});
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(open).toBeFocused();
  }
  await rows.nth(1).getByRole("button", { name: `打开 网关 终端 · ${labels[1]}`, exact: true }).press("Enter");
  expect((await sshCalls(page, "ssh_connect"))[0].args.host.id).toBe("same-endpoint-1");
  await page.getByRole("button", { name: "关闭 网关 会话 1", exact: true }).press("Enter");
  await expect(page.getByRole("list", { name: "最近连接" }).getByRole("button"))
    .toHaveAccessibleName(`继续连接 网关，${labels[1]}`);
});

test("duplicate rows show their distinguishing detail below the full name at both desktop widths", async ({ page }) => {
  const base = { name: "同名节点", address: "127.0.0.1", user: "qa-ime", port: 54001, group: "运维", note: "" };
  const hosts = [
    base, { ...base, port: 54002, group: "研发" },
    { ...base, name: "账号节点", user: "ops" }, { ...base, name: "账号节点" },
    { ...base, name: "地址节点" }, { ...base, name: "地址节点", address: "localhost" },
    { ...base, name: "分组节点" }, { ...base, name: "分组节点", group: "研发" },
    { ...base, name: "别名节点", sshAlias: "east" }, { ...base, name: "别名节点", sshAlias: "west" },
    { ...base, name: "普通节点" },
  ].map((host, index) => ({ ...host, id: `visible-detail-${index}` }));
  const expected = ["端口 54001", "账号 ops", "账号 qa-ime", "127.0.0.1", "localhost", "分组 运维", "别名 east", "别名 west", "端口 54002", "分组 研发"];
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(hosts => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    localStorage.setItem("suterm.host-sort.v1", "original");
  }, hosts);
  await page.reload();
  for (const viewport of [{ width: 920, height: 620 }, { width: 1400, height: 900 }]) {
    await page.setViewportSize(viewport);
    const rows = page.locator(".host-row");
    await expect(rows.locator(".host-row-qualifier")).toHaveText(expected);
    const measurements = await rows.evaluateAll(rows => rows.map(row => {
      const name = row.querySelector<HTMLElement>(".host-row-name")!;
      const detail = row.querySelector<HTMLElement>(".host-row-qualifier");
      const bounds = row.querySelector("button")!.getBoundingClientRect();
      return {
        qualified: detail !== null,
        height: row.getBoundingClientRect().height,
        fullName: name.scrollWidth <= name.clientWidth,
        detailFits: !detail || detail.scrollWidth <= detail.clientWidth
          && detail.getBoundingClientRect().top >= name.getBoundingClientRect().bottom
          && detail.getBoundingClientRect().bottom <= bounds.bottom
          && detail.getBoundingClientRect().right <= bounds.right,
      };
    }));
    expect(measurements.every(row => row.fullName && row.detailFits)).toBe(true);
    expect(measurements.filter(row => !row.qualified).map(row => row.height)).toEqual([32]);
    expect(measurements.filter(row => row.qualified).every(row => row.height > 32)).toBe(true);
  }
});

test("a new workbench run keeps a saved forwarding policy and resets the SFTP connection policy", async ({ page }) => {
  const host = { id: "restart-target", name: "重连验收", address: "192.0.2.81", port: 22, user: "ops", group: "运维", note: "" };
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(host => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("suterm.port-forwards.v1", JSON.stringify({ version: 2, rules: [{
      id: "restart-rule", hostId: host.id, name: "服务端口", kind: "local", localPort: 11080,
      target: "127.0.0.1", targetPort: 8080, autoStart: false, autoReconnect: false,
    }] }));
  }, host);
  await page.reload();

  const files = page.getByRole("complementary", { name: "文件", exact: true });
  const reconnectFile = fileOptionDialog(page, "连接选项").getByRole("checkbox", { name: `${host.name} · SFTP断线后自动重连（仅本次运行）`, exact: true });
  await setConnectionPanelOpen(page,true);
  await hostRowConnect(page.getByRole("article",{name:host.name})).click();
  await chooseApplicationAction(page,"文件");
  await files.getByRole("button", { name: "连接", exact: true }).click();
  await files.getByRole("button",{name:"文件设置"}).click();
  await page.getByRole("menuitem",{name:"连接选项"}).click();
  await reconnectFile.check();
  await expect(reconnectFile).toBeChecked();
  await files.getByRole("button", { name: "收起文件侧栏" }).click();

  const forward = page.getByRole("complementary", { name: "端口转发", exact: true });
  const rule = forward.getByRole("region", { name: "服务端口 转发规则", exact: true });
  const reconnectForward = forward.getByRole("checkbox", { name: "意外断线后自动重连", exact: true });
  await chooseApplicationAction(page, "端口转发");
  await rule.getByRole("button", { name: "编辑规则" }).click();
  await reconnectForward.check();
  await forward.getByRole("button", { name: "保存转发规则" }).click();
  await expect(reconnectForward).toHaveCount(0);

  await page.reload();
  await chooseApplicationAction(page, "端口转发");
  await rule.getByRole("button", { name: "编辑规则" }).click();
  await expect(reconnectForward).toBeChecked();
  await forward.getByRole("button", { name: "收起端口转发侧栏" }).click();
  await setConnectionPanelOpen(page,true);
  await hostRowConnect(page.getByRole("article",{name:host.name})).click();
  await chooseApplicationAction(page,"文件");
  const connect = files.getByRole("button", { name: "连接", exact: true });
  await expect(connect).toBeEnabled();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  await connect.click();
  await files.getByRole("button",{name:"文件设置"}).click();
  await page.getByRole("menuitem",{name:"连接选项"}).click();
  await expect(reconnectFile).toBeVisible();
  await expect(reconnectFile).not.toBeChecked();
  const jobs = await sshCalls(page, "tool_start");
  expect(jobs.map(call => call.args.request.host.id)).toEqual([host.id]);
});

test("split panes and two background SFTP jobs retain their targets across matching host names", async ({ page }) => {
  const hosts = ["192.0.2.71", "192.0.2.72"].map((address, index) => ({
    id: `split-target-${index}`, name: "生产网关", address, port: 22, user: "ops", group: "运维", note: "",
  }));
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), hosts);
  await page.reload();

  const rows = page.getByRole("article", { name: "生产网关", exact: true });
  for (const host of hosts) {
    await rows.filter({ hasText: host.address }).getByRole("button", { name: /^打开 生产网关 终端/ }).press("Enter");
  }
  await chooseTerminalAction(page, "将当前标签放到 生产网关 会话 1 右侧");
  const panes = page.locator(".session-pane:visible");
  await expect(panes).toHaveCount(2);
  const sessions = await sshCalls(page, "ssh_connect");
  expect(sessions.map(call => call.args.host.id)).toEqual(hosts.map(host => host.id));
  for (const [index, session] of sessions.entries()) {
    await outputSsh(page, session.args.sessionId, `\r\nHOST-${hosts[index].address}\r\n`);
  }

  const files = page.getByRole("complementary", { name: "文件", exact: true });
  const target = files.getByRole("combobox", { name: "文件主机", exact: true });
  const reconnect = fileOptionDialog(page, "连接选项").getByRole("checkbox", { name: /SFTP断线后自动重连/ });
  for (const [index, host] of hosts.entries()) {
    const pane = panes.filter({ hasText: `HOST-${host.address}` });
    await pane.locator("textarea.xterm-helper-textarea").focus();
    await chooseTerminalAction(page, "文件");
    await expect(target).toContainText(host.address);
    await files.getByRole("button", { name: "连接", exact: true }).click();
    await files.getByRole("button",{name:"文件设置"}).click();
    await page.getByRole("menuitem",{name:"连接选项"}).click();
    if (index === 0) await reconnect.check();
    await files.getByRole("button", { name: "收起文件侧栏" }).click();
  }

  const jobs = await sshCalls(page, "tool_start");
  expect(jobs.map(call => call.args.request.host.id)).toEqual(hosts.map(host => host.id));
  expect(jobs[0].args.request.jobId).not.toBe(jobs[1].args.request.jobId);
  for (const [index, host] of hosts.entries()) {
    await chooseApplicationAction(page, "文件");
    await target.click();
    await page.getByRole("option", { name: new RegExp(host.address.replaceAll(".", "\\."), "u") }).click();
    await expect(target).toContainText(host.address);
    await files.getByRole("button",{name:"文件设置"}).click();
    await page.getByRole("menuitem",{name:"连接选项"}).click();
    await expect(reconnect).toBeChecked({ checked: index === 0 });
    await files.getByRole("button", { name: "收起文件侧栏" }).click();
    const sessionId = sessions[index].args.sessionId;
    await outputSsh(page, sessionId, `\r\nOUTPUT-${index}\r\n`);
    await expect(panes.filter({ hasText: `HOST-${host.address}` }).locator(".xterm-rows")).toContainText(`OUTPUT-${index}`);
  }
  expect(await sshCalls(page, "tool_start")).toEqual(jobs);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
});
test("each activity toggles its complete tool in the same sidebar and returns focus without starting a job", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("suterm.sidebar-width.v1", "180"));
  await page.reload();
  const rail = page.getByRole("navigation", { name: "活动栏" });
  const targets = [
    { title: "文件", action: "文件设置" },
    { title: "Linux 主机监控", action: "开始监控" },
    { title: "端口转发", action: "新增转发规则" },
  ];
  for (const { title, action } of targets) {
    const entry = rail.getByRole("button", { name: title, exact: true });
    await entry.press("Enter");
    const panel = page.getByRole("complementary", { name: title, exact: true });
    await expect(panel).toBeFocused();
    await expect(entry).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("dialog", { name: title })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: action, exact: true })).toBeVisible();
    await expect(page.locator(".workbench-body > aside:visible")).toHaveCount(1);
    const bounds = await panel.evaluate(node => {
      const pane = node.getBoundingClientRect();
      const rail = document.querySelector(".activity-bar")!.getBoundingClientRect();
      const workspace = document.querySelector(".workspace-content")!.getBoundingClientRect();
      const body = node.querySelector(".tool-sidebar-body")!;
      return { width: pane.width, start: pane.left - rail.right, gap: workspace.left - pane.right, overflow: body.scrollWidth - body.clientWidth };
    });
    expect(bounds.width).toBe(180);
    expect(bounds.start).toBeCloseTo(0, 0);
    expect(bounds.gap).toBeGreaterThanOrEqual(0);
    expect(bounds.overflow).toBeLessThanOrEqual(1);
    await panel.press("Escape");
    await expect(panel).toBeHidden();
    await expect(entry).toBeFocused();
    await entry.press("Enter");
    await entry.press("Enter");
    await expect(entry).toHaveAttribute("aria-expanded", "false");
  }
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

for (const scale of [1, 1.5]) {
  test.describe(`workbench menu access at ${scale * 100}%`, () => {
    test.use({ deviceScaleFactor: scale });
    for (const theme of ["dark", "light"]) test(`inactive tab keyboard menu, commands and idle homepage in ${theme}`, async ({page}, testInfo) => {
      await page.setViewportSize(scale === 1.5 ? {width:920,height:620} : {width:1280,height:880});
      await installSshMock(page,true,["build-01","build-02"].map((alias,i) => ({alias,address:`192.0.2.${i+1}`,port:22,user:"fixture"})));
      await page.addInitScript(theme => {
        localStorage.setItem("suterm.design.v3","1");
        localStorage.setItem("mono-theme",theme);
        localStorage.setItem("suterm.sidebar.v1","background");
      },theme);
      await page.goto("/");
      const home=page.getByRole("region",{name:"主机首页"});
      await expect(home.getByRole("button",{name:"浏览全部主机"})).toHaveCount(0);
      await expect(home.getByLabel("主机数量")).toHaveCount(0);
      await expect(page.getByRole("button",{name:"任务",exact:true})).toHaveCount(0);
      const firstHost=hostRowConnect(page.getByRole("article",{name:"build-01"}));
      await page.screenshot({path:testInfo.outputPath("idle.png")});
      await firstHost.press("Shift+F10");
      await expect(page.getByRole("menuitem")).toHaveText(["编辑主机","复制主机名称","复制主机地址","忘记主机","移除主机"]);
      await expect(page.locator('[data-sk-menu-content][data-state="open"] [role="separator"]')).toHaveCount(2);
      await page.screenshot({path:testInfo.outputPath("host-menu.png")});
      await page.keyboard.press("Escape");
      await firstHost.press("Enter");
      await hostRowConnect(page.getByRole("article",{name:"build-02"})).click();
      const firstTab=page.getByRole("button",{name:"切换到 build-01 会话 1",exact:true});
      await expect(firstTab).toHaveAttribute("aria-pressed","false");
      const top = page.locator(".workspace-topbar");
      await expect(top.getByRole("button",{name:/命令片段|上下分屏|左右分屏|更多终端操作/})).toHaveCount(0);
      await page.screenshot({path:testInfo.outputPath("terminal-tabs.png")});
      await firstTab.press("Shift+F10");
      await expect(page.getByRole("menuitem")).toHaveText(["编辑主机","复制主机名称","复制主机地址","重连","终端命令","另开会话","左右分屏","上下分屏","在右侧打开本地 PowerShell","关闭标签"]);
      await expect(page.locator('[data-sk-menu-content][data-state="open"] [role="separator"]')).toHaveCount(3);
      await page.getByRole("menuitem",{name:"终端命令"}).press("Enter");
      const search=page.getByRole("combobox",{name:"搜索终端命令"});
      await expect(search).toBeFocused();
      await search.fill("字号");
      await expect(page.getByRole("option",{name:"增大终端字号"})).toBeVisible();
      await search.fill("连接信息");
      await search.press("Enter");
      await expect(page.getByRole("dialog",{name:"连接信息"})).toContainText("build-01");
    });
  });
}

test("Ctrl+Shift+T selects a host without duplicating a connection, and host encoding opens the selected editor", async ({page}) => {
  const hosts = ["one","two"].map((id,i) => ({id,name:id,address:`192.0.2.${i+10}`,user:"qa",port:22,group:"test",note:""}));
  await installSshMock(page);
  await page.addInitScript(hosts => localStorage.setItem("suterm.hosts.v1",JSON.stringify(hosts)), hosts);
  await page.goto("/");
  await hostRowConnect(page.getByRole("article",{name:"one"})).click();
  await setConnectionPanelOpen(page,false);
  const input = page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea');
  await input.press("Control+Shift+t");
  const search = page.getByRole("searchbox",{name:"搜索主机"});
  await expect(search).toBeFocused();
  expect(await sshCalls(page,"ssh_connect")).toHaveLength(1);
  await search.fill("two");
  await hostRowConnect(page.getByRole("article",{name:"two"})).press("Enter");
  expect((await sshCalls(page,"ssh_connect")).map(call => call.args.host.id)).toEqual(["one","two"]);
  await chooseTerminalAction(page,"当前终端编码");
  const workflow = page.getByRole("dialog",{name:"终端工具"});
  await workflow.getByRole("button",{name:"设置此主机的默认编码"}).click();
  const editor = page.getByRole("dialog",{name:"编辑主机"});
  const preferences = page.getByRole("dialog", {name:"主机编码与命令历史"});
  await expect(preferences.getByRole("combobox",{name:"主机默认编码"})).toBeVisible();
  await preferences.getByRole("button", {name:"关闭", exact:true}).click();
  await expect(preferences).toBeHidden();
  await expect(editor.getByRole("button", {name:"主机编码与命令历史"})).toBeFocused();
  await expect(editor.getByRole("textbox",{name:"连接名称"})).toHaveValue("two");
});

test("tab and host context menus group options with separators and copy host name and address", async ({ page }) => {
  await installSshMock(page, true, []);
  await page.addInitScript(() => {
    const writes: string[] = [];
    Object.assign(window, { __copiedHostValues: writes });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { writes.push(text); } },
    });
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([
      { id: "ntr-jp", name: "NTR-JP-KDDI", address: "203.0.113.88", user: "root", port: 58514, group: "JP", note: "" },
    ]));
  });
  await page.goto("/");

  const hostButton = hostRowConnect(page.getByRole("article", { name: "NTR-JP-KDDI" }));
  await hostButton.click({ button: "right" });
  await expect(page.locator('[data-sk-menu-content][data-state="open"] [role="separator"]')).toHaveCount(2);
  await page.getByRole("menuitem", { name: "复制主机名称", exact: true }).click();
  await expect(page.getByText("主机名称已复制", { exact: true })).toBeVisible();

  await hostButton.click();
  const tabButton = page.getByRole("button", { name: "切换到 NTR-JP-KDDI 会话 1", exact: true });
  await tabButton.click({ button: "right" });
  await expect(page.locator('[data-sk-menu-content][data-state="open"] [role="separator"]')).toHaveCount(3);
  await page.getByRole("menuitem", { name: "复制主机地址", exact: true }).click();
  await expect(page.getByText("主机地址已复制", { exact: true })).toBeVisible();

  expect(await page.evaluate(() => (window as unknown as { __copiedHostValues: string[] }).__copiedHostValues)).toEqual([
    "NTR-JP-KDDI",
    "203.0.113.88",
  ]);
});

test("re-triggering or retargeting open dialogs brings them to the front in both embedded and native desktop modes", async ({ page }) => {
  await installSshMock(page, true, [
    { alias: "GanBei-ATT-4", address: "172.11.176.143", port: 55002, user: "root" },
    { alias: "GanBei-ATT-CORONA-5", address: "198.51.100.55", port: 22, user: "root" },
  ]);
  await page.goto("/");

  const editFirst = page.getByRole("button", { name: /^编辑 GanBei-ATT-4/ });
  const editSecond = page.getByRole("button", { name: /^编辑 GanBei-ATT-CORONA-5/ });
  const settingsBtn = page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: "应用设置", exact: true });

  await editFirst.click();
  const hostDialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
  await expect(hostDialog).toBeVisible();
  await expect(hostDialog.getByRole("textbox", { name: "连接名称", exact: true })).toHaveValue("GanBei-ATT-4");
  await expect(hostDialog).toHaveAttribute("data-sk-dialog-front", "true");

  await settingsBtn.click();
  const settingsDialog = page.getByRole("dialog", { name: "应用设置", exact: true });
  await expect(settingsDialog).toBeVisible();
  await expect(settingsDialog).toHaveAttribute("data-sk-dialog-front", "true");
  await expect(hostDialog).toHaveAttribute("data-sk-dialog-front", "false");

  // Clicking another host's edit button while both dialogs are open must both update target AND bring host dialog to front
  await editSecond.click();
  await expect(hostDialog.getByRole("textbox", { name: "连接名称", exact: true })).toHaveValue("GanBei-ATT-CORONA-5");
  await expect(hostDialog).toHaveAttribute("data-sk-dialog-front", "true");
  await expect(settingsDialog).toHaveAttribute("data-sk-dialog-front", "false");
  const zAfterHost = await page.evaluate(() => {
    const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
    return Object.fromEntries(dialogs.map(el => [el.getAttribute("aria-label") || el.querySelector("h2")?.textContent || "", Number(getComputedStyle(el).zIndex)]));
  });
  expect(zAfterHost["编辑主机"]).toBeGreaterThan(zAfterHost["应用设置"]);

  // Clicking Settings button again while Settings is already open in the background must bring Settings back to front
  await settingsBtn.click();
  await expect(settingsDialog).toHaveAttribute("data-sk-dialog-front", "true");
  await expect(hostDialog).toHaveAttribute("data-sk-dialog-front", "false");

  // Verify Tauri native-window mode calls native_windows_show on retarget and repeat click instead of refreshing silently in background
  await page.addInitScript(() => {
    Object.defineProperty(window, "ipc", { value: {}, configurable: true });
    const baseInvoke = (window as any).__TAURI_INTERNALS__.invoke.bind((window as any).__TAURI_INTERNALS__);
    (window as any).__TAURI_INTERNALS__.invoke = async (command: string, args: Record<string, any> = {}) => {
      if (command === "native_windows_owner_register") return 1;
      if (command === "native_windows_owner_status") return { ownerEpoch: 1, clientEpoch: 1, windowId: `app-${args.kind}` };
      if (command === "native_windows_show") {
        await baseInvoke(command, args).catch(() => null);
        return `app-${args.kind}`;
      }
      if (["native_windows_update", "native_windows_owner_publish", "native_windows_hide"].includes(command)) {
        await baseInvoke(command, args).catch(() => null);
        return null;
      }
      return baseInvoke(command, args);
    };
  });
  await page.reload();

  await editFirst.click();
  await expect.poll(async () => (await sshCalls(page, "native_windows_show")).filter(c => c.args.kind === "host").length).toBe(1);

  // Switch to another host while host window is already open -> must call native_windows_show again to focus/raise window
  await editSecond.click();
  await expect.poll(async () => (await sshCalls(page, "native_windows_show")).filter(c => c.args.kind === "host").length).toBe(2);

  // Click same host edit button again while host window was occluded -> must call native_windows_show a 3rd time
  await editSecond.click();
  await expect.poll(async () => (await sshCalls(page, "native_windows_show")).filter(c => c.args.kind === "host").length).toBe(3);

  // Open Settings, then click Settings again -> both must call native_windows_show
  await settingsBtn.click();
  await expect.poll(async () => (await sshCalls(page, "native_windows_show")).filter(c => c.args.kind === "terminal-settings").length).toBe(1);
  await settingsBtn.click();
  await expect.poll(async () => (await sshCalls(page, "native_windows_show")).filter(c => c.args.kind === "terminal-settings").length).toBe(2);
});
