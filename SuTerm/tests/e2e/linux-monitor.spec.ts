import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, setConnectionPanelOpen, sshCalls } from "./ssh-fixture";

const host = { id: "monitor-host", name: "监控测试主机", address: "192.0.2.50", port: 22,
  user: "tester", group: "测试", note: "" };
const other = { ...host, id: "monitor-other", name: "另一监控主机" };

test.use({ launchOptions: {
  ignoreDefaultArgs: ["--hide-scrollbars"],
  args: ["--disable-features=OverlayScrollbar,OverlayScrollbars,FluentOverlayScrollbar"],
} });

async function seed(page: Page) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), [host, other]);
  await page.reload();
  await chooseApplicationAction(page, "Linux 主机监控");
}
function dialog(page: Page) { return page.getByRole("complementary", { name: "Linux 主机监控", exact: true }); }
async function start(page: Page, name = host.name) {
  await dialog(page).getByRole("combobox", { name: "监控主机", exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
  await dialog(page).getByRole("button", { name: "开始监控", exact: true }).click();
  const calls = await sshCalls(page, "tool_start");
  return calls.at(-1)!.args.request.jobId as string;
}
function frame(id: string, sequence: number, seconds: number) {
  return `BEGIN\t1\t${id}\tmain\t${sequence}\t${seconds}\tboot\nCPU\t${100 + sequence * 10}\t0\t0\t${100 + sequence * 10}\t0\t0\t0\t0\nMEM\t2048\t1024\nNET\teth0\t1\t${sequence * 1024}\t${sequence * 2048}\nPROC\t42\t1\t${sequence * 500}\t0\t1024\tfixture-cpu\nMETA\t100\t1\t0\t0\nEND\t${id}\tmain\t${sequence}\n`;
}
function populatedFrame(id: string, sequence: number, seconds: number, interfaceCount = 18, processCount = 40) {
  const interfaces = Array.from({ length: interfaceCount }, (_, index) =>
    `NET\tethernet-${index}\t${index + 1}\t${sequence * (index + 1) * 1024}\t${sequence * (index + 1) * 2048}\n`).join("");
  const processes = Array.from({ length: processCount }, (_, index) =>
    `PROC\t${1000 + index}\t1\t${sequence * (index + 1) * 10}\t0\t${(index + 1) * 1024}\tfixture-process-${index}\n`).join("");
  return `BEGIN\t1\t${id}\tmain\t${sequence}\t${seconds}\tboot\nCPU\t${sequence * 100}\t0\t0\t${sequence * 200}\t0\t0\t0\t0\nMEM\t8388608\t4194304\n${interfaces}${processes}META\t100\t${processCount}\t0\t0\nEND\t${id}\tmain\t${sequence}\n`;
}
async function output(page: Page, id: string, value: string, sequence: number) {
  await emitSsh(page, id, { type: "output", stream: "stdout", sequence, data: Array.from(new TextEncoder().encode(value)) });
}

test("monitor start binds its history identity and request to the reviewed configuration revision", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  const result = await page.evaluate(async host => {
    const moduleUrl = "/src/linux-monitor-runtime.ts";
    const { LinuxMonitorManager } = await import(moduleUrl);
    const starts: any[] = [];
    const cancelled: string[] = [];
    const manager = new LinuxMonitorManager({
      startExec: (_host: unknown, _key: unknown, options: unknown) => starts.push(options),
      cancel: (id: string) => cancelled.push(id),
    } as any);
    manager.configureHosts([host], null, "reviewed-revision");
    manager.start(host, null);
    const originalIdentity = manager.getSnapshot().identity;
    manager.configureHosts([host], null, "new-revision");
    const status = manager.getSnapshot().status;
    const dedicated = { ...host, id: "dedicated", auth: "dedicated", keyPath: "fixture-key" };
    manager.start(dedicated, null);
    const result = {
      originalIdentity,
      expectedRevision: starts[0].expectedConfigRevision,
      dedicatedRevision: starts[1].expectedConfigRevision,
      cancelled,
      originalId: starts[0].id,
      status,
    };
    manager.dispose();
    return result;
  }, host);
  expect(result.originalIdentity).toContain("reviewed-revision");
  expect(result.expectedRevision).toBe("reviewed-revision");
  expect(result.dedicatedRevision).toBeUndefined();
  expect(result.cancelled).toContain(result.originalId);
  expect(result.status).toBe("stopping");
});

test("normal monitor entry uses one long exec and computes complete frames while preserving focus", async ({ page }) => {
  await seed(page);
  const panel = dialog(page);
  await expect(panel.getByRole("heading", { name: "尚无监控样本" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "开始监控", exact: true })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "停止监控", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
  await expect(panel.getByRole("img", { name: /使用率/u })).toHaveCount(0);
  const id = await start(page);
  await expect(panel.getByRole("button", { name: "开始监控", exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "停止监控", exact: true })).toBeFocused();
  const request = (await sshCalls(page, "tool_start"))[0].args.request;
  expect(request.timeoutMs).toBeNull();
  expect(request.command).toContain("sh -c");
  expect(request.command).toContain("interval=5");
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await expect(dialog(page)).toHaveAttribute("id", "monitor-panel");
  const value = frame(id, 1, 10);
  await output(page, id, value.slice(0, 100), 1);
  await expect(panel.getByRole("heading", { name: "等待首个样本" })).toBeVisible();
  await expect(panel.getByRole("progressbar")).toHaveCount(0);
  await expect(dialog(page).getByText("采样中", { exact: true })).toHaveCount(0);
  await output(page, id, value.slice(100), 2);
  await expect(dialog(page).getByText("采样中", { exact: true })).toBeVisible();
  await expect(panel.getByText("等待区间样本", { exact: true })).toBeVisible();
  await expect(panel.getByRole("progressbar", { name: "CPU 使用率" })).not.toHaveAttribute("aria-valuenow");
  await expect(panel.getByRole("progressbar", { name: "内存使用率" })).toHaveAttribute("aria-valuenow", "50");
  await dialog(page).getByRole("tab", { name: "进程", exact: true }).click();
  const sorting = dialog(page).getByRole("combobox", { name: "进程排序", exact: true });
  await sorting.focus();
  await output(page, id, frame(id, 2, 15), 3);
  await expect(sorting).toBeFocused();
  await expect(dialog(page).getByText("100.0%", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("fixture-cpu", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "tool_ack")).toHaveLength(3);
  await dialog(page).getByRole("button", { name: "停止监控", exact: true }).click();
  await expect(dialog(page).getByText("已停止", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("fixture-cpu", { exact: true })).toBeVisible();
});

test("sampled processes can be filtered and inspected without following a reused PID", async ({ page }) => {
  await seed(page);
  const id = await start(page);
  const panel = dialog(page);
  await output(page, id, frame(id, 1, 10), 1);
  await panel.getByRole("tab", { name: "进程", exact: true }).click();
  const search = panel.getByRole("searchbox", { name: "搜索进程" });
  await search.fill("missing");
  await expect(panel.getByText("没有匹配的进程。")).toBeVisible();
  await search.fill("42");
  await panel.getByRole("button", { name: /查看进程 fixture-cpu/u }).click();
  const details = page.getByRole("dialog", { name: "进程详情" });
  await expect(details).toContainText("fixture-cpu");
  await expect(details).toContainText("累计 CPU 时间");
  await output(page, id, frame(id, 2, 15).replace("PROC\t42\t1", "PROC\t42\t2").replace("fixture-cpu", "replacement"), 2);
  await expect(details).toContainText("当前样本中已找不到原进程。");
  await expect(details).not.toContainText("replacement");
  await expect(panel.getByRole("button", { name: /查看进程 replacement/u })).toBeVisible();
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
});

test("the monitor sidebar keeps its live trend and reads archived history without creating another job", async ({ page }) => {
  await seed(page);
  const id = await start(page);
  await output(page, id, frame(id, 1, 10), 1);
  await output(page, id, frame(id, 2, 15), 2);
  const panel = dialog(page);
  const chart = panel.getByRole("img", { name: "CPU 与内存使用率，范围 0 至 100%" });
  await expect(chart).toBeVisible();
  await expect(chart.locator(".monitor-cpu-line")).toHaveAttribute("d", /M[\d.]+,[\d.]+/u);
  await expect(chart.locator(".monitor-memory-line")).toHaveAttribute("d", /M[\d.]+,[\d.]+ L[\d.]+,[\d.]+/u);

  await page.evaluate(() => {
    const native = (window as any).__TAURI_INTERNALS__, invoke = native.invoke;
    const time = Date.now() - 30_000;
    native.invoke = (command: string, args: {query: {targetKey: string}}) => {
      if (command === "monitor_history_targets") return Promise.resolve([{ key: "old-config", hostId: "archived", name: "历史节点", endpoint: "ops@archive.test:22", firstTime: time, lastTime: time }]);
      if (command === "monitor_history_query" && args.query.targetKey === "old-config") return Promise.resolve({
        firstTime: time, lastTime: time, stepMs: 60_000, databaseBytes: 4096, budgetBytes: 8192,
        points: [{ time, cpu: 37.5, memory: 25, networkRx: 120, networkTx: 80, diskUsed: 512, diskTotal: 1024, gap: true }],
      });
      return invoke(command, args);
    };
  });
  await panel.getByRole("tab", { name: "历史", exact: true }).click();
  const history = panel.getByRole("region", { name: "持久监控历史" });
  await history.getByRole("combobox", { name: "历史目标" }).click();
  await page.getByRole("option", { name: /历史节点.*ops@archive\.test/u }).click();
  await history.getByRole("button", { name: "查询历史" }).click();
  const samples = history.getByRole("region", { name: "监控历史样本" });
  await expect(samples).toHaveCSS("border-top-width", "1px");
  expect(await samples.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
  await expect(samples.getByRole("cell", { name: "37.5%", exact: true })).toBeVisible();
  await expect(samples.getByRole("cell", { name: "连接、重启或采样缺口" })).toBeVisible();
  await panel.getByRole("tab", { name: "概览", exact: true }).click();
  await expect(chart).toBeVisible();
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
});
test("the actual tool transport consumes each bounded packet before acknowledging it", async ({ page }) => {
  await seed(page);
  await page.evaluate(async () => {
    const runtimeUrl = "/src/tool-runtime.ts";
    const parserUrl = "/src/linux-monitor.ts";
    const { ToolJobManager } = await import(runtimeUrl);
    const { MonitorFrameParser } = await import(parserUrl);
    const state = { consumed: 0, accepted: 0, acknowledgements: [] as number[] };
    const internals = (window as any).__TAURI_INTERNALS__;
    const original = internals.invoke;
    internals.invoke = (command: string, args: any) => {
      if (command === "tool_ack") state.acknowledgements.push(state.consumed);
      return original(command, args);
    };
    const parser = new MonitorFrameParser("packet-order", () => { state.accepted++; }, (message: string) => { throw new Error(message); });
    const manager = new ToolJobManager();
    manager.startExec({ id: "packet-host", name: "packet-host", address: "192.0.2.50", port: 22, user: "tester" }, null,
      { id: "packet-order", owner: "monitor", command: "fixture", timeoutMs: null,
        onEvent: (event: any) => {
          if (event.type === "output") { parser.feed(new Uint8Array(event.data)); state.consumed++; }
        } });
    Object.assign(window, { __packetOrder: state, __packetManager: manager });
  });
  const rows = Array.from({ length: 3000 }, (_, index) => `NET\tinterface-${index}-${"a".repeat(80)}\t${index}\t1\t2\n`).join("");
  const data = new TextEncoder().encode(`BEGIN\t1\tpacket-order\tmain\t1\t10\tboot\n${rows}META\t100\t0\t0\t0\nEND\tpacket-order\tmain\t1\n`);
  expect(data.length).toBeGreaterThan(256 * 1024);
  let packets = 0;
  for (let index = 0; index < data.length; index += 16384) {
    packets++;
    await emitSsh(page, "packet-order", { type: "output", stream: "stdout", sequence: packets, data: Array.from(data.slice(index, index + 16384)) });
  }
  const state = await page.evaluate(() => (window as any).__packetOrder);
  expect(state.accepted).toBe(1);
  expect(state.acknowledgements).toEqual(Array.from({ length: packets }, (_, index) => index + 1));
  await page.evaluate(() => (window as any).__packetManager.dispose());
});

test("closing the last terminal preserves sampling and pagehide stops the monitor", async ({ page }) => {
  await seed(page);
  await setConnectionPanelOpen(page, true);
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await chooseApplicationAction(page, "Linux 主机监控");
  const id = await start(page);
  await dialog(page).press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true }).click();
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
  expect((await sshCalls(page, "tool_cancel")).filter(call => call.args.jobId === id)).toHaveLength(0);
  await output(page, id, frame(id, 1, 10), 1);
  await chooseApplicationAction(page, "Linux 主机监控");
  await expect(dialog(page).getByText("采样中", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
  expect((await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === id)).toBeTruthy();
});

test("stopping confirms cleanup only after the native finished event", async ({ page }) => {
  await seed(page);
  const id = await start(page);
  await page.evaluate(() => { (window as any).__sshTest.controls.holdToolCancel = true; });
  await dialog(page).getByRole("button", { name: "停止监控", exact: true }).click();
  await expect(dialog(page).getByText("正在停止", { exact: true })).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "停止监控", exact: true })).toBeDisabled();
  await expect(dialog(page).getByRole("button", { name: "重试监控", exact: true })).toHaveCount(0);
  await expect(dialog(page).getByText(/本地连接资源已清理/u)).toHaveCount(0);
  await emitSsh(page, id, { type: "finished", reason: "cancelled", exitCode: 1, message: "工具作业已取消" });
  await expect(dialog(page).locator(".tool-sidebar-heading").getByRole("status")).toHaveText("已停止");
  await expect(dialog(page).locator(".tool-sidebar-body")).not.toContainText("本地连接资源已清理");
  await expect(dialog(page).getByRole("button", { name: "重试监控", exact: true })).toBeFocused();
});

test("disk frames preserve their own sample time and expire independently of receive time", async ({ page }) => {
  await seed(page);
  const receivedAt = new Date("2026-11-19T12:34:00Z");
  await page.clock.setFixedTime(receivedAt);
  const footer = dialog(page).locator(".tool-sidebar-status-footer");
  const diskTime = footer.locator("time").nth(1);
  const sampledAt = new Date(receivedAt.getTime() - 19_000).toISOString();
  const id = await start(page);
  await output(page, id, frame(id, 1, 20), 1);
  await output(page, id, `BEGIN\t1\t${id}\tdisk\t1\t1\tboot\nSTATUS\tok\nFS\toverlay\t2048\t1024\t1024\t50\t/a path\nEND\t${id}\tdisk\t1\n`, 2);
  await dialog(page).getByRole("button", { name: "网络与磁盘", exact: true }).click();
  await expect(dialog(page).getByText("文件系统数据已过期。", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("/a path", { exact: true })).toBeVisible();
  await expect(footer.locator("time").first()).toHaveAttribute("datetime", receivedAt.toISOString());
  await expect(diskTime).toHaveAttribute("datetime", sampledAt);
  await output(page, id, `BEGIN\t1\t${id}\tdisk\t2\t21\tboot\nSTATUS\terror\nEND\t${id}\tdisk\t2\n`, 3);
  await expect(dialog(page).getByText("/a path", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("文件系统数据已过期。", { exact: true })).toBeVisible();
  await expect(diskTime).toHaveAttribute("datetime", sampledAt);
});

test("multiple monitor targets keep independent jobs, parsers and retry baselines", async ({ page }) => {
  await seed(page);
  const first = await start(page);
  await output(page, first, frame(first, 1, 10), 1);
  const second = await start(page, other.name);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await output(page, first, frame(first, 2, 15).replace("fixture-cpu", "first-host-process"), 2);
  await output(page, second, frame(second, 1, 10).replace("fixture-cpu", "second-host-process"), 1);
  await dialog(page).getByRole("tab", { name: "进程", exact: true }).click();
  await expect(dialog(page).getByText("second-host-process", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("等待 / 不可用", { exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: `查看 ${host.name} 监控`, exact: true }).click();
  await expect(dialog(page).getByText("first-host-process", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("100.0%", { exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "停止监控", exact: true }).click();
  expect((await sshCalls(page, "tool_cancel")).some(call=>call.args.jobId===first)).toBeTruthy();
  expect((await sshCalls(page, "tool_cancel")).some(call=>call.args.jobId===second)).toBeFalsy();
  await dialog(page).getByRole("button", { name: "重试监控", exact: true }).click();
  const retry = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  expect(retry).not.toBe(first);
  await output(page, first, frame(first, 3, 20), 3);
  await output(page, retry, frame(retry, 1, 20).replace("fixture-cpu", "retry-host-process"), 1);
  await expect(dialog(page).getByText("retry-host-process", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("等待 / 不可用", { exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "停止全部监控", exact: true }).click();
  expect((await sshCalls(page, "tool_cancel")).some(call=>call.args.jobId===second)).toBeTruthy();
});

test("hiding monitor keeps background sampling and reopening shows the latest frame", async ({ page }) => {
  await seed(page);
  const id=await start(page);
  await dialog(page).press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await sshCalls(page,"tool_cancel")).toHaveLength(0);
  await output(page,id,frame(id,1,10),1);
  await output(page,id,frame(id,2,15).replace("fixture-cpu","hidden-sample"),2);
  await chooseApplicationAction(page,"Linux 主机监控");
  await dialog(page).getByRole("tab",{name:"进程",exact:true}).click();
  await expect(dialog(page).getByText("hidden-sample",{exact:true})).toBeVisible();
  expect(await sshCalls(page,"tool_start")).toHaveLength(1);
});

test("missing frames become stale and stop with a manual retry while checks keep finite deadlines", async ({ page }) => {
  await seed(page);
  const panel = dialog(page);
  await page.getByRole("separator", { name: "调整侧栏宽度", exact: true }).press("Home");
  await expect(panel).toHaveCSS("width", "180px");
  await page.clock.install();
  const id = await start(page);
  await output(page, id, frame(id, 1, 10), 1);
  const status = panel.locator(".tool-sidebar-heading").getByRole("status");
  await expect(status).toHaveText("采样中");
  const headerGeometry = () => panel.evaluate(element => Array.from(element.querySelectorAll(
    ".tool-sidebar-heading, .tool-sidebar-heading h1, .tool-sidebar-heading-actions, .monitor-header-status, .tool-sidebar-heading-actions button",
  ), node => node.getBoundingClientRect().toJSON()));
  const runningHeader = await headerGeometry();
  await page.clock.runFor(16_000);
  await expect(status).toHaveText("采样停更");
  expect(await headerGeometry()).toEqual(runningHeader);
  await page.clock.runFor(15_000);
  await expect(dialog(page).getByText("已停止", { exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "重试监控", exact: true }).click();
  await page.clock.runFor(61_000);
  await expect(dialog(page).getByText(/等待首帧已超时/u)).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "重试监控", exact: true })).toBeEnabled();
});

test("shared authentication queues monitor and check prompts and closing checks preserves the monitor", async ({ page }) => {
  await seed(page);
  const monitor = await start(page);
  await chooseApplicationAction(page, "主机诊断");
  const checkDialog = page.getByRole("dialog", { name: "主机诊断", exact: true });
  await checkDialog.getByRole("combobox", { name: "检查主机", exact: true }).click();
  await page.getByRole("option", { name: other.name, exact: true }).click();
  await checkDialog.getByRole("button", { name: "开始检查", exact: true }).click();
  const calls = await sshCalls(page, "tool_start");
  const check = calls.at(-1)!.args.request.jobId;
  expect(calls.at(-1)!.args.request.timeoutMs).toBe(60000);
  await emitSsh(page, monitor, { type: "prompt", id: "monitor-prompt", text: "Monitor password" });
  await emitSsh(page, check, { type: "prompt", id: "check-prompt", text: "Check password" });
  const authentication = page.getByRole("dialog", { name: "工具 SSH 认证", exact: true });
  await expect(authentication).toContainText(host.name);
  await authentication.getByLabel("认证响应", { exact: true }).fill("monitor-only");
  await authentication.getByRole("button", { name: "提交响应", exact: true }).click();
  await expect(authentication).toContainText(other.name);
  await expect(authentication.getByLabel("认证响应", { exact: true })).toHaveValue("");
  await authentication.getByRole("button", { name: "取消此工具作业", exact: true }).click();
  await checkDialog.getByRole("button", { name: "关闭工具检查", exact: true }).click();
  expect((await sshCalls(page, "tool_cancel")).filter(call => call.args.jobId === monitor)).toHaveLength(0);
  await output(page, monitor, frame(monitor, 1, 10), 1);
  await chooseApplicationAction(page, "Linux 主机监控");
  await expect(dialog(page).getByText("采样中", { exact: true })).toBeVisible();
  expect((await sshCalls(page, "tool_respond"))[0].args).toEqual({ jobId: monitor, promptId: "monitor-prompt", response: "monitor-only" });
});

test.describe("monitor layout with one vertical scroll area", () => {
  test.use({ deviceScaleFactor: 1.5 });

  for (const theme of ["dark", "light"]) {
    test(`populated monitor aligns and scrolls in ${theme} appearance`, async ({ page }) => {
      await page.addInitScript(value => localStorage.setItem("mono-theme", value), theme);
      await seed(page);
      const id = await start(page);
      await output(page, id, populatedFrame(id, 1, 10), 1);
      const details = dialog(page).getByRole("button", { name: "网络与磁盘", exact: true });
      await expect(details).toHaveAttribute("aria-expanded", "false");
      await details.click();
      const liveNetwork = dialog(page).getByRole("region", { name: "网络接口列表", exact: true });
      const rateCell = liveNetwork.locator("tbody tr").first().getByRole("cell").nth(1);
      const tableGeometry = () => liveNetwork.evaluate(element => ({
        top: element.getBoundingClientRect().top,
        columnEdges: Array.from(element.querySelectorAll("th"), header => {
          const bounds = header.getBoundingClientRect();
          return [bounds.left, bounds.right];
        }),
      }));
      await expect(rateCell).toHaveText("—");
      const firstGeometry = await tableGeometry();
      await output(page, id, populatedFrame(id, 2, 15), 2);
      await expect(rateCell).toHaveText(/ B\/s$/u);
      expect(await tableGeometry()).toEqual(firstGeometry);
      const longMount = "/data/a mount with spaces/" + "long-directory/".repeat(8);
      const longType = "synthetic-filesystem-with-a-long-type-name";
      const filesystems = Array.from({ length: 15 }, (_, index) => {
        const sizes = index === 0 ? "1048474\t1023898\t24576" : "8388608\t4194304\t4194304";
        return `FS\t${["overlay", longType][index] ?? "ext4"}\t${sizes}\t50\t${index === 0 ? longMount : `/data/volume-${index}`}\n`;
      }).join("");
      await output(page, id, `BEGIN\t1\t${id}\tdisk\t1\t15\tboot\nSTATUS\tok\n${filesystems}END\t${id}\tdisk\t1\n`, 3);
      await emitSsh(page, id, { type: "output", stream: "stderr", sequence: 4,
        data: Array.from(new TextEncoder().encode("Synthetic collector diagnostic\n".repeat(20))) });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(await page.evaluate(() => devicePixelRatio)).toBe(1.5);

      for (const viewport of [{ width: 1280, height: 880 }, { width: 920, height: 620 }, { width: 560, height: 720 }]) {
        await page.setViewportSize(viewport);
        await dialog(page).getByRole("tab", { name: "概览", exact: true }).click();
        const network = dialog(page).getByRole("region", { name: "网络接口列表", exact: true });
        const files = dialog(page).getByRole("region", { name: "文件系统列表", exact: true });
        for (const area of [network, files]) {
          await expect(area).toHaveAttribute("tabindex", "0");
          await expect(area).toHaveClass(/ui-scroll-area/u);
          const metrics = await area.evaluate(element => {
            const numeric = [...element.querySelectorAll<HTMLElement>("thead .monitor-number")];
            const row = element.querySelector("tbody tr")!;
            const textRight = (node: Element) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              return range.getBoundingClientRect().right;
            };
            return {
              verticalOverflow: element.scrollHeight - element.clientHeight,
              firstEdge: element.querySelector("th")!.getBoundingClientRect().left - element.getBoundingClientRect().left,
              padding: getComputedStyle(element.querySelector("th")!).paddingLeft,
              aligned: numeric.every(header => {
                const cell = row.children[(header as HTMLTableCellElement).cellIndex];
                return getComputedStyle(cell).textAlign === "right" && Math.abs(textRight(header) - textRight(cell)) < 1;
              }),
            };
          });
          expect(metrics.verticalOverflow).toBeLessThanOrEqual(1);
          expect(metrics.firstEdge).toBeCloseTo(1, 0);
          expect(metrics.padding).toBe("8px");
          expect(metrics.aligned).toBe(true);
          await expect(area).toHaveCSS("border-top-width", "1px");
        }
        const typeLabels = files.locator("tbody td:nth-child(2) .monitor-row-label");
        await expect(typeLabels.nth(1)).toHaveText(longType);
        await expect(typeLabels.nth(1)).toHaveAttribute("title", longType);
        expect(await typeLabels.evaluateAll(labels => labels.slice(0, 2).map(label => ({
          clipped: label.scrollWidth > label.clientWidth,
          singleLine: getComputedStyle(label).whiteSpace === "pre",
        })))).toEqual([{ clipped: false, singleLine: true }, { clipped: true, singleLine: true }]);
        const capacity = files.getByRole("cell", { name: "999.9 MiB / 1,023.9 MiB", exact: true });
        await expect(capacity).toHaveCSS("white-space", "nowrap");
        const capacityLayout = await capacity.evaluate(cell => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          const textBounds = range.getBoundingClientRect();
          const cellBounds = cell.getBoundingClientRect();
          const style = getComputedStyle(cell);
          const row = cell.closest("tr")!;
          return {
            lineTops: [...new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top)))],
            textLeft: textBounds.left,
            textRight: textBounds.right,
            innerLeft: cellBounds.left + parseFloat(style.paddingLeft),
            innerRight: cellBounds.right - parseFloat(style.paddingRight),
            rowHeightDifference: Math.abs(row.getBoundingClientRect().height - row.nextElementSibling!.getBoundingClientRect().height),
          };
        });
        const capacityMeasurement = JSON.stringify(capacityLayout);
        expect(capacityLayout.lineTops, capacityMeasurement).toHaveLength(1);
        expect(capacityLayout.textLeft, capacityMeasurement).toBeGreaterThanOrEqual(capacityLayout.innerLeft - 1);
        expect(capacityLayout.textRight, capacityMeasurement).toBeLessThanOrEqual(capacityLayout.innerRight + 1);
        expect(capacityLayout.rowHeightDifference, capacityMeasurement).toBeLessThanOrEqual(1);
        const pathLabel = files.locator(".monitor-row-label").first();
        await expect(pathLabel).toHaveText(longMount);
        expect(await pathLabel.evaluate(element => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const linePositions = new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top)));
          return { lines: linePositions.size, clipped: element.scrollWidth > element.clientWidth };
        })).toEqual({ lines: 1, clipped: true });
        if (viewport.width === 560) {
          await files.press("ArrowRight");
          await expect.poll(() => files.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
          expect(await files.evaluate(element => element.scrollTop)).toBe(0);
        }
        const overviewLayout = await dialog(page).evaluate(element => {
          const controls = element.querySelector(".monitor-controls")!;
          const host = controls.querySelector("[role=combobox]")!.getBoundingClientRect();
          const button = controls.querySelector("button:not([role=combobox])")!.getBoundingClientRect();
          const body = element.querySelector(".tool-sidebar-body")!;
          return { compact: element.querySelector(".linux-monitor")!.clientWidth <= 300, overflow: body.scrollWidth - body.clientWidth,
            left: controls.getBoundingClientRect().left - element.querySelector(".monitor-overview")!.getBoundingClientRect().left,
            bottom: Math.abs(button.bottom - host.bottom),
            stacked: button.top >= host.bottom };
        });
        expect(overviewLayout.overflow).toBeLessThanOrEqual(1);
        expect(Math.abs(overviewLayout.left)).toBeLessThanOrEqual(1);
        if (overviewLayout.compact) expect(overviewLayout.stacked).toBe(true);
        else expect(overviewLayout.bottom).toBeLessThanOrEqual(1);

        await dialog(page).getByRole("tab", { name: "进程", exact: true }).click();
        const processes = dialog(page).getByRole("region", { name: "进程列表", exact: true });
        await expect(processes.locator("tbody tr")).toHaveCount(40);
        await expect(processes).toHaveAttribute("tabindex", "0");
        await expect(processes).toHaveCSS("border-top-width", "1px");
        expect(await processes.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
        const processLayout = await dialog(page).evaluate(element => {
          const count = element.querySelector(".monitor-process-count")!.getBoundingClientRect();
          const sort = element.querySelector(".monitor-process-heading [role=combobox]")!.getBoundingClientRect();
          const body = element.querySelector(".tool-sidebar-body")!;
          return { wide: element.querySelector(".linux-monitor")!.clientWidth > 520, overflow: body.scrollWidth - body.clientWidth,
            centers: Math.abs(count.top + count.height / 2 - sort.top - sort.height / 2),
            stacked: count.bottom <= sort.top,
            left: count.left - element.querySelector(".monitor-controls")!.getBoundingClientRect().left };
        });
        expect(processLayout.overflow).toBeLessThanOrEqual(1);
        expect(Math.abs(processLayout.left)).toBeLessThanOrEqual(1);
        if (processLayout.wide) expect(processLayout.centers).toBeLessThanOrEqual(1);
        else expect(processLayout.stacked).toBe(true);
      }

      await page.setViewportSize({ width: 1280, height: 880 });
      const panel = dialog(page);
      const body = panel.locator(".tool-sidebar-body");
      const status = panel.getByRole("status").filter({ hasText: "采样中" });
      const footer = panel.locator(".tool-sidebar-status-footer");
      await panel.getByRole("tab", { name: "概览", exact: true }).click();
      const network = panel.getByRole("region", { name: "网络接口列表", exact: true });
      const watchedRow = network.getByRole("row", { name: /^ethernet-5 /u });
      await watchedRow.scrollIntoViewIfNeeded();
      const headerBefore = await status.boundingBox();
      const footerBefore = await footer.boundingBox();
      await expect(footer).toContainText("最后采样");
      await expect(footer).toContainText("文件系统采样");
      await expect(footer.locator("time")).toHaveCount(2);
      await page.mouse.move(0, 0);
      const thumbColor = () => body.evaluate(element => getComputedStyle(element, "::-webkit-scrollbar-thumb").backgroundColor);
      await expect.poll(thumbColor).toBe("rgba(0, 0, 0, 0)");
      expect(await body.evaluate(element => ({ track: element.offsetWidth - element.clientWidth,
        arrows: getComputedStyle(element, "::-webkit-scrollbar-button").display,
        radius: getComputedStyle(element, "::-webkit-scrollbar-thumb").borderRadius })))
        .toEqual({ track: 10, arrows: "none", radius: "6px" });
      await watchedRow.hover();
      const beforeWheel = await body.evaluate(element => element.scrollTop);
      await page.mouse.wheel(0, 180);
      await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(beforeWheel);
      expect(await network.evaluate(element => element.scrollTop)).toBe(0);
      await expect.poll(() => body.evaluate(element => Math.abs(element.querySelector('[role="tablist"]')!.getBoundingClientRect().top
        - element.getBoundingClientRect().top))).toBeLessThanOrEqual(1);
      await expect.poll(thumbColor).not.toBe("rgba(0, 0, 0, 0)");
      const thumb = await body.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        return { x: bounds.right - 5,
          y: bounds.top + (element.scrollTop + element.clientHeight / 2) * element.clientHeight / element.scrollHeight,
          before: element.scrollTop };
      });
      await page.mouse.move(thumb.x, thumb.y);
      await expect(body).toHaveAttribute("data-scrollbar-hover", "true");
      await page.mouse.down();
      await expect(body).toHaveAttribute("data-scrollbar-dragging", "true");
      await page.mouse.move(thumb.x, thumb.y + 50, { steps: 10 });
      await page.mouse.up();
      await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(thumb.before);
      const overview = panel.getByRole("tab", { name: "概览", exact: true });
      const processes = panel.getByRole("tab", { name: "进程", exact: true });
      await overview.focus();
      const scroll = await body.evaluate(element => element.scrollTop);
      expect(scroll).toBeGreaterThan(100);
      const rate = watchedRow.getByRole("cell").nth(1);
      const beforeRate = await rate.textContent();
      await output(page, id, populatedFrame(id, 3, 25), 5);
      await expect(rate).not.toHaveText(beforeRate!);
      await expect(overview).toBeFocused();
      expect(await body.evaluate(element => element.scrollTop)).toBe(scroll);
      expect(await status.boundingBox()).toEqual(headerBefore);
      expect(await footer.boundingBox()).toEqual(footerBefore);
      await processes.click();
      expect(await body.evaluate(element => element.scrollTop)).toBe(0);
      await overview.click();
      await expect.poll(() => body.evaluate(element => element.scrollTop)).toBe(scroll);
      await page.mouse.move(0, 0);
      await expect(body).not.toHaveAttribute("data-scrollbar-hover");
      await expect(body).not.toHaveAttribute("data-scrollbar-dragging");
      await expect(body).not.toHaveAttribute("data-scrolling");
      await expect.poll(thumbColor).toBe("rgba(0, 0, 0, 0)");
      const mount = panel.getByRole("button", { name: `查看完整挂载路径 ${longMount}`, exact: true });
      await mount.scrollIntoViewIfNeeded();
      await mount.press("Enter");
      const pathDialog = page.getByRole("dialog", { name: "完整挂载路径", exact: true });
      await expect(pathDialog.locator("pre")).toHaveText(longMount);
      await pathDialog.press("Escape");
      await expect(pathDialog).toBeHidden();
      await expect(mount).toBeFocused();
      await panel.getByText("采样诊断", { exact: true }).click();
      const diagnostics = panel.getByRole("region", { name: "采样诊断输出", exact: true });
      await diagnostics.focus();
      await expect(diagnostics).toBeFocused();
      expect(await diagnostics.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    });
  }
});

test("monitor settings preserve each host's current-run reconnect intent", async ({ page }) => {
  await seed(page);
  const panel = dialog(page);
  const gear = panel.getByRole("button", { name: "监控设置", exact: true });
  const settings = page.getByRole("dialog", { name: "监控设置", exact: true });
  const hostSetting = settings.getByRole("checkbox", { name: `${host.name} · 监控断线后自动重连（仅本次运行）`, exact: true });
  const otherSetting = settings.getByRole("checkbox", { name: `${other.name} · 监控断线后自动重连（仅本次运行）`, exact: true });

  await gear.press("Enter");
  await expect(settings).toContainText("启动监控后可设置本次自动重连。");
  await settings.press("Escape");
  await expect(gear).toBeFocused();
  await expect(panel).toBeVisible();

  const id = await start(page);
  await output(page, id, frame(id, 1, 10), 1);
  await expect(panel.getByRole("checkbox", { name: /断线后自动重连/u })).toHaveCount(0);
  await gear.press("Enter");
  await expect(hostSetting).not.toBeChecked();
  await hostSetting.check();
  await expect(hostSetting).toBeChecked();
  await hostSetting.press("Escape");
  await expect(settings).toBeHidden();

  const competingId = await start(page, other.name);
  await output(page, competingId, frame(competingId, 1, 10), 1);
  await gear.press("Enter");
  await expect(otherSetting).not.toBeChecked();
  await settings.press("Escape");

  const selector = panel.getByRole("combobox", { name: "监控主机", exact: true });
  await selector.click();
  await page.getByRole("option", { name: host.name, exact: true }).click();
  await gear.press("Enter");
  await expect(hostSetting).toBeChecked();
  await settings.press("Escape");
  await panel.getByRole("button", { name: "停止监控", exact: true }).click();
  await expect(panel.getByRole("status").filter({ hasText: "已停止" })).toBeVisible();
  await expect(panel.locator(".tool-sidebar-body")).not.toContainText("本地连接资源已清理");
  await gear.press("Enter");
  await expect(hostSetting).not.toBeChecked();
});

test("large monitor tables render bounded pages and retain access to their last entries", async ({ page }) => {
  await seed(page);
  const id = await start(page);
  const panel = dialog(page);
  const body = panel.locator(".tool-sidebar-body");
  await output(page, id, populatedFrame(id, 1, 10, 4096, 112), 1);
  const filesystems = Array.from({ length: 4096 }, (_, index) =>
    `FS\text4\t8388608\t4194304\t4194304\t50\t/data/volume-${index}\n`).join("");
  await output(page, id, `BEGIN\t1\t${id}\tdisk\t1\t10\tboot\nSTATUS\tok\n${filesystems}END\t${id}\tdisk\t1\n`, 2);
  await panel.getByRole("button", { name: "网络与磁盘", exact: true }).click();

  for (const [name, pageLabel, lastText] of [["网络接口列表", "网络接口页码", "ethernet-4095"], ["文件系统列表", "文件系统页码", "/data/volume-4095"]]) {
    const table = panel.getByRole("region", { name, exact: true });
    const rows = table.locator("tbody tr");
    await expect(rows).toHaveCount(100);
    await panel.getByRole("combobox", { name: pageLabel, exact: true }).click();
    await page.getByRole("option", { name: "第 41 / 41 页", exact: true }).click();
    await expect(rows).toHaveCount(96);
    await expect(rows.last()).toContainText(lastText);
    await rows.last().locator("td").first().scrollIntoViewIfNeeded();
    await expect(rows.last().locator("td").first()).toBeInViewport();
    expect(await table.evaluate(element => element.scrollTop)).toBe(0);
    expect(await body.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  }

  await panel.getByRole("tab", { name: "进程", exact: true }).press("Enter");
  const processes = panel.getByRole("region", { name: "进程列表", exact: true });
  await expect(processes.locator("tbody tr")).toHaveCount(100);
  await panel.getByRole("button", { name: "下一页进程" }).click();
  await expect(processes.locator("tbody tr")).toHaveCount(12);
  await expect(processes.locator("tbody tr").first()).toBeInViewport();
  await expect(panel.locator(".monitor-process-count")).toBeFocused();
});
