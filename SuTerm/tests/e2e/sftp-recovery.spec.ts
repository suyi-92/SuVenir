import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, sshCalls } from "./ssh-fixture";
import type { SftpRecoveryRecord, SftpTreeRecoveryRecord } from "../../src/sftp-history";

const host = { id: "recovery-host", name: "恢复目标", address: "192.0.2.12", port: 2222, user: "original", group: "测试", note: "" };
const original: SftpRecoveryRecord = {
  id: "recovery-original", rootId: "recovery-original", parentId: null, retired: false, jobId: "old-job", taskId: "old-task", direction: "upload",
  target: { hostId: host.id, label: "原始名称", address: host.address, port: host.port, user: host.user, sshAlias: null },
  source: "C:\\local\\literal\nsource.bin", destination: "/remote/literal\nfinal.bin", temporary: "/remote/.literal\n.part",
  total: 1024, offset: 512, sha256: "a".repeat(64), prefixSha256: "b".repeat(64), state: "interrupted", phase: "checkpoint", message: "保存了独立恢复检查点", updatedAt: 1_700_000_001_000, active: false,
};
const treeOriginal: SftpTreeRecoveryRecord = {
  id: "tree-recovery", rootId: "tree-recovery", parentId: null, jobId: "old-tree-job", name: "original-tree", direction: "upload", target: original.target,
  state: "interrupted", phase: "transferring", message: "目录确认前缀已保存", updatedAt: 1_700_000_001_000, active: false, retired: false, sealed: true,
  totalItems: 130, completed: 3, skipped: 1, failed: 1, bytes: 512, totalBytes: 4096, currentPath: "/remote/tree/current.bin", uncertainPath: null, residual: "/remote/tree/.old.part", differences: 0,
  roots: [{ id: "stable-root", local: "C:\\local\\tree", remote: "/remote/tree", relative: "tree", identity: [1, 2] }],
};
const files = (page: Page) => page.getByRole("dialog", { name: "SFTP 文件管理", exact: true });
const recoveries = (page: Page) => page.getByRole("region", { name: "可恢复传输当前页", exact: true });

async function seed(page: Page, records = [original], treeRecords: SftpTreeRecoveryRecord[] = []) {
  await installSshMock(page);
  await page.addInitScript(({ host, records, treeRecords }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    const runtime = (window as any).__TAURI_INTERNALS__, previous = runtime.invoke;
    const state = { records, treeRecords, treeEntries: [] as any[], treeDifferences: [] as any[], treeMode: "accept", acceptedTreeAttempts: 0, treeWrites: 0, failTreeEntries: false, pauseState: "running", tasks: [] as any[], sequence: 30, failRecover: false, issues: [] as string[], failRead: false,
      holdTask: false, pendingTasks: [] as Array<() => void>, failPause: false, batch: null as any,
      downloadPicks: [] as Array<{ path: string; exists: boolean } | null>, acceptedTargets: [] as string[], acceptedAttempts: 0 };
    (window as any).__recoveryTest = state;
    runtime.invoke = async (command: string, args: any = {}) => {
      const result = await previous(command, args);
      if (command === "sftp_tasks") {
        const response = structuredClone({ tasks: state.tasks, operations: [], next: null, pauseState: state.pauseState });
        if (state.holdTask) await new Promise<void>(resolve => state.pendingTasks.push(resolve));
        return response;
      }
      if (command === "sftp_batch_status") return { batch: state.batch };
      if (command === "sftp_pause") {
        if (state.failPause) throw new Error("合成暂停失败，检查点保存未成功");
        state.pauseState = args.paused ? "pausing" : "running";
        (window as any).__sshTest.emit(args.jobId, { type: "sftp", sequence: ++state.sequence, event: { type: "queue", state: state.pauseState } });
      }
      if (command === "sftp_tree_recoveries") {
        const start = args.cursor === 0 ? 0 : args.cursor - 92_000, end = Math.min(start + 32, state.treeRecords.length);
        return structuredClone({ records: state.treeRecords.slice(start, end), next: end < state.treeRecords.length ? 92_000 + end : null, issues: [] });
      }
      if (command === "sftp_tree_recovery_entries") {
        if (state.failTreeEntries) throw new Error("合成目录明细读取失败");
        const entries = args.differences ? state.treeDifferences : state.treeEntries;
        const end = Math.min(args.cursor + 64, entries.length);
        return structuredClone({ recoveryId: args.recoveryId, entries: entries.slice(args.cursor, end), next: end < entries.length ? end : null });
      }
      if (command === "sftp_recover_batch") {
        if (state.treeMode === "cancel") return result;
        const record = state.treeRecords.find(record => record.id === args.recoveryId)!;
        if (state.treeMode === "block") { record.state = "blocked"; record.phase = "preflight"; record.differences = state.treeDifferences.length; return result; }
        state.acceptedTreeAttempts++; record.retired = true; record.state = "superseded";
      }
      if (command === "sftp_tree_recovery_abandon") state.treeRecords.find(record => record.id === args.recoveryId)!.retired = true;
      if (command === "sftp_pause_batch") { state.batch.pauseState = args.paused ? "pausing" : "running"; if (!args.paused) { state.batch.state = "scanning"; state.batch.phase = "preflight"; } state.batch.version++; }
      if (command === "sftp_recoveries") {
        if (state.failRead) throw new Error("合成恢复资料读取失败");
        const start = args.cursor === 0 ? 0 : args.cursor - 91_000, end = Math.min(start + 32, state.records.length);
        return structuredClone({ records: state.records.slice(start, end), next: end < state.records.length ? 91_000 + end : null, issues: state.issues });
      }
      if (command === "sftp_recover") {
        if (state.failRecover) throw new Error("服务器不支持 copy-data；请明确选择从头重新传输");
        const record = state.records.find(record => record.id === args.recoveryId)!;
        if (record.direction === "download" && state.downloadPicks.length) {
          const choice = state.downloadPicks.shift();
          if (!choice) return result;
          if (choice.exists && !(args.overwrite && args.overwriteTarget === choice.path)) throw new Error("SFTP_RECOVERY_CONFLICT:" + JSON.stringify({ path: choice.path }));
          state.acceptedTargets.push(choice.path);
        }
        state.acceptedAttempts++;
        record.retired = true; record.state = "superseded";
      }
      if (command === "sftp_recovery_abandon") state.records.find(record => record.id === args.recoveryId)!.retired = true;
      return result;
    };
  }, { host, records, treeRecords });
  await page.goto("/"); await chooseApplicationAction(page, "SFTP 文件管理");
}
async function connect(page: Page) {
  await files(page).getByRole("combobox", { name: "文件主机", exact: true }).click();
  await page.getByRole("option", { name: host.name, exact: true }).click();
  await files(page).getByRole("button", { name: "连接文件服务", exact: true }).click();
  const id = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId as string;
  await emitSsh(page, id, { type: "sftp", sequence: 10, event: { type: "ready", path: "/remote", hardlink: true, posixRename: true } });
  await expect.poll(async () => (await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "list").length).toBeGreaterThan(0);
  const request = (await sshCalls(page, "sftp_action")).at(-1)!.args.action;
  await emitSsh(page, id, { type: "sftp", sequence: 11, event: { type: "directory", requestId: request.requestId, path: "/remote", entries: [], more: false, append: false } });
  return id;
}
async function openRecoveries(page: Page) { await files(page).getByRole("button", { name: "可恢复传输", exact: true }).click(); }
async function selectCurrent(page: Page, modal: ReturnType<Page["getByRole"]>) {
  await modal.getByRole("combobox", { name: "选择当前已连接的原目标", exact: true }).click();
  await page.getByRole("option", { name: `${host.name} · ${host.user}@${host.address}:${host.port}`, exact: true }).click();
}

test("pause waits for checkpoint acknowledgement, keeps the connection and excludes directory batches", async ({ page }) => {
  await seed(page); const id = await connect(page);
  await page.evaluate(() => { const state = (window as any).__recoveryTest; state.tasks = [{ id: "live", name: "live.bin", path: "/remote/live.bin", direction: "upload", state: "transferring", bytes: 512, total: 1024, speed: 64, message: "", residual: null }]; state.holdTask = true; });
  await expect.poll(() => page.evaluate(() => (window as any).__recoveryTest.pendingTasks.length)).toBeGreaterThan(0);
  await files(page).getByRole("button", { name: "暂停普通文件队列", exact: true }).click();
  await expect(files(page)).toContainText("普通文件队列正在暂停");
  await expect(files(page).getByRole("button", { name: "上传目录", exact: true })).toBeDisabled();
  await expect(files(page).getByRole("button", { name: "暂停普通文件队列", exact: true })).toBeDisabled();
  await page.evaluate(() => { const state = (window as any).__recoveryTest; state.holdTask = false; state.pendingTasks.splice(0).forEach((resolve: () => void) => resolve()); });
  await expect(files(page)).toContainText("普通文件队列正在暂停");
  await page.evaluate(id => { const state = (window as any).__recoveryTest; state.pauseState = "paused"; state.tasks[0].state = "paused"; (window as any).__sshTest.emit(id, { type: "sftp", sequence: ++state.sequence, event: { type: "queue", state: "paused" } }); }, id);
  await expect(files(page)).toContainText("普通文件队列已暂停");
  await expect(files(page)).toContainText("连接、文件句柄和后台工具配额仍保留");
  await expect(files(page)).toContainText("普通文件队列已暂停；连接及文件句柄仍保留，请手动继续普通文件队列。");
  await expect(files(page)).not.toContainText("已保存恢复检查点");
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await files(page).getByRole("button", { name: "隐藏文件窗口", exact: true }).click();
  await page.getByRole("button", { name: "工具与后台", exact: true }).click();
  const hub = page.getByRole("dialog", { name: "工具与后台", exact: true });
  await expect(hub).toContainText("普通文件队列已暂停");
  await expect(hub).toContainText("1 项活动工具");
  await hub.getByRole("button", { name: `打开并管理 SFTP · ${host.name}`, exact: true }).click();
  await files(page).getByRole("button", { name: "继续普通文件队列", exact: true }).click();
  await expect(files(page)).toContainText("普通文件队列运行中");
  await expect(files(page).getByRole("button", { name: "上传目录", exact: true })).toBeEnabled();
  expect((await sshCalls(page, "sftp_pause")).map(call => call.args)).toEqual([{ jobId: id, paused: true }, { jobId: id, paused: false }]);
});

test("local recovery reads never connect, and copy-data failure never silently restarts", async ({ page }) => {
  await seed(page); await openRecoveries(page);
  await expect(recoveries(page).getByRole("listitem")).toHaveCount(1);
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
  expect(await sshCalls(page, "sftp_recover")).toHaveLength(0);
  await recoveries(page).getByRole("button", { name: "校验并续传", exact: true }).click();
  let modal = page.getByRole("dialog", { name: "确认校验并续传", exact: true });
  await expect(modal).toContainText("没有与原目标一致的已就绪连接");
  await modal.getByRole("button", { name: "取消", exact: true }).click();
  await files(page).getByRole("button", { name: "返回传输队列", exact: true }).click(); const id = await connect(page);
  await openRecoveries(page); await recoveries(page).getByRole("button", { name: "校验并续传", exact: true }).click();
  modal = page.getByRole("dialog", { name: "确认校验并续传", exact: true });
  await expect(modal.getByRole("combobox", { name: "选择当前已连接的原目标", exact: true })).toContainText("请手动选择当前连接");
  await expect(modal.getByRole("button", { name: "选择文件并校验续传", exact: true })).toBeDisabled();
  await selectCurrent(page, modal); await modal.getByRole("checkbox", { name: "我确认重新选择文件并进行完整校验后续传", exact: true }).check();
  await page.evaluate(() => { (window as any).__recoveryTest.failRecover = true; });
  await modal.getByRole("button", { name: "选择文件并校验续传", exact: true }).click();
  await expect(modal).toContainText("服务器不支持 copy-data");
  expect((await sshCalls(page, "sftp_recover")).map(call => call.args)).toEqual([{ jobId: id, recoveryId: original.id, restart: false, overwrite: false, overwriteTarget: null }]);
  expect(await sshCalls(page, "sftp_upload")).toHaveLength(0);
  await modal.getByRole("button", { name: "取消", exact: true }).click();
  await recoveries(page).getByRole("button", { name: "从头重新传输", exact: true }).click();
  modal = page.getByRole("dialog", { name: "确认从头重新传输", exact: true });
  await selectCurrent(page, modal); await modal.getByRole("checkbox", { name: "我确认从 0 开始新的传输，保留旧临时文件", exact: true }).check();
  await page.evaluate(() => { (window as any).__recoveryTest.failRecover = false; });
  await modal.getByRole("button", { name: "选择文件并从头传输", exact: true }).click();
  await expect(modal).toHaveCount(0);
  expect((await sshCalls(page, "sftp_recover")).at(-1)!.args).toEqual({ jobId: id, recoveryId: original.id, restart: true, overwrite: false, overwriteTarget: null });
  await expect(recoveries(page)).toContainText("已创建后续尝试");
  await expect(recoveries(page).getByRole("button", { name: "从头重新传输", exact: true })).toHaveCount(0);
});

test("uncertain publication is read-only except explicit abandonment, preserving the original result", async ({ page }) => {
  await seed(page, [{ ...original, state: "uncertain", phase: "publishIntent" }]); await openRecoveries(page);
  await expect(recoveries(page)).toContainText("此记录禁止续传或从头恢复");
  await expect(recoveries(page).getByRole("button", { name: "校验并续传", exact: true })).toHaveCount(0);
  await expect(recoveries(page).getByRole("button", { name: "从头重新传输", exact: true })).toHaveCount(0);
  await recoveries(page).getByRole("button", { name: "放弃恢复资格", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认放弃恢复资格", exact: true });
  await expect(modal).toContainText("不删除旧临时文件、源文件或最终目标");
  await expect(modal.getByRole("button", { name: "确认放弃恢复资格", exact: true })).toBeDisabled();
  await modal.getByRole("checkbox", { name: "我确认放弃此记录的恢复资格，保留文件供人工处理", exact: true }).check();
  await modal.getByRole("button", { name: "确认放弃恢复资格", exact: true }).click();
  await expect(modal).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__recoveryTest.records[0])).toMatchObject({ state: "uncertain", phase: "publishIntent", retired: true });
  expect(await sshCalls(page, "sftp_recover")).toHaveLength(0); expect(await sshCalls(page, "tool_start")).toHaveLength(0);
});

test("edited or deleted current host invalidates a previously selected recovery connection", async ({ page }) => {
  await seed(page); await connect(page); await openRecoveries(page);
  await recoveries(page).getByRole("button", { name: "校验并续传", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认校验并续传", exact: true });
  await selectCurrent(page, modal); await modal.getByRole("checkbox", { name: "我确认重新选择文件并进行完整校验后续传", exact: true }).check();
  await page.evaluate(() => { const key = "suterm.hosts.v1", oldValue = localStorage.getItem(key), newValue = "[]"; localStorage.setItem(key, newValue); window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue })); });
  await expect(modal).toContainText("没有与原目标一致的已就绪连接");
  await expect(modal.getByRole("button", { name: "选择文件并校验续传", exact: true })).toBeDisabled();
  expect(await sshCalls(page, "sftp_recover")).toHaveLength(0);
});

test("failed checkpoint pause remains running and active directory batches disable pause", async ({ page }) => {
  await seed(page); await connect(page);
  await page.evaluate(() => { (window as any).__recoveryTest.failPause = true; });
  await files(page).getByRole("button", { name: "暂停普通文件队列", exact: true }).click();
  await expect(files(page)).toContainText("合成暂停失败，检查点保存未成功");
  await expect(files(page)).toContainText("普通文件队列运行中");
  await expect(files(page)).not.toContainText("普通文件队列已暂停");
  await page.evaluate(() => { (window as any).__recoveryTest.batch = { id: "batch", name: "directory", direction: "upload", state: "transferring", version: 1, totalItems: 1, completed: 0, skipped: 0, failed: 0, bytes: 0, totalBytes: 1024, currentPath: "/remote/tree/file", message: "", uncertainPath: null, residual: null, verified: false, recoverable: true, pauseState: "running", phase: "transferring", sealed: true, recoveryId: "tree-live" }; });
  await expect(files(page).getByRole("button", { name: "暂停普通文件队列", exact: true })).toBeDisabled();
  await expect(files(page)).toContainText("目录批次正在选择、启动或执行，普通文件队列暂不可暂停");
});

test("download recovery separately authorizes the old part and final save target without implicit overwrite", async ({ page }) => {
  await seed(page, [{ ...original, direction: "download", source: "/remote/source.bin", destination: "C:\\download\\final.bin", temporary: "C:\\download\\.old.part" }]);
  const id = await connect(page); await openRecoveries(page); await recoveries(page).getByRole("button", { name: "校验并续传", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认校验并续传", exact: true });
  await expect(modal).toContainText("先要求选择旧本地临时文件，再选择最终保存位置；旧文件只读");
  await expect(modal).toContainText("下载校验会额外读取完整远端源文件");
  await expect(modal.getByRole("checkbox", { name: /明确允许.*覆盖/u })).toHaveCount(0);
  await selectCurrent(page, modal); await modal.getByRole("checkbox", { name: "我确认重新选择文件并进行完整校验后续传", exact: true }).check();
  await modal.getByRole("button", { name: "选择文件并校验续传", exact: true }).click();
  expect((await sshCalls(page, "sftp_recover")).at(-1)!.args).toEqual({ jobId: id, recoveryId: original.id, restart: false, overwrite: false, overwriteTarget: null });
});

test("download overwrite confirmation follows the actual Save target and resets when that target changes", async ({ page }) => {
  await seed(page, [{ ...original, direction: "download", source: "/remote/source.bin", destination: "C:\\original\\final.bin", temporary: "C:\\download\\.old.part" }]);
  const id = await connect(page); await openRecoveries(page); await recoveries(page).getByRole("button", { name: "校验并续传", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认校验并续传", exact: true });
  const firstTarget = "C:\\picked\\actual-one.bin", secondTarget = "C:\\picked\\actual-two.bin";
  await page.evaluate(({ firstTarget, secondTarget }) => { (window as any).__recoveryTest.downloadPicks = [{ path: firstTarget, exists: true }, { path: secondTarget, exists: true }, { path: secondTarget, exists: true }]; }, { firstTarget, secondTarget });
  await selectCurrent(page, modal);
  const acknowledge = modal.getByRole("checkbox", { name: "我确认重新选择文件并进行完整校验后续传", exact: true });
  await acknowledge.check(); await modal.getByRole("button", { name: "选择文件并校验续传", exact: true }).click();
  const firstOverwrite = modal.getByRole("checkbox", { name: `明确允许完成后原子覆盖本地目标：${firstTarget.replaceAll("\\", "\\\\")}`, exact: true });
  await expect(firstOverwrite).not.toBeChecked(); await expect(acknowledge).not.toBeChecked();
  await expect(modal).toContainText("本次尚未创建新传输或修改目标");
  expect(await page.evaluate(() => (window as any).__recoveryTest.acceptedAttempts)).toBe(0);
  expect(await page.evaluate(() => (window as any).__recoveryTest.records[0].retired)).toBe(false);
  await firstOverwrite.check(); await acknowledge.check(); await modal.getByRole("button", { name: "确认覆盖并校验续传", exact: true }).click();
  const secondOverwrite = modal.getByRole("checkbox", { name: `明确允许完成后原子覆盖本地目标：${secondTarget.replaceAll("\\", "\\\\")}`, exact: true });
  await expect(secondOverwrite).not.toBeChecked(); await expect(acknowledge).not.toBeChecked();
  await expect(firstOverwrite).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__recoveryTest.acceptedAttempts)).toBe(0);
  await secondOverwrite.check(); await acknowledge.check(); await modal.getByRole("button", { name: "确认覆盖并校验续传", exact: true }).click();
  await expect(modal).toHaveCount(0);
  expect((await sshCalls(page, "sftp_recover")).map(call => call.args)).toEqual([
    { jobId: id, recoveryId: original.id, restart: false, overwrite: false, overwriteTarget: null },
    { jobId: id, recoveryId: original.id, restart: false, overwrite: true, overwriteTarget: firstTarget },
    { jobId: id, recoveryId: original.id, restart: false, overwrite: true, overwriteTarget: secondTarget },
  ]);
  expect(await page.evaluate(() => (window as any).__recoveryTest.acceptedTargets)).toEqual([secondTarget]);
  expect(await page.evaluate(() => (window as any).__recoveryTest.acceptedAttempts)).toBe(1);
});

test("cancelling download conflict confirmation or the subsequent native Save creates no attempt", async ({ page }) => {
  await seed(page, [{ ...original, direction: "download", source: "/remote/source.bin", destination: "C:\\original\\final.bin", temporary: "C:\\download\\.old.part" }]);
  await connect(page); await openRecoveries(page); await recoveries(page).getByRole("button", { name: "校验并续传", exact: true }).click();
  let modal = page.getByRole("dialog", { name: "确认校验并续传", exact: true });
  await page.evaluate(() => { (window as any).__recoveryTest.downloadPicks = [{ path: "C:\\picked\\existing.bin", exists: true }]; });
  await selectCurrent(page, modal); await modal.getByRole("checkbox", { name: "我确认重新选择文件并进行完整校验后续传", exact: true }).check();
  await modal.getByRole("button", { name: "选择文件并校验续传", exact: true }).click();
  await expect(modal.getByRole("checkbox", { name: /明确允许完成后原子覆盖本地目标/u })).toBeVisible();
  await modal.getByRole("button", { name: "取消", exact: true }).click();
  expect(await sshCalls(page, "sftp_recover")).toHaveLength(1);
  expect(await page.evaluate(() => (window as any).__recoveryTest.acceptedAttempts)).toBe(0);
  await recoveries(page).getByRole("button", { name: "从头重新传输", exact: true }).click();
  modal = page.getByRole("dialog", { name: "确认从头重新传输", exact: true });
  await expect(modal.getByRole("checkbox", { name: /明确允许完成后原子覆盖本地目标/u })).toHaveCount(0);
  await selectCurrent(page, modal); await modal.getByRole("checkbox", { name: "我确认从 0 开始新的传输，保留旧临时文件", exact: true }).check();
  await page.evaluate(() => { (window as any).__recoveryTest.downloadPicks = [null]; });
  await modal.getByRole("button", { name: "选择文件并从头传输", exact: true }).click();
  await expect(modal).toHaveCount(0);
  expect(await page.evaluate(() => ({ targets: (window as any).__recoveryTest.acceptedTargets, attempts: (window as any).__recoveryTest.acceptedAttempts, retired: (window as any).__recoveryTest.records[0].retired }))).toEqual({ targets: [], attempts: 0, retired: false });
  expect((await sshCalls(page, "sftp_recover")).at(-1)!.args).toMatchObject({ restart: true, overwrite: false, overwriteTarget: null });
});

for (const theme of ["dark", "light"]) test(`recovery pages keep long paths keyboard-scrollable with visible integrity errors in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await page.addInitScript(theme => { localStorage.setItem("mono-theme", theme); localStorage.setItem("suterm.design.v3", "1"); }, theme);
  const records = Array.from({ length: 35 }, (_, index) => ({ ...original, id: `checkpoint-${index}`, rootId: `checkpoint-${index}`, destination: index === 0 ? "/remote/" + "很长的路径-".repeat(400) + "literal\nlast.bin" : `/remote/file-${index}.bin` }));
  await seed(page, records); await openRecoveries(page);
  await expect(recoveries(page).getByRole("listitem")).toHaveCount(32);
  const path = recoveries(page).getByRole("listitem").first().getByRole("region", { name: "最终目标", exact: true });
  await path.focus(); await path.press("End"); await expect.poll(() => path.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(path).toContainText("literal\\nlast.bin");
  expect(await files(page).evaluate(element => { const body = element.querySelector(".ui-dialog-body")!; return body.scrollWidth - body.clientWidth; })).toBeLessThanOrEqual(1);
  await files(page).getByRole("button", { name: "下一页恢复资料", exact: true }).click();
  await expect(recoveries(page).getByRole("listitem")).toHaveCount(3);
  expect((await sshCalls(page, "sftp_recoveries")).at(-1)!.args).toEqual({ cursor: 91_032 });
  await page.evaluate(() => { (window as any).__recoveryTest.issues = ["第 7 条恢复资料损坏，请人工核实"]; });
  await files(page).getByRole("button", { name: "刷新恢复资料", exact: true }).click();
  await expect(files(page)).toContainText("第 7 条恢复资料损坏");
  await files(page).screenshot({ path: `.local/sftp-files/recovery-${theme}-920.png`, animations: "disabled" });
  expect(await sshCalls(page, "tool_start")).toHaveLength(0); expect(await sshCalls(page, "sftp_recover")).toHaveLength(0);
});

const treeRecoveries = (page: Page) => page.getByRole("region", { name: "目录恢复资料当前页", exact: true });
async function selectTreeCurrent(page: Page, modal: ReturnType<Page["getByRole"]>) {
  await modal.getByRole("combobox", { name: "选择目录恢复的当前原目标连接", exact: true }).click();
  await page.getByRole("option", { name: `${host.name} · ${host.user}@${host.address}:${host.port}`, exact: true }).click();
}
test("directory recovery only reads stored plans until a manually authenticated original connection is chosen", async ({ page }) => {
  await seed(page, [], [treeOriginal]); await openRecoveries(page);
  await expect(treeRecoveries(page)).toContainText("计划已封存");
  await expect(files(page)).toContainText("每次恢复及同连接继续均完整读取原清单源和已完成目标");
  await treeRecoveries(page).getByRole("button", { name: "校验并恢复目录批次", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认校验并恢复目录批次", exact: true });
  await expect(modal).toContainText("没有可用的原目标连接");
  await modal.getByRole("checkbox", { name: "我确认重新授权原目录并完成整批只读预检后恢复", exact: true }).check();
  await expect(modal.getByRole("button", { name: "选择原目录并校验恢复", exact: true })).toBeDisabled();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0); expect(await sshCalls(page, "sftp_recover_batch")).toHaveLength(0);
});
test("directory recovery preflight differences block new attempts and stay bounded and retryable", async ({ page }) => {
  await seed(page, [], [treeOriginal]); const id = await connect(page);
  await page.evaluate(() => {
    const state = (window as any).__recoveryTest; state.treeMode = "block";
    state.treeDifferences = Array.from({ length: 130 }, (_, index) => ({ index, path: `/remote/tree/changed-${index}`, kind: "difference", state: "failed", bytes: 0, total: null, message: "源内容改变或范围无法核实", residual: null }));
  });
  await openRecoveries(page); await treeRecoveries(page).getByRole("button", { name: "校验并恢复目录批次", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认校验并恢复目录批次", exact: true });
  await selectTreeCurrent(page, modal); await modal.getByRole("checkbox", { name: "我确认重新授权原目录并完成整批只读预检后恢复", exact: true }).check();
  await modal.getByRole("button", { name: "选择原目录并校验恢复", exact: true }).click();
  await expect(modal).toHaveCount(0); await expect(treeRecoveries(page)).toContainText("预检存在差异");
  const differences = page.getByRole("region", { name: "目录恢复差异当前页", exact: true });
  await expect(differences.getByRole("listitem")).toHaveCount(64); await expect(differences).toContainText("/remote/tree/changed-0");
  await treeRecoveries(page).getByRole("button", { name: "下一页目录明细", exact: true }).click();
  await expect(differences.getByRole("listitem")).toHaveCount(64); await expect(differences).toContainText("/remote/tree/changed-64"); await expect(differences).not.toContainText("/remote/tree/changed-0");
  await expect(treeRecoveries(page).getByRole("button", { name: "校验并恢复目录批次", exact: true })).toBeEnabled();
  expect((await sshCalls(page, "sftp_recover_batch")).at(-1)!.args).toEqual({ jobId: id, recoveryId: treeOriginal.id });
  expect(await page.evaluate(() => { const state = (window as any).__recoveryTest; return [state.acceptedTreeAttempts, state.treeWrites, state.treeRecords[0].retired]; })).toEqual([0, 0, false]);
});
test("unsealed directory plans explicitly rescan and picker cancellation leaves the original chain", async ({ page }) => {
  await seed(page, [], [{ ...treeOriginal, sealed: false, phase: "baseline" }]); await connect(page);
  await page.evaluate(() => { (window as any).__recoveryTest.treeMode = "cancel"; });
  await openRecoveries(page); await treeRecoveries(page).getByRole("button", { name: "重新扫描并建立基线", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认重新扫描并建立基线", exact: true });
  await expect(modal).toContainText("不能延续旧目录扫描游标"); await selectTreeCurrent(page, modal);
  await modal.getByRole("checkbox", { name: "我确认重新扫描原目录并建立新的完整基线", exact: true }).check();
  await modal.getByRole("button", { name: "选择原目录并重新扫描", exact: true }).click();
  await expect(modal).toHaveCount(0); await expect(treeRecoveries(page).getByRole("button", { name: "重新扫描并建立基线", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => { const state = (window as any).__recoveryTest; return [state.acceptedTreeAttempts, state.treeRecords[0].retired]; })).toEqual([0, false]);
});
test("uncertain directory chains only allow read or abandonment and preserve old objects", async ({ page }) => {
  await seed(page, [], [{ ...treeOriginal, state: "uncertain", phase: "publishIntent", uncertainPath: "/remote/tree/final" }]); await openRecoveries(page);
  await expect(treeRecoveries(page).getByRole("button", { name: "校验并恢复目录批次", exact: true })).toHaveCount(0);
  await expect(treeRecoveries(page)).toContainText("人工核实不能恢复原链资格");
  await treeRecoveries(page).getByRole("button", { name: "放弃目录恢复资格", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认放弃目录恢复资格", exact: true });
  await expect(modal).toContainText("保留旧临时文件、已发布文件及已创建目录");
  await modal.getByRole("checkbox", { name: "我确认放弃目录恢复资格并保留旧对象", exact: true }).check();
  await modal.getByRole("button", { name: "确认放弃目录恢复资格", exact: true }).click();
  await expect(modal).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__recoveryTest.treeRecords[0])).toMatchObject({ state: "uncertain", phase: "publishIntent", retired: true, residual: treeOriginal.residual });
  expect(await sshCalls(page, "tool_start")).toHaveLength(0); expect(await sshCalls(page, "sftp_recover_batch")).toHaveLength(0);
});
test("live directory pause retains its slot, disables ordinary queue pause, and continues through preflight", async ({ page }) => {
  await seed(page); const id = await connect(page);
  await page.evaluate(() => { (window as any).__recoveryTest.batch = { id: "live-tree", name: "tree", direction: "upload", state: "transferring", version: 1, totalItems: 2, completed: 0, skipped: 0, failed: 0, bytes: 512, totalBytes: 4096, currentPath: "/remote/tree/file", message: "", uncertainPath: null, residual: null, verified: false, recoverable: true, pauseState: "running", phase: "transferring", sealed: true, recoveryId: "tree-recovery" }; });
  await files(page).getByRole("button", { name: "暂停目录批次", exact: true }).click();
  await expect(files(page).getByRole("button", { name: "目录批次正在暂停", exact: true })).toBeDisabled();
  await page.evaluate(() => { const batch = (window as any).__recoveryTest.batch; batch.state = "paused"; batch.pauseState = "paused"; batch.version++; });
  await expect(files(page)).toContainText("目录批次已安全暂停");
  await expect(files(page).getByRole("button", { name: "上传目录", exact: true })).toBeDisabled();
  await expect(files(page).getByRole("button", { name: "暂停普通文件队列", exact: true })).toBeDisabled();
  const slot = await page.evaluate(async () => {
    const modulePath = "/src/sftp-files.ts", { sftpBatchActive, sftpBatchUsesSlot } = await import(modulePath);
    const batch = (window as any).__recoveryTest.batch;
    return [sftpBatchActive(batch), sftpBatchUsesSlot({ batchStarting: false, batch, previousBatch: null }), sftpBatchActive({ ...batch, state: "interrupted" }), sftpBatchActive({ ...batch, recoverable: false })];
  });
  expect(slot).toEqual([true, true, false, false]);
  await files(page).getByRole("button", { name: "校验并继续目录批次", exact: true }).click();
  await expect(files(page)).toContainText("整批只读预检");
  expect((await sshCalls(page, "sftp_pause_batch")).map(call => call.args)).toEqual([{ jobId: id, batchId: "live-tree", paused: true }, { jobId: id, batchId: "live-tree", paused: false }]);
  expect(await sshCalls(page, "sftp_pause")).toHaveLength(0);
});
