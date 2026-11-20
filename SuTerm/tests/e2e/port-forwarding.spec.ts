import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, setConnectionPanelOpen, sshCalls } from "./ssh-fixture";

const host = { id: "forward-host", name: "转发主机", address: "192.0.2.12", port: 22, user: "tester", group: "测试", note: "" };
const rule = { id: "database", name: "数据库", hostId: host.id, localPort: 15432, target: "::1", targetPort: 5432 };
async function seed(page: Page) {
  await installSshMock(page); await page.goto("/");
  await page.evaluate(({ host, rule }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("suterm.port-forwards.v1", JSON.stringify({ version: 1, rules: [rule] }));
  }, { host, rule }); await page.reload(); await chooseApplicationAction(page, "端口转发");
}
test("normal entry saves rules separately, waits for ready, hides persistently and stops explicitly", async ({ page }) => {
  await seed(page);
  const dialog = page.getByRole("complementary", { name: "端口转发", exact: true });
  const row = dialog.getByRole("region", { name: "数据库 转发规则", exact: true });
  await expect(row).toContainText("本地转发 (-L)");
  await expect(row).toContainText("本机 127.0.0.1:15432 → 远端侧 [::1]:5432");
  await expect(dialog.getByText(/共用 16 个运行名额/u)).toBeHidden();
  const settings = dialog.getByRole("button", { name: "转发设置与说明" });
  await settings.press("Enter");
  await expect(settings).toBeFocused();
  await expect(dialog.getByText(/共用 16 个运行名额/u)).toBeVisible();
  await settings.press("Enter");
  await row.getByRole("button", { name: "启动转发", exact: true }).click();
  const request = (await sshCalls(page, "tool_start")).at(-1)!.args.request;
  expect(request.forward).toEqual({ kind: "local", localPort: 15432, target: "::1", targetPort: 5432 });
  expect(request.command).toBe(""); expect(request.timeoutMs).toBeNull();
  await expect(row.getByText("启动中", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "编辑规则" })).toBeDisabled();
  await emitSsh(page, request.jobId, { type: "ready" });
  await expect(row.getByText("监听中", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "收起端口转发侧栏" }).click();
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await chooseApplicationAction(page, "端口转发 · 1");
  await expect(row.getByText("监听中", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "停止转发", exact: true }).click();
  await expect(row.getByText("已停止", { exact: true })).toBeVisible();
  await expect(row.getByText(request.jobId, { exact: true })).toBeHidden();
  await row.getByRole("button", { name: "原作业详情" }).press("Enter");
  await expect(row.getByText(request.jobId, { exact: true })).toBeVisible();
  await page.reload(); await chooseApplicationAction(page, "端口转发");
  await expect(row.getByText("未启动", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
});
test("external rule deletion leaves the active snapshot and a working stop action", async ({ page }) => {
  await seed(page);
  const row = page.getByRole("region", { name: "数据库 转发规则", exact: true });
  await row.getByRole("button", { name: "启动转发", exact: true }).click();
  const id = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await emitSsh(page, id, { type: "ready" });
  await page.evaluate(() => {
    const key = "suterm.port-forwards.v1"; const oldValue = localStorage.getItem(key); const newValue = JSON.stringify({ version: 1, rules: [] });
    localStorage.setItem(key, newValue); window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  });
  await expect(row).toContainText("规则已从存档移除");
  await row.getByRole("button", { name: "停止转发", exact: true }).click();
  await expect(row).toHaveCount(0);
});
test("new rule form persists without connecting and malformed stores stay protected", async ({ page }) => {
  await seed(page);
  const addRule = page.getByRole("button", { name: "新增转发规则" });
  await addRule.click();
  const form = page.getByRole("form", { name: "转发规则表单" });
  await expect(form.getByRole("textbox", { name: "规则名称", exact: true })).toBeFocused();
  await form.getByRole("textbox", { name: "规则名称", exact: true }).fill("网页");
  await form.getByRole("combobox", { name: "SSH 主机", exact: true }).click();
  await page.getByRole("option", { name: host.name, exact: true }).click();
  await form.getByRole("textbox", { name: "本地端口", exact: true }).fill("18080");
  await form.getByRole("textbox", { name: "目标端口", exact: true }).fill("8080");
  await form.getByRole("button", { name: "保存转发规则" }).click();
  await expect(page.getByRole("region", { name: "网页 转发规则", exact: true })).toBeVisible();
  await expect(addRule).toBeFocused();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  await page.evaluate(() => localStorage.setItem("suterm.port-forwards.v1", "future-or-broken"));
  await page.reload(); await chooseApplicationAction(page, "端口转发");
  await expect(page.getByRole("button", { name: "新增转发规则" })).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem("suterm.port-forwards.v1"))).toBe("future-or-broken");
});

test("shared authentication names the rule and cancelling it preserves the queued check", async ({ page }) => {
  await seed(page);
  const row = page.getByRole("region", { name: "数据库 转发规则", exact: true });
  await row.getByRole("button", { name: "启动转发", exact: true }).click();
  const forwardId = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await chooseApplicationAction(page, "主机诊断");
  const check = page.getByRole("dialog", { name: "主机诊断", exact: true });
  await check.getByRole("combobox", { name: "检查主机", exact: true }).click();
  await page.getByRole("option", { name: host.name, exact: true }).click();
  await check.getByRole("button", { name: "开始检查", exact: true }).click();
  const checkId = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await emitSsh(page, forwardId, { type: "prompt", id: "forward-prompt", text: "Forward password" });
  await emitSsh(page, checkId, { type: "prompt", id: "check-prompt", text: "Check password" });
  const authentication = page.getByRole("dialog", { name: "工具 SSH 认证", exact: true });
  await expect(authentication).toContainText("数据库 · 127.0.0.1:15432");
  await authentication.getByRole("button", { name: "取消此工具作业", exact: true }).click();
  await expect(authentication).toContainText("Check password");
  expect([...new Set((await sshCalls(page, "tool_cancel")).map(call => call.args.jobId))]).toEqual([forwardId]);
  await authentication.getByLabel("认证响应", { exact: true }).fill("check-response");
  await authentication.getByRole("button", { name: "提交响应", exact: true }).click();
  expect((await sshCalls(page, "tool_respond")).at(-1)!.args).toEqual({ jobId: checkId, promptId: "check-prompt", response: "check-response" });
});

test('returning to a finished job preserves its route separately from an externally changed rule',async({page})=>{
  await seed(page);const forward=page.getByRole('complementary',{name:'端口转发',exact:true});await forward.getByRole('button',{name:'启动转发',exact:true}).click();const id=(await sshCalls(page,'tool_start')).at(-1)!.args.request.jobId;
  await emitSsh(page,id,{type:'finished',reason:'failed',exitCode:255,message:'原作业结束证据'});
  const revised={...rule,name:'新配置规则',target:'new.example.test',targetPort:3306};
  await page.evaluate(rule=>{const key='suterm.port-forwards.v1',oldValue=localStorage.getItem(key),newValue=JSON.stringify({version:1,rules:[rule]});localStorage.setItem(key,newValue);window.dispatchEvent(new StorageEvent('storage',{key,oldValue,newValue}));},revised);
  await forward.getByRole('button',{name:'收起端口转发侧栏'}).click();await chooseApplicationAction(page, "端口转发");
  const row=forward.getByRole('region',{name:'新配置规则 转发规则',exact:true}),old=row.getByRole('region',{name:'数据库 原转发作业',exact:true});await expect(row).toContainText('new.example.test:3306');await expect(row).toContainText('未启动');
  await row.getByRole("button", {name:"原作业详情"}).click();
  await expect(old).toContainText('[::1]:5432');await expect(old).toContainText(host.name);await expect(old).toContainText(id);await expect(old).toContainText('原作业结束证据');await expect(old).not.toContainText('new.example.test');expect(await sshCalls(page,'tool_start')).toHaveLength(1);expect(await sshCalls(page,'tool_cancel')).toHaveLength(0);
});

test("a saved SSH foreground exposes another host's precise forwarding failure", async ({ page }) => {
  await seed(page);
  const forward = page.getByRole("complementary", { name: "端口转发", exact: true });
  await forward.getByRole("button", { name: "启动转发", exact: true }).click();
  const id = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await emitSsh(page, id, { type: "finished", reason: "failed", exitCode: 255, message: "远端拒绝监听" });
  const foreground = { ...host, id: "foreground-host", name: "其他前台", address: "192.0.2.33" };
  await page.evaluate(host => {
    const key = "suterm.hosts.v1", oldValue = localStorage.getItem(key);
    const newValue = JSON.stringify([...JSON.parse(oldValue!), host]);
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  }, foreground);
  await setConnectionPanelOpen(page, true);
  await page.getByRole("button", { name: `打开 ${foreground.name} 终端`, exact: true }).click();
  await chooseApplicationAction(page, "端口转发");
  const alert = forward.getByRole("region", { name: "其他主机的转发异常" });
  await expect(alert).toContainText(host.address);
  await alert.getByRole("button", { name: "查看 数据库 的转发详情" }).press("Enter");
  const row = forward.getByRole("region", { name: "数据库 转发规则" });
  await expect(row).toBeFocused();
  const result = row.getByRole("region", { name: "数据库 原转发作业" });
  await expect(result).toContainText(id);
  await expect(result).toContainText("远端拒绝监听");
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});

test("old attempt events cannot change a retried rule and all-stop ends the current attempt", async ({ page }) => {
  await seed(page);
  const row = page.getByRole("region", { name: "数据库 转发规则", exact: true });
  await row.getByRole("button", { name: "启动转发", exact: true }).click();
  const oldId = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await row.getByRole("button", { name: "停止转发", exact: true }).click();
  await row.getByRole("button", { name: "重试转发", exact: true }).click();
  const newId = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  expect(newId).not.toBe(oldId);
  await emitSsh(page, oldId, { type: "ready" });
  await emitSsh(page, oldId, { type: "finished", reason: "failed", message: "Old failure", exitCode: 255 });
  await expect(row.getByText("启动中", { exact: true })).toBeVisible();
  await expect(row).not.toContainText("Old failure");
  await emitSsh(page, newId, { type: "ready" });
  await page.getByRole("button", { name: "全部停止转发", exact: true }).click();
  await expect(row.getByText("已停止", { exact: true })).toBeVisible();
  expect([...new Set((await sshCalls(page, "tool_cancel")).map(call => call.args.jobId))]).toEqual([oldId, newId]);
});

test("write failure retains the draft and cross-window conflict refuses overwrite", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "编辑规则", exact: true }).click();
  const form = page.getByRole("form", { name: "转发规则表单" });
  await form.getByRole("textbox", { name: "规则名称", exact: true }).fill("本窗口草稿");
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Object.assign(window, { __restoreForwardWrites: () => { Storage.prototype.setItem = original; } });
    Storage.prototype.setItem = function (key, value) { if (key === "suterm.port-forwards.v1") throw new Error("quota"); return original.call(this, key, value); };
  });
  await form.getByRole("button", { name: "保存转发规则" }).click();
  await expect(page.getByText("规则保存失败", { exact: false })).toBeVisible();
  await expect(form.getByRole("textbox", { name: "规则名称", exact: true })).toHaveValue("本窗口草稿");
  await page.evaluate(rule => {
    (window as any).__restoreForwardWrites();
    localStorage.setItem("suterm.port-forwards.v1", JSON.stringify({ version: 1, rules: [{ ...rule, name: "其他窗口" }] }));
  }, rule);
  await form.getByRole("button", { name: "保存转发规则" }).click();
  await expect(page.getByText("规则已在其他窗口改变", { exact: false })).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.port-forwards.v1")!).rules[0].name)).toBe("其他窗口");
  await expect(form.getByRole("textbox", { name: "规则名称", exact: true })).toHaveValue("本窗口草稿");
});

test("stopping ignores late ready and holds editing until cleanup while external changes preserve the snapshot", async ({ page }) => {
  await seed(page);
  const row = page.getByRole("region", { name: "数据库 转发规则", exact: true });
  await row.getByRole("button", { name: "启动转发", exact: true }).click();
  const id = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await emitSsh(page, id, { type: "ready" });
  await page.evaluate(rule => {
    const update = (key: string, newValue: string) => {
      const oldValue = localStorage.getItem(key); localStorage.setItem(key, newValue);
      window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
    };
    update("suterm.port-forwards.v1", JSON.stringify({ version: 1, rules: [{ ...rule, name: "外部新规则名", targetPort: 9999 }] }));
    update("suterm.hosts.v1", "[]");
    (window as any).__sshTest.controls.holdToolCancel = true;
  }, rule);
  await expect(row).toContainText("转发主机"); await expect(row).toContainText("[::1]:5432");
  await expect(row).not.toContainText("9999");
  await row.getByRole("button", { name: "停止转发", exact: true }).click();
  await emitSsh(page, id, { type: "ready" });
  await expect(row.getByText("正在停止", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "编辑规则", exact: true })).toBeDisabled();
  await expect(row.getByRole("button", { name: "停止转发", exact: true })).toBeDisabled();
  await emitSsh(page, id, { type: "finished", reason: "cancelled", message: "本地资源已清理", exitCode: 1 });
  await expect(page.getByRole("region", { name: "外部新规则名 转发规则", exact: true })).toContainText("9999");
});

test("incomplete config discovery preserves unresolved alias rules and offers rescan", async ({ page }) => {
  await seed(page);
  await page.evaluate(rule => {
    (window as any).__sshTest.controls.configComplete = false;
    const key = "suterm.port-forwards.v1", oldValue = localStorage.getItem(key);
    const newValue = JSON.stringify({ version: 1, rules: [{ ...rule, hostId: "ssh-config:pending" }] });
    localStorage.setItem(key, newValue); window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  }, rule);
  await page.getByRole("button", { name: "重新检测 SSH", exact: true }).click();
  const row = page.getByRole("region", { name: "数据库 转发规则", exact: true });
  await expect(row).toContainText("SSH config 尚未完整核实");
  await expect(row.getByRole("button", { name: "启动转发", exact: true })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.port-forwards.v1")!).rules[0].hostId)).toBe("ssh-config:pending");
});

test("discovers authenticated Linux listeners and locally forwards a selected service after readiness", async ({ page }) => {
  await seed(page);
  const panel = page.getByRole("complementary", { name: "端口转发", exact: true });
  const discovery = panel.getByRole("region", { name: "远端监听端口", exact: true });
  const refresh = discovery.getByRole("button", { name: "刷新监听端口", exact: true });
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  await refresh.click();
  const scan = (await sshCalls(page, "tool_start")).at(-1)!.args.request;
  const marker = `SUTERM_LISTENERS_V1_${scan.jobId}`;
  const forward = discovery.getByRole("button", { name: "转发 [::]:443 到本机", exact: true });
  expect(scan.command).toContain("ss -6 -H -l -t -n -p");
  await emitSsh(page, scan.jobId, { type: "transport", pid: 13, transportId: "fixture-transport", epoch: "first-epoch", channelId: 1,
    effectiveConfig: {}, securityContext: "inspected-context" });
  await emitSsh(page, scan.jobId, { type: "output", stream: "stdout", sequence: 1, data: Array.from(Buffer.from([
    `${marker}\tbegin`, `${marker}\tss4`, "LISTEN 0 128 127.0.0.2:5432 0.0.0.0:*", `${marker}\tss6`,
    'LISTEN 0 128 *:443 *:* users:(("nginx",pid=5,fd=4))', `${marker}\tend`, "",
  ].join("\n"))) });
  await emitSsh(page, scan.jobId, { type: "finished", reason: "completed", exitCode: 0, message: "" });
  await expect(discovery).toContainText("nginx");
  await expect(discovery).toContainText("常见用途 PostgreSQL");
  await forward.click();
  const request = (await sshCalls(page, "tool_start")).at(-1)!.args.request;
  expect(request.expectedSecurityContext).toBe("inspected-context");
  expect(request.expectedConfigRevision).toBe(scan.expectedConfigRevision);
  expect(request.forward).toEqual({ kind: "local", localPort: request.forward.localPort, target: "::1", targetPort: 443 });
  const copy = discovery.getByRole("button", { name: "复制 [::]:443 的本地地址", exact: true });
  const endpoint = `127.0.0.1:${request.forward.localPort}`;
  await expect(copy).toHaveCount(0);
  await expect(panel.getByText(endpoint, { exact: false })).toHaveCount(0);
  await emitSsh(page, request.jobId, { type: "ready", ...request.forward, listenHost: "127.0.0.1", listenPort: request.forward.localPort });
  await expect(copy).toBeVisible();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async (text: string) => sessionStorage.setItem("test.forward.clipboard", text),
  } }));
  await copy.click();
  expect(await page.evaluate(() => sessionStorage.getItem("test.forward.clipboard"))).toBe(endpoint);
  await expect(copy).toHaveText("已复制");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.port-forwards.v1")!).rules)).toEqual([rule]);

  await page.evaluate(host => {
    const key = "suterm.hosts.v1", oldValue = localStorage.getItem(key);
    const newValue = JSON.stringify([{ ...host, user: "changed" }]);
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  }, host);
  await expect(discovery.getByRole("list", { name: "TCP 监听结果" })).toHaveCount(0);
  const temporary = panel.getByRole("region", { name: "临时转发 [::]:443 转发规则", exact: true });
  await temporary.getByRole("button", { name: "停止转发", exact: true }).click();
  await expect(temporary).toHaveCount(0);
  expect([...new Set((await sshCalls(page, "tool_cancel")).map(call => call.args.jobId))]).toEqual([request.jobId]);
});
