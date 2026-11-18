import { openBackground } from "./ssh-fixture";
import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, sshCalls } from "./ssh-fixture";
import type { SftpHistoryRecord } from "../../src/sftp-history";

const saved = { id: "history-host", name: "当前已修改主机", address: "192.0.2.88", port: 22, user: "current", group: "测试", note: "" };
const original: SftpHistoryRecord = {
  id: "history-original", owner: "sftp", jobId: "old-job", taskId: "old-task", attemptId: "old-attempt", batchId: null,
  kind: "upload", target: { hostId: saved.id, label: "发起时原主机", address: "192.0.2.11", port: 2222, user: "original", sshAlias: "old-alias" },
  source: "C:\\local\\literal\nname.bin", destination: "/remote/literal\nname.bin", temporary: "/remote/.part\nexact", residual: "/remote/.part\nexact",
  state: "uncertain", phase: "publishIntent", message: "发布回执丢失，不能证明完成", createdAt: 1_700_000_000_000, updatedAt: 1_700_000_001_000,
  acknowledged: false, active: false, completed: 0, failed: 0, skipped: 0, total: 1,
};

async function seed(page: Page, records: SftpHistoryRecord[] = [original], issues: string[] = [], configuredHosts = [saved]) {
  await installSshMock(page);
  await page.addInitScript(({ records, issues, configuredHosts }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(configuredHosts));
    const runtime = (window as any).__TAURI_INTERNALS__, previous = runtime.invoke;
    const state = { records, issues, failRead: false, failAcknowledge: false, hold: false, pending: [] as Array<{ response: any; resolve: (value: any) => void }>, copies: [] as string[] };
    (window as any).__historyTest = state;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { state.copies.push(value); } } });
    runtime.invoke = async (command: string, args: any = {}) => {
      const result = await previous(command, args);
      if (command === "sftp_tasks") return { tasks: [], operations: [], pauseState: "running", next: null };
      if (command === "sftp_batch_status") return { batch: null };
      if (command === "sftp_history") {
        if (state.failRead) throw new Error("合成历史读取失败");
        const records = state.records.filter(record => !args.attentionOnly || !record.acknowledged && (!!record.residual || ["uncertain", "interrupted", "failed", "partial"].includes(record.state)));
        const start = args.cursor === 0 ? 0 : args.cursor - 81_000;
        if (start < 0 || start >= records.length && start !== 0) throw new Error("历史游标已失效，请回首页");
        const end = Math.min(start + 32, records.length);
        const response = structuredClone({ records: records.slice(start, end), next: end < records.length ? 81_000 + end : null, issues: state.issues });
        if (state.hold) return await new Promise(resolve => state.pending.push({ response, resolve }));
        return response;
      }
      if (command === "sftp_history_acknowledge") {
        if (state.failAcknowledge) throw new Error("合成人工核实标记失败");
        const record = state.records.find(value => value.id === args.id);
        if (!record || record.active) throw new Error("记录仍在执行或已变化");
        record.acknowledged = true;
      }
      return result;
    };
  }, { records, issues, configuredHosts });
  await page.goto("/");
  await chooseApplicationAction(page, "SFTP 文件管理");
}

const files = (page: Page) => page.getByRole("complementary", { name: "SFTP 文件管理", exact: true });
const history = (page: Page) => files(page).getByRole("region", { name: "持久历史当前页", exact: true });
async function openHistory(page: Page) {
  await files(page).getByRole("button", { name: "操作历史", exact: true }).click();
  await expect(history(page)).toHaveAttribute("aria-busy", "false");
}
async function expectNoRemoteActions(page: Page) {
  for (const command of ["tool_start", "ssh_connect", "sftp_action", "sftp_upload", "sftp_download", "sftp_upload_directories", "sftp_download_tree"]) {
    expect(await sshCalls(page, command), command).toHaveLength(0);
  }
}
const originalHost = { ...saved, name: original.target.label, address: original.target.address, port: original.target.port, user: original.target.user, sshAlias: original.target.sshAlias! };
async function connectOriginal(page: Page) {
  await files(page).getByRole("combobox", { name: "文件主机", exact: true }).click();
  await page.getByRole("option", { name: originalHost.name, exact: true }).click();
  await files(page).getByRole("button", { name: "连接文件服务", exact: true }).click();
  const jobId = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId as string;
  await emitSsh(page, jobId, { type: "sftp", sequence: 1, event: { type: "ready", path: "/home/original", hardlink: true, posixRename: true } });
  await expect.poll(async () => (await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "list").length).toBe(1);
  const requestId = (await sshCalls(page, "sftp_action")).at(-1)!.args.action.requestId;
  await emitSsh(page, jobId, { type: "sftp", sequence: 2, event: { type: "directory", requestId, path: "/home/original", entries: [], more: false, append: false } });
  return jobId;
}

test("historical remote location stays disabled without a manual connection and never guesses local or batch summary paths", async ({ page }) => {
  const download = { ...original, id: "local-download", kind: "download" as const, source: "/remote/source\nfile", destination: "/local/unix-looking-target", temporary: "/local/.part", residual: "/local/.part" };
  const batch = { ...original, id: "batch-summary", kind: "batchUpload" as const, source: "C:\\root-one\nC:\\root-two", destination: "/remote/root-one\n/remote/root-two" };
  await seed(page, [original, download, batch], [], [originalHost]); await openHistory(page);
  const rows = history(page).getByRole("listitem");
  const upload = rows.nth(0), localDownload = rows.nth(1), tree = rows.nth(2);
  await expect(upload.getByRole("group", { name: "可能残留路径操作", exact: true }).getByRole("button", { name: "定位远端目录", exact: true })).toBeDisabled();
  await expect(upload).toContainText("请先手动连接与原目标一致的已有主机");
  await expect(localDownload.getByRole("group", { name: "来源路径操作", exact: true }).getByRole("button", { name: "定位远端目录", exact: true })).toBeDisabled();
  for (const label of ["目标路径操作", "临时路径操作", "可能残留路径操作"]) {
    await expect(localDownload.getByRole("group", { name: label, exact: true }).getByRole("button", { name: "定位远端目录", exact: true })).toHaveCount(0);
  }
  await expect(tree.getByRole("group", { name: "目标路径操作", exact: true }).getByRole("button", { name: "定位远端目录", exact: true })).toHaveCount(0);
  await expect(tree).toContainText("此路径是目录批次摘要，不能推断单项路径");
  await expectNoRemoteActions(page);
});

test("explicit historical location uses only the matching manually connected target and preserves a literal newline path", async ({ page }) => {
  const parent = "/remote/line\nfolder", residual = `${parent}/.hidden.part`;
  await seed(page, [{ ...original, residual }], [], [originalHost]); await openHistory(page);
  const jobId = await connectOriginal(page);
  const locate = history(page).getByRole("group", { name: "可能残留路径操作", exact: true }).getByRole("button", { name: "定位远端目录", exact: true });
  await expect(locate).toBeEnabled();
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "list")).toHaveLength(1);
  await locate.click();
  await expect(history(page)).toHaveCount(0);
  const action = (await sshCalls(page, "sftp_action")).at(-1)!.args.action;
  expect(action).toMatchObject({ type: "list", path: parent });
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.jobId).toBe(jobId);
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  await emitSsh(page, jobId, { type: "sftp", sequence: 3, event: { type: "directory", requestId: action.requestId, path: parent, entries: [{ name: ".hidden.part", kind: "file", size: 32, modified: null, permissions: null }], more: false, append: false } });
  await expect(files(page).getByRole("status").filter({ hasText: "已通过手动连接定位历史原目标目录" })).toContainText("/remote/line\\nfolder");
  await expect(files(page).getByRole("checkbox", { name: "显示隐藏文件", exact: true })).toBeChecked();
  await expect(files(page).getByRole("checkbox", { name: "选择 .hidden.part", exact: true })).not.toBeChecked();
  await expect(files(page).getByRole("button", { name: "删除所选条目", exact: true })).toBeDisabled();
  await files(page).getByRole("button", { name: "前往", exact: true }).click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action.path).toBe(parent);
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type !== "list")).toHaveLength(0);
});

test("changed or deleted current host configuration disables historical location even while the original connection remains", async ({ page }) => {
  await seed(page, [original], [], [originalHost]); const jobId = await connectOriginal(page); await openHistory(page);
  const locate = history(page).getByRole("group", { name: "可能残留路径操作", exact: true }).getByRole("button", { name: "定位远端目录", exact: true });
  await expect(locate).toBeEnabled();
  for (const changedHosts of [[{ ...originalHost, address: "192.0.2.99" }], []]) {
    await page.evaluate(hosts => {
      const key = "suterm.hosts.v1", oldValue = localStorage.getItem(key), newValue = JSON.stringify(hosts);
      localStorage.setItem(key, newValue); window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
    }, changedHosts);
    await expect(locate).toBeDisabled();
    await expect(history(page)).toContainText("原主机名称或配置已更改、或主机已删除");
  }
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  const actions = await sshCalls(page, "sftp_action");
  expect(actions).toHaveLength(1); expect(actions[0].args).toMatchObject({ jobId, action: { type: "list", path: "/home/original" } });
});

test("restart history keeps the original target and each attempt, copies exact evidence, and only acknowledges after confirmation", async ({ page }) => {
  const retry = { ...original, id: "history-retry", attemptId: "second-attempt", state: "completed", phase: "terminal", residual: null, temporary: null, completed: 1 };
  await seed(page, [original, retry]);
  await expect(files(page).getByText("未连接", { exact: true })).toBeVisible();
  await openHistory(page);
  await expect(history(page).getByRole("listitem")).toHaveCount(2);
  const first = history(page).getByRole("listitem").first();
  await expect(first).toContainText("原目标：original@192.0.2.11:2222");
  await expect(first).not.toContainText(saved.address);
  await page.evaluate(() => {
    const key = "suterm.hosts.v1", oldValue = localStorage.getItem(key), newValue = "[]";
    localStorage.setItem(key, newValue); window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  });
  await expect(first).toContainText("发起时原主机");
  await expect(first).toContainText("original@192.0.2.11:2222");
  await first.locator("summary").click(); await expect(first).toContainText("尝试：old-attempt");
  await history(page).getByRole("listitem").nth(1).locator("summary").click();
  await expect(history(page).getByRole("listitem").nth(1)).toContainText("尝试：second-attempt");
  await expect(first.getByRole("region", { name: "目标路径", exact: true })).toHaveText("/remote/literal\\nname.bin");
  await first.getByRole("button", { name: "复制目标路径", exact: true }).click();
  await first.getByRole("button", { name: "复制可能残留路径", exact: true }).click();
  await first.getByRole("button", { name: "复制原目标", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__historyTest.copies)).toEqual([
    original.destination, original.residual, "发起时原主机\noriginal@192.0.2.11:2222\nSSH config 别名：old-alias\n原主机 ID：history-host",
  ]);
  await first.getByRole("button", { name: "标记已人工核实/处理", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "确认人工核实/处理历史", exact: true });
  await expect(confirmation).toContainText("原结果：结果未确定");
  await expect(confirmation).toContainText("不会连接、重试、覆盖或清理文件");
  await expect(page.locator('button[aria-label="后台"]')).toBeDisabled();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  expect(await sshCalls(page, "sftp_history_acknowledge")).toHaveLength(0);
  await first.getByRole("button", { name: "标记已人工核实/处理", exact: true }).click();
  await confirmation.getByRole("button", { name: "确认已人工核实/处理", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(first).toContainText("结果未确定 · 已人工核实/处理");
  expect((await sshCalls(page, "sftp_history_acknowledge")).at(-1)!.args).toEqual({ id: original.id });
  expect(await page.evaluate(() => (window as any).__historyTest.records[0])).toMatchObject({ state: "uncertain", phase: "publishIntent", residual: original.residual, acknowledged: true });
  await expectNoRemoteActions(page);
  await files(page).getByRole("button", { name: "浏览文件", exact: true }).click();
  await expect(files(page).getByRole("combobox", { name: "文件主机", exact: true })).toContainText("选择已有主机");
  await files(page).getByRole("button", { name: "收起SFTP 文件管理侧栏", exact: true }).click();
  await openBackground(page);
  await expect(page.getByRole("complementary", { name: "后台", exact: true })).toContainText("0 项活动工具");
});

test("history integrity and acknowledgment errors stay visible without any connection", async ({ page }) => {
  await seed(page, [original], ["journal.jsonl 第 7 行损坏；部分记录不可用"]);
  await expect(files(page)).toContainText("持久历史存在读取或保存问题");
  await expect(files(page)).toContainText("第 7 行损坏");
  await openHistory(page);
  await page.evaluate(() => { (window as any).__historyTest.failAcknowledge = true; });
  await history(page).getByRole("button", { name: "标记已人工核实/处理", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "确认人工核实/处理历史", exact: true });
  await confirmation.getByRole("button", { name: "确认已人工核实/处理", exact: true }).click();
  await expect(confirmation).toContainText("合成人工核实标记失败");
  expect(await page.evaluate(() => (window as any).__historyTest.records[0].acknowledged)).toBe(false);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await page.evaluate(() => { (window as any).__historyTest.failRead = true; });
  await files(page).getByRole("button", { name: "刷新持久历史", exact: true }).click();
  await expect(files(page)).toContainText("持久历史读取失败");
  await files(page).getByRole("button", { name: "浏览文件", exact: true }).click();
  await expect(files(page)).toContainText("合成历史读取失败");
  await expect(files(page)).toContainText("第 7 行损坏");
  await expectNoRemoteActions(page);
});

for (const theme of ["dark", "light"]) test(`durable history paginates opaque cursors and keyboard-scrolls long original paths in ${theme} at 920x620`, async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await page.addInitScript(value => { localStorage.setItem("mono-theme", value); localStorage.setItem("suterm.design.v3", "1"); }, theme);
  const longPath = "/original/" + "深层路径-".repeat(550) + "/literal\nlast.bin";
  const records = Array.from({ length: 70 }, (_, index) => ({ ...original, id: `history-${index}`, attemptId: `attempt-${index}`,
    target: { ...original.target, hostId: index % 2 ? null : original.target.hostId, label: `原主机-${index}` },
    destination: index === 0 ? longPath : `/original/file-${index}.bin`, state: index === 0 ? "interrupted" : "completed", residual: null, temporary: null }));
  await seed(page, records); await openHistory(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(history(page).getByRole("listitem")).toHaveCount(32);
  const target = history(page).getByRole("listitem").first().getByRole("region", { name: "目标路径", exact: true });
  await target.focus(); await target.press("End");
  await expect.poll(() => target.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(target).toContainText("literal\\nlast.bin");
  expect(await files(page).evaluate(element => { const body = element.querySelector(".tool-sidebar-body")!; return body.scrollWidth - body.clientWidth; })).toBeLessThanOrEqual(1);
  await history(page).focus(); await history(page).press("End");
  await expect.poll(() => history(page).evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await files(page).getByRole("button", { name: "下一页历史", exact: true }).click();
  await expect(history(page).getByRole("listitem")).toHaveCount(32);
  await expect(history(page).getByRole("listitem").first()).toContainText("原主机-32");
  expect((await sshCalls(page, "sftp_history")).at(-1)!.args).toEqual({ cursor: 81_032, attentionOnly: false });
  await files(page).getByRole("button", { name: "下一页历史", exact: true }).click();
  await expect(history(page).getByRole("listitem")).toHaveCount(6);
  await expect(files(page).getByRole("button", { name: "下一页历史", exact: true })).toBeDisabled();
  await files(page).getByRole("button", { name: "上一页历史", exact: true }).click();
  await expect(history(page).getByRole("listitem").first()).toContainText("原主机-32");
  await files(page).getByRole("checkbox", { name: "仅看需关注历史", exact: true }).check();
  await expect(history(page).getByRole("listitem")).toHaveCount(1);
  await expect(files(page)).toContainText("第 1 页");
  expect((await sshCalls(page, "sftp_history")).at(-1)!.args).toEqual({ cursor: 0, attentionOnly: true });
  await files(page).evaluate(element => { element.querySelector(".tool-sidebar-body")!.scrollTop = 0; });
  const pagination = files(page).getByRole("group", { name: "持久历史分页", exact: true });
  expect(await pagination.evaluate(element => {
    const bounds = element.getBoundingClientRect(), body = element.closest(".tool-sidebar-body")!.getBoundingClientRect();
    return bounds.top >= body.top && bounds.bottom <= body.bottom;
  })).toBe(true);
  await files(page).screenshot({ path: `.local/sftp-files/history-${theme}-920.png`, animations: "disabled" });
  await expectNoRemoteActions(page);
});

test("entering history after new work always reads a fresh snapshot instead of the empty window-opening read", async ({ page }) => {
  await seed(page, []);
  await expect.poll(async () => (await sshCalls(page, "sftp_history")).length).toBeGreaterThan(0);
  await page.evaluate(record => { (window as any).__historyTest.records.push(record); }, { ...original, message: "窗口打开后新增的任务证据" });
  const before = (await sshCalls(page, "sftp_history")).length;
  await openHistory(page);
  await expect(history(page).getByRole("listitem")).toHaveCount(1);
  await expect(history(page)).toContainText("窗口打开后新增的任务证据");
  expect((await sshCalls(page, "sftp_history")).length).toBeGreaterThan(before);
  expect((await sshCalls(page, "sftp_history")).at(-1)!.args).toEqual({ cursor: 0, attentionOnly: false });
  await expectNoRemoteActions(page);
});

test("refresh, acknowledgment and reopening from page two start a new snapshot at cursor zero", async ({ page }) => {
  const records = Array.from({ length: 40 }, (_, index) => ({ ...original, id: `refresh-${index}`, attemptId: `attempt-${index}`,
    state: index === 32 ? "uncertain" : "completed", phase: index === 32 ? "publishIntent" : "terminal", residual: index === 32 ? "/exact/remaining.part" : null }));
  await seed(page, records); await openHistory(page);
  await files(page).getByRole("button", { name: "下一页历史", exact: true }).click();
  await expect(history(page).getByRole("listitem")).toHaveCount(8);
  expect((await sshCalls(page, "sftp_history")).at(-1)!.args.cursor).toBe(81_032);
  await page.evaluate(() => { const record = (window as any).__historyTest.records[0]; record.state = "failed"; record.message = "第二页期间更新的原始结果"; });
  await files(page).getByRole("button", { name: "刷新持久历史", exact: true }).click();
  await expect(history(page).getByRole("listitem")).toHaveCount(32);
  await expect(history(page).getByRole("listitem").first()).toContainText("第二页期间更新的原始结果");
  expect((await sshCalls(page, "sftp_history")).at(-1)!.args).toEqual({ cursor: 0, attentionOnly: false });
  await expect(files(page).getByRole("button", { name: "上一页历史", exact: true })).toBeDisabled();

  await files(page).getByRole("button", { name: "下一页历史", exact: true }).click();
  await expect(history(page).getByRole("listitem")).toHaveCount(8);
  await history(page).getByRole("listitem").first().getByRole("button", { name: "标记已人工核实/处理", exact: true }).click();
  await page.getByRole("dialog", { name: "确认人工核实/处理历史", exact: true }).getByRole("button", { name: "确认已人工核实/处理", exact: true }).click();
  await expect(history(page).getByRole("listitem")).toHaveCount(32);
  expect((await sshCalls(page, "sftp_history")).at(-1)!.args).toEqual({ cursor: 0, attentionOnly: false });
  expect((await sshCalls(page, "sftp_history_acknowledge")).at(-1)!.args).toEqual({ id: "refresh-32" });
  await files(page).getByRole("button", { name: "下一页历史", exact: true }).click();
  await expect(history(page).getByRole("listitem").first()).toContainText("结果未确定 · 已人工核实/处理");

  await files(page).getByRole("button", { name: "收起SFTP 文件管理侧栏", exact: true }).click();
  await page.evaluate(() => { const record = (window as any).__historyTest.records[0]; record.state = "interrupted"; record.message = "隐藏后重新读取的新证据"; });
  await chooseApplicationAction(page, "SFTP 文件管理");
  await expect(history(page).getByRole("listitem")).toHaveCount(32);
  await expect(history(page).getByRole("listitem").first()).toContainText("隐藏后重新读取的新证据");
  expect((await sshCalls(page, "sftp_history")).at(-1)!.args).toEqual({ cursor: 0, attentionOnly: false });
  await expect(files(page).getByRole("button", { name: "上一页历史", exact: true })).toBeDisabled();
  await expectNoRemoteActions(page);
});

test("a history response from before hiding cannot replace a newer read after reopening", async ({ page }) => {
  await seed(page); await openHistory(page);
  await page.evaluate(() => { (window as any).__historyTest.hold = true; });
  await files(page).getByRole("button", { name: "刷新持久历史", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__historyTest.pending.length)).toBe(1);
  await files(page).getByRole("button", { name: "收起SFTP 文件管理侧栏", exact: true }).click();
  await page.evaluate(() => { (window as any).__historyTest.records[0].message = "重新打开后读取的新记录"; });
  await chooseApplicationAction(page, "SFTP 文件管理");
  await expect.poll(() => page.evaluate(() => (window as any).__historyTest.pending.length)).toBe(2);
  await page.evaluate(() => { const pending = (window as any).__historyTest.pending; pending[1].resolve(pending[1].response); });
  await expect(history(page)).toContainText("重新打开后读取的新记录");
  await page.evaluate(() => { const pending = (window as any).__historyTest.pending; pending[0].resolve(pending[0].response); });
  await expect(history(page)).toContainText("重新打开后读取的新记录");
  await expectNoRemoteActions(page);
});
