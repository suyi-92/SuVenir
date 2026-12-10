import { hostRowConnect, setConnectionPanelOpen } from "./ssh-fixture";
import { fileOptionDialog } from "./sftp-explorer-fixture";
import {expect,test,type Page} from '@playwright/test';
import {activeBackendId,chooseApplicationAction,chooseTerminalAction,emitSsh,installSshMock,outputSsh,sshCalls,terminalShortcut} from './ssh-fixture';
const one={id:'workflow-one',name:'流程主机一',address:'192.0.2.61',port:22,user:'tester',group:'测试',note:''};
const two={...one,id:'workflow-two',name:'流程主机二',address:'192.0.2.62'};
const tool=(page:Page,name:string)=>page.getByRole(['文件','Linux 主机监控','端口转发'].includes(name)?'complementary':'dialog',{name,exact:true});
async function seed(page:Page){await installSshMock(page);await page.goto('/');await page.evaluate(hosts=>localStorage.setItem('suterm.hosts.v1',JSON.stringify(hosts)),[one,two]);await page.reload();}
async function hostTool(page: Page, host: typeof one, name: string) {
  await setConnectionPanelOpen(page,true);
  const row = hostRowConnect(page.getByRole("article", {name:host.name, exact:true}));
  if (name === "主机诊断") {
    await row.press("Shift+F10");
    await page.getByRole("menuitem",{name:"编辑主机"}).click();
    await page.getByRole("dialog").getByRole("button",{name:"主机诊断",exact:true}).click();
    return;
  }
  await row.click();
  await chooseApplicationAction(page, name);
}

async function fileOption(page: Page, name: string) {
  await tool(page,"文件").getByRole("button",{name:"文件设置"}).click();
  await page.getByRole("menuitem",{name,exact:true}).click();
}

const shellProfileRead = JSON.stringify({ version: 1, files: { ".bashrc": null, ".local/share/suterm/shell-v1/bash.sh": null } });

async function finishShellTool(page: Page, jobId: string, stdout: string) {
  await emitSsh(page, jobId, { type: "output", stream: "stdout", data: Array.from(Buffer.from(stdout)), sequence: 1 });
  await emitSsh(page, jobId, { type: "finished", reason: "completed", exitCode: 0 });
}

test("terminal enhancements scope remote inspection and confirm startup file mutations separately", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: `打开 ${one.name} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  const backendId = await activeBackendId(page);
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const settings = tool(page, "应用设置");
  const categories = settings.getByRole("navigation", { name: "设置分类" });
  await categories.getByRole("button", { name: "终端增强" }).click();
  const section = settings.getByRole("region", { name: "终端增强", exact: true });
  const probe = section.getByRole("button", { name: "查看远端可用的 Shell" });
  await expect(probe).toHaveCount(0);
  await section.getByRole("button", { name: "高级", exact: true }).click();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  async function jobAt(index: number) {
    await expect.poll(async () => (await sshCalls(page, "tool_start")).length).toBe(index + 1);
    const { request } = (await sshCalls(page, "tool_start"))[index].args;
    expect(request.host.id).toBe(one.id);
    return request.jobId as string;
  }
  await probe.click();
  await finishShellTool(page, await jobAt(0), "SUTERM_SHELL\tbash\tGNU bash 5.2\nSUTERM_SHELL\tzsh\tzsh 5.9\n");
  await expect(section.getByText("Bash、Zsh", { exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: "开启当前会话" })).toBeDisabled();
  await section.getByRole("combobox", { name: "要配置的远端 Shell" }).click();
  await page.getByRole("option", { name: "Bash", exact: true }).click();
  const install = section.getByRole("button", { name: "安装 / 升级", exact: true });
  const confirmation = section.getByRole("group", { name: "确认修改远端启动文件" });
  await install.click();
  await expect(confirmation).toContainText("tester@192.0.2.61:22");
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await install.click();
  await confirmation.getByRole("button", { name: "确认安装 / 升级", exact: true }).click();
  const read = await jobAt(1);
  await expect(settings.getByRole("button", { name: "关闭", exact: true })).toBeDisabled();
  await expect(categories.getByRole("button", { name: "终端录制", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(settings).toBeVisible();
  await finishShellTool(page, read, shellProfileRead);
  await finishShellTool(page, await jobAt(2), JSON.stringify({ version: 1, files: [".bashrc"], backup: "/fixture/suterm-backup" }));
  await expect(section).toContainText("备份位置 /fixture/suterm-backup");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  await section.getByRole("button", { name: "卸载", exact: true }).click();
  await confirmation.getByRole("button", { name: "确认卸载", exact: true }).click();
  await finishShellTool(page, await jobAt(3), shellProfileRead);
  const apply = await jobAt(4);
  await emitSsh(page, backendId, { type: "status", status: "disconnected", message: "fixture disconnected" });
  await expect(section).toContainText("请核对远端启动文件与备份");
  await expect(probe).toHaveCount(0);
  await expect.poll(async () => (await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === apply)).toBe(true);
  await expect(settings.getByRole("button", { name: "关闭", exact: true })).toBeEnabled();
});

for (const phase of ["before write", "after write"] as const) {
  test(`terminal enhancement installation keeps the original scope when workspaces switch ${phase}`, async ({ page }) => {
    await seed(page);
    await setConnectionPanelOpen(page, true);
    for (const host of [one, two]) {
      await hostRowConnect(page.getByRole("article", { name: host.name, exact: true })).click();
      await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
    }
    const first = page.locator(".session-tab-trigger").filter({ hasText: one.name });
    const second = page.locator(".session-tab-trigger").filter({ hasText: two.name });
    await first.click();
    await page.getByRole("button", { name: "应用设置", exact: true }).click();
    const settings = tool(page, "应用设置");
    await settings.getByRole("button", { name: "终端增强", exact: true }).click();
    const section = settings.getByRole("region", { name: "终端增强", exact: true });
    await section.getByRole("button", { name: "高级", exact: true }).click();
    await section.getByRole("combobox", { name: "要配置的远端 Shell" }).click();
    await page.getByRole("option", { name: "Bash", exact: true }).click();
    await section.getByRole("button", { name: "安装 / 升级", exact: true }).click();
    await section.getByRole("button", { name: "确认安装 / 升级", exact: true }).click();

    const requests = async () => (await sshCalls(page, "tool_start")).map(call => call.args.request);
    await expect.poll(requests).toHaveLength(1);
    const read = (await requests())[0];
    expect(read.host.id).toBe(one.id);
    if (phase === "after write") {
      await finishShellTool(page, read.jobId, shellProfileRead);
      await expect.poll(requests).toHaveLength(2);
    }

    await second.evaluate(button => (button as HTMLButtonElement).click());
    await expect(second).toHaveAttribute("aria-pressed", "true");
    if (phase === "before write") {
      await expect(section).toContainText("修改请求未提交");
      await finishShellTool(page, read.jobId, shellProfileRead);
      expect(await requests()).toHaveLength(1);
    } else {
      const write = (await requests())[1];
      expect(write.host.id).toBe(one.id);
      await expect(settings.getByRole("button", { name: "关闭", exact: true })).toBeDisabled();
      await finishShellTool(page, write.jobId, JSON.stringify({ version: 1, files: [".bashrc"], backup: "/fixture/original-backup" }));
      await expect(section).toContainText("备份位置 /fixture/original-backup");
    }
  });
}

test("file connection options change the selected host's reconnect preference", async ({page}) => {
  await seed(page);
  const files = tool(page,"文件");
  for (const host of [one,two]) {
    await hostTool(page,host,"文件");
    await files.getByRole("button",{name:"连接",exact:true}).click();
    await fileOption(page,"连接选项");
    const reconnect = fileOptionDialog(page, "连接选项").getByRole("checkbox",{name:new RegExp(host.name)});
    await expect(reconnect).not.toBeChecked();
    if (host.id === two.id) await reconnect.check();
    await files.getByRole("button",{name:"收起文件侧栏"}).click();
  }
  await hostTool(page,one,"文件");
  await fileOption(page,"连接选项");
  await expect(fileOptionDialog(page, "连接选项").getByRole("checkbox",{name:new RegExp(one.name)})).not.toBeChecked();
  expect(await sshCalls(page,"tool_start")).toHaveLength(2);
});

test("global tool pickers identify hosts with the same name before performing any operation", async ({ page }) => {
  await seed(page);
  const hosts = [one, { ...two, name: one.name }];
  await page.evaluate(values => localStorage.setItem("suterm.hosts.v1", JSON.stringify(values)), hosts);
  await page.reload();
  for (const [name, field] of [["文件", "文件主机"], ["Linux 主机监控", "监控主机"], ["主机诊断", "检查主机"], ["端口转发", "SSH 主机"]]) {
    await chooseApplicationAction(page, name);
    const dialog = tool(page, name);
    if (name === "端口转发") await dialog.getByRole("button", { name: "新增转发规则" }).click();
    await dialog.getByRole("combobox", { name: field, exact: true }).click();
    for (const host of hosts) await expect(page.getByRole("option", { name: `${host.name} · ${host.user}@${host.address}:${host.port}`, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: name === "主机诊断" ? "关闭弹窗" : `收起${name}侧栏`, exact: true }).click();
  }
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
});

test("terminal task pages keep draft editing separate from the current encoding and broadcast controls", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: `打开 ${one.name} 终端`, exact: true }).click();
  await chooseTerminalAction(page, "当前终端编码");
  const terminal = tool(page, "终端工具");
  await expect(terminal.getByRole("tab", { name: "当前编码" })).toHaveAttribute("aria-selected", "true");
  await expect(terminal.getByRole("combobox", { name: "双向编码" })).toBeVisible();
  await expect(terminal.getByRole("textbox", { name: "规则名称" })).toHaveCount(0);
  await terminal.getByRole("tab", { name: "触发规则" }).click();
  await expect(terminal.getByRole("checkbox", { name: "启用本次运行的已保存触发规则" })).not.toBeChecked();
  await terminal.getByRole("button", { name: "新建规则" }).click();
  await terminal.getByRole("textbox", { name: "规则名称" }).fill("未保存规则");
  await terminal.getByRole("tab", { name: "广播输入" }).click();
  await expect(terminal.getByRole("textbox", { name: "规则名称" })).toHaveCount(0);
  await expect(terminal.getByRole("button", { name: "紧急停止广播与触发动作" })).toBeVisible();
  await terminal.getByRole("tab", { name: "触发规则" }).click();
  await expect(terminal.getByRole("textbox", { name: "规则名称" })).toHaveValue("未保存规则");
});

for (const entry of ["terminal toolbar", "broadcast controls"] as const) {
  test(`keyboard emergency stop from ${entry} ends broadcasting and preserves saved triggers`, async ({ page }) => {
    await seed(page);
    const rule = { id: "fixture-marker", name: "标记采样就绪", pattern: "READY_MARKER", regex: false, hostId: "", enabled: true,
      action: "send", value: "marker-seen", arguments: [], cooldown: 1000, maxHits: 5 };
    const archive = JSON.stringify({ version: 1, rules: [rule] });
    const storageKey = "suterm.terminal-triggers.v1";
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [storageKey, archive]);
    await page.reload();
    for (const host of [one, two]) {
      await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
      await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
    }
    const [firstId, secondId] = (await sshCalls(page, "ssh_connect")).map(call => call.args.sessionId as string);
    const recipients = async (data: string) => (await sshCalls(page, "ssh_write"))
      .filter(call => call.args.data === data).map(call => call.args.sessionId as string).sort();
    await chooseTerminalAction(page, "广播输入");
    const terminal = tool(page, "终端工具");
    for (const host of [one, two]) await terminal.getByRole("checkbox", { name: new RegExp(host.name) }).check();
    const broadcast = terminal.getByRole("checkbox", { name: "启用所选终端的键盘与粘贴广播" });
    const triggers = terminal.getByRole("checkbox", { name: "启用本次运行的已保存触发规则" });
    await broadcast.check();
    await terminal.getByRole("tab", { name: "触发规则" }).click();
    await triggers.check();
    await terminal.getByRole("button", { name: "关闭弹窗" }).click();

    const input = page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea');
    await input.focus();
    await page.keyboard.insertText("before-stop");
    await expect.poll(() => recipients("before-stop")).toEqual([firstId, secondId].sort());
    await outputSsh(page, firstId, rule.pattern);
    await expect.poll(() => recipients(rule.value)).toEqual([firstId]);

    const stopLabel = "紧急停止广播与触发动作";
    if (entry === "terminal toolbar") {
      const writeCount = (await sshCalls(page, "ssh_write")).length;
      await expect(input).toBeFocused();
      const stop = page.getByRole("button", {name:"停止广播与触发动作",exact:true});
      await page.setViewportSize({ width: 920, height: 620 });
      await setConnectionPanelOpen(page, true);
      await page.getByRole("separator", { name: "调整侧栏宽度" }).press("End");
      await expect.poll(() => page.locator(".workspace-content").evaluate(element => element.clientWidth)).toBe(320);
      await expect(stop).toBeInViewport({ ratio: 1 });
      const actions = page.getByRole("group", { name: "终端工具" });
      for (const name of ["快捷指令", "终端增强", "切换终端"]) {
        await expect(actions.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
      }
      await stop.press("Enter");
      await expect(stop).toHaveCount(0);
      expect(await sshCalls(page, "ssh_write")).toHaveLength(writeCount);
    } else {
      await chooseTerminalAction(page, "广播输入");
      const groupName = terminal.getByRole("textbox", { name: "广播组名称" });
      await groupName.fill("键盘广播");
      await expect(groupName).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(terminal.getByRole("tabpanel", { name: "广播输入", exact: true })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(terminal.getByRole("tab", { name: "广播输入", exact: true })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(terminal.getByRole("button", { name: stopLabel })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(broadcast).not.toBeChecked();
      await terminal.getByRole("button", { name: "关闭弹窗" }).click();
    }
    await input.focus();
    await expect(input).toBeFocused();
    await page.keyboard.press("z");
    await expect.poll(() => recipients("z")).toEqual([secondId]);
    await outputSsh(page, secondId, rule.pattern);
    await chooseTerminalAction(page, "输出触发规则");
    await expect(triggers).not.toBeChecked();
    expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(archive);
    expect(await recipients(rule.value)).toEqual([firstId]);
    await triggers.check();
    await outputSsh(page, secondId, rule.pattern);
    await expect.poll(() => recipients(rule.value)).toEqual([firstId, secondId].sort());
    expect(await recipients("z")).toEqual([secondId]);
  });
}

test("editing a saved forwarding rule and saving its policy leaves the other rule and runtime untouched", async ({ page }) => {
  await seed(page);
  await page.evaluate(([a,b]) => {
    const rules = [a,b].map((host, index) => ({ id: host.id, hostId: host.id, name: `规则 ${index + 1}`, kind: "local",
      localPort: 12345 + index, target: "127.0.0.1", targetPort: 80, autoStart: false, autoReconnect: false }));
    localStorage.setItem("suterm.port-forwards.v1", JSON.stringify({ version: 2, rules }));
  }, [one,two]);
  await page.reload();
  await chooseApplicationAction(page,"端口转发");
  const forward = tool(page, "端口转发");
  await forward.getByRole("region",{name:"规则 2 转发规则"}).getByRole("button",{name:"编辑规则"}).click();
  await expect(forward.getByRole("textbox", { name: "规则名称" })).toHaveValue("规则 2");
  await forward.getByRole("checkbox", { name: "意外断线后自动重连" }).check();
  await forward.getByRole("button", { name: "保存转发规则" }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("suterm.port-forwards.v1")!).rules.map((rule: {autoReconnect: boolean}) => rule.autoReconnect))).toEqual([false, true]);
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
});

test('one global entry keeps first use unselected and contextual opens capture only their host',async({page})=>{
 await seed(page);await chooseApplicationAction(page,'文件');const files=tool(page,'文件');
 await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText('选择主机');expect(await sshCalls(page,'tool_start')).toHaveLength(0);
 await files.getByRole('button',{name:'收起文件侧栏'}).click();await hostTool(page,one,'文件');await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText(one.name);
 await hostTool(page,two,'文件');await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText(two.name);
 await files.getByRole('button',{name:'收起文件侧栏'}).click();await chooseApplicationAction(page,'文件');await expect(files.getByRole('combobox',{name:'文件主机',exact:true})).toContainText(two.name);
 expect(await sshCalls(page,'tool_start')).toHaveLength(0);await files.getByRole('button',{name:'收起文件侧栏'}).click();
 await page.getByRole('button',{name:'应用设置',exact:true}).click();
 const settings=page.getByRole('dialog',{name:'应用设置',exact:true});
 await expect(settings.getByRole('navigation',{name:'设置分类'})).toBeVisible();
 await expect(settings.getByRole('button',{name:'连接',exact:true})).toHaveCount(0);
 await page.keyboard.press('Escape');
});

test('offline file history remains accessible without a running job',async({page})=>{
 await seed(page);
 await expect(page.getByRole("button",{name:"任务",exact:true})).toHaveCount(0);
 await chooseApplicationAction(page,"文件");
 const files=tool(page,"文件");
 await fileOption(page,"操作历史");
 await expect(files.getByRole("region",{name:"SFTP 操作历史"})).toBeVisible();
 await expect(files.getByRole("region",{name:"持久历史当前页"})).toHaveAttribute("aria-busy","false");
 expect((await sshCalls(page,"sftp_history")).at(-1)!.args).toEqual({cursor:0,attentionOnly:false});
 await files.getByRole("checkbox",{name:"仅看需关注历史"}).check();
 await files.getByRole("button",{name:"收起文件侧栏"}).click();
 await chooseApplicationAction(page,"文件");
 await expect(files.getByRole("checkbox",{name:"仅看需关注历史"})).toBeChecked();
 await files.getByRole("button",{name:"返回文件"}).click();
 await expect(files.getByRole("region",{name:"SFTP 操作历史"})).toHaveCount(0);
 expect(await sshCalls(page,"tool_start")).toHaveLength(0);
 expect(await sshCalls(page,"sftp_action")).toHaveLength(0);
});

test('switching sidebar tools preserves the forwarding form, host and draft',async({page})=>{
 await seed(page);await hostTool(page,one,'端口转发');const forward=tool(page,'端口转发');await forward.getByRole('button',{name:'新增转发规则'}).click();
 const name=forward.getByRole('textbox',{name:'规则名称',exact:true});await name.fill('未保存的精确草稿');await name.evaluate(node=>(window as any).__draftNode=node);
 await chooseApplicationAction(page,'文件');await expect(page.getByRole("complementary", { name: "任务", exact: true })).toHaveCount(0);
 await chooseApplicationAction(page,'端口转发');await expect(name).toHaveValue('未保存的精确草稿');expect(await name.evaluate(node=>node===(window as any).__draftNode)).toBe(true);
 await expect(forward.getByRole('combobox',{name:'SSH 主机',exact:true})).toContainText(one.name);
 await hostTool(page,two,'端口转发');await expect(forward).toContainText('未保存的规则草稿已保留');await expect(name).toHaveValue('未保存的精确草稿');await expect(forward.getByRole('combobox',{name:'SSH 主机',exact:true})).toContainText(one.name);
 await chooseApplicationAction(page,'文件');await chooseApplicationAction(page,'端口转发');
 await forward.getByRole('button',{name:'收起端口转发侧栏'}).click();await expect(forward).toHaveCount(0);await expect(page.getByRole('button',{name:'端口转发',exact:true})).toBeFocused();
 expect(await sshCalls(page,'tool_start')).toHaveLength(0);expect(await sshCalls(page,'tool_cancel')).toHaveLength(0);
});

test('monitor context changes select an independent host and stop only its current job',async({page})=>{
 await seed(page);await hostTool(page,one,'Linux 主机监控');const monitor=tool(page,'Linux 主机监控');await monitor.getByRole('button',{name:'开始监控',exact:true}).click();
 const first=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 const settingsButton = monitor.getByRole("button", {name: "监控设置", exact: true});
 const settings = page.getByRole("dialog", {name: "监控设置", exact: true});
 await settingsButton.click();
 await settings.getByRole("checkbox", {name: `${one.name} · 监控断线后自动重连（仅本次运行）`}).check();
 await page.keyboard.press("Escape");
 await expect(settings).toBeHidden();
 await page.evaluate(()=>(window as any).__sshTest.controls.holdToolCancel=true);await hostTool(page,two,'Linux 主机监控');
 await expect(monitor.getByRole('combobox',{name:'监控主机',exact:true})).toContainText(two.name);expect(await sshCalls(page,'tool_cancel')).toHaveLength(0);expect(await sshCalls(page,'tool_start')).toHaveLength(1);
 await monitor.getByRole('button',{name:'开始监控',exact:true}).click();const second=(await sshCalls(page,'tool_start')).at(-1)!.args.request;expect(second.host.id).toBe(two.id);
 await settingsButton.click();
 await expect(settings.getByRole("checkbox", {name: `${two.name} · 监控断线后自动重连（仅本次运行）`})).not.toBeChecked();
 await page.keyboard.press("Escape");
 await expect(settings).toBeHidden();
 await monitor.getByRole('button',{name:'停止监控',exact:true}).click();expect([...new Set((await sshCalls(page,'tool_cancel')).map(call=>call.args.jobId))]).toEqual([second.jobId]);
 await emitSsh(page,second.jobId,{type:'finished',reason:'cancelled',exitCode:1,message:'已清理'});
 await hostTool(page,one,'Linux 主机监控');await expect(monitor.getByRole('combobox',{name:'监控主机',exact:true})).toContainText(one.name);
 await expect(monitor.getByRole('button',{name:'开始监控',exact:true})).toHaveCount(0);await expect(monitor.getByRole('button',{name:'停止监控',exact:true})).toBeEnabled();expect(await sshCalls(page,'tool_start')).toHaveLength(2);expect(first).not.toBe(second.jobId);
});

test('a failed diagnostic can be reopened by exact job after its host is removed',async({page})=>{
 await seed(page);await hostTool(page,one,'主机诊断');const check=tool(page,'主机诊断');await check.getByRole('button',{name:'开始检查'}).click();const id=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await emitSsh(page,id,{type:'finished',reason:'completed',exitCode:0,message:'未收到标记'});
 await expect(check).toContainText('客户端退出码 0 · 未收到检查标记');
 await check.getByRole("button", {name:"关闭工具检查"}).click();
 await page.evaluate(id => {
   const key = "suterm.hosts.v1", oldValue = localStorage.getItem(key);
   const newValue = JSON.stringify(JSON.parse(oldValue!).filter((host: { id: string }) => host.id !== id));
   localStorage.setItem(key, newValue);
   window.dispatchEvent(new StorageEvent("storage", {key, oldValue, newValue}));
 }, one.id);
 await page.getByRole('navigation',{name:'活动栏'}).getByRole("button",{name:"主机诊断",exact:true}).click();
 const result = check.getByRole("region", { name: `${one.name} 工具检查` });
 await expect(result).toContainText("已定位此检查作业");
 await expect(result).toContainText(one.address);
 await expect(check.getByRole("combobox", {name:"检查主机"})).toContainText("连接快照");
 await expect(check.getByRole("button", {name:"开始检查"})).toBeDisabled();
 expect(await sshCalls(page,'tool_start')).toHaveLength(1);
});
test('a stopped monitor leaves another target ready for a separate manual start',async({page})=>{
 await seed(page);await hostTool(page,one,'Linux 主机监控');const monitor=tool(page,'Linux 主机监控');await monitor.getByRole('button',{name:'开始监控',exact:true}).click();const id=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await monitor.getByRole('button',{name:'停止监控',exact:true}).click();await expect.poll(async()=>(await sshCalls(page,'tool_cancel')).length).toBeGreaterThan(0);
 await hostTool(page,two,'Linux 主机监控');await expect(monitor.getByRole('combobox',{name:'监控主机',exact:true})).toContainText(two.name);await expect(monitor.getByRole('button',{name:'开始监控',exact:true})).toBeEnabled();
 expect(await sshCalls(page,'tool_start')).toHaveLength(1);expect((await sshCalls(page,'tool_cancel')).every(call=>call.args.jobId===id)).toBe(true);
});

test('authentication blocks tool entries and unblocks them on cancellation',async({page})=>{
 await seed(page);await hostTool(page,one,'主机诊断');const check=tool(page,'主机诊断');await check.getByRole('button',{name:'开始检查'}).click();const id=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await emitSsh(page,id,{type:'prompt',id:'auth',text:'Password'});const auth=tool(page,'工具 SSH 认证');await expect(auth.getByLabel('认证响应',{exact:true})).toBeFocused();
 const files = page.locator('.activity-bar button[aria-controls="sftp-panel"]');
 await expect(files).toBeDisabled();await auth.getByRole('button',{name:'取消此工具作业'}).click();await expect(auth).toHaveCount(0);await expect(files).toBeEnabled();
});
test('an open modeless tool leaves terminal search Escape working in the main area',async({page})=>{
 await seed(page);await page.getByRole('button',{name:`打开 ${one.name} 终端`,exact:true}).click();await chooseApplicationAction(page,'文件');
 await terminalShortcut(page,'Control+Shift+F');const search=page.getByRole('textbox',{name:'搜索终端',exact:true});await expect(search).toBeFocused();await search.fill('main search');await page.keyboard.press('Escape');
 await expect(search).toHaveCount(0);await expect(tool(page,'文件')).toBeVisible();
});

test('a modeless tool leaves main-area shortcuts available while tool controls retain their own keys',async({page})=>{
 await seed(page);await page.getByRole('button',{name:`打开 ${one.name} 终端`,exact:true}).click();
 await chooseApplicationAction(page,'文件');const files=tool(page,'文件');
 const settings=page.getByRole('button',{name:'应用设置',exact:true});await settings.focus();
 await page.keyboard.press('Control+Shift+f');
 const search=page.getByRole('textbox',{name:'搜索终端',exact:true});await expect(search).toBeFocused();
 await search.fill('main-area search');await page.keyboard.press('Escape');await expect(search).toHaveCount(0);await expect(files).toBeVisible();
 const hide=files.getByRole('button',{name:'收起文件侧栏',exact:true});await hide.focus();await page.keyboard.press('Control+Shift+w');
 await expect(hide).toBeFocused();expect(await sshCalls(page,'ssh_disconnect')).toHaveLength(0);
 await files.getByRole('combobox',{name:'文件主机',exact:true}).click();await page.keyboard.press('ArrowDown');await page.keyboard.press('Control+Shift+w');
 expect(await sshCalls(page,'ssh_disconnect')).toHaveLength(0);await expect(page.getByRole('listbox')).toBeVisible();
 await page.keyboard.press('Escape');await expect(files).toBeVisible();
 const tab=page.locator('.session-tab-trigger[aria-pressed="true"]');await tab.focus();await page.keyboard.press('Control+Shift+w');
 await expect(page.locator('.terminal-emulator')).toHaveCount(0);await expect(files).toBeVisible();
 const disconnected=await sshCalls(page,'ssh_disconnect');expect(disconnected.length).toBeGreaterThan(0);
 expect([...new Set(disconnected.map(call=>call.args.sessionId))]).toEqual([(await sshCalls(page,'ssh_connect')).at(-1)!.args.sessionId]);
});

for(const theme of ['dark','light'])test(`authentication ignores background pointer attempts and keeps explicit cancellation in ${theme}`,async({page})=>{
 await page.setViewportSize({width:920,height:620});await page.addInitScript(value=>localStorage.setItem('mono-theme',value),theme);await seed(page);
 await hostTool(page,one,'主机诊断');const check=tool(page,'主机诊断');await check.getByRole('button',{name:'开始检查',exact:true}).click();
 const id=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await check.getByRole('button',{name:'开始检查',exact:true}).click();const secondId=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
 await emitSsh(page,id,{type:'prompt',id:'outside-auth',text:'Password: fixture-only'});await emitSsh(page,secondId,{type:'prompt',id:'queued-auth',text:'Password: queued fixture'});
 const auth=tool(page,'工具 SSH 认证');const response=auth.getByLabel('认证响应',{exact:true});await response.fill('preserved draft');
 expect(await page.evaluate(()=>!!document.elementFromPoint(8,8)?.closest('.sk-dialog-overlay'))).toBe(true);
 await page.mouse.click(8,8);await expect(auth).toHaveAttribute('data-state','open');await expect(response).toHaveValue('preserved draft');expect(await sshCalls(page,'tool_cancel')).toHaveLength(0);
 await page.keyboard.press('Tab');expect(await page.evaluate(()=>!!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'))).toBe(true);
 await auth.getByRole('button',{name:'取消此工具作业',exact:true}).click();await expect(auth).toHaveAttribute('data-state','open');
 await expect(auth).toContainText('Password: queued fixture');await expect(auth.getByLabel('认证响应',{exact:true})).toHaveValue('');
 expect([...new Set((await sshCalls(page,'tool_cancel')).map(call=>call.args.jobId))]).toEqual([id]);
 await page.keyboard.press('Escape');await expect(auth).toHaveCount(0);
 expect([...new Set((await sshCalls(page,'tool_cancel')).map(call=>call.args.jobId))]).toEqual([id,secondId]);expect(await sshCalls(page,'tool_start')).toHaveLength(2);await expect(check).toBeVisible();
});

for(const theme of ['dark','light'])test(`global shortcuts and bounded records remain reachable at 920 by 620 in ${theme}`,async({page})=>{
 await page.setViewportSize({width:920,height:620});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await seed(page);await hostTool(page,one,'主机诊断');await tool(page,'主机诊断').getByRole('button',{name:'开始检查'}).click();
 const rail = page.getByRole('navigation',{name:'活动栏'});
 const diagnostic = rail.getByRole('button',{name:'主机诊断',exact:true});
 await expect(diagnostic).toBeVisible();
 await rail.getByRole('button',{name:'Linux 主机监控',exact:true}).focus();await page.keyboard.press('Enter');await expect(tool(page,'Linux 主机监控')).toBeVisible();
 const bounds=await tool(page,'Linux 主机监控').boundingBox();expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.y).toBeGreaterThanOrEqual(0);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(921);expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(621);
});

test('summary retains precise uncertain and residual semantics without duplicate parent rows',async({page})=>{
 await seed(page);
 const values=await page.evaluate(async()=>{
  const {fileTransferSummary}=await import('/src/tool-workflow.ts');
  const host={id:'x',name:'x',user:'u',address:'192.0.2.1',port:22};
  const job={id:'j',owner:'sftp',host,status:'running',prompts:[],error:'',result:null};
  const base={jobId:'j',host,job,ready:true,finalizing:false,error:'',pauseState:'running',tasks:[],previousTasks:[],notices:[],pollingError:'',batchPollingError:'',batchPageError:'',batchStarting:false,batch:null,previousBatch:null};
  const batch={id:'b',state:'uncertain',verified:true,residual:null,bytes:64,totalBytes:null,completed:1,totalItems:2};
  const verified=fileTransferSummary({...base,batch});
  const residual=fileTransferSummary({...base,previousBatch:{...batch,residual:'/exact/.part'}});
  return {verified,residual};
 });
 expect(values.verified).toBeNull();expect(values.residual?.attention).toBe(true);
});
