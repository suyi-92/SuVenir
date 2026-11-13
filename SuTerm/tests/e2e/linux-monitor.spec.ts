import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, sshCalls } from "./ssh-fixture";

const host = { id: "monitor-host", name: "监控测试主机", address: "192.0.2.50", port: 22,
  user: "tester", group: "测试", note: "" };
const other = { ...host, id: "monitor-other", name: "另一监控主机" };

async function seed(page: Page) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), [host, other]);
  await page.reload();
  await chooseApplicationAction(page, "Linux 主机监控");
}
function dialog(page: Page) { return page.getByRole("dialog", { name: "Linux 主机监控", exact: true }); }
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
async function output(page: Page, id: string, value: string, sequence: number) {
  await emitSsh(page, id, { type: "output", stream: "stdout", sequence, data: Array.from(new TextEncoder().encode(value)) });
}

test("normal monitor entry uses one long exec and computes complete frames while preserving focus", async ({ page }) => {
  await seed(page);
  const id = await start(page);
  const request = (await sshCalls(page, "tool_start"))[0].args.request;
  expect(request.timeoutMs).toBeNull();
  expect(request.command).toContain("sh -c");
  expect(request.command).toContain("interval=5");
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await expect(dialog(page)).toHaveAttribute("data-draggable", "true");
  const value = frame(id, 1, 10);
  await output(page, id, value.slice(0, 100), 1);
  await expect(dialog(page).getByText("采样中", { exact: true })).toHaveCount(0);
  await output(page, id, value.slice(100), 2);
  await expect(dialog(page).getByText("采样中", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("等待有效区间样本 · 整机 0–100% · 包含 steal", { exact: true })).toBeVisible();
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
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  const id = await start(page);
  await page.locator(".session-tab-close button").click();
  expect((await sshCalls(page, "tool_cancel")).filter(call => call.args.jobId === id)).toHaveLength(0);
  await output(page, id, frame(id, 1, 10), 1);
  await expect(dialog(page).getByText("采样中", { exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
  expect((await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === id)).toBeTruthy();
});

test("stopping confirms cleanup only after the native finished event", async ({ page }) => {
  await seed(page);
  const id = await start(page);
  await page.evaluate(() => { (window as any).__sshTest.controls.holdToolCancel = true; });
  await dialog(page).getByRole("button", { name: "停止监控", exact: true }).click();
  await expect(dialog(page).getByText("正在停止", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText(/本地连接资源已清理/u)).toHaveCount(0);
  await emitSsh(page, id, { type: "finished", reason: "cancelled", exitCode: 1, message: "工具作业已取消" });
  await expect(dialog(page).getByText("已停止", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText(/本地连接资源已清理/u)).toBeVisible();
});

test("disk frames preserve their own sample time and expire independently of receive time", async ({ page }) => {
  await seed(page);
  const id = await start(page);
  await output(page, id, frame(id, 1, 20), 1);
  await output(page, id, `BEGIN\t1\t${id}\tdisk\t1\t1\tboot\nSTATUS\tok\nFS\toverlay\t2048\t1024\t1024\t50\t/a path\nEND\t${id}\tdisk\t1\n`, 2);
  await expect(dialog(page).getByText("文件系统数据已过期。", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("/a path", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText(/采样于/u)).toBeVisible();
  await output(page, id, `BEGIN\t1\t${id}\tdisk\t2\t21\tboot\nSTATUS\terror\nEND\t${id}\tdisk\t2\n`, 3);
  await expect(dialog(page).getByText("/a path", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText("文件系统数据已过期。", { exact: true })).toBeVisible();
});

test("switching targets resets baselines and late output cannot overwrite the new monitor", async ({ page }) => {
  await seed(page);
  const first = await start(page);
  await output(page, first, frame(first, 1, 10), 1);
  const second = await start(page, other.name);
  expect((await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === first)).toBeTruthy();
  await output(page, first, frame(first, 2, 15), 2);
  await expect(dialog(page).getByText("采样中", { exact: true })).toHaveCount(0);
  await output(page, second, frame(second, 1, 10), 1);
  await dialog(page).getByRole("tab", { name: "进程", exact: true }).click();
  await expect(dialog(page).getByText("等待 / 不可用", { exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "停止监控", exact: true }).click();
  await dialog(page).getByRole("button", { name: "重试监控", exact: true }).click();
  const retry = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  expect(retry).not.toBe(second);
  await output(page, retry, frame(retry, 1, 20), 1);
  await expect(dialog(page).getByText("等待 / 不可用", { exact: true })).toBeVisible();
});

test("missing frames become stale and stop with a manual retry while checks keep finite deadlines", async ({ page }) => {
  await seed(page);
  await page.clock.install();
  const id = await start(page);
  await output(page, id, frame(id, 1, 10), 1);
  await page.clock.runFor(16_000);
  await expect(dialog(page).getByText("采样停更", { exact: true })).toBeVisible();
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
  await chooseApplicationAction(page, "工具连接检查");
  const checkDialog = page.getByRole("dialog", { name: "工具连接检查", exact: true });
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
  await expect(dialog(page).getByText("采样中", { exact: true })).toBeVisible();
  expect((await sshCalls(page, "tool_respond"))[0].args).toEqual({ jobId: monitor, promptId: "monitor-prompt", response: "monitor-only" });
});
