import { expect, test } from "@playwright/test";
import { chooseApplicationAction, chooseHostRowAction, chooseTerminalAction, installSshMock, openBackground, outputSsh, setConnectionPanelOpen, sshCalls } from "./ssh-fixture";

test("a host row menu accepts pointer clicks beside a wide tool at minimum size", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await installSshMock(page, true, [{ alias: "row-target", address: "192.0.2.49", port: 22, user: "demo" }]);
  await page.goto("/");
  const rail = page.getByRole("navigation", { name: "活动栏" });
  await setConnectionPanelOpen(page, false);
  await rail.getByRole("button", { name: "SFTP 文件管理" }).click();
  const files = page.getByRole("complementary", { name: "SFTP 文件管理" });
  await expect(files).toBeVisible();
  await setConnectionPanelOpen(page, true);
  const row = page.getByRole("complementary", { name: "连接面板" }).getByRole("article", { name: "row-target" });
  await row.getByRole("button", { name: "row-target 操作" }).click();
  await page.getByRole("menuitem", { name: "SFTP 文件管理" }).click();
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
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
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

  await openBackground(page);
  await expect(hosts).toBeHidden();
  await outputSsh(page, calls[0].args.sessionId, "\r\nSTILL_RUNNING\r\n");
  await expect(panes.first().locator(".xterm-rows")).toContainText("STILL_RUNNING");
  await rail.getByRole("button", { name: "后台", exact: true }).press("Enter");
  await expect(page.locator("#background-panel")).toBeHidden();
  await rail.getByRole("button", { name: "主机", exact: true }).click();
  expect(await paneIds()).toEqual(original);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);

  const config = hosts.getByRole("article", { name: "config-0", exact: true });
  const menu = config.getByRole("button", { name: "config-0 操作", exact: true });
  await menu.press("Enter");
  await page.getByRole("menuitem", { name: "主机详情" }).press("Enter");
  const details = page.getByRole("dialog", { name: "主机详情" });
  await expect(details).toContainText("C:/demo/key");
  await details.press("Escape");
  await expect(menu).toBeFocused();
  await menu.press("Enter");
  await page.getByRole("menuitem", { name: "保存到本机" }).press("Enter");
  const edit = page.getByRole("dialog", { name: "保存 config 主机" });
  await edit.getByLabel("连接名称").fill("保存的节点");
  await edit.getByRole("button", { name: "保存连接" }).click();
  await expect(hosts.getByRole("article")).toHaveCount(40);
  await expect(hosts.getByRole("article", { name: "保存的节点" })).toBeVisible();
  await duplicates.first().getByRole("button", { name: "同名节点 操作" }).press("Enter");
  await page.getByRole("menuitem", { name: "工具连接检查" }).press("Enter");
  const check = page.getByRole("dialog", { name: "工具连接检查", exact: true });
  await check.getByRole("button", { name: "开始检查", exact: true }).click();
  const jobs = await sshCalls(page, "tool_start");
  expect(jobs).toHaveLength(1);
  expect(jobs[0].args.request.host.id).toBe("saved-0");
  const background = await openBackground(page);
  await background.getByRole("button", { name: "打开并管理 工具连接检查 · 同名节点" }).press("Enter");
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
    await expect(rows.nth(index).getByRole("button", { name: `网关 操作 · ${label}`, exact: true })).toHaveCount(1);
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
  const expected = ["端口 54001", "端口 54002", "账号 ops", "账号 qa-ime", "127.0.0.1", "localhost", "分组 运维", "分组 研发", "别名 east", "别名 west"];
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), hosts);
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
        height: row.getBoundingClientRect().height,
        fullName: name.scrollWidth <= name.clientWidth,
        detailFits: !detail || detail.scrollWidth <= detail.clientWidth
          && detail.getBoundingClientRect().top >= name.getBoundingClientRect().bottom
          && detail.getBoundingClientRect().bottom <= bounds.bottom
          && detail.getBoundingClientRect().right <= bounds.right,
      };
    }));
    expect(measurements.every(row => row.fullName && row.detailFits)).toBe(true);
    expect(measurements.at(-1)?.height).toBe(32);
    expect(measurements.slice(0, -1).every(row => row.height > 32)).toBe(true);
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

  const files = page.getByRole("complementary", { name: "SFTP 文件管理", exact: true });
  const reconnectFile = files.getByRole("checkbox", { name: `${host.name} · SFTP断线后自动重连（仅本次运行）`, exact: true });
  await chooseHostRowAction(page, host.name, "SFTP 文件管理");
  await files.getByRole("button", { name: "连接文件服务", exact: true }).click();
  await reconnectFile.check();
  await expect(reconnectFile).toBeChecked();
  await files.getByRole("button", { name: "收起SFTP 文件管理侧栏" }).click();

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
  await chooseHostRowAction(page, host.name, "SFTP 文件管理");
  const connect = files.getByRole("button", { name: "连接文件服务", exact: true });
  await expect(connect).toBeEnabled();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  await connect.click();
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

  const files = page.getByRole("complementary", { name: "SFTP 文件管理", exact: true });
  const target = files.getByRole("combobox", { name: "文件主机", exact: true });
  const reconnect = files.getByRole("checkbox", { name: /SFTP断线后自动重连/ });
  for (const [index, host] of hosts.entries()) {
    const pane = panes.filter({ hasText: `HOST-${host.address}` });
    await pane.locator("textarea.xterm-helper-textarea").focus();
    await chooseTerminalAction(page, "SFTP 文件管理");
    await expect(target).toContainText(host.address);
    await files.getByRole("button", { name: "连接文件服务", exact: true }).click();
    if (index === 0) await reconnect.check();
    await files.getByRole("button", { name: "收起SFTP 文件管理侧栏" }).click();
  }

  const jobs = await sshCalls(page, "tool_start");
  expect(jobs.map(call => call.args.request.host.id)).toEqual(hosts.map(host => host.id));
  expect(jobs[0].args.request.jobId).not.toBe(jobs[1].args.request.jobId);
  const background = await openBackground(page);
  await expect(background).toContainText("2 项活动工具");
  const records = background.getByRole("listitem", { name: "SFTP · 生产网关", exact: true });
  await expect(records).toHaveCount(2);
  for (const [index, host] of hosts.entries()) {
    await records.filter({ hasText: host.address }).getByRole("button", { name: "打开并管理 SFTP · 生产网关" }).press("Enter");
    await expect(target).toContainText(host.address);
    await expect(reconnect).toBeChecked({ checked: index === 0 });
    await files.getByRole("button", { name: "收起SFTP 文件管理侧栏" }).click();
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
    { title: "SFTP 文件管理", action: "传输队列" },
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
