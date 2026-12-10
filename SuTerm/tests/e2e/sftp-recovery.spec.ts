import { fileMore, fileTransfers, fileBrowse, fileActionAvailable } from "./sftp-explorer-fixture";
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
const files = (page: Page) => page.getByRole("complementary", { name: "文件", exact: true });
const recoveries = (page: Page) => page.getByRole("region", { name: "可恢复传输当前页", exact: true });

async function seed(page: Page, records = [original], treeRecords: SftpTreeRecoveryRecord[] = []) {
  await installSshMock(page);
  await page.addInitScript(({ host, records, treeRecords }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    const runtime = (window as any).__TAURI_INTERNALS__, previous = runtime.invoke;
    const state = { records, treeRecords, treeEntries: [] as any[], treeDifferences: [] as any[], treeMode: "accept", acceptedTreeAttempts: 0, treeWrites: 0, failTreeEntries: false, pauseState: "running", tasks: [] as any[], sequence: 30, failRecover: false, issues: [] as string[], failRead: false,
      reads: {} as Record<string, { busy?: number; code?: string; error?: unknown; hold?: boolean; pending: Array<() => void>; inflight: number; maximum: number }>,
      holdTask: false, pendingTasks: [] as Array<() => void>, failPause: false, batch: null as any, recoveryFailure: null as unknown,
      downloadPicks: [] as Array<{ path: string; exists: boolean } | null>, acceptedTargets: [] as string[], acceptedAttempts: 0 };
    (window as any).__recoveryTest = state;
    runtime.invoke = async (command: string, args: any = {}) => {
      const result = await previous(command, args);
      if (["sftp_recoveries", "sftp_tree_recoveries", "sftp_tree_recovery_entries"].includes(command) && state.reads[command]) {
        const control = state.reads[command];
        control.inflight++; control.maximum = Math.max(control.maximum, control.inflight);
        try {
          if (control.hold) await new Promise<void>(resolve => control.pending.push(resolve));
          if (control.error !== undefined) throw control.error;
          if ((control.busy ?? 0) > 0) { control.busy!--; throw { code: control.code ?? "storeBusy", message: "合成资料更新或占用" }; }
        } finally { control.inflight--; }
      }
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
        if (state.recoveryFailure !== null) throw state.recoveryFailure;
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
  await page.goto("/"); await chooseApplicationAction(page, "文件");
}
async function connect(page: Page) {
  await files(page).getByRole("combobox", { name: "文件主机", exact: true }).click();
  await page.getByRole("option", { name: host.name, exact: true }).click();
  await files(page).getByRole("button", { name: "连接", exact: true }).click();
  const id = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId as string;
  await emitSsh(page, id, { type: "sftp", sequence: 10, event: { type: "ready", path: "/remote", hardlink: true, posixRename: true } });
  await expect.poll(async () => (await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "list").length).toBeGreaterThan(0);
  const request = (await sshCalls(page, "sftp_action")).at(-1)!.args.action;
  await emitSsh(page, id, { type: "sftp", sequence: 11, event: { type: "directory", requestId: request.requestId, path: "/remote", entries: [], more: false, append: false } });
  return id;
}
async function openRecoveries(page: Page) { await fileMore(page, "继续中断的传输"); }
async function selectCurrent(page: Page, modal: ReturnType<Page["getByRole"]>) {
  await modal.getByRole("combobox", { name: "选择当前已连接的原目标", exact: true }).click();
  await page.getByRole("option", { name: `${host.name} · ${host.user}@${host.address}:${host.port}`, exact: true }).click();
}

test("file and directory recovery confirmations require an explicit close without background dismissal", async ({ page }) => {
  await seed(page, [original], [treeOriginal]); await openRecoveries(page);
  const tree = files(page).getByRole("region", { name: "目录恢复资料当前页", exact: true });
  for (const action of [
    { scope: recoveries(page), button: "校验并续传", title: "确认校验并续传" },
    { scope: recoveries(page), button: "从头重新传输", title: "确认从头重新传输" },
    { scope: recoveries(page), button: "放弃恢复资格", title: "确认放弃恢复资格" },
    { scope: tree, button: "校验并恢复目录批次", title: "确认校验并恢复目录批次" },
    { scope: tree, button: "放弃目录恢复资格", title: "确认放弃目录恢复资格" },
  ]) {
    await action.scope.getByRole("button", { name: action.button, exact: true }).click();
    const modal = page.getByRole("dialog", { name: action.title, exact: true });
    await expect(modal).toHaveAttribute("data-state", "open");
    await page.mouse.click(8, 8); await expect(modal).toHaveAttribute("data-state", "open");
    await modal.getByRole("button", { name: "取消", exact: true }).click(); await expect(modal).toHaveCount(0);
  }
  for (const command of ["sftp_recover", "sftp_recovery_abandon", "sftp_recover_batch", "sftp_tree_recovery_abandon", "tool_start", "tool_cancel"]) expect(await sshCalls(page, command)).toHaveLength(0);
});

test("pause waits for checkpoint acknowledgement, keeps the connection and excludes directory batches", async ({ page }) => {
  await seed(page); const id = await connect(page);
  await page.evaluate(() => { const state = (window as any).__recoveryTest; state.tasks = [{ id: "live", name: "live.bin", path: "/remote/live.bin", direction: "upload", state: "transferring", bytes: 512, total: 1024, speed: 64, message: "", residual: null, phaseProgress: null }]; state.holdTask = true; });
  await expect.poll(() => page.evaluate(() => (window as any).__recoveryTest.pendingTasks.length)).toBeGreaterThan(0);
  await fileTransfers(page);
  await files(page).getByRole("button", { name: "暂停普通文件队列", exact: true }).click();
  await expect(files(page)).toContainText("普通文件队列正在暂停");
  await expect(files(page).getByRole("button", { name: "上传目录", exact: true })).toHaveCount(0);
  await expect(files(page).getByRole("button", { name: "暂停普通文件队列", exact: true })).toBeDisabled();
  await page.evaluate(() => { const state = (window as any).__recoveryTest; state.holdTask = false; state.pendingTasks.splice(0).forEach((resolve: () => void) => resolve()); });
  await expect(files(page)).toContainText("普通文件队列正在暂停");
  await page.evaluate(id => { const state = (window as any).__recoveryTest; state.pauseState = "paused"; state.tasks[0].state = "paused"; (window as any).__sshTest.emit(id, { type: "sftp", sequence: ++state.sequence, event: { type: "queue", state: "paused" } }); }, id);
  await expect(files(page)).toContainText("普通文件队列已暂停");
  await expect(files(page)).toContainText("连接、文件句柄和后台工具配额仍保留");
  await expect(files(page)).toContainText("普通文件队列已暂停；连接及文件句柄仍保留，请手动继续普通文件队列。");
  await expect(files(page)).not.toContainText("已保存恢复检查点");
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await files(page).getByRole("button", { name: "收起文件侧栏", exact: true }).click();
  await page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: "文件", exact: true }).click();
  await fileTransfers(page);
  await expect(files(page)).toContainText("普通文件队列已暂停");
  await files(page).getByRole("button", { name: "继续普通文件队列", exact: true }).click();
  await expect(files(page)).toContainText("普通文件队列运行中");
  await fileBrowse(page); await fileActionAvailable(page, "上传目录", true, "directory");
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
  await files(page).getByRole("button", { name: "返回文件", exact: true }).click(); const id = await connect(page);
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
  await page.evaluate(() => {
    const state = (window as any).__recoveryTest;
    state.failPause = true;
    state.tasks = [{ id: "running-file", name: "running.bin", path: "/remote/running.bin", direction: "upload", state: "transferring",
      bytes: 512, total: 1024, speed: 0, message: "", residual: null, phaseProgress: null }];
  });
  await fileTransfers(page);
  await expect(files(page)).toContainText("普通文件队列运行中");
  await files(page).getByRole("button", { name: "暂停普通文件队列", exact: true }).click();
  await expect(files(page)).toContainText("合成暂停失败，检查点保存未成功");
  await expect(files(page)).toContainText("普通文件队列运行中");
  await expect(files(page)).not.toContainText("普通文件队列已暂停");
  await page.evaluate(() => { (window as any).__recoveryTest.batch = { id: "batch", name: "directory", direction: "upload", state: "transferring", version: 1, totalItems: 1, completed: 0, skipped: 0, failed: 0, bytes: 0, totalBytes: 1024, currentPath: "/remote/tree/file", message: "", uncertainPath: null, residual: null, verified: false, recoverable: true, pauseState: "running", phase: "transferring", sealed: true, recoveryId: "tree-live", phaseProgress: null }; });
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
  expect(await files(page).evaluate(element => { const body = element.querySelector(".tool-sidebar-body")!; return body.scrollWidth - body.clientWidth; })).toBeLessThanOrEqual(1);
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
  await page.evaluate(() => { (window as any).__recoveryTest.batch = { id: "live-tree", name: "tree", direction: "upload", state: "transferring", version: 1, totalItems: 2, completed: 0, skipped: 0, failed: 0, bytes: 512, totalBytes: 4096, currentPath: "/remote/tree/file", message: "", uncertainPath: null, residual: null, verified: false, recoverable: true, pauseState: "running", phase: "transferring", sealed: true, recoveryId: "tree-recovery", phaseProgress: null }; });
  await fileTransfers(page); await files(page).getByRole("button", { name: "暂停目录批次", exact: true }).click();
  await expect(files(page).getByRole("button", { name: "目录批次正在暂停", exact: true })).toBeDisabled();
  await page.evaluate(() => { const batch = (window as any).__recoveryTest.batch; batch.state = "paused"; batch.pauseState = "paused"; batch.version++; });
  await expect(files(page)).toContainText("目录批次已安全暂停");
  await fileActionAvailable(page,"上传目录",false,"directory");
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

for (const [command, label] of [["sftp_recoveries", "普通文件恢复资料"], ["sftp_tree_recoveries", "目录恢复资料"], ["sftp_tree_recovery_entries", "目录明细"]]) {
  test(`${command}: busy keeps stale content, real faults stop, six attempts exhaust then manual refresh succeeds`, async ({ page }) => {
    await seed(page, [original], [treeOriginal]); await openRecoveries(page);
    await expect(recoveries(page).getByRole("listitem")).toHaveCount(1);
    await expect(treeRecoveries(page).getByRole("listitem")).toHaveCount(1);
    if (command.endsWith("_entries")) {
      await page.evaluate(() => { (window as any).__recoveryTest.treeEntries = [{ index: 0, path: "/entry-retained", kind: "file", state: "queued", bytes: 0, total: 1024, message: "", residual: null }]; });
      await treeRecoveries(page).getByRole("button", { name: "查看目录恢复明细", exact: true }).click();
    }
    const status = files(page).getByRole("status", { name: `${label}读取状态`, exact: true });
    await expect(status).toContainText("已更新");
    const readAt = await status.locator("time").getAttribute("datetime");
    const refresh = files(page).getByRole("button", { name: command.endsWith("_entries") ? "刷新目录明细" : "刷新恢复资料", exact: true });
    await page.evaluate(command => { (window as any).__recoveryTest.reads[command] = { busy: 1, hold: true, code: "snapshotUpdating", pending: [], inflight: 0, maximum: 0 }; }, command);
    let count = (await sshCalls(page, command)).length;
    await refresh.click();
    await expect(status).toContainText("尚未更新"); await expect(status).toContainText("上次成功内容");
    expect(await status.locator("time").getAttribute("datetime")).toBe(readAt);
    if (command === "sftp_recoveries") for (const name of ["校验并续传", "从头重新传输", "放弃恢复资格"]) await expect(recoveries(page).getByRole("button", { name, exact: true })).toBeDisabled();
    if (command === "sftp_tree_recoveries") for (const name of ["校验并恢复目录批次", "放弃目录恢复资格"]) await expect(treeRecoveries(page).getByRole("button", { name, exact: true })).toBeDisabled();
    await page.evaluate(command => { const control = (window as any).__recoveryTest.reads[command]; control.hold = false; control.pending.splice(0).forEach((release: () => void) => release()); }, command);
    await expect(status).toContainText("已更新"); expect((await sshCalls(page, command)).length - count).toBe(2);
    await page.evaluate(command => { (window as any).__recoveryTest.reads[command].error = { code: "unavailable", message: "坏摘要：锁失败，另一窗口，稍后重试" }; }, command);
    count = (await sshCalls(page, command)).length; await refresh.click();
    await expect(files(page)).toContainText("坏摘要：锁失败，另一窗口，稍后重试"); await expect(status).toContainText("尚未更新");
    await page.waitForTimeout(350); expect((await sshCalls(page, command)).length - count).toBe(1);
    await page.evaluate(command => { const control = (window as any).__recoveryTest.reads[command]; delete control.error; control.busy = 99; }, command);
    count = (await sshCalls(page, command)).length; await refresh.click();
    await expect(status).toContainText("自动等待已结束", { timeout: 9000 }); expect((await sshCalls(page, command)).length - count).toBe(6);
    await page.waitForTimeout(350); expect((await sshCalls(page, command)).length - count).toBe(6);
    await page.evaluate(command => { (window as any).__recoveryTest.reads[command].busy = 0; }, command);
    await refresh.click(); await expect(status).toContainText("已更新");
    expect(await sshCalls(page, "sftp_recover")).toHaveLength(0); expect(await sshCalls(page, "sftp_recover_batch")).toHaveLength(0); expect(await sshCalls(page, "sftp_recovery_abandon")).toHaveLength(0);
  });
}

test("first read busy is not an empty list, failed reads stay independent, and close/reopen never overlaps native reads", async ({ page }) => {
  await seed(page, [original], [treeOriginal]);
  await page.evaluate(() => {
    (window as any).__recoveryTest.reads.sftp_recoveries = { busy: 2, hold: true, pending: [], inflight: 0, maximum: 0 };
  });
  await openRecoveries(page);
  const status = files(page).getByRole("status", { name: "普通文件恢复资料读取状态", exact: true });
  await expect(status).toContainText("尚无成功读取结果"); await expect(files(page)).not.toContainText("当前没有普通文件恢复资料");
  await expect(treeRecoveries(page).getByRole("listitem")).toHaveCount(1);
  await files(page).getByRole("button", { name: "刷新恢复资料", exact: true }).click();
  await files(page).getByRole("button", { name: "收起文件侧栏", exact: true }).click();
  await chooseApplicationAction(page, "文件");
  await files(page).getByRole("button", { name: "刷新恢复资料", exact: true }).click();
  expect((await sshCalls(page, "sftp_recoveries")).length).toBe(1);
  await page.evaluate(() => { const control = (window as any).__recoveryTest.reads.sftp_recoveries; control.hold = false; control.busy = 0; control.pending.splice(0).forEach((release: () => void) => release()); });
  await expect(status).toContainText("已更新"); expect((await sshCalls(page, "sftp_recoveries")).length).toBe(2);
  expect(await page.evaluate(() => (window as any).__recoveryTest.reads.sftp_recoveries.maximum)).toBe(1);
  await page.evaluate(() => { const state = (window as any).__recoveryTest; state.records = []; state.reads.sftp_recoveries.error = { code: "recordChanged", message: "记录已变化，请刷新" }; });
  await files(page).getByRole("button", { name: "刷新恢复资料", exact: true }).click();
  await expect(files(page)).toContainText("记录已变化，请刷新"); await expect(treeRecoveries(page).getByRole("listitem")).toHaveCount(1);
  await page.evaluate(() => { delete (window as any).__recoveryTest.reads.sftp_recoveries.error; });
  await files(page).getByRole("button", { name: "刷新恢复资料", exact: true }).click();
  await expect(status).toContainText("已更新"); await expect(files(page)).toContainText("当前没有普通文件恢复资料");
});

test("old confirmation authority cannot revive after a refresh or new record version", async ({ page }) => {
  await seed(page, [original], [treeOriginal]); await openRecoveries(page);
  for (const tree of [false, true]) {
    const region = tree ? treeRecoveries(page) : recoveries(page);
    await region.getByRole("button", { name: tree ? "放弃目录恢复资格" : "放弃恢复资格", exact: true }).click();
    const modal = page.getByRole("dialog", { name: tree ? "确认放弃目录恢复资格" : "确认放弃恢复资格", exact: true });
    await modal.getByRole("checkbox").check();
    const confirm = modal.getByRole("button", { name: tree ? "确认放弃目录恢复资格" : "确认放弃恢复资格", exact: true });
    await expect(confirm).toBeEnabled();
    // Exercise an external refresh while the confirmation dialog owns input.
    await page.getByRole("complementary", { name: "文件", exact: true, includeHidden: true }).getByRole("button", { name: "刷新恢复资料", exact: true, includeHidden: true }).evaluate((button: HTMLButtonElement) => button.click());
    await expect(confirm).toBeDisabled(); await expect(modal).toContainText("从最新页面重新选择操作");
    await modal.getByRole("button", { name: "取消", exact: true }).click();
  }
  expect(await sshCalls(page, "sftp_recovery_abandon")).toHaveLength(0); expect(await sshCalls(page, "sftp_tree_recovery_abandon")).toHaveLength(0);
});

test("held directory details only issue the latest id/mode query and never display an old page", async ({ page }) => {
  const nextTree = { ...treeOriginal, id: "tree-second", rootId: "tree-second", name: "second-tree" };
  await seed(page, [], [treeOriginal, nextTree]); await openRecoveries(page);
  await page.evaluate(() => {
    const state = (window as any).__recoveryTest;
    state.treeEntries = [{ index: 0, path: "/old-entry", kind: "file", state: "queued", bytes: 0, total: 1, message: "", residual: null }];
    state.treeDifferences = [{ index: 0, path: "/latest-difference", kind: "difference", state: "failed", bytes: 0, total: null, message: "source changed", residual: null }];
    state.reads.sftp_tree_recovery_entries = { hold: true, pending: [], inflight: 0, maximum: 0 };
  });
  const rows = treeRecoveries(page).getByRole("listitem");
  await rows.nth(0).getByRole("button", { name: "查看目录恢复明细", exact: true }).click();
  await expect.poll(() => sshCalls(page, "sftp_tree_recovery_entries").then(calls => calls.length)).toBe(1);
  await rows.nth(0).getByRole("button", { name: "查看恢复差异（0）", exact: true }).click();
  await rows.nth(1).getByRole("button", { name: "查看目录恢复明细", exact: true }).click();
  await rows.nth(1).getByRole("button", { name: "查看恢复差异（0）", exact: true }).click();
  expect((await sshCalls(page, "sftp_tree_recovery_entries")).length).toBe(1);
  await page.evaluate(() => { const control = (window as any).__recoveryTest.reads.sftp_tree_recovery_entries; control.hold = false; control.pending.splice(0).forEach((release: () => void) => release()); });
  const differences = page.getByRole("region", { name: "目录恢复差异当前页", exact: true });
  await expect(differences).toContainText("/latest-difference"); await expect(differences).not.toContainText("/old-entry");
  expect((await sshCalls(page, "sftp_tree_recovery_entries")).map(call => call.args)).toEqual([
    { recoveryId: treeOriginal.id, cursor: 0, differences: false }, { recoveryId: nextTree.id, cursor: 0, differences: true },
  ]);
  expect(await page.evaluate(() => (window as any).__recoveryTest.reads.sftp_tree_recovery_entries.maximum)).toBe(1);
});

for (const tree of [false, true]) test(`${tree ? "directory" : "file"}: page changes hide other query content and changed cursors have a home refresh exit`, async ({ page }) => {
  const records = Array.from({ length: 33 }, (_, index) => ({ ...original, id: `record-${index}`, rootId: `record-${index}`, target: { ...original.target, label: `file-label-${index}` } }));
  const trees = Array.from({ length: 33 }, (_, index) => ({ ...treeOriginal, id: `tree-${index}`, rootId: `tree-${index}`, name: `tree-name-${index}` }));
  await seed(page, records, trees); await openRecoveries(page);
  const command = tree ? "sftp_tree_recoveries" : "sftp_recoveries", region = tree ? treeRecoveries(page) : recoveries(page);
  await expect(region.getByRole("listitem")).toHaveCount(32);
  await page.evaluate(command => { (window as any).__recoveryTest.reads[command] = { hold: true, pending: [], inflight: 0, maximum: 0 }; }, command);
  const next = files(page).getByRole("button", { name: tree ? "下一页目录恢复资料" : "下一页恢复资料", exact: true });
  const previous = files(page).getByRole("button", { name: tree ? "上一页目录恢复资料" : "上一页恢复资料", exact: true });
  await next.click(); await expect(region.getByRole("listitem")).toHaveCount(0);
  await expect.poll(() => sshCalls(page, command).then(calls => calls.length)).toBe(2);
  await files(page).getByRole("button", { name: "刷新恢复资料", exact: true }).click();
  await previous.click(); await expect(region.getByRole("listitem")).toHaveCount(32);
  await expect(region.getByRole("button", { name: tree ? "放弃目录恢复资格" : "放弃恢复资格", exact: true }).first()).toBeDisabled();
  await page.evaluate(command => { const control = (window as any).__recoveryTest.reads[command]; control.hold = false; control.pending.splice(0).forEach((release: () => void) => release()); }, command);
  await expect(next).toBeEnabled();
  expect((await sshCalls(page, command)).map(call => call.args.cursor)).toEqual([0, tree ? 92_032 : 91_032, 0]);
  await next.click(); await expect(region.getByRole("listitem")).toHaveCount(1);
  await page.evaluate(command => { const state = (window as any).__recoveryTest; state.reads[command].error = { code: "recordChanged", message: "分页记录已变化，请刷新" }; }, command);
  await files(page).getByRole("button", { name: "刷新恢复资料", exact: true }).click();
  await expect(files(page)).toContainText("分页记录已变化，请刷新");
  await page.evaluate(({ command, tree }) => { const state = (window as any).__recoveryTest; delete state.reads[command].error; if (tree) state.treeRecords = state.treeRecords.slice(0, 1); else state.records = state.records.slice(0, 1); }, { command, tree });
  await files(page).getByRole("button", { name: tree ? "回到目录恢复首页并刷新" : "回到恢复资料首页并刷新", exact: true }).click();
  await expect(region).toContainText(tree ? "tree-name-0" : "file-label-0");
  await expect(region).not.toContainText(tree ? "tree-name-32" : "file-label-32");
  await expect(next).toBeDisabled(); expect((await sshCalls(page, command)).at(-1)!.args.cursor).toBe(0);
});

test("structured qualification failure expires the open confirmation without replaying the write", async ({ page }) => {
  await seed(page); await connect(page); await openRecoveries(page);
  await recoveries(page).getByRole("button", { name: "校验并续传", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认校验并续传", exact: true });
  await selectCurrent(page, modal); await modal.getByRole("checkbox", { name: "我确认重新选择文件并进行完整校验后续传", exact: true }).check();
  await page.evaluate(() => { (window as any).__recoveryTest.recoveryFailure = { code: "recordChanged", message: "此尝试已被承接，请刷新恢复资料" }; });
  const confirm = modal.getByRole("button", { name: "选择文件并校验续传", exact: true });
  await confirm.click(); await expect(modal).toContainText("此尝试已被承接，请刷新恢复资料"); await expect(confirm).toBeDisabled();
  await page.waitForTimeout(600); expect(await sshCalls(page, "sftp_recover")).toHaveLength(1);
  await modal.getByRole("button", { name: "取消", exact: true }).click();
  for (const name of ["校验并续传", "从头重新传输", "放弃恢复资格"]) await expect(recoveries(page).getByRole("button", { name, exact: true })).toBeDisabled();
});

test("claims from another instance use neutral ownership text and have no qualification actions", async ({ page }) => {
  await seed(page, [{ ...original, active: true }], [{ ...treeOriginal, active: true }]); await openRecoveries(page);
  await expect(recoveries(page)).toContainText("此记录有活动任务或已被认领");
  await expect(treeRecoveries(page)).toContainText("此目录记录有活动任务或已被认领");
  await expect(files(page)).not.toContainText("当前连接仍拥有");
  await expect(recoveries(page).getByRole("button", { name: "放弃恢复资格", exact: true })).toHaveCount(0);
  await expect(treeRecoveries(page).getByRole("button", { name: "校验并恢复目录批次", exact: true })).toHaveCount(0);
});

for (const [taskState, batchState, taskText, batchText] of [["failed", "failed", "失败", "失败"], ["interrupted", "interrupted", "已中断", "已中断"], ["failed", "partial", "失败", "部分失败"]]) {
  test(`foreign picker claim retains old job IDs but ${taskState} task / ${batchState} batch never imply local ownership`, async ({ page }) => {
    await seed(page, [{ ...original, active: true }], [{ ...treeOriginal, active: true }]);
    const jobId = await connect(page);
    await page.evaluate(({ jobId, taskState, batchState }) => {
      const state = (window as any).__recoveryTest;
      // Claiming while the other instance's native picker is open has not adopted the record IDs yet.
      state.records[0].jobId = jobId; state.records[0].state = taskState;
      state.treeRecords[0].jobId = jobId; state.treeRecords[0].state = batchState;
      state.tasks = [{ id: state.records[0].taskId, name: "retained.bin", path: "/remote/retained.bin", direction: "upload", state: taskState,
        bytes: 512, total: 1024, speed: 0, message: "原任务已结束，记录仍留在运行中的连接", residual: null, phaseProgress: null }];
      state.batch = { id: "retained-batch", name: "retained-tree", direction: "upload", state: batchState, version: 1,
        totalItems: 2, completed: 0, skipped: 0, failed: 1, bytes: 512, totalBytes: 4096, currentPath: null,
        message: "原批次已结束，另一个实例正在原目录选择器中认领", uncertainPath: null, residual: null, verified: false,
        recoverable: true, pauseState: "running", phase: "transferring", sealed: true, recoveryId: state.treeRecords[0].id, phaseProgress: null };
    }, { jobId, taskState, batchState });
    await fileTransfers(page);
    await expect(files(page).getByRole("listitem", { name: `retained.bin ${taskText}`, exact: true })).toBeVisible();
    await expect(files(page).getByRole("region", { name: "当前目录批次", exact: true })).toContainText(batchText);
    await openRecoveries(page);
    await expect(recoveries(page)).toContainText("此记录有活动任务或已被认领");
    await expect(treeRecoveries(page)).toContainText("此目录记录有活动任务或已被认领");
    await expect(files(page)).not.toContainText("当前连接仍拥有");
    await expect(recoveries(page).getByRole("button", { name: "校验并续传", exact: true })).toHaveCount(0);
    await expect(treeRecoveries(page).getByRole("button", { name: "校验并恢复目录批次", exact: true })).toHaveCount(0);
    for (const command of ["sftp_recover", "sftp_recover_batch", "sftp_recovery_abandon", "sftp_tree_recovery_abandon"]) expect(await sshCalls(page, command)).toHaveLength(0);
  });
}
