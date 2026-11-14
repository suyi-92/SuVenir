import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, sshCalls } from "./ssh-fixture";

const first = { id: "files-one", name: "文件主机一", address: "192.0.2.12", port: 22, user: "tester", group: "测试", note: "" };
const second = { ...first, id: "files-two", name: "文件主机二", address: "192.0.2.13" };
const entry = (name: string, kind = "file") => ({ name, kind, size: 123, modified: 1_700_000_000, permissions: 0o100644 });
const task = (id: string, state: string, overrides = {}) => ({ id, state, name: `${id}.bin`, path: `/home/remote/${id}.bin`, direction: "upload", bytes: 64, total: 128, speed: 32, message: "", residual: null, destinationLabel: null, ...overrides });

async function seed(page: Page) {
  await installSshMock(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    const state = { tasks: {} as Record<string, any[]>, operations: {} as Record<string, any[]>, hold: false, pending: [] as Array<() => void>, inflight: 0, maximum: 0, sequence: 0, pageSize: 16, cursorTokens: [] as number[] };
    (window as any).__sftpTest = state;
    runtime.invoke = async (command: string, args: any = {}) => {
      const result = await previous(command, args);
      if (command === "sftp_tasks") {
        state.inflight++; state.maximum = Math.max(state.maximum, state.inflight);
        try {
          if (state.hold) await new Promise<void>(resolve => state.pending.push(resolve));
          const items = [...(state.tasks[args.jobId] ?? []).map(value => ({ task: value })), ...(state.operations[args.jobId] ?? []).map(value => ({ operation: value }))];
          const cursor = args.cursor === 0 ? 0 : state.cursorTokens.length ? state.cursorTokens.indexOf(args.cursor) + 1 : args.cursor - 10_000;
          if (args.cursor !== 0 && state.cursorTokens.length && cursor === 0) throw new Error("Unknown opaque cursor");
          const end = Math.min(items.length, cursor + state.pageSize);
          const page = items.slice(cursor, end);
          return { tasks: page.filter(item => item.task).map(item => item.task), operations: page.filter(item => item.operation).map(item => item.operation), next: end < items.length ? state.cursorTokens.length ? state.cursorTokens[end - 1] : 10_000 + end : null };
        } finally { state.inflight--; }
      }
      if (command === "sftp_action" && ["mkdir", "rename", "remove"].includes(args.action.type)) {
        (window as any).__sshTest.emit(args.jobId, { type: "sftp", sequence: ++state.sequence, event: { type: "operation", requestId: args.action.requestId, path: args.action.path, outcome: "completed", message: "操作完成" } });
      }
      return result;
    };
  });
  await page.goto("/");
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), [first, second]);
  await page.reload(); await chooseApplicationAction(page, "SFTP 文件管理");
}
const dialog = (page: Page) => page.getByRole("dialog", { name: "SFTP 文件管理", exact: true });
async function select(page: Page, name: string) { await dialog(page).getByRole("combobox", { name: "文件主机", exact: true }).click(); await page.getByRole("option", { name, exact: true }).click(); }
async function connect(page: Page, name = first.name) {
  await select(page, name); await dialog(page).getByRole("button", { name: /^(连接文件服务|重新连接)$/u }).click();
  return (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId as string;
}
async function metadata(page: Page, jobId: string, event: object, sequence = 10) { await emitSsh(page, jobId, { type: "sftp", sequence, event }); }
async function ready(page: Page, jobId: string, path = "/home/remote") {
  await metadata(page, jobId, { type: "ready", path, hardlink: true, posixRename: true });
  await expect.poll(async () => (await sshCalls(page, "sftp_action")).filter(call => call.args.jobId === jobId && call.args.action.type === "list").length).toBeGreaterThan(0);
}
async function directory(page: Page, jobId: string, entries: any[], more = false, path = "/home/remote") {
  const calls = (await sshCalls(page, "sftp_action")).filter(call => call.args.jobId === jobId && call.args.action.type === "list");
  const action = calls.at(-1)!.args.action;
  await metadata(page, jobId, { type: "directory", requestId: action.requestId, path, entries, more, append: action.more }, 11);
  return action.requestId;
}
async function tasks(page: Page, jobId: string, values: any[]) { await page.evaluate(({ jobId, values }) => { (window as any).__sftpTest.tasks[jobId] = values; }, { jobId, values }); }

test("SFTP waits for negotiation, passes raw special paths and keeps polling while hidden", async ({ page }) => {
  await seed(page); const id = await connect(page);
  expect((await sshCalls(page, "tool_start")).at(-1)!.args.request).toMatchObject({ sftp: true, command: "", forward: null, timeoutMs: null });
  await expect(dialog(page).getByText("正在连接", { exact: true })).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "上传文件", exact: true })).toBeDisabled();
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await ready(page, id); const special = "中文 'double\" back\\slash\n.bin";
  await directory(page, id, [entry(special), entry(".hidden"), entry("child", "directory")]);
  await expect(dialog(page).getByText("中文 'double\" back\\\\slash\\n.bin", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText(".hidden", { exact: true })).toHaveCount(0);
  await dialog(page).getByRole("checkbox", { name: "显示隐藏文件", exact: true }).click();
  await expect(dialog(page).getByText(".hidden", { exact: true })).toBeVisible();
  await dialog(page).getByRole("checkbox", { name: "选择 中文 'double\" back\\\\slash\\n.bin", exact: true }).click();
  await dialog(page).getByRole("button", { name: "下载所选文件", exact: true }).click();
  expect((await sshCalls(page, "sftp_download")).at(-1)!.args).toEqual({ jobId: id, paths: [`/home/remote/${special}`] });
  await dialog(page).getByRole("button", { name: "上传文件", exact: true }).click();
  expect((await sshCalls(page, "sftp_upload")).at(-1)!.args).toEqual({ jobId: id, directory: "/home/remote" });
  const before = (await sshCalls(page, "sftp_tasks")).length;
  await dialog(page).getByRole("button", { name: "隐藏文件窗口" }).click();
  await tasks(page, id, [task("hidden-transfer", "transferring")]);
  await expect.poll(async () => (await sshCalls(page, "sftp_tasks")).length).toBeGreaterThan(before);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await chooseApplicationAction(page, "SFTP 文件管理 · 1");
  await expect(dialog(page).getByText("↑ 上传 hidden-transfer.bin", { exact: true })).toBeVisible();
  await dialog(page).screenshot({ path: ".local/sftp-files/frontend-window.png" });
  expect((await sshCalls(page, "tool_ack")).map(call => call.args.sequence)).toEqual(expect.arrayContaining([10, 11]));
});

test("metadata generations and multiple hosts preserve exact target ownership", async ({ page }) => {
  await seed(page); const one = await connect(page); await ready(page, one);
  const oldRequest = await directory(page, one, [entry("old.bin")], true);
  await dialog(page).getByRole("button", { name: "加载更多条目", exact: true }).click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action.requestId).toBe(oldRequest);
  await directory(page, one, [entry("page-two.bin")]);
  await dialog(page).getByRole("textbox", { name: "远端路径", exact: true }).fill("/new");
  await dialog(page).getByRole("button", { name: "前往", exact: true }).click();
  await directory(page, one, [entry("new.bin")], false, "/new");
  await metadata(page, one, { type: "directory", requestId: oldRequest, path: "/home/remote", entries: [entry("late.bin")], more: false, append: true }, 12);
  await expect(dialog(page).getByText("late.bin", { exact: true })).toHaveCount(0);
  const two = await connect(page, second.name); await ready(page, two, "/second"); await directory(page, two, [entry("second.bin")], false, "/second");
  await expect(dialog(page).getByText("new.bin", { exact: true })).toHaveCount(0);
  await select(page, first.name); await expect(dialog(page).getByText("new.bin", { exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "上传文件", exact: true }).click();
  expect((await sshCalls(page, "sftp_upload")).at(-1)!.args).toEqual({ jobId: one, directory: "/new" });
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});

test("mutations confirm host and raw path, while links require explicit entry", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, [entry("quote'\n.bin"), entry("link", "symlink")]);
  await dialog(page).getByRole("checkbox", { name: "选择 quote'\\n.bin", exact: true }).click();
  await dialog(page).getByRole("button", { name: "删除所选条目", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "确认删除远端条目", exact: true });
  await expect(confirmation).toContainText(first.address); await expect(confirmation).toContainText("/home/remote");
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
  await confirmation.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(confirmation).not.toBeVisible();
  expect((await sshCalls(page, "sftp_action")).find(call => call.args.action.type === "remove")!.args.action.path).toBe("/home/remote/quote'\n.bin");
  await directory(page, id, [entry("link", "symlink")]);
  await dialog(page).getByRole("button", { name: "link ↗", exact: true }).click();
  const link = page.getByRole("dialog", { name: "进入符号链接", exact: true });
  await expect(link).toContainText("解析后将显示");
  await link.getByRole("button", { name: "确认", exact: true }).click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action.path).toBe("/home/remote/link");
  await directory(page, id, [], false, "/resolved/actual");
  await expect(dialog(page).getByText("当前路径：/resolved/actual", { exact: true })).toBeVisible();
});

test("paged task snapshots stay serial and final uncertain tasks cannot retry", async ({ page }) => {
  await seed(page); const id = await connect(page);
  await tasks(page, id, Array.from({ length: 17 }, (_, index) => task(`file-${index}`, index === 16 ? "uncertain" : "completed")));
  await ready(page, id); await directory(page, id, []);
  await expect(dialog(page).getByRole("listitem", { name: "file-16.bin 结果未确定", exact: true })).toBeVisible();
  const uncertain = dialog(page).getByRole("listitem", { name: "file-16.bin 结果未确定", exact: true });
  await expect(uncertain.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
  await expect(uncertain.getByRole("button", { name: "刷新核实", exact: true })).toBeVisible();
  expect((await sshCalls(page, "sftp_tasks")).some(call => call.args.cursor === 10_016)).toBeTruthy();
  expect(await page.evaluate(() => (window as any).__sftpTest.maximum)).toBe(1);
  await tasks(page, id, [task("final", "paused")]);
  await emitSsh(page, id, { type: "finished", reason: "failed", exitCode: 255, message: "合成断线" });
  await expect(dialog(page).getByRole("listitem", { name: "final.bin 已暂停", exact: true })).toBeVisible();
  const newId = await connect(page); expect(newId).not.toBe(id);
  await expect(dialog(page).getByText("上次连接的任务记录（需要重新选择文件）", { exact: true })).toBeVisible();
  expect(await sshCalls(page, "sftp_upload")).toHaveLength(0); expect(await sshCalls(page, "sftp_download")).toHaveLength(0);
});

test("bounded snapshots accept 321 single-item pages and preserve opaque cursors", async ({ page }) => {
  await seed(page); const id = await connect(page);
  await tasks(page, id, Array.from({ length: 193 }, (_, index) => task(`bounded-${index}`, "completed")));
  await page.evaluate(id => {
    const state = (window as any).__sftpTest;
    state.pageSize = 1;
    state.cursorTokens = Array.from({ length: 320 }, (_, index) => 3_000_000 - index * 7919);
    state.operations[id] = Array.from({ length: 128 }, (_, index) => ({ requestId: `bounded-operation-${index}`, path: `/exact/bounded-operation-${index}`, outcome: index === 127 ? "uncertain" : "completed", message: "分页结果" }));
  }, id);
  await ready(page, id); await directory(page, id, []);
  await expect(dialog(page).getByRole("region", { name: "当前连接传输任务", exact: true }).getByRole("listitem")).toHaveCount(193);
  await expect(dialog(page)).toContainText("结果未确定：/exact/bounded-operation-127：分页结果");
  await expect(dialog(page)).not.toContainText("任务状态读取失败");
  const cursors = (await sshCalls(page, "sftp_tasks")).filter(call => call.args.jobId === id).slice(0, 321).map(call => call.args.cursor);
  expect(cursors).toEqual([0, ...Array.from({ length: 320 }, (_, index) => 3_000_000 - index * 7919)]);
  expect(await page.evaluate(() => (window as any).__sftpTest.maximum)).toBe(1);
});

test("download retries confirm the native target and never accept arbitrary local paths", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await tasks(page, id, [task("download", "failed", { direction: "download", destinationLabel: "C:\\selected\\report.bin" })]);
  const row = dialog(page).getByRole("listitem", { name: "download.bin 失败", exact: true });
  await row.getByRole("button", { name: "覆盖后重试", exact: true }).click();
  const overwrite = page.getByRole("dialog", { name: "确认覆盖目标文件", exact: true });
  await expect(overwrite).toContainText("C:\\selected\\report.bin");
  await overwrite.getByRole("button", { name: "确认覆盖", exact: true }).click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action).toEqual({ type: "retry", taskId: "download", name: null, overwrite: true });
  await row.getByRole("button", { name: "改名后重试", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "改名后重试", exact: true });
  await rename.getByRole("textbox", { name: "新的本地文件名", exact: true }).fill("new-name.bin");
  await rename.getByRole("button", { name: "确认", exact: true }).click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action).toEqual({ type: "retry", taskId: "download", name: "new-name.bin", overwrite: false });
  await row.getByRole("button", { name: "另存为", exact: true }).click();
  expect((await sshCalls(page, "sftp_download_retry")).at(-1)!.args).toEqual({ jobId: id, taskId: "download", overwrite: false });
});

test("raw protocol output is never decoded and active disconnect names affected tasks", async ({ page }) => {
  await seed(page); let id = await connect(page); await ready(page, id); await directory(page, id, []);
  await tasks(page, id, [task("active", "completing")]);
  await expect(dialog(page).getByText("正在完成", { exact: true })).toBeVisible();
  await dialog(page).getByRole("button", { name: "断开当前主机", exact: true }).click();
  const stop = page.getByRole("dialog", { name: "断开文件连接", exact: true });
  await expect(stop).toContainText("active.bin"); expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await stop.getByRole("button", { name: "确认", exact: true }).click();
  await expect(dialog(page).getByText("已断开", { exact: true })).toBeVisible();
  id = await connect(page); await ready(page, id); await directory(page, id, []);
  await emitSsh(page, id, { type: "output", stream: "stdout", sequence: 99, data: Array.from(new TextEncoder().encode("FILE_CONTENT_MUST_NOT_RENDER")) });
  await expect(dialog(page)).toContainText("SFTP 协议数据进入了文本通道");
  await expect(page.getByText("FILE_CONTENT_MUST_NOT_RENDER", { exact: false })).toHaveCount(0);
  expect((await sshCalls(page, "tool_ack")).some(call => call.args.sequence === 99)).toBeTruthy();
});

test("the final pull recovers a lost uncertain mutation and repeated cache pages do not duplicate it", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id);
  const oldList = await directory(page, id, []);
  await dialog(page).getByRole("textbox", { name: "远端路径", exact: true }).fill("/new");
  await dialog(page).getByRole("button", { name: "前往", exact: true }).click(); await directory(page, id, [], false, "/new");
  await metadata(page, id, { type: "operation", requestId: oldList, path: "/home/remote", outcome: "failed", message: "STALE_LIST_MUST_NOT_APPEAR" });
  await expect(dialog(page)).not.toContainText("STALE_LIST_MUST_NOT_APPEAR");
  const operation = { requestId: "lost-mutation", path: "/exact/中文\nname", outcome: "uncertain", message: "服务端回执丢失，请人工核实" };
  await page.evaluate(({ id, operation }) => { (window as any).__sftpTest.operations[id] = [operation]; }, { id, operation });
  await emitSsh(page, id, { type: "finished", reason: "timedOut", exitCode: 255, message: "请求超时，连接已清理" });
  await expect(dialog(page)).toContainText("结果未确定：/exact/中文\\nname：服务端回执丢失");
  await expect(dialog(page).getByText(/服务端回执丢失，请人工核实/u)).toHaveCount(1);
  await connect(page);
  await expect(dialog(page)).toContainText("结果未确定：/exact/中文\\nname：服务端回执丢失");
});

test("final metadata distinguishes acknowledged completion, failure and uncertainty", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  const operations = [
    { requestId: "finished-complete", path: "/exact/completed", outcome: "completed", message: "服务端已确认" },
    { requestId: "finished-failed", path: "/exact/failed", outcome: "failed", message: "权限拒绝" },
    { requestId: "finished-uncertain", path: "/exact/uncertain", outcome: "uncertain", message: "回执丢失" },
  ];
  await page.evaluate(({ id, operations }) => { (window as any).__sftpTest.operations[id] = operations; }, { id, operations });
  await emitSsh(page, id, { type: "finished", reason: "failed", exitCode: 255, message: "连接已结束" });
  await expect(dialog(page)).toContainText("已确认完成：/exact/completed：服务端已确认");
  await expect(dialog(page)).toContainText("/exact/failed：权限拒绝");
  await expect(dialog(page)).toContainText("结果未确定：/exact/uncertain：回执丢失");
});

test("closing the last terminal preserves file work and pagehide disposes its connection", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: `打开 ${first.name} 终端`, exact: true }).click();
  const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await page.locator(".session-tab-close button").click();
  expect((await sshCalls(page, "tool_cancel")).filter(call => call.args.jobId === id)).toHaveLength(0);
  await tasks(page, id, [task("terminal-independent", "transferring")]);
  await expect(dialog(page).getByText("↑ 上传 terminal-independent.bin", { exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
  expect((await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === id)).toBeTruthy();
});

test("SFTP authentication uses the shared queue and answering never implies subsystem readiness", async ({ page }) => {
  await seed(page); const id = await connect(page);
  await chooseApplicationAction(page, "工具连接检查");
  const check = page.getByRole("dialog", { name: "工具连接检查", exact: true });
  await check.getByRole("combobox", { name: "检查主机", exact: true }).click();
  await page.getByRole("option", { name: second.name, exact: true }).click();
  await check.getByRole("button", { name: "开始检查", exact: true }).click();
  const checkId = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await emitSsh(page, id, { type: "prompt", id: "sftp-password", text: "SFTP password" });
  await emitSsh(page, checkId, { type: "prompt", id: "check-password", text: "Check password" });
  const authentication = page.getByRole("dialog", { name: "工具 SSH 认证", exact: true });
  await expect(authentication).toContainText("SFTP 文件管理");
  await authentication.getByLabel("认证响应", { exact: true }).fill("files-only");
  await authentication.getByRole("button", { name: "提交响应", exact: true }).click();
  await expect(authentication).toContainText("Check password");
  await expect(authentication.getByLabel("认证响应", { exact: true })).toHaveValue("");
  await expect(dialog(page).getByText("正在连接", { exact: true })).toBeVisible();
  await authentication.getByRole("button", { name: "取消此工具作业", exact: true }).click();
  expect((await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === id)).toBeFalsy();
  expect((await sshCalls(page, "tool_respond")).at(-1)!.args).toEqual({ jobId: id, promptId: "sftp-password", response: "files-only" });
});

test("reconnect waits for the delayed final snapshot and preserves exact terminal states", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await tasks(page, id, [task("last-completed", "transferring"), task("last-uncertain", "queued"), task("last-paused", "queued")]);
  await expect(dialog(page).getByRole("listitem", { name: "last-completed.bin 传输中", exact: true })).toBeVisible();
  await expect.poll(async () => page.evaluate(() => (window as any).__sftpTest.inflight)).toBe(0);
  await page.evaluate(id => {
    const state = (window as any).__sftpTest;
    state.hold = true;
    state.tasks[id] = state.tasks[id].map((task: any, index: number) => ({ ...task, state: ["completed", "uncertain", "paused"][index] }));
    state.operations[id] = [{ requestId: "last-mutation", path: "/exact/final-mutation", outcome: "uncertain", message: "最终回执未确定" }];
  }, id);
  await emitSsh(page, id, { type: "finished", reason: "failed", exitCode: 255, message: "连接已结束" });
  await expect(dialog(page).getByText("正在收集最终结果", { exact: true })).toBeVisible();
  const reconnect = dialog(page).getByRole("button", { name: "重新连接", exact: true });
  await expect(reconnect).toBeDisabled();
  await reconnect.dispatchEvent("click");
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  await page.evaluate(() => { const state = (window as any).__sftpTest; state.hold = false; for (const release of state.pending.splice(0)) release(); });
  await expect(reconnect).toBeEnabled();
  for (const [name, state] of [["last-completed", "已完成"], ["last-uncertain", "结果未确定"], ["last-paused", "已暂停"]]) await expect(dialog(page).getByRole("listitem", { name: `${name}.bin ${state}`, exact: true })).toBeVisible();
  await expect(dialog(page)).toContainText("结果未确定：/exact/final-mutation：最终回执未确定");
  const replacement = await connect(page); expect(replacement).not.toBe(id);
  await dialog(page).getByText("上次连接的任务记录（需要重新选择文件）", { exact: true }).click();
  for (const [name, state] of [["last-completed", "已完成"], ["last-uncertain", "结果未确定"], ["last-paused", "已暂停"]]) await expect(dialog(page).getByRole("listitem", { name: `${name}.bin ${state}`, exact: true })).toBeVisible();
  await expect(dialog(page)).toContainText("结果未确定：/exact/final-mutation：最终回执未确定");
});

for (const theme of ["dark", "light"]) test(`file layout wraps full names, aligns fields and keyboard-scrolls queues in ${theme}`, async ({ page }) => {
  await page.addInitScript(value => localStorage.setItem("mono-theme", value), theme);
  await seed(page); const id = await connect(page); await ready(page, id);
  await directory(page, id, [entry("long-directory-" + "x".repeat(220), "directory"), entry("plain-file-" + "y".repeat(220))]);
  await tasks(page, id, Array.from({ length: 20 }, (_, index) => task(`queue-${index}`, "completed")));
  const queue = dialog(page).getByRole("region", { name: "当前连接传输任务", exact: true });
  await expect(queue.getByRole("listitem")).toHaveCount(20);
  for (const viewport of [{ width: 1280, height: 880 }, { width: 920, height: 620 }, { width: 560, height: 720 }]) {
    await page.setViewportSize(viewport);
    const layout = await dialog(page).evaluate(element => {
      const body = element.querySelector(".ui-dialog-body")!;
      const directory = element.querySelector(".sftp-directory")!;
      const table = element.querySelector(".sftp-table")!;
      const toolbar = element.querySelector(".sftp-toolbar")!;
      const select = toolbar.querySelector('[role="combobox"]')!;
      const button = [...toolbar.querySelectorAll("button")].find(value => value.textContent === "重新连接")!;
      const label = element.querySelector(".sftp-entry-label")!;
      return { bodyOverflow: body.scrollWidth - body.clientWidth, tableOverflow: table.getBoundingClientRect().width - directory.clientWidth,
        baseline: Math.abs(button.getBoundingClientRect().bottom - select.getBoundingClientRect().bottom), labelOverflow: label.scrollWidth - label.clientWidth, labelHeight: label.getBoundingClientRect().height };
    });
    expect(layout.bodyOverflow).toBeLessThanOrEqual(1); expect(layout.tableOverflow).toBeLessThanOrEqual(1);
    expect(layout.baseline).toBeLessThanOrEqual(1); expect(layout.labelOverflow).toBeLessThanOrEqual(1); expect(layout.labelHeight).toBeGreaterThan(22);
    await expect(queue).toHaveAttribute("tabindex", "0"); await expect(queue).toHaveClass(/ui-scroll-area/u);
    await queue.focus(); await queue.press("End");
    await expect.poll(async () => queue.evaluate(value => value.scrollTop)).toBeGreaterThan(0);
    await dialog(page).screenshot({ path: `.local/sftp-files/frontend-${theme}-${viewport.width}.png` });
  }
});
