import { expect, test } from "@playwright/test";
import { chooseHostRowAction, installSshMock, sshCalls, chooseApplicationAction } from "./ssh-fixture";

const configHost = {
  alias: "config-mesh", address: "192.0.2.93", port: 2222,
  user: "config-user", identityFile: "~/.ssh/mesh-key",
};

test("a concrete alias outside static discovery can be saved, reloaded and connected", async ({ page }) => {
  await installSshMock(page, true, []);
  await page.goto("/");
  await page.getByRole("button", { name: "新建连接", exact: true }).click();
  const form = page.getByRole("dialog", { name: "新建连接", exact: true });
  await form.getByLabel("连接名称", { exact: true }).fill("Dynamic worker");
  await form.getByLabel("SSH config 别名（可选）", { exact: true }).fill("worker-17");
  await form.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(form).not.toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "打开 Dynamic worker 终端", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(1);
  expect((await sshCalls(page, "ssh_connect"))[0].args.host).toMatchObject({ sshAlias: "worker-17", address: "worker-17", auth: "default" });
  expect(await sshCalls(page, "ssh_resolve_config")).toHaveLength(0);
});

test("effective configuration runs on explicit action and becomes invalid after target or source changes", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    (window as any).__configurationPreview = { count: 0, current: true };
    runtime.invoke = async (command: string, args: any) => {
      const state = (window as any).__configurationPreview;
      if (command === "ssh_config_preview_current") return state.current;
      if (command === "ssh_resolve_config") {
        state.count++;
        return { requestId: args.requestId, input: args.host.sshAlias || args.host.address, arguments: [], source: "managed-openssh-effective-config", clientVersion: "OpenSSH fixture", resolvedAt: Date.now(),
          values: { hostname: [args.host.address], identityfile: ["key one", "key two"] }, sources: [], warnings: [] };
      }
      return previous(command, args);
    };
  });
  await page.goto("/");
  await chooseApplicationAction(page, "SSH 设置");
  const center = page.getByRole("dialog", { name: "应用设置", exact: true });
  await expect(center.getByRole("button", { name: "SSH 有效配置", exact: true })).toBeDisabled();
  await center.getByRole("combobox", { name: "选择主机", exact: true }).click();
  await page.getByRole("option", { name: /config-mesh/ }).click();
  await center.getByRole("button", { name: "SSH 有效配置", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "SSH 有效配置", exact: true });
  await expect(preview).toContainText("Match exec");
  expect(await page.evaluate(() => (window as any).__configurationPreview.count)).toBe(0);
  await preview.getByRole("button", { name: "执行配置解析", exact: true }).click();
  await expect(preview.getByRole("region", { name: "OpenSSH 有效配置结果", exact: true })).toContainText("identityfile key two");
  await page.evaluate(() => { (window as any).__configurationPreview.current = false; });
  await expect(preview).toContainText("SSH 配置来源已变化", { timeout: 5000 });
  await expect(preview.getByRole("region", { name: "OpenSSH 有效配置结果", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__configurationPreview.count)).toBe(1);
});

test("config hosts appear automatically and connect by alias without writing host storage", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  const card = page.getByRole("article", { name: configHost.alias, exact: true });
  await expect(card.getByRole("button", { name: `打开 ${configHost.alias} 终端`, exact: true })).toHaveAccessibleDescription(/config-user@192\.0\.2\.93:2222/u);
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBeNull();
  await card.getByRole("button", { name: `打开 ${configHost.alias} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  const connections = await sshCalls(page, "ssh_connect");
  expect(connections.at(-1)!.args.host).toMatchObject({
    id: "ssh-config:config-mesh", sshAlias: configHost.alias, auth: "default",
    address: configHost.address, user: configHost.user, port: configHost.port,
  });
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBeNull();
});

test("rescanning config updates the discovered list while keeping storage untouched", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  await expect(page.getByRole("article", { name: configHost.alias, exact: true })).toBeVisible();
  const next = { ...configHost, alias: "config-build", address: "192.0.2.94", port: 2200 };
  await page.evaluate(next => { (window as any).__sshTest.controls.configHosts = [next]; }, next);
  await chooseApplicationAction(page, "SSH 设置");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await settings.getByRole("button", { name: "重新检测", exact: true }).click();
  await expect(settings).toContainText("从 config 检测到 1 台主机");
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("article", { name: configHost.alias, exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: `打开 ${next.alias} 终端`, exact: true })).toHaveAccessibleDescription(/192\.0\.2\.94:2200/u);
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBeNull();
});

test("saved config aliases use fresh detected previews without duplicate discovery cards", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  const saved = {
    id: "saved-config", name: "My mesh", address: "192.0.2.10", port: 22,
    user: "old-user", group: "开发环境", note: "My saved note", sshAlias: configHost.alias,
  };
  const raw = JSON.stringify([saved]);
  await page.evaluate(raw => localStorage.setItem("suterm.hosts.v1", raw), raw);
  await page.reload();
  await expect(page.locator(".host-row")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "打开 My mesh 终端", exact: true }))
    .toHaveAccessibleDescription(/config-user@192\.0\.2\.93:2222/u);
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBe(raw);
});

test("incomplete static config scans allow saved aliases to open and reconnect through OpenSSH", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  const saved = {
    id: "conditional-config", name: "Conditional config", address: "192.0.2.10", port: 22,
    user: "saved-user", group: "开发环境", note: "Alias behind a dynamic Match Include", sshAlias: "conditional-alias",
  };
  await page.evaluate(saved => localStorage.setItem("suterm.hosts.v1", JSON.stringify([saved])), saved);
  await page.reload();
  await chooseApplicationAction(page, "SSH 设置");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await expect(settings).toContainText("从 config 检测到 0 台主机");
  await page.evaluate(() => { (window as any).__sshTest.controls.configComplete = false; });
  const scans = (await sshCalls(page, "ssh_environment")).length;
  await settings.getByRole("button", { name: "重新检测", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_environment")).length).toBe(scans + 1);
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${saved.name} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  expect((await sshCalls(page, "ssh_connect"))[0].args.host.sshAlias).toBe(saved.sshAlias);

  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.press("Control+Shift+R");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  expect((await sshCalls(page, "ssh_connect"))[1].args.host.sshAlias).toBe(saved.sshAlias);
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
});

test("a discovered alias can be saved locally and explicitly switched to manual parameters", async ({ page }) => {
  await installSshMock(page, true, [{ ...configHost, user: "Windows User" }]);
  await page.goto("/");
  await chooseHostRowAction(page, configHost.alias, "保存到本机");
  let dialog = page.getByRole("dialog", { name: "保存 config 主机", exact: true });
  await expect(dialog.getByLabel("主机地址", { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel("端口", { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel("用户名", { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel("用户名", { exact: true })).toHaveValue("Windows User");
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!)[0]))
    .toMatchObject({ id: "ssh-config:config-mesh", sshAlias: configHost.alias });
  await page.reload();
  await expect(page.locator(".host-row")).toHaveCount(1);
  await chooseHostRowAction(page, configHost.alias, "编辑连接");
  dialog = page.getByRole("dialog", { name: "编辑连接", exact: true });
  await dialog.getByRole("combobox", { name: "连接参数", exact: true }).click();
  await page.getByRole("option", { name: "使用表单参数", exact: true }).click();
  await dialog.getByLabel("主机地址", { exact: true }).fill("192.0.2.99");
  await dialog.getByLabel("用户名", { exact: true }).fill("manual-user");
  await dialog.getByLabel("端口", { exact: true }).fill("2209");
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator(".host-row")).toHaveCount(1);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!)[0]);
  expect(saved.sshAlias).toBeUndefined();
  expect(saved).toMatchObject({ address: "192.0.2.99", user: "manual-user", port: 2209 });
  await page.getByRole("button", { name: `打开 ${configHost.alias} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  const connection = (await sshCalls(page, "ssh_connect")).at(-1)!.args.host;
  expect(connection.sshAlias).toBeUndefined();
  expect(connection).toMatchObject({ address: "192.0.2.99", user: "manual-user", port: 2209 });
});

for (const theme of ["dark", "light"]) {
  test(`saving a config host supports default title dragging and preserves its draft in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    await installSshMock(page, true, [configHost]);
    await page.goto("/");
    if (theme === "light") {
      await page.getByRole("button", { name: "切换浅色模式", exact: true }).click();
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await chooseHostRowAction(page, configHost.alias, "保存到本机");

    const dialog = page.getByRole("dialog", { name: "保存 config 主机", exact: true });
    const title = dialog.getByRole("heading", { name: "保存 config 主机", exact: true });
    const name = dialog.getByLabel("连接名称", { exact: true });
    const draftName = `Moved config ${theme}`;
    await expect(dialog).toHaveAttribute("data-draggable", "true");
    await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    await name.fill(draftName);
    const original = (await dialog.boundingBox())!;
    const heading = (await title.boundingBox())!;

    await page.mouse.move(heading.x + heading.width / 2, heading.y + heading.height / 2);
    await expect(title).toHaveCSS("cursor", "default");
    const rootCursor = await page.evaluate(() => document.documentElement.style.cursor);
    await page.mouse.down();
    await page.mouse.move(heading.x + heading.width / 2 + 120, heading.y + heading.height / 2 + 40, { steps: 8 });
    await expect(title).toHaveCSS("cursor", "default");
    expect(await page.evaluate(() => document.documentElement.style.cursor)).toBe(rootCursor);
    await page.mouse.up();
    await expect(title).toHaveCSS("cursor", "default");
    const moved = (await dialog.boundingBox())!;
    expect(moved.x).toBeCloseTo(original.x + 120, 0);
    expect(moved.y).toBeCloseTo(original.y + 40, 0);
    await expect(name).toBeFocused();
    await expect(name).toHaveValue(draftName);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");

    await title.dblclick();
    const centered = (await dialog.boundingBox())!;
    expect(centered.x).toBeCloseTo(original.x, 0);
    expect(centered.y).toBeCloseTo(original.y, 0);
    await expect(name).toHaveValue(draftName);
    await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
    await expect(dialog).not.toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!)[0]))
      .toMatchObject({ name: draftName, sshAlias: configHost.alias });
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  });
}

test("a damaged local archive preserves its bytes while discovered config hosts remain usable", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  const raw = "{damaged-local-archive";
  await page.evaluate(raw => localStorage.setItem("suterm.hosts.v1", raw), raw);
  await page.reload();
  await expect(page.getByRole("article", { name: configHost.alias, exact: true })).toBeVisible();
  await chooseHostRowAction(page, configHost.alias, "保存到本机");
  const dialog = page.getByRole("dialog", { name: "保存 config 主机", exact: true });
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).toContainText("本地主机存档格式异常");
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBe(raw);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${configHost.alias} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBe(raw);
});
