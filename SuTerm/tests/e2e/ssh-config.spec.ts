import { expect, test } from "@playwright/test";
import { chooseHostRowAction, installSshMock, sshCalls, chooseApplicationAction, chooseTerminalAction } from "./ssh-fixture";

const configHost = {
  alias: "config-mesh", address: "192.0.2.93", port: 2222,
  user: "config-user", identityFile: "~/.ssh/mesh-key",
};

test("SSH settings opens the detected config root through the editor command", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  await chooseApplicationAction(page, "SSH 设置");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await settings.getByRole("button", { name: "打开 SSH 配置", exact: true }).click();
  expect(await sshCalls(page, "ssh_config_open_source")).toEqual([{
    command: "ssh_config_open_source", args: { alias: null, source: "C:\\fixture-user\\.ssh\\config" },
  }]);
});

test("the fixed 7890 proxy is an explicit SSH config preference separate from the app route", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  const editor = page.getByRole("dialog", { name: "编辑主机", exact: true });
  const proxy = editor.getByRole("checkbox", { name: "将本地 7890 代理写入 SSH 配置", exact: true });
  for (const enabled of [true, false]) {
    await chooseHostRowAction(page, configHost.alias, "编辑主机");
    expect(await proxy.getAttribute("data-state")).toBe(enabled ? "unchecked" : "checked");
    await proxy.click();
    await editor.getByRole("button", { name: "保存连接", exact: true }).click();
    await expect(editor).toBeHidden();
    expect((await sshCalls(page, "ssh_config_write")).at(-1)?.args.edit).toMatchObject({
      alias: configHost.alias, writeConfigProxy: enabled,
    });
  }
  await page.getByRole("button", { name: `打开 ${configHost.alias} 终端`, exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect"))[0]?.args.host).toMatchObject({
    sshAlias: configHost.alias, useLocalProxy: false,
  });
});

test("custom groups can organize discovered SSH aliases without rewriting OpenSSH", async ({page}) => {
  const other = { ...configHost, alias: "second-mesh", editable: true };
  await installSshMock(page, true, [{ ...configHost, editable: true }, other]);
  await page.goto("/");
  await page.getByRole("button", { name: "新建连接", exact: true }).click();
  const newHost = page.getByRole("dialog", { name: "新建连接", exact: true });
  await expect(newHost.locator("form#host-form")).toHaveAttribute("autocomplete", "off");
  const newGroup = newHost.getByRole("combobox", { name: "分组", exact: true });
  await expect(newGroup).toHaveValue("");
  await newGroup.click();
  await expect(newGroup).toBeFocused();
  await expect(newGroup).toHaveAttribute("placeholder", "");
  const suggestions = page.getByRole("listbox", { name: "分组候选", exact: true });
  await expect(suggestions).toBeVisible();
  await expect(suggestions.getByRole("option")).toHaveCount(1);
  await suggestions.getByRole("option", { name: "SSH config", exact: true }).click();
  await expect(newGroup).toHaveValue("SSH config");
  await expect(newGroup).toBeFocused();
  await newHost.getByRole("button", { name: "取消", exact: true }).click();
  const form = page.getByRole("dialog", { name: "编辑主机" });
  const groupInput = form.getByRole("combobox", { name: "分组", exact: true });
  for (const alias of [configHost.alias, other.alias]) {
    await chooseHostRowAction(page, alias, "编辑主机");
    if (alias === configHost.alias) {
      await groupInput.fill(" 生产环境 ");
    } else {
      await groupInput.click();
      const option = page.getByRole("listbox", { name: "分组候选", exact: true }).getByRole("option", { name: "生产环境", exact: true });
      await expect(option).toHaveCount(1);
      await option.click();
      await expect(groupInput).toHaveValue("生产环境");
    }
    await form.getByRole("button", {name:"保存连接"}).click();
    await expect(form).toBeHidden();
  }
  expect(await sshCalls(page, "ssh_config_prepare")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);
  await page.reload();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!).map((h: { group:string }) => h.group))).toEqual(["生产环境","生产环境"]);
  await expect(page.locator(".host-row")).toHaveCount(2);
  await chooseHostRowAction(page, other.alias, "编辑主机");
  await groupInput.fill("预发布");
  await form.getByRole("button", {name:"保存连接"}).click();
  await expect(form).toBeHidden();
  for (const [group, alias] of [["生产环境", configHost.alias], ["预发布", other.alias]]) {
    await page.getByRole("button", {name:"筛选主机",exact:true}).click();
    await page.getByRole("combobox", {name:"主机分组"}).click();
    await page.getByRole("option", {name:group, exact:true}).click();
    await expect(page.locator(".host-row")).toHaveCount(1);
    await expect(page.getByRole("article", {name:alias, exact:true})).toBeVisible();
  }
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);
});

test("the discovered alias saves a local proxy preference without editing OpenSSH", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  await chooseHostRowAction(page, configHost.alias, "编辑主机");
  const editor = page.getByRole("dialog", { name: "编辑主机", exact: true });
  const proxy = editor.getByRole("combobox", { name: "SSH 路由", exact: true });
  const sources = editor.getByRole("button", { name: "SSH 配置来源", exact: true });
  const draftNote = editor.getByRole("textbox", { name: "备注", exact: true });
  await draftNote.fill("保留的编辑草稿");
  await expect(proxy).toContainText("沿用 SSH 配置");
  await expect(editor).toContainText("直连和本地 SOCKS5 将覆盖 SSH 配置中的代理和跳板");
  await expect(sources).toHaveAttribute("aria-haspopup", "dialog");
  const editorPanel = page.locator(".sk-dialog-content").filter({ has: page.getByRole("heading", { name: "编辑主机", includeHidden: true }) });
  const editorGeometry = () => editorPanel.evaluate(panel => [panel, panel.querySelector(".host-editor-proxy"),
    panel.querySelector(".host-editor-actions"), panel.querySelector(".sk-dialog-footer")].map(element => element!.getBoundingClientRect().toJSON()));
  const geometry = await editorGeometry();
  await sources.press("Enter");
  const sourceDialog = page.getByRole("dialog", { name: "SSH 配置来源", exact: true });
  await expect(sourceDialog).toContainText("C:\\fixture-user\\.ssh\\config");
  expect(await editorGeometry()).toEqual(geometry);
  await sourceDialog.getByRole("button", { name: "打开配置文件", exact: true }).click();
  expect(await sshCalls(page, "ssh_config_open_source")).toEqual([{ command: "ssh_config_open_source", args: { alias: configHost.alias, source: "C:\\fixture-user\\.ssh\\config" } }]);
  await page.keyboard.press("Escape");
  await expect(sourceDialog).toBeHidden();
  await expect(sources).toBeFocused();
  await expect(draftNote).toHaveValue("保留的编辑草稿");
  expect(await editorGeometry()).toEqual(geometry);
  await proxy.focus();
  await page.keyboard.press("Space");
  await page.getByRole("option", { name: "强制使用本地 7890", exact: true }).click();
  await expect(proxy).toContainText("强制使用本地 7890");
  await editor.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(editor).toBeHidden();
  expect(await sshCalls(page, "ssh_config_prepare")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);

  await page.reload();
  await chooseHostRowAction(page, configHost.alias, "编辑主机");
  await expect(proxy).toContainText("强制使用本地 7890");
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${configHost.alias} 终端`, exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect"))[0]?.args.host).toMatchObject({
    sshAlias: configHost.alias, useLocalProxy: true,
  });
});

test("direct routing is previewed, saved and copied with the original alias", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    runtime.invoke = async (command: string, args: any) => {
      if (command === "ssh_config_preview_current") return true;
      if (command === "ssh_resolve_config") {
        (window as any).__routePreviewHost = args.host;
        const { address, port, user } = args.host;
        return { requestId: args.requestId, input: args.host.sshAlias, arguments: [], source: "managed-openssh-effective-config",
          clientVersion: "OpenSSH fixture", resolvedAt: Date.now(), values: {
            hostname: [address], port: [String(port)], user: [user], identityfile: ["mesh-key"],
          }, overrides: { proxycommand: "none", proxyjump: "none" }, sources: [], warnings: [] };
      }
      return previous(command, args);
    };
  });
  await chooseHostRowAction(page, configHost.alias, "编辑主机");
  const editor = page.getByRole("dialog", { name: "编辑主机", exact: true });
  const route = editor.getByRole("combobox", { name: "SSH 路由", exact: true });
  await route.click();
  await page.getByRole("option", { name: "直连", exact: true }).click();
  await editor.getByRole("button", { name: "SSH 有效配置", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "SSH 有效配置", exact: true });
  await preview.getByRole("button", { name: "执行配置解析", exact: true }).click();
  await expect(preview.getByRole("region", { name: "SSH 连接路径", exact: true }).getByRole("listitem"))
    .toHaveText(["本机", `${configHost.user}@${configHost.address}:${configHost.port}`]);
  expect(await page.evaluate(() => (window as any).__routePreviewHost)).toMatchObject({ sshAlias: configHost.alias, sshRoute: "direct" });
  await preview.getByRole("button", { name: "关闭", exact: true }).click();
  await editor.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(editor).toBeHidden();
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);

  await page.reload();
  await chooseHostRowAction(page, configHost.alias, "编辑主机");
  await expect(route).toHaveText("直连");
  await editor.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${configHost.alias} 终端`, exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect"))[0]?.args.host)
    .toMatchObject({ sshAlias: configHost.alias, sshRoute: "direct" });
  expect((await sshCalls(page, "ssh_connect"))[0]?.args.host).not.toHaveProperty("useLocalProxy");
  await chooseTerminalAction(page, "连接信息");
  const details = page.getByRole("dialog", { name: "连接信息", exact: true });
  await expect(details.locator(".connection-command code")).toContainText(
    `-o ProxyCommand=none -o ProxyJump=none -o ControlPath=none -- '${configHost.alias}'`,
  );
});

test("new config hosts inherit untouched defaults and save explicit field overrides", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  const form = page.getByRole("dialog", { name: "新建连接", exact: true });
  const user = form.getByRole("textbox", { name: "用户名", exact: true });
  const port = form.getByRole("textbox", { name: "端口", exact: true });
  const key = form.getByRole("textbox", { name: "IdentityFile 路径", exact: true });
  for (const [index, name] of ["inherited", "explicit"].entries()) {
    await page.getByRole("button", { name: "新建连接", exact: true }).click();
    await form.getByRole("textbox", { name: "连接名称", exact: true }).fill(name);
    await form.getByRole("textbox", { name: "主机地址", exact: true }).fill("192.0.2.50");
    for (const [field, placeholder] of [[user, "沿用 SSH 配置"], [port, "沿用配置"], [key, "沿用 SSH 配置"]] as const) {
      await expect(field).toHaveValue("");
      await expect(field).toHaveAttribute("placeholder", placeholder);
    }
    if (index === 1) {
      await user.fill("specific-user");
      await port.fill("2205");
      await key.fill("~/.ssh/specific-key");
      await form.getByRole("button", { name: "查看现有 SSH 配置", exact: true }).click();
      const preview = page.getByRole("dialog", { name: "SSH 有效配置", exact: true });
      await expect(preview).toContainText("当前预览使用磁盘上已保存的配置");
      await preview.getByRole("button", { name: "关闭", exact: true }).click();
      await expect(user).toHaveValue("specific-user");
    }
    await expect(form.getByRole("combobox", { name: "SSH 路由", exact: true })).toContainText("沿用 SSH 配置");
    await form.getByRole("button", { name: "保存连接", exact: true }).click();
    await expect(form).toBeHidden();
  }
  expect((await sshCalls(page, "ssh_config_write")).map(call => call.args.edit)).toMatchObject([
    { alias: "inherited", inheritUser: true, inheritPort: true, identity: null },
    { alias: "explicit", inheritUser: false, inheritPort: false, user: "specific-user", port: 2205, identity: "~/.ssh/specific-key" },
  ]);
  await page.reload();
  await page.getByRole("button", { name: "打开 inherited 终端", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect"))[0]?.args.host).toMatchObject({
    sshAlias: "inherited", user: "inherited-user", port: 2217,
  });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!))).toMatchObject([
    { sshAlias: "inherited", user: "inherited-user", port: 2217 },
    { sshAlias: "explicit", user: "specific-user", port: 2205 },
  ]);
});

test("a concrete alias outside static discovery can be saved, reloaded and connected", async ({ page }) => {
  await installSshMock(page, true, []);
  await page.goto("/");
  await page.getByRole("button", { name: "新建连接", exact: true }).click();
  const form = page.getByRole("dialog", { name: "新建连接", exact: true });
  await form.getByLabel("连接名称", { exact: true }).fill("Dynamic worker");
  await form.getByLabel("SSH 别名", { exact: true }).fill("worker-17");
  await form.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(form).not.toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "打开 Dynamic worker 终端", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(1);
  expect((await sshCalls(page, "ssh_connect"))[0].args.host).toMatchObject({ sshAlias: "worker-17", address: "worker-17", auth: "default" });
  expect(await sshCalls(page, "ssh_resolve_config")).toHaveLength(0);
});

test("the source popup preserves identity paths and starts a host-specific override in the editor", async ({ page }) => {
  const sharedSource = "C:\\fixture-user\\.ssh\\shared.conf";
  await installSshMock(page, true, [{ ...configHost, editable: false, canOverride: true,
    sourcePaths: [sharedSource], identityFiles: [{ path: configHost.identityFile, source: sharedSource }] }]);
  await page.goto("/");
  await chooseHostRowAction(page, configHost.alias, "编辑主机");
  const editor = page.getByRole("dialog", { name: "编辑主机", exact: true });
  await expect(editor.getByRole("textbox", { name: "主机地址", exact: true })).toBeDisabled();
  await editor.getByRole("textbox", { name: "备注", exact: true }).fill("单主机覆盖草稿");
  await editor.getByRole("button", { name: "SSH 配置来源", exact: true }).click();
  const sources = page.getByRole("dialog", { name: "SSH 配置来源", exact: true });
  await expect(sources.getByRole("heading", { name: "有效密钥及来源", exact: true })).toBeVisible();
  await expect(sources.locator(".host-editor-identities")).toContainText(configHost.identityFile);
  await expect(sources.locator(".host-editor-identities")).toContainText(sharedSource);
  await sources.getByRole("button", { name: "建立单主机覆盖", exact: true }).click();
  await expect(sources).toBeHidden();
  await expect(editor.getByRole("textbox", { name: "主机地址", exact: true })).toBeEnabled();
  await expect(editor.getByRole("textbox", { name: "备注", exact: true })).toHaveValue("单主机覆盖草稿");
  await expect(editor.getByRole("button", { name: "预览配置差异", exact: true })).toBeVisible();
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);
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
          values: { hostname: [args.host.address], identityfile: ["key one", "key two"], proxyjump: ["first-hop,ops@[2001:db8::22]:2200"] }, sources: [], warnings: [] };
      }
      return previous(command, args);
    };
  });
  await page.goto("/");
  await chooseHostRowAction(page, configHost.alias, "编辑主机");
  await page.getByRole("dialog",{name:"编辑主机"}).getByRole("button",{name:"SSH 有效配置"}).click();
  const preview = page.getByRole("dialog", { name: "SSH 有效配置", exact: true });
  await expect(preview).toContainText("Match exec");
  expect(await page.evaluate(() => (window as any).__configurationPreview.count)).toBe(0);
  await preview.getByRole("button", { name: "执行配置解析", exact: true }).click();
  await expect(preview.getByRole("region", { name: "OpenSSH 有效配置结果", exact: true })).toContainText("identityfile key two");
  const route = preview.getByRole("region", { name: "SSH 连接路径", exact: true });
  await expect(route.getByRole("listitem")).toHaveText(["本机", "first-hop", "ops@[2001:db8::22]:2200", `${configHost.user}@${configHost.address}:${configHost.port}`]);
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

test("editing an alias preserves its internal identity and writes the selected key", async ({ page }) => {
  await installSshMock(page, true, [configHost]);
  await page.goto("/");
  await chooseHostRowAction(page, configHost.alias, "编辑主机");
  const dialog = page.getByRole("dialog",{name:"编辑主机",exact:true});
  await dialog.getByLabel("SSH 别名",{exact:true}).fill("renamed-mesh");
  await dialog.getByLabel("主机地址",{exact:true}).fill("192.0.2.99");
  await dialog.getByLabel("端口",{exact:true}).fill("2209");
  await dialog.getByLabel("IdentityFile 路径",{exact:true}).fill("C:/outside keys/another key");
  await dialog.getByRole("button",{name:"保存连接",exact:true}).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await expect(page.locator(".host-row")).toHaveCount(1);
  await page.getByRole("button",{name:`打开 ${configHost.alias} 终端`,exact:true}).click();
  await expect.poll(async () => (await sshCalls(page,"ssh_connect")).length).toBe(1);
  expect((await sshCalls(page,"ssh_connect"))[0].args.host).toMatchObject({id:"ssh-config:config-mesh",sshAlias:"renamed-mesh",address:"192.0.2.99",port:2209,auth:"default"});
});

test("config write survives a failed local association and removal requires confirmation", async ({page}) => {
  await installSshMock(page,true,[configHost]);
  await page.goto("/");
  await chooseHostRowAction(page,configHost.alias,"编辑主机");
  const dialog=page.getByRole("dialog",{name:"编辑主机",exact:true});
  await dialog.getByLabel("SSH 别名",{exact:true}).fill("retry-alias");
  await page.evaluate(() => {
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value) {
      if (key==="suterm.hosts.v1") { Storage.prototype.setItem=set; throw new Error("quota"); }
      return set.call(this,key,value);
    };
  });
  await dialog.getByRole("button",{name:"保存连接"}).click();
  await expect(dialog).toContainText("SSH 配置已写入");
  const firstWrites=await sshCalls(page,"ssh_config_write");
  expect(firstWrites).toHaveLength(1);
  await dialog.getByRole("button",{name:"取消"}).click();
  await page.reload();
  await page.getByRole("button",{name:"继续补全本机关联"}).click();
  await dialog.getByRole("button",{name:"重试本机关联"}).click();
  await expect(dialog).not.toBeVisible();
  expect(await sshCalls(page,"ssh_config_write")).toHaveLength(0);
  await chooseHostRowAction(page,configHost.alias,"移除主机");
  const removal=page.getByRole("dialog",{name:"移除主机",exact:true});
  await expect(removal).toContainText("Host retry-alias");
  await expect(removal).toContainText(configHost.alias);
  await expect(removal).toContainText("C:\\fixture-user\\.ssh\\config");
  await removal.getByRole("button",{name:"确认从 SSH 配置删除"}).click();
  await expect(page.locator(".host-row")).toHaveCount(0);
});

test("external file changes refresh the list and keep an open draft for comparison",async ({page})=>{
  await installSshMock(page,true,[configHost]); await page.goto("/");
  await chooseHostRowAction(page,configHost.alias,"编辑主机");
  const dialog=page.getByRole("dialog",{name:"编辑主机",exact:true});
  await dialog.getByLabel("端口",{exact:true}).fill("4400");
  await page.evaluate(()=>{ (window as any).__sshTest.controls.configHosts[0].port=5500; window.dispatchEvent(new Event("focus")); });
  await expect(dialog).toContainText("SSH 配置已在外部更改");
  await expect(dialog).toContainText("5500");
  await expect(dialog.getByLabel("端口",{exact:true})).toHaveValue("4400");
  await dialog.getByRole("button",{name:"载入最新配置"}).click();
  await expect(dialog.getByLabel("端口",{exact:true})).toHaveValue("5500");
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
    await chooseHostRowAction(page, configHost.alias, "编辑主机");

    const dialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
    const title = dialog.getByRole("heading", { name: "编辑主机", exact: true });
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
    await page.mouse.move(heading.x + heading.width / 2 + 120, heading.y + heading.height / 2 + 20, { steps: 8 });
    await expect(title).toHaveCSS("cursor", "default");
    expect(await page.evaluate(() => document.documentElement.style.cursor)).toBe(rootCursor);
    await page.mouse.up();
    await expect(title).toHaveCSS("cursor", "default");
    const moved = (await dialog.boundingBox())!;
    expect(moved.x).toBeCloseTo(original.x + 120, 0);
    expect(moved.y).toBeCloseTo(original.y + 20, 0);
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
  await chooseHostRowAction(page, configHost.alias, "编辑主机");
  const dialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog).toContainText("本地主机存档格式异常");
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBe(raw);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${configHost.alias} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  expect(await page.evaluate(() => localStorage.getItem("suterm.hosts.v1"))).toBe(raw);
});
