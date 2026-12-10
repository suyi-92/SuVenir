import { fileMore, fileAction, fileTree, fileRow, fileTransfers, fileBrowse, fileActionAvailable, fileOptionDialog } from "./sftp-explorer-fixture";
import { setConnectionPanelOpen } from "./ssh-fixture";
import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, sshCalls } from "./ssh-fixture";

const first = { id: "files-one", name: "文件主机一", address: "192.0.2.12", port: 22, user: "tester", group: "测试", note: "" };
const second = { ...first, id: "files-two", name: "文件主机二", address: "192.0.2.13" };
const entry = (name: string, kind = "file") => ({ name, kind, size: 123, modified: 1_700_000_000, permissions: 0o100644 });
const task = (id: string, state: string, overrides = {}) => ({ id, state, name: `${id}.bin`, path: `/home/remote/${id}.bin`, direction: "upload", bytes: 64, total: 128, speed: 32, message: "", residual: null, destinationLabel: null, phaseProgress: null, ...overrides });
const batch = (id: string, state = "transferring", overrides = {}) => ({ id, state, name: `${id}-tree`, direction: "upload", version: 1, totalItems: 130, completed: 3, skipped: 2, failed: 1, bytes: 384, totalBytes: 16_384, currentPath: "/root/.hidden/file.bin", message: "合成目录批次", uncertainPath: null, residual: null, verified: false, recoverable: true, pauseState: "running", phase: "transferring", sealed: true, recoveryId: "recovery-" + id, phaseProgress: null, ...overrides });
const batchEntry = (index: number, state = "completed", prefix = "tree") => ({ index, path: `/root/${prefix}/file-${index}.bin`, kind: "file", state, bytes: 128, total: 128, message: "", residual: null });

for (const direction of ["upload", "download"]) test(`${direction}: phase-only updates reach file, directory and background views without inflating transfer bytes`, async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id);
  const initial = { stage: "baseline", role: "source", path: "/phase-source", done: 512, total: 2048, checksDone: 2, checksTotal: 5 };
  await page.evaluate(({ id, task, batch }) => { const state = (window as any).__sftpTest; state.tasks[id] = [task]; state.batches[id] = batch; }, {
    id, task: task("phase", "verifying", { direction, phaseProgress: initial }), batch: batch("phase-tree", "queued", { direction, phase: "preflight", phaseProgress: initial }),
  });
  const row = dialog(page).getByRole("listitem", { name: "phase.bin 正在完整校验", exact: true });
  await fileTransfers(page);
  const tree = dialog(page).getByRole("region", { name: "当前目录批次", exact: true });
  for (const scope of [row, tree]) {
    await expect(scope.getByRole("group", { name: "当前阶段进度", exact: true })).toContainText("512 B / 2 KiB");
    await expect(scope).toContainText("已检查 2 / 5 项");
  }
  // Keep state, transfer bytes, message and directory version identical.
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.tasks[id][0].phaseProgress.done = 1024; state.batches[id].phaseProgress.done = 1024; }, id);
  for (const scope of [row, tree]) await expect(scope.getByRole("group", { name: "当前阶段进度", exact: true })).toContainText("1 KiB / 2 KiB");
  await expect(row).toContainText("传输量：64 B / 128 B"); await expect(tree).toContainText("传输量：384 B / 16 KiB");
  const phases = [
    ["preflight", "source", "完整校验源文件"], ["preflight", "completedTarget", "完整校验已完成目标"], ["preflight", "oldPrefix", "校验可信旧前缀"],
    ["prefixCopy", "oldPrefix", "复制并核实旧前缀"], ["verify", "temporary", "完整回读新临时文件"], ["sourceRecheck", "source", "发布前重新核实源文件"],
    ["saving", "metadata", "保存恢复资料"], ["publishing", "metadata", "确认发布结果"],
  ];
  for (const [stage, role, text] of phases) {
    await page.evaluate(({ id, stage, role }) => {
      const state = (window as any).__sftpTest, phase = { stage, role, path: "/phase-current", done: 1024, total: stage === "saving" || stage === "publishing" ? null : 2048, checksDone: null, checksTotal: null };
      state.tasks[id][0].phaseProgress = phase; state.batches[id].phaseProgress = phase;
    }, { id, stage, role });
    for (const scope of [row, tree]) await expect(scope.getByRole("group", { name: "当前阶段进度", exact: true })).toContainText(`正在${text}`);
  }
  for (const scope of [row, tree]) {
    await expect(scope.getByRole("group", { name: "当前阶段进度", exact: true })).toContainText("等待结果");
    await expect(scope.getByRole("group", { name: "当前阶段进度", exact: true })).not.toContainText("本阶段已处理");
  }
  await dialog(page).getByRole("button", { name: "收起文件侧栏", exact: true }).click();
  await chooseApplicationAction(page, "文件");
  await select(page, second.name);
  const work = dialog(page).getByRole("region", { name: "其他文件主机" });
  await expect(work.getByText(/正在确认发布结果 · 等待结果/u).first()).toBeVisible();
  await expect(work.getByText(/传输量 64 \/ 128 字节/u)).toBeVisible();
  await work.getByRole("button", { name: `查看 ${first.name} 的传输`, exact: true }).click();
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.tasks[id][0].state = "paused"; state.batches[id].state = "paused"; state.batches[id].pauseState = "paused"; }, id);
  const pausedRow = dialog(page).getByRole("listitem", { name: "phase.bin 已暂停", exact: true });
  for (const scope of [pausedRow, tree]) {
    await expect(scope.getByRole("group", { name: "当前阶段进度", exact: true })).toContainText("已暂停 · 阶段：确认发布结果");
    await expect(scope.getByRole("group", { name: "当前阶段进度", exact: true })).not.toContainText("正在");
  }
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.tasks[id][0].state = "failed"; state.tasks[id][0].phaseProgress = null; state.batches[id].state = "failed"; state.batches[id].phaseProgress = null; }, id);
  await expect(dialog(page).getByRole("group", { name: "当前阶段进度", exact: true })).toHaveCount(0);
});

test("malformed native phase progress preserves the last valid view and reports a polling fault", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id);
  const phaseProgress = { stage: "verify", role: "temporary", path: "/part", done: 512, total: 2048, checksDone: null, checksTotal: null };
  await page.evaluate(({ id, task, batch }) => { const state = (window as any).__sftpTest; state.tasks[id] = [task]; state.batches[id] = batch; }, {
    id, task: task("valid-phase", "verifying", { phaseProgress }), batch: batch("valid-tree", "queued", { phaseProgress }),
  });
  await fileTransfers(page);
  const row = dialog(page).getByRole("listitem", { name: "valid-phase.bin 正在完整校验", exact: true });
  await expect(row).toContainText("512 B / 2 KiB");
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.tasks[id][0].phaseProgress.done = -1; state.batches[id].phaseProgress.stage = "invented"; }, id);
  await expect(dialog(page)).toContainText("任务阶段进度无效"); await expect(dialog(page)).toContainText("目录批次摘要无效");
  await expect(row).toContainText("512 B / 2 KiB");
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.tasks[id][0].phaseProgress.done = 1024; state.batches[id].phaseProgress.stage = "verify"; }, id);
  await expect(row).toContainText("1 KiB / 2 KiB");
  await expect(dialog(page)).not.toContainText("任务阶段进度无效"); await expect(dialog(page)).not.toContainText("目录批次摘要无效");
});

async function seed(page: Page, hosts = [first, second]) {
  await installSshMock(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    const state = { tasks: {} as Record<string, any[]>, operations: {} as Record<string, any[]>, hold: false, pending: [] as Array<() => void>, inflight: 0, maximum: 0, sequence: 0, pageSize: 16, cursorTokens: [] as number[],
      batches: {} as Record<string, any>, batchEntries: {} as Record<string, any[]>, holdStatus: false, pendingStatus: [] as Array<() => void>, statusInflight: 0, failStatus: false,
      holdPages: false, pendingPages: [] as Array<() => void>, pageInflight: 0, failPages: false,
      failBatchStart: false, holdBatchStart: false, pendingBatchStart: [] as Array<() => void>, releasedJobs: [] as string[], failAcknowledge: false,
      sharedAuth: [] as object[] };
    (window as any).__sftpTest = state;
    runtime.invoke = async (command: string, args: any = {}) => {
      const result = await previous(command, args);
      if (command === "ssh_shared_auth_state") return structuredClone(state.sharedAuth);
      if (command === "sftp_claim_drop") return { files: 1, folders: 1 };
      if (command === "sftp_tasks") {
        state.inflight++; state.maximum = Math.max(state.maximum, state.inflight);
        try {
          if (state.hold) await new Promise<void>(resolve => state.pending.push(resolve));
          const items = [...(state.tasks[args.jobId] ?? []).map(value => ({ task: value })), ...(state.operations[args.jobId] ?? []).map(value => ({ operation: value }))];
          const cursor = args.cursor === 0 ? 0 : state.cursorTokens.length ? state.cursorTokens.indexOf(args.cursor) + 1 : args.cursor - 10_000;
          if (args.cursor !== 0 && state.cursorTokens.length && cursor === 0) throw new Error("Unknown opaque cursor");
          const end = Math.min(items.length, cursor + state.pageSize);
          const page = items.slice(cursor, end);
          return structuredClone({ tasks: page.filter(item => item.task).map(item => item.task), operations: page.filter(item => item.operation).map(item => item.operation), pauseState: "running", next: end < items.length ? state.cursorTokens.length ? state.cursorTokens[end - 1] : 10_000 + end : null });
        } finally { state.inflight--; }
      }
      if (command === "sftp_batch_status") {
        state.statusInflight++;
        try {
          if (state.holdStatus) await new Promise<void>(resolve => state.pendingStatus.push(resolve));
          if (state.failStatus) throw new Error("合成批次最终状态读取失败");
          return { batch: state.batches[args.jobId] ? structuredClone(state.batches[args.jobId]) : null };
        } finally { state.statusInflight--; }
      }
      if (command === "sftp_batch_entries") {
        state.pageInflight++;
        try {
          const current = state.batches[args.jobId];
          if (!current || current.id !== args.batchId) throw new Error("目录批次已变化");
          const entries = state.batchEntries[args.jobId] ?? [];
          let end = args.cursor; let bytes = 0;
          while (end < entries.length && end < args.cursor + 64) {
            const size = new TextEncoder().encode(JSON.stringify(entries[end])).length;
            if (end > args.cursor && bytes + size > 64 * 1024) break;
            bytes += size; end++;
          }
          const response = structuredClone({ batchId: current.id, version: current.version, entries: entries.slice(args.cursor, end), next: end < entries.length ? end : null });
          if (state.holdPages) await new Promise<void>(resolve => state.pendingPages.push(resolve));
          if (state.failPages) throw new Error("合成批次明细读取失败");
          return response;
        } finally { state.pageInflight--; }
      }
      if (command === "sftp_acknowledge_batch") {
        if (state.releasedJobs.includes(args.jobId)) throw new Error("SFTP_BATCH_RELEASED: 此连接的目录批次快照已释放");
        if (state.failAcknowledge) throw new Error("合成核实请求失败");
        const current = state.batches[args.jobId];
        if (!current || current.id !== args.batchId) throw new Error("待核实目录批次已变化");
        current.verified = true; current.version++;
      }
      if (["sftp_upload_directories", "sftp_download_tree"].includes(command) && state.failBatchStart) throw new Error("服务器能力不足，目录批次未开始");
      if (["sftp_upload_directories", "sftp_download_tree"].includes(command) && state.holdBatchStart) await new Promise<void>(resolve => state.pendingBatchStart.push(resolve));
      if (command === "sftp_action" && ["mkdir", "rename", "remove"].includes(args.action.type)) {
        (window as any).__sshTest.emit(args.jobId, { type: "sftp", sequence: ++state.sequence, event: { type: "operation", requestId: args.action.requestId, path: args.action.path, outcome: "completed", message: "操作完成" } });
      }
      return result;
    };
  });
  await page.goto("/");
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), hosts);
  await page.reload(); await chooseApplicationAction(page, "文件");
}
const dialog = (page: Page) => page.getByRole("complementary", { name: "文件", exact: true });
async function select(page: Page, name: string) { await dialog(page).getByRole("combobox", { name: "文件主机", exact: true }).click(); await page.getByRole("option", { name, exact: true }).click(); }
async function connect(page: Page, name = first.name) {
  await select(page, name); await dialog(page).getByRole("button", { name: "连接", exact: true }).click();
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
async function tasks(page: Page, jobId: string, values: any[]) { if(await dialog(page).isVisible()) await fileTransfers(page); await page.evaluate(({ jobId, values }) => { (window as any).__sftpTest.tasks[jobId] = values; }, { jobId, values }); }

test("files expose other hosts' transfers and keep idle connections in the host picker", async ({ page }) => {
  await seed(page);
  const activeJob = await connect(page); await ready(page, activeJob);
  const idleJob = await connect(page, second.name); await ready(page, idleJob);
  await tasks(page, activeJob, [task("live", "transferring")]);
  const others = dialog(page).getByRole("region", { name: "其他文件主机" });
  await expect(others.getByText(/live\.bin.*传输量 64 \/ 128 字节/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "任务", exact: true })).toHaveCount(0);
  await expect(dialog(page).getByRole("combobox", { name: "文件主机", exact: true })).toContainText(second.name);
  await others.getByRole("button", { name: `查看 ${first.name} 的传输` }).press("Enter");
  await expect(dialog(page).getByRole("listitem", { name: "live.bin 传输中" })).toBeVisible();
  await expect(others).toHaveCount(0);
  const files = page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: "文件", exact: true });
  await dialog(page).getByRole("button", { name: "收起文件侧栏", exact: true }).click();
  await expect(files).toBeFocused();
  expect((await sshCalls(page, "tool_start")).map(call => call.args.request.jobId)).toEqual([activeJob, idleJob]);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});

test("file drops bind the highlighted remote directory and report both halves of mixed selections", async ({page}) => {
  await seed(page);
  const jobId = await connect(page); await ready(page, jobId);
  await directory(page, jobId, [entry("child", "directory"), entry("note.txt")]);
  const folder = fileRow(page, "child");
  const send = async (phase: string, id: number, target: typeof folder) => {
    await target.evaluate((node, input) => {
      const box = node.getBoundingClientRect();
      const mock = (window as any).__sshTest;
      const sub = mock.calls.findLast((call: any) => call.command === "plugin:event|listen" && call.args.event === "sftp-native-drag");
      mock.dispatchEvent(sub.args.handler, { ...input, x: (box.x + box.width / 2) * devicePixelRatio, y: (box.y + box.height / 2) * devicePixelRatio });
    }, {phase, id});
  };
  await send("enter", 1, folder);
  await expect(folder).toHaveAttribute("data-drop-active", "true");
  await send("drop", 1, folder);
  await expect(dialog(page)).toContainText("1 个文件已入队；1 个目录已提交");
  expect((await sshCalls(page, "sftp_upload")).at(-1)?.args).toMatchObject({jobId, directory:"/home/remote/child", dropId:1});
  expect((await sshCalls(page, "sftp_upload_directories")).at(-1)?.args).toMatchObject({jobId, directory:"/home/remote/child", dropId:1});
  await send("enter", 2, fileRow(page, "note.txt"));
  await expect(page.locator("[data-sftp-root]")).toHaveAttribute("data-drop-active", "true");
  await send("leave", 2, folder);
  await send("drop", 2, folder);
  await page.evaluate(() => { (window as any).__sftpTest.failBatchStart = true; });
  const note = fileRow(page, "note.txt");
  await send("enter", 4, note);
  await send("drop", 4, note);
  await expect(dialog(page)).toContainText("1 个文件已入队；1 个目录未提交");
  expect((await sshCalls(page, "sftp_upload")).at(-1)?.args).toMatchObject({jobId, directory:"/home/remote", dropId:4});
  await send("enter", 3, folder);
  await dialog(page).getByRole("button", {name:"收起文件侧栏"}).click();
  await chooseApplicationAction(page, "文件");
  await select(page, second.name);
  await send("drop", 3, dialog(page).getByRole("combobox", { name: "文件主机" }));
  expect(await sshCalls(page, "sftp_claim_drop")).toHaveLength(2);
});
async function setBatch(page: Page, jobId: string, value: any, entries: any[] = []) {
  if(await dialog(page).isVisible()) await fileTransfers(page);
  await page.evaluate(({ jobId, value, entries }) => { const state = (window as any).__sftpTest; state.batches[jobId] = value; state.batchEntries[jobId] = entries; }, { jobId, value, entries });
}

test("file confirmation ignores background clicks while explicit cancellation sends no mutation", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, [entry("保留文件.txt")]);
  const files = dialog(page); await fileRow(page,"保留文件.txt").click({modifiers:["Control"]});
  await fileAction(page,"删除所选条目");
  const modal = page.getByRole("dialog", { name: "确认删除远端条目", exact: true }); await expect(modal).toBeVisible();
  const browse = page.getByText("浏览全部主机", { exact: true });
  await expect(browse).toBeDisabled();
  await browse.evaluate(button => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "T", ctrlKey: true, shiftKey: true, bubbles: true }));
  });
  await expect(page.locator(".workbench")).toHaveAttribute("data-sidebar", "sftp");
  expect(await page.evaluate(() => !!document.elementFromPoint(8, 8)?.closest(".sk-dialog-overlay"))).toBe(true);
  await page.mouse.click(8, 8); await expect(modal).toHaveAttribute("data-state", "open");
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
  await modal.getByRole("button", { name: "取消", exact: true }).click(); await expect(modal).toHaveCount(0);
  await expect(fileRow(page,"保留文件.txt")).toHaveAttribute("aria-selected","true");
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});

test("SFTP waits for negotiation, passes raw special paths and keeps polling while hidden", async ({ page }) => {
  await seed(page); const id = await connect(page);
  expect((await sshCalls(page, "tool_start")).at(-1)!.args.request).toMatchObject({ sftp: true, sftpTarget: { hostId: first.id, label: first.name }, command: "", forward: null, timeoutMs: null });
  await expect(dialog(page).getByText("正在连接", { exact: true })).toBeVisible();
  await expect(fileTree(page)).toHaveCount(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
  await ready(page, id); const special = "中文 'double\" back\\slash\n.bin";
  await directory(page, id, [entry(special), entry(".hidden"), entry("child", "directory")]);
  await expect(dialog(page).getByText("中文 'double\" back\\\\slash\\n.bin", { exact: true })).toBeVisible();
  await expect(dialog(page).getByText(".hidden", { exact: true })).toHaveCount(0);
  await fileMore(page,"显示隐藏文件");
  await expect(dialog(page).getByText(".hidden", { exact: true })).toBeVisible();
  await fileRow(page,"中文 'double\" back\\\\slash\\n.bin").click({modifiers:["Control"]});
  await fileAction(page,"下载所选文件");
  expect((await sshCalls(page, "sftp_download")).at(-1)!.args).toEqual({ jobId: id, paths: [`/home/remote/${special}`] });
  await fileAction(page,"上传文件","directory");
  expect((await sshCalls(page, "sftp_upload")).at(-1)!.args).toEqual({ jobId: id, directory: "/home/remote" });
  const before = (await sshCalls(page, "sftp_tasks")).length;
  await dialog(page).getByRole("button", { name: "收起文件侧栏" }).click();
  await tasks(page, id, [task("hidden-transfer", "transferring")]);
  await expect.poll(async () => (await sshCalls(page, "sftp_tasks")).length).toBeGreaterThan(before);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await chooseApplicationAction(page, "文件 · 1"); await fileTransfers(page);
  await expect(dialog(page).getByText("↑ 上传 hidden-transfer.bin", { exact: true })).toBeVisible();
  await dialog(page).screenshot({ path: ".local/sftp-files/frontend-window.png" });
  expect((await sshCalls(page, "tool_ack")).map(call => call.args.sequence)).toEqual(expect.arrayContaining([10, 11]));
});

test("hiding files clears only selections that become invisible", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page,id);
  await directory(page,id,[entry("visible.bin"), entry(".hidden-one"), entry(".hidden-two")]);
  await fileMore(page,"显示隐藏文件");
  for (const name of ["visible.bin",".hidden-one",".hidden-two"]) await fileRow(page,name).click({ modifiers:["Control"] });
  await fileMore(page,"隐藏以点开头的文件");
  await expect(fileRow(page,"visible.bin")).toHaveAttribute("aria-selected","true");
  await fileAction(page,"删除所选条目");
  const modal = page.getByRole("dialog",{name:"确认删除远端条目"});
  await expect(modal.getByRole("listitem")).toHaveText(["/home/remote/visible.bin"]);
  await modal.getByRole("button",{name:"取消"}).click();
  await fileMore(page,"显示隐藏文件");
  for (const name of [".hidden-one",".hidden-two"]) await expect(fileRow(page,name)).toHaveAttribute("aria-selected","false");
});

test("file sidebar offers the absolute path, hidden-only contents, upload and an empty transfer queue", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page);
  const sidebar = dialog(page);
  const upload = sidebar.getByRole("button", { name: "上传文件", exact: true });
  const queue = sidebar.getByRole("button", { name: "传输队列", exact: true });
  await expect(upload).toBeDisabled();
  await queue.click();
  await expect(sidebar.getByText("当前没有文件传输。", { exact: true })).toBeVisible();
  await fileBrowse(page);

  const id = await connect(page); await ready(page, id);
  await directory(page, id, [entry(".private")]);
  const tree = fileTree(page);
  await expect(fileRow(page, "仅有隐藏项 · 显示隐藏文件")).toBeVisible();
  await expect(fileRow(page, "目录为空")).toHaveCount(0);
  await tree.press("Enter");
  await expect(fileRow(page, ".private")).toBeVisible();
  await upload.click();
  expect((await sshCalls(page, "sftp_upload")).at(-1)!.args).toEqual({ jobId: id, directory: "/home/remote" });

  const edit = sidebar.getByRole("button", { name: "编辑远端路径", exact: true });
  const path = sidebar.getByRole("combobox", { name: "编辑远端路径", exact: true });
  await edit.click();
  await expect(path).toBeFocused();
  await expect(path).toHaveValue("/home/remote");
  await path.fill("/discard");
  await queue.click();
  await expect(sidebar.getByText("普通文件队列空闲", { exact: true })).toBeVisible();
  await fileBrowse(page);
  await expect(path).toHaveValue("/discard");
  await path.press("Escape");
  await expect(edit).toBeFocused();
  await expect(sidebar).toBeVisible();
  await expect(sidebar.locator("[data-sftp-root]")).toHaveText("/home/remote");

  await edit.press("Enter");
  await path.fill("/literal path ");
  await path.press("Enter");
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action).toMatchObject({ type: "list", path: "/literal path " });
  await directory(page, id, [], false, "/literal path ");
  await expect(fileRow(page, "目录为空")).toBeVisible();
  await sidebar.getByRole("button", { name: "前往父目录", exact: true }).click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action).toMatchObject({ type: "list", path: "/" });
  await directory(page, id, [], false, "/");
  await expect(sidebar.getByRole("button", { name: "前往父目录", exact: true })).toBeDisabled();
});

test("path completions use cached directories without listing on keystrokes", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page); const id = await connect(page); await ready(page, id);
  await directory(page, id, [entry("config", "directory")]);
  await fileRow(page, "config").getByRole("button", { name: "展开 config", exact: true }).click();
  await directory(page, id, [entry("perms", "directory"), entry("pe.txt"), entry(".private", "directory")], false, "/home/remote/config");
  await expect(fileRow(page, "perms")).toBeVisible();

  const listsBeforeEditing = (await sshCalls(page, "sftp_action")).length;
  const sidebar = dialog(page);
  await sidebar.getByRole("button", { name: "编辑远端路径", exact: true }).click();
  const path = sidebar.getByRole("combobox", { name: "编辑远端路径", exact: true });
  await path.fill("/home/remote/config/");
  const candidates = page.getByRole("listbox", { name: "编辑远端路径候选", exact: true });
  await expect(candidates.getByRole("option")).toHaveText(["/home/remote/config/perms"]);
  await path.fill("/unread/");
  await expect(candidates.getByRole("option")).toHaveCount(0);
  expect(await sshCalls(page, "sftp_action")).toHaveLength(listsBeforeEditing);

  await path.fill("/home/remote/config/pe");
  await path.press("ArrowDown");
  await path.press("Enter");
  await expect(path).toHaveValue("/home/remote/config/perms");
  expect(await sshCalls(page, "sftp_action")).toHaveLength(listsBeforeEditing);
  await path.press("Enter");
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action)
    .toMatchObject({ type: "list", path: "/home/remote/config/perms" });
});

test("file transfer limit applies to the selected connection and resets on new connections", async ({ page }) => {
  await seed(page);
  const one = await connect(page); await ready(page, one); await directory(page, one, []);
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    (window as any).__limits = [];
    runtime.invoke = (command: string, args: unknown) => {
      if (command !== "sftp_transfer_limit") return invoke(command, args);
      (window as any).__limits.push(args);
      return Promise.resolve();
    };
  });
  const options = page.getByRole("dialog", { name: "复制阶段限速", exact: true });
  const rate = options.getByRole("textbox", { name: "每秒复制上限（MiB）", exact: true });
  const apply = options.getByRole("button", { name: "应用限速", exact: true });
  const read = () => page.evaluate(() => (window as any).__limits);
  await fileMore(page, "复制阶段限速");
  await expect(rate).toHaveValue("0");
  await rate.fill("257");
  await expect(apply).toBeDisabled();
  await rate.fill("8");
  await apply.click();
  await expect(options.getByRole("status")).toHaveText("当前复制上限 8 MiB/s");
  expect(await read()).toEqual([{ jobId: one, mibPerSecond: 8 }]);
  await page.keyboard.press("Escape");

  const two = await connect(page, second.name); await ready(page, two); await directory(page, two, []);
  await fileMore(page, "复制阶段限速");
  await expect(rate).toHaveValue("0");
  await page.keyboard.press("Escape");
  await select(page, first.name);
  await fileMore(page, "复制阶段限速");
  await expect(rate).toHaveValue("8");
  await rate.fill("0");
  await apply.click();
  await expect(options.getByRole("status")).toHaveText("当前复制阶段不限速");
  expect(await read()).toEqual([{ jobId: one, mibPerSecond: 8 }, { jobId: one, mibPerSecond: 0 }]);
});

test("remote directory bookmarks survive reload, stay with their host, and only navigate", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page);
  const path = "/home/remote/project ";
  const firstJob = await connect(page); await ready(page, firstJob, path);
  await directory(page, firstJob, [], false, path);
  const open = () => dialog(page).getByRole("button", { name: "远端目录书签", exact: true }).click();
  const bookmarks = page.getByRole("dialog", { name: "远端目录书签", exact: true });
  await open();
  const listed = (await sshCalls(page, "sftp_action")).length;
  await bookmarks.getByRole("button", { name: "收藏当前目录", exact: true }).click();
  await expect(bookmarks.getByRole("button", { name: "当前目录已加书签", exact: true })).toBeDisabled();
  expect(await sshCalls(page, "sftp_action")).toHaveLength(listed);
  await bookmarks.getByRole("button", { name: "关闭远端目录书签", exact: true }).click();

  const secondJob = await connect(page, second.name); await ready(page, secondJob);
  await directory(page, secondJob, []);
  await open();
  await expect(bookmarks).toContainText("此主机暂无目录书签。");
  await page.reload();
  await chooseApplicationAction(page, "文件");
  const reconnected = await connect(page); await ready(page, reconnected); await directory(page, reconnected, []);
  await open();
  await bookmarks.getByRole("button", { name: /前往书签 .*project/u }).click();
  const action = (await sshCalls(page, "sftp_action")).at(-1)!;
  expect(action.args).toMatchObject({ jobId: reconnected, action: { type: "list", path } });
  expect(await sshCalls(page, "sftp_upload")).toHaveLength(0);
  await directory(page, reconnected, [], false, path);
  await open();
  await bookmarks.getByRole("button", { name: /移除书签 .*project/u }).click();
  await expect(bookmarks).toContainText("此主机暂无目录书签。");
});

test("wide file workspace retains its scoped grant and verifies keyboard and drag transfer destinations", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page); const jobId = await connect(page); await ready(page, jobId);
  const entries = [entry("assets", "directory"), entry("config", "directory"), entry("remote.bin")];
  await directory(page, jobId, entries);
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    (window as any).__wideWorkspace = [];
    runtime.invoke = (command: string, args: unknown) => {
      if (!command.startsWith("sftp_workspace_")) return previous(command, args);
      (window as any).__wideWorkspace.push({ command, args });
      return Promise.resolve(command === "sftp_workspace_pick" ? {
        grantId: "wide-grant", revision: 1, atRoot: true, limited: false, skipped: 0, pathLabel: "C:/fixture/workspace",
        entries: [{ name: "local.bin", kind: "file" }, { name: "second.bin", kind: "file" }],
      } : undefined);
    };
  });
  const observed = (command: string) => page.evaluate(command => (window as any).__wideWorkspace.filter((call: any) => call.command === command).map((call: any) => call.args), command);
  const sidebar = dialog(page);
  const local = sidebar.getByRole("region", { name: "本地文件", exact: true });
  const launch = sidebar.getByRole("button", { name: "打开文件工作台", exact: true });
  const uploadTarget = local.locator('[aria-label="上传目标目录"]');

  await launch.click();
  expect((await sidebar.boundingBox())!.width).toBeGreaterThan(800);
  expect(Math.abs((await local.boundingBox())!.y - (await sidebar.getByRole("region", { name: "远端文件", exact: true }).boundingBox())!.y)).toBeLessThan(2);
  await expect(sidebar.getByRole("region", { name: "当前连接传输任务", exact: true })).toBeVisible();
  await expect(page.getByRole("separator", { name: "调整侧栏宽度", exact: true })).toHaveCount(0);
  expect(await observed("sftp_workspace_pick")).toHaveLength(0);
  expect(await observed("sftp_workspace_upload")).toHaveLength(0);
  expect(await observed("sftp_workspace_download")).toHaveLength(0);
  await local.getByRole("button", { name: "授权本地根目录", exact: true }).click();
  await expect(uploadTarget).toHaveText("/home/remote");
  await fileRow(page, "assets").click();
  await sidebar.getByRole("button", { name: "设为上传目标", exact: true }).click();
  await expect(uploadTarget).toHaveText("/home/remote/assets");
  await local.getByRole("button", { name: "选择本地文件 local.bin", exact: true }).click();
  await local.getByRole("button", { name: /上传所选本地文件/u }).press("Control+Shift+Enter");
  await expect.poll(() => observed("sftp_workspace_upload")).toEqual([
    { jobId, grantId: "wide-grant", revision: 1, directory: "/home/remote/assets", names: ["local.bin"] },
  ]);

  await sidebar.getByRole("button", { name: "返回终端工作台", exact: true }).click();
  await expect(local).toContainText("C:/fixture/workspace");
  await launch.click();
  await expect(uploadTarget).toHaveText("/home/remote/assets");
  expect(await observed("sftp_workspace_release")).toHaveLength(0);
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  const queue = sidebar.getByRole("button", { name: "传输队列", exact: true });
  await queue.click();
  await expect(fileTree(page)).toBeVisible();
  await expect(queue).toHaveAttribute("aria-expanded", "false");
  await queue.click();

  const file = local.getByRole("button", { name: "选择本地文件 second.bin", exact: true });
  await file.locator("..").dragTo(fileRow(page, "config"));
  await expect.poll(() => observed("sftp_workspace_upload")).toHaveLength(2);
  expect((await observed("sftp_workspace_upload")).at(-1)).toEqual({
    jobId, grantId: "wide-grant", revision: 1, directory: "/home/remote/config", names: ["second.bin"],
  });
  await fileRow(page, "remote.bin").dragTo(local.getByRole("heading", { name: "本地文件", exact: true }));
  await expect.poll(() => observed("sftp_workspace_download")).toEqual([
    { jobId, grantId: "wide-grant", revision: 1, paths: ["/home/remote/remote.bin"], recoverable: true },
  ]);

  await sidebar.getByRole("button", { name: "刷新目录", exact: true }).click();
  const requestId = (await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "list").at(-1)!.args.action.requestId;
  await metadata(page, jobId, { type: "directory", requestId, path: "/home/remote", entries, more: false, append: false }, 12);
  await expect(fileRow(page, "assets")).toBeVisible();
  await expect(local.getByRole("button", { name: /上传所选本地文件/u })).toBeDisabled();
  await local.getByRole("button", { name: "使用当前远端目录", exact: true }).click();
  await expect(uploadTarget).toHaveText("/home/remote");
  await expect(local.getByRole("button", { name: /上传所选本地文件/u })).toBeEnabled();

  await page.setViewportSize({ width: 480, height: 620 });
  await expect.poll(async () => Math.round((await local.boundingBox())!.y)).toBeLessThan(
    Math.round((await sidebar.getByRole("region", { name: "远端文件", exact: true }).boundingBox())!.y));
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("remote file copy requires an explicit destination among verified directory snapshots", async ({ page }) => {
  await seed(page);
  const source = await connect(page); await ready(page, source);
  await directory(page, source, [entry("archive", "directory"), entry("unread", "directory"), entry("remote.bin")]);
  const target = await connect(page, second.name); await ready(page, target, "/srv/releases");
  await directory(page, target, [], false, "/srv/releases");
  await select(page, first.name);
  await dialog(page).getByRole("button", { name: "打开文件工作台", exact: true }).click();
  await fileRow(page, "archive").dblclick();
  await expect.poll(async () => (await sshCalls(page, "sftp_action")).some(call => call.args.jobId === source &&
    call.args.action.type === "list" && call.args.action.path === "/home/remote/archive")).toBe(true);
  const requestId = (await sshCalls(page, "sftp_action")).filter(call => call.args.jobId === source &&
    call.args.action.type === "list" && call.args.action.path === "/home/remote/archive").at(-1)!.args.action.requestId;
  await metadata(page, source, { type: "directory", requestId, path: "/home/remote/archive", entries: [], more: false, append: false }, 12);

  await fileRow(page, "remote.bin").click();
  const openCopy = dialog(page).getByRole("button", { name: "复制到远端目录…", exact: true });
  const copy = page.getByRole("dialog", { name: "复制到远端目录", exact: true });
  const submit = copy.getByRole("button", { name: "复制文件", exact: true });
  await openCopy.click();
  await expect(submit).toBeDisabled();
  await copy.getByRole("combobox", { name: "目标主机与目录", exact: true }).click();
  await expect(page.getByRole("option", { name: /\/home\/remote\/unread$/u })).toHaveCount(0);
  await page.getByRole("option", { name: /\/home\/remote\/archive$/u }).click();
  await copy.getByRole("button", { name: "取消", exact: true }).click();
  expect(await sshCalls(page, "sftp_copy_remote")).toHaveLength(0);

  await openCopy.click();
  await copy.getByRole("combobox", { name: "目标主机与目录", exact: true }).click();
  await page.getByRole("option", { name: /\/home\/remote\/archive$/u }).click();
  await submit.click();
  await expect.poll(async () => (await sshCalls(page, "sftp_copy_remote")).map(call => call.args)).toEqual([
    { jobId: source, destinationJobId: source, paths: ["/home/remote/remote.bin"], directory: "/home/remote/archive" },
  ]);
  await expect(dialog(page)).toContainText("远端复制已加入传输队列");
  await openCopy.click();
  await copy.getByRole("combobox", { name: "目标主机与目录", exact: true }).click();
  await page.getByRole("option", { name: /\/srv\/releases$/u }).click();
  await submit.click();
  await expect.poll(async () => (await sshCalls(page, "sftp_copy_remote")).at(-1)?.args).toEqual(
    { jobId: source, destinationJobId: target, paths: ["/home/remote/remote.bin"], directory: "/srv/releases" });
  await expect(dialog(page).getByRole("combobox", { name: "文件主机", exact: true })).toContainText(first.name);
});

test("local and remote workspace transfers with a scoped grant and reauthorizes a paired bookmark", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page); const id = await connect(page); await ready(page, id);
  await directory(page, id, [entry("remote.bin")]);
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    (window as any).__workspaceCalls = [];
    runtime.invoke = (command: string, args: any) => {
      if (!command.startsWith("sftp_workspace_")) return invoke(command, args);
      (window as any).__workspaceCalls.push({ command, args });
      const base = { grantId: "scoped-local-grant", limited: false, skipped: 0 };
      if (command === "sftp_workspace_pick") return Promise.resolve({
        ...base, revision: 1, atRoot: true, pathLabel: "C:/fixture/workspace", entries: [{ name: "nested", kind: "directory" }],
      });
      if (command === "sftp_workspace_browse") return Promise.resolve({
        ...base, revision: 2, atRoot: false, pathLabel: "C:/fixture/workspace/nested", entries: [{ name: "local.bin", kind: "file" }],
      });
      return Promise.resolve();
    };
  });
  const workspaceCalls = () => page.evaluate(() => (window as any).__workspaceCalls);
  const local = page.getByRole("region", { name: "本地文件", exact: true });
  await fileMore(page, "本地与远端");
  await expect(local).toBeVisible();
  expect(await workspaceCalls()).toHaveLength(0);
  await local.getByRole("button", { name: "授权本地根目录", exact: true }).click();
  await expect(local.getByRole("button", { name: "本地父目录", exact: true })).toBeDisabled();
  await local.getByRole("button", { name: "打开本地目录 nested", exact: true }).click();
  await local.getByRole("button", { name: "选择本地文件 local.bin", exact: true }).click();
  await local.getByRole("button", { name: /上传所选本地文件/u }).click();
  expect((await workspaceCalls()).at(-1)).toEqual({ command: "sftp_workspace_upload", args: {
    jobId: id, grantId: "scoped-local-grant", revision: 2, directory: "/home/remote", names: ["local.bin"],
  } });
  await fileRow(page, "remote.bin").click();
  await fileAction(page, "下载到当前本地目录");
  expect((await workspaceCalls()).at(-1)).toEqual({ command: "sftp_workspace_download", args: {
    jobId: id, grantId: "scoped-local-grant", revision: 2, paths: ["/home/remote/remote.bin"], recoverable: true,
  } });

  const bookmarkButton = dialog(page).getByRole("button", { name: "远端目录书签", exact: true });
  const bookmarks = page.getByRole("dialog", { name: "远端目录书签", exact: true });
  await bookmarkButton.click();
  await bookmarks.getByRole("button", { name: "收藏当前双栏位置", exact: true }).click();
  await expect(bookmarks.getByRole("button", { name: "当前双栏位置已加书签", exact: true })).toBeDisabled();
  await bookmarks.getByRole("button", { name: "关闭远端目录书签", exact: true }).click();
  await fileMore(page, "关闭本地文件面板");
  await expect(local).toHaveCount(0);
  await expect.poll(async () => (await workspaceCalls()).at(-1)?.command).toBe("sftp_workspace_release");
  const callsBeforeBookmark = (await workspaceCalls()).length;
  await bookmarkButton.click();
  await bookmarks.getByRole("button", { name: "前往书签 /home/remote", exact: true }).click();
  await expect(local).toContainText("C:/fixture/workspace/nested");
  await expect(local.getByRole("button", { name: "授权本地根目录", exact: true })).toBeVisible();
  expect(await workspaceCalls()).toHaveLength(callsBeforeBookmark);
  const serialized = await page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith("suterm.sftp.remote-bookmarks.v1:")).map(key => localStorage.getItem(key)).join(" "));
  expect(serialized).not.toContain("scoped-local-grant");
});

test("pending native pickers keep busy state with their own connection", async ({ page }) => {
  await seed(page); const one = await connect(page); await ready(page, one); await directory(page, one, []);
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const previous = runtime.invoke;
    (window as any).__uiHolds = [];
    runtime.invoke = (command: string, args: any) => command === "sftp_upload"
      ? new Promise(resolve => (window as any).__uiHolds.push({ jobId: args.jobId, resolve })) : previous(command, args);
  });
  const upload = () => fileAction(page,"上传文件","directory");
  await upload(); await fileActionAvailable(page,"上传文件",false,"directory");
  const two = await connect(page, second.name); await ready(page, two); await directory(page, two, []);
  await upload(); await fileActionAvailable(page,"上传文件",false,"directory");
  await select(page, first.name); await fileActionAvailable(page,"上传文件",false,"directory");
  await page.evaluate(id => (window as any).__uiHolds.find((value: any) => value.jobId === id).resolve(), one);
  await fileActionAvailable(page,"上传文件",true,"directory");
  await select(page, second.name); await fileActionAvailable(page,"上传文件",false,"directory");
  await expect(dialog(page).getByRole("button", { name: "刷新目录", exact: true })).toBeEnabled();
  await dialog(page).getByRole("button", { name: "刷新目录", exact: true }).click(); await directory(page, two, []);
  await fileActionAvailable(page,"上传文件",false,"directory");
  await page.evaluate(id => (window as any).__uiHolds.find((value: any) => value.jobId === id).resolve(), two);
  await fileActionAvailable(page,"上传文件",true,"directory");
});

test('host picker switches preserve a pending picker with its original job and directory',async({page})=>{
  await seed(page);const one=await connect(page);await ready(page,one);await directory(page,one,[]);
  await page.evaluate(()=>{const runtime=(window as any).__TAURI_INTERNALS__,previous=runtime.invoke;(window as any).__contextPickers=[];runtime.invoke=(command:string,args:any)=>command==='sftp_upload'?new Promise(resolve=>(window as any).__contextPickers.push({...args,resolve})):previous(command,args);});
  await fileAction(page,"上传文件","directory");await dialog(page).getByRole('button',{name:'收起文件侧栏'}).click();
  await chooseApplicationAction(page,"文件");
  const two=await connect(page,second.name);await ready(page,two);await directory(page,two,[]);await fileActionAvailable(page,"上传文件",true,"directory");
  await select(page, first.name);
  await expect(dialog(page).getByRole('combobox',{name:'文件主机',exact:true})).toContainText(first.name);await fileBrowse(page); await fileActionAvailable(page,"上传文件",false,"directory");
  const request=await page.evaluate(()=>(window as any).__contextPickers.map(({jobId,directory}:any)=>({jobId,directory})));expect(request).toEqual([{jobId:one,directory:'/home/remote'}]);
  await page.evaluate(()=>(window as any).__contextPickers[0].resolve());await fileActionAvailable(page,"上传文件",true,"directory");expect(await sshCalls(page,'tool_cancel')).toHaveLength(0);
});

test("editing a saved host leaves the active connection identity visible", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await page.evaluate(hosts => {
    const key = "suterm.hosts.v1"; const oldValue = localStorage.getItem(key); const newValue = JSON.stringify(hosts);
    localStorage.setItem(key, newValue); window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
  }, [{ ...first, name: "已改名主机", address: "192.0.2.99", user: "new-user" }, second]);
  const notice = dialog(page).getByText(/此连接仍使用原主机快照：/u);
  await expect(notice).toContainText(`${first.name} · ${first.user}@${first.address}:${first.port}`);
  await expect(notice).toContainText("主机设置已更改，重新连接后生效");
  await expect(dialog(page).getByRole("combobox", { name: "文件主机", exact: true })).toContainText("已改名主机");
  await fileAction(page,"上传文件","directory");
  expect((await sshCalls(page, "sftp_upload")).at(-1)!.args.jobId).toBe(id);
});

test("metadata generations and multiple hosts preserve exact target ownership", async ({ page }) => {
  await seed(page); const one = await connect(page); await ready(page, one);
  const oldRequest = await directory(page, one, [entry("old.bin")], true);
  await fileTree(page).focus(); await fileTree(page).press("End"); await fileRow(page,"加载更多条目").click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action.requestId).toBe(oldRequest);
  await directory(page, one, [entry("page-two.bin")]);
  await fileMore(page,"前往路径…"); await fileOptionDialog(page, "前往路径").getByRole("textbox", { name: "远端路径", exact: true }).fill("/new");
  await expect(page.locator("[data-sftp-root]")).toHaveText("/home/remote");
  await fileOptionDialog(page, "前往路径").getByRole("button", { name: "前往", exact: true }).click();
  await directory(page, one, [entry("new.bin")], false, "/new");
  await expect(dialog(page)).not.toContainText("尚未前往输入路径");
  await metadata(page, one, { type: "directory", requestId: oldRequest, path: "/home/remote", entries: [entry("late.bin")], more: false, append: true }, 12);
  await expect(dialog(page).getByText("late.bin", { exact: true })).toHaveCount(0);
  const two = await connect(page, second.name); await ready(page, two, "/second"); await directory(page, two, [entry("second.bin")], false, "/second");
  await expect(dialog(page).getByText("new.bin", { exact: true })).toHaveCount(0);
  await select(page, first.name); await expect(dialog(page).getByText("new.bin", { exact: true })).toBeVisible();
  await fileAction(page,"上传文件","directory");
  expect((await sshCalls(page, "sftp_upload")).at(-1)!.args).toEqual({ jobId: one, directory: "/new" });
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});

test("mutations confirm host and raw path, while links require explicit entry", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, [entry("quote'\n.bin"), entry("link", "symlink")]);
  await fileRow(page,"quote'\\n.bin").click({modifiers:["Control"]});
  await fileAction(page,"删除所选条目");
  const confirmation = page.getByRole("dialog", { name: "确认删除远端条目", exact: true });
  await expect(confirmation).toContainText(first.address); await expect(confirmation).toContainText("/home/remote");
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
  await confirmation.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(confirmation).not.toBeVisible();
  expect((await sshCalls(page, "sftp_action")).find(call => call.args.action.type === "remove")!.args.action.path).toBe("/home/remote/quote'\n.bin");
  await directory(page, id, [entry("link", "symlink")]);
  await fileRow(page,"link").dblclick();
  const link = page.getByRole("dialog", { name: "进入符号链接", exact: true });
  await expect(link).toContainText("解析后将显示");
  await link.getByRole("button", { name: "确认", exact: true }).click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action.path).toBe("/home/remote/link");
  await directory(page, id, [], false, "/resolved/actual");
  await expect(page.locator("[data-sftp-root]")).toHaveText("/resolved/actual");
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
  await expect(dialog(page).getByText("上次连接的任务记录", { exact: true })).toBeVisible();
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
  await metadata(page, id, { type: "ready", path: "/home/remote", hardlink: true, posixRename: true });
  const initialLists = (await sshCalls(page, "sftp_action")).filter(call => call.args.jobId === id && call.args.action.type === "list");
  expect(initialLists).toHaveLength(1);
  expect(initialLists[0].args.action).toMatchObject({ type: "list", path: "/home/remote", more: false });
  await directory(page, id, []); await fileTransfers(page);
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

test("upload retries reopen the native source picker after terminal handles are released", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await tasks(page, id, [task("upload-retry", "failed")]);
  const row = dialog(page).getByRole("listitem", { name: "upload-retry.bin 失败", exact: true });
  await expect(row).toBeVisible();
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, previous = runtime.invoke;
    (window as any).__uploadRetryPickers = [];
    runtime.invoke = async (command: string, args: any) => {
      const result = await previous(command, args);
      if (command === "sftp_upload_retry") await new Promise(resolve => (window as any).__uploadRetryPickers.push(resolve));
      return result;
    };
  });
  await row.getByRole("button", { name: "重试", exact: true }).click();
  await expect(row.getByRole("button", { name: "重试", exact: true })).toBeDisabled();
  expect((await sshCalls(page, "sftp_upload_retry")).at(-1)!.args).toEqual({ jobId: id, taskId: "upload-retry", name: null, overwrite: false });
  await page.evaluate(() => (window as any).__uploadRetryPickers.shift()());
  await expect(row.getByRole("button", { name: "改名后重试", exact: true })).toBeEnabled();
  await row.getByRole("button", { name: "改名后重试", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "改名后重试", exact: true });
  await rename.getByRole("textbox", { name: "新的远端名称", exact: true }).fill("renamed.bin");
  await rename.getByRole("button", { name: "确认", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "sftp_upload_retry")).length).toBe(2);
  expect((await sshCalls(page, "sftp_upload_retry")).at(-1)!.args).toEqual({ jobId: id, taskId: "upload-retry", name: "renamed.bin", overwrite: false });
  await page.evaluate(() => (window as any).__uploadRetryPickers.shift()());
  await expect(rename).toHaveCount(0);
  await row.getByRole("button", { name: "覆盖后重试", exact: true }).click();
  const overwrite = page.getByRole("dialog", { name: "确认覆盖目标文件", exact: true });
  await expect(overwrite).toContainText("/home/remote/upload-retry.bin");
  await overwrite.getByRole("button", { name: "确认覆盖", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "sftp_upload_retry")).length).toBe(3);
  expect((await sshCalls(page, "sftp_upload_retry")).at(-1)!.args).toEqual({ jobId: id, taskId: "upload-retry", name: null, overwrite: true });
  await page.evaluate(() => (window as any).__uploadRetryPickers.shift()());
  await expect(overwrite).toHaveCount(0);
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "retry")).toHaveLength(0);
});

test("raw protocol output is never decoded and active disconnect names affected tasks", async ({ page }) => {
  await seed(page); let id = await connect(page); await ready(page, id); await directory(page, id, []);
  await tasks(page, id, [task("active", "completing")]);
  await expect(dialog(page).getByText("正在完成", { exact: true })).toBeVisible();
  await fileMore(page, "断开当前主机");
  const stop = page.getByRole("dialog", { name: "断开文件连接", exact: true });
  await expect(stop).toContainText("active.bin"); expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await stop.getByRole("button", { name: "确认", exact: true }).click();
  await expect(dialog(page).getByRole("button",{name:"连接",exact:true})).toBeVisible();
  id = await connect(page); await ready(page, id); await directory(page, id, []);
  await emitSsh(page, id, { type: "output", stream: "stdout", sequence: 99, data: Array.from(new TextEncoder().encode("FILE_CONTENT_MUST_NOT_RENDER")) });
  await dialog(page).getByRole("button", { name: "连接中断，查看连接详情", exact: true }).press("Enter");
  await expect(fileOptionDialog(page, "连接选项")).toContainText("SFTP 协议数据进入了文本通道");
  await expect(fileOptionDialog(page, "连接选项")).not.toContainText("工具作业已取消");
  await expect(page.getByText("FILE_CONTENT_MUST_NOT_RENDER", { exact: false })).toHaveCount(0);
  expect((await sshCalls(page, "tool_ack")).some(call => call.args.sequence === 99)).toBeTruthy();
});

test("the final pull recovers a lost uncertain mutation and repeated cache pages do not duplicate it", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id);
  const oldList = await directory(page, id, []);
  await fileMore(page,"前往路径…"); await fileOptionDialog(page, "前往路径").getByRole("textbox", { name: "远端路径", exact: true }).fill("/new");
  await fileOptionDialog(page, "前往路径").getByRole("button", { name: "前往", exact: true }).click(); await directory(page, id, [], false, "/new");
  await metadata(page, id, { type: "operation", requestId: oldList, path: "/home/remote", outcome: "failed", message: "STALE_LIST_MUST_NOT_APPEAR" });
  await expect(dialog(page)).not.toContainText("STALE_LIST_MUST_NOT_APPEAR");
  await fileTransfers(page);
  const operation = { requestId: "lost-mutation", path: "/exact/中文\nname", outcome: "uncertain", message: "服务端回执丢失，请人工核实" };
  await page.evaluate(({ id, operation }) => { (window as any).__sftpTest.operations[id] = [operation]; }, { id, operation });
  await emitSsh(page, id, { type: "finished", reason: "timedOut", exitCode: 255, message: "请求超时，连接已清理" });
  await expect(dialog(page)).toContainText("结果未确定：/exact/中文\\nname：服务端回执丢失");
  await expect(dialog(page).getByText(/服务端回执丢失，请人工核实/u)).toHaveCount(1);
  await dialog(page).getByRole("button", { name: "连接超时，查看连接详情", exact: true }).press("Enter");
  await expect(fileOptionDialog(page, "连接选项")).toContainText("请求超时，连接已清理");
  await page.keyboard.press("Escape");
  await connect(page);
  await expect(dialog(page)).toContainText("结果未确定：/exact/中文\\nname：服务端回执丢失");
});

test("final metadata distinguishes acknowledged completion, failure and uncertainty", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await fileTransfers(page);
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
  await dialog(page).getByRole("button", { name: "连接中断，查看连接详情", exact: true }).press("Enter");
  await expect(fileOptionDialog(page, "连接选项")).toContainText("连接已结束");
});

test("closing the last terminal preserves file work and pagehide disposes its connection", async ({ page }) => {
  await seed(page);
  await setConnectionPanelOpen(page, true);
  await page.getByRole("button", { name: `打开 ${first.name} 终端`, exact: true }).click();
  await chooseApplicationAction(page, "文件");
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
  await chooseApplicationAction(page, "主机诊断");
  const check = page.getByRole("dialog", { name: "主机诊断", exact: true });
  await check.getByRole("combobox", { name: "检查主机", exact: true }).click();
  await page.getByRole("option", { name: second.name, exact: true }).click();
  await check.getByRole("button", { name: "开始检查", exact: true }).click();
  const checkId = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await emitSsh(page, id, { type: "prompt", id: "sftp-password", text: "SFTP password" });
  await emitSsh(page, checkId, { type: "prompt", id: "check-password", text: "Check password" });
  const authentication = page.getByRole("dialog", { name: "工具 SSH 认证", exact: true });
  await expect(authentication).toContainText("文件");
  await authentication.getByLabel("认证响应", { exact: true }).fill("files-only");
  await authentication.getByRole("button", { name: "提交响应", exact: true }).click();
  await expect(authentication).toContainText("Check password");
  await expect(authentication.getByLabel("认证响应", { exact: true })).toHaveValue("");
  const backgroundFiles = page.locator("#sftp-panel");
  await expect(backgroundFiles.getByText("正在连接", { exact: true })).toHaveText("正在连接");
  await expect(backgroundFiles.locator("[data-sftp-tree]")).toHaveCount(0);
  await authentication.getByRole("button", { name: "取消此工具作业", exact: true }).click();
  await expect(authentication).not.toBeVisible();
  await check.getByRole("button", { name: "关闭工具检查", exact: true }).click();
  await chooseApplicationAction(page, "文件");
  await expect(dialog(page).getByText("正在连接", { exact: true })).toBeVisible();
  expect((await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === id)).toBeFalsy();
  expect((await sshCalls(page, "tool_respond")).at(-1)!.args).toEqual({ jobId: id, promptId: "sftp-password", response: "files-only" });
});

for (const theme of ["dark", "light"]) test(`file toolbar slots stay fixed across connection states in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 880 });
  await page.addInitScript(theme => localStorage.setItem("mono-theme", theme), theme);
  const longHost = { ...second, name: "文件主机二 · 用于验证侧栏截断的长主机名称和识别信息" };
  await seed(page, [first, longHost]);
  const pane = page.locator("#sftp-panel");
  const toolbar = pane.locator(".sftp-explorer-toolbar");
  const status = pane.locator('.tool-sidebar-heading [aria-label="文件连接状态"]');
  const sizes = [180, 220, 330].flatMap(width => [1, 1.5].map(zoom => ({ width, zoom })));

  async function geometry(size: (typeof sizes)[number]) {
    await pane.evaluate((node, { width, zoom }) => {
      document.documentElement.style.zoom = String(zoom);
      node.parentElement!.style.setProperty("--sidebar-preferred", `${width}px`);
    }, size);
    const { measurements, overflow, clippedText } = await pane.evaluate(node => {
      const row = node.querySelector<HTMLElement>(".sftp-explorer-toolbar")!;
      const host = row.querySelector<HTMLElement>('[role="combobox"]')!;
      const status = node.querySelector<HTMLElement>(".tool-sidebar-heading .sftp-status-slot")!;
      const badge = status.querySelector<HTMLElement>(".sk-badge")!;
      const action = node.querySelector<HTMLElement>(".sftp-action-slot")!;
      const button = action.querySelector("button");
      const more = node.querySelector<HTMLElement>('.tool-sidebar-heading button[aria-label="文件设置"]')!;
      const close = node.querySelector<HTMLElement>('.tool-sidebar-heading button[aria-label="收起文件侧栏"]')!;
      const measurements = [row, host, status, action, more, close].flatMap(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return [x, y, width, height];
      });
      const labels = node.querySelectorAll(".sftp-action-slot .sk-btn-label, .sftp-status-slot .sk-btn-label, .sftp-status-slot .sk-badge");
      return { measurements, overflow: Math.max(
        row.scrollWidth - row.clientWidth,
        Math.abs(host.getBoundingClientRect().top - action.getBoundingClientRect().top),
        badge.getBoundingClientRect().right - status.getBoundingClientRect().right,
        button ? Math.abs(button.getBoundingClientRect().width - action.getBoundingClientRect().width) : 0,
      ), clippedText: Math.max(0, ...Array.from(labels, label => label.scrollWidth - label.clientWidth)) };
    });
    expect(overflow, `${size.width}px at ${size.zoom * 100}%`).toBeLessThanOrEqual(1);
    expect(clippedText, `clipped label at ${size.width}px and ${size.zoom * 100}%`).toBe(0);
    return measurements;
  }

  const initial: number[][] = [];
  await expect(status).toHaveText("未连接");
  for (const size of sizes) initial.push(await geometry(size));
  async function checkSlots(text: string) {
    await expect(status).toHaveText(text);
    for (const [index, size] of sizes.entries()) {
      const baseline = initial[index];
      const actual = await geometry(size);
      expect(Math.max(...actual.map((value, key) => Math.abs(value - baseline[key]))), `${text}, ${size.width}px at ${size.zoom * 100}%`).toBeLessThanOrEqual(1);
    }
  }

  const otherJob = await connect(page);
  const job = await connect(page, longHost.name);
  const updateAuth = async (jobId: string | null) => page.evaluate(({ jobId, label }) => {
    (window as any).__sftpTest.sharedAuth = jobId ? [{
      transportId: "mock-transport", epoch: "mock-epoch", promptId: "mock-prompt", text: "文件密钥口令", target: label,
      waitingConsumers: ["5"], consumerLabels: { "5": label }, waitingToolJobIds: [jobId],
    }] : [];
  }, { jobId, label: `SFTP ${longHost.name}` });
  await updateAuth(otherJob);
  const authDialog = page.getByRole("dialog", { name: "共享 SSH 认证", exact: true });
  await expect(authDialog).toBeVisible();
  await expect(pane).toHaveAttribute("inert", "");
  await checkSlots("正在连接");
  await expect(pane.locator("[data-sftp-tree]")).toHaveCount(0);

  await updateAuth(job);
  await checkSlots("等待认证");
  await updateAuth(null);
  await expect(authDialog).toBeHidden();
  await checkSlots("正在连接");

  await ready(page, job);
  await directory(page, job, [entry("README.md")]);
  await checkSlots("已连接");
  await expect(fileTree(page)).toHaveCSS("border-top-style", "solid");
  await expect(toolbar.getByRole("button", { name: "刷新目录", exact: true })).toBeEnabled();
  await page.evaluate(() => { (window as any).__sshTest.controls.holdToolCancel = true; });
  await fileMore(page, "断开当前主机");
  await checkSlots("正在断开");

  await expect.poll(async () => page.evaluate(() => (window as any).__sftpTest.inflight)).toBe(0);
  await page.evaluate(() => { (window as any).__sftpTest.hold = true; });
  await emitSsh(page, job, { type: "finished", reason: "cancelled", exitCode: 1, message: "工具作业已取消" });
  await checkSlots("收集结果");
  await page.evaluate(() => {
    const state = (window as any).__sftpTest; state.hold = false;
    for (const release of state.pending.splice(0)) release();
  });
  await checkSlots("已断开");
  await expect(pane).not.toContainText("工具作业已取消");
  await expect(toolbar.getByRole("button", { name: "连接", exact: true })).toBeEnabled();

  await select(page, first.name);
  await fileMore(page, "断开当前主机");
  await checkSlots("正在取消");
  await emitSsh(page, otherJob, { type: "finished", reason: "cancelled", exitCode: 1, message: "工具作业已取消" });
  await checkSlots("已取消");
  await expect(pane).not.toContainText("工具作业已取消");

  const failedJob = await connect(page);
  await emitSsh(page, failedJob, { type: "finished", reason: "failed", exitCode: 255, message: "合成连接失败诊断" });
  await checkSlots("连接失败");
  await status.getByRole("button", { name: "连接失败，查看连接详情", exact: true }).press("Enter");
  await expect(fileOptionDialog(page, "连接选项")).toContainText("合成连接失败诊断");
  await page.keyboard.press("Escape");
  await select(page, longHost.name);
  await pane.getByRole("button", { name: `查看 ${first.name} 的连接详情` }).click();
  await expect(fileOptionDialog(page, "连接选项")).toContainText("合成连接失败诊断");
  await expect(pane.getByRole("combobox", { name: "文件主机" })).toContainText(first.name);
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
  await expect(dialog(page).getByRole("status", { name: "文件连接状态", exact: true })).toHaveText("收集结果");
  const reconnect = dialog(page).getByRole("button", { name: "连接", exact: true });
  await expect(reconnect).toBeDisabled();
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  await page.evaluate(() => { const state = (window as any).__sftpTest; state.hold = false; for (const release of state.pending.splice(0)) release(); });
  await expect(reconnect).toBeEnabled();
  for (const [name, state] of [["last-completed", "已完成"], ["last-uncertain", "结果未确定"], ["last-paused", "已暂停"]]) await expect(dialog(page).getByRole("listitem", { name: `${name}.bin ${state}`, exact: true })).toBeVisible();
  await expect(dialog(page)).toContainText("结果未确定：/exact/final-mutation：最终回执未确定");
  const replacement = await connect(page); expect(replacement).not.toBe(id);
  await dialog(page).getByText("上次连接的任务记录", { exact: true }).click();
  for (const [name, state] of [["last-completed", "已完成"], ["last-uncertain", "结果未确定"], ["last-paused", "已暂停"]]) await expect(dialog(page).getByRole("listitem", { name: `${name}.bin ${state}`, exact: true })).toBeVisible();
  await expect(dialog(page)).toContainText("结果未确定：/exact/final-mutation：最终回执未确定");
});

test("directory upload and mixed downloads use batch commands while plain files retain native save behavior", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, [entry("file '中文.bin"), entry("folder", "directory"), entry("link", "symlink")]);
  await fileAction(page,"上传目录","directory"); await dialog(page).getByRole("button",{name:"选择本地目录"}).click();
  expect((await sshCalls(page, "sftp_upload_directories")).at(-1)!.args).toEqual({ jobId: id, directory: "/home/remote", recoverable: true });
  await fileRow(page,"file '中文.bin").click({modifiers:["Control"]});
  await fileAction(page,"下载所选文件");
  expect((await sshCalls(page, "sftp_download")).at(-1)!.args).toEqual({ jobId: id, paths: ["/home/remote/file '中文.bin"] });
  await fileRow(page,"folder").click({modifiers:["Control"]});
  await fileAction(page,"下载所选文件及目录"); await dialog(page).getByRole("button",{name:"选择本地目录"}).click();
  expect((await sshCalls(page, "sftp_download_tree")).at(-1)!.args).toEqual({ jobId: id, paths: ["/home/remote/folder", "/home/remote/file '中文.bin"], recoverable: true });
  await fileRow(page,"link").click({modifiers:["Control"]});
  await fileActionAvailable(page,"下载所选文件及目录",false);
  expect(await sshCalls(page, "sftp_download")).toHaveLength(1); expect(await sshCalls(page, "sftp_download_tree")).toHaveLength(1);
});

test("large directory batches retain only one 64-item page and cancel or disconnect the whole batch", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await setBatch(page, id, batch("large"), Array.from({ length: 130 }, (_, index) => batchEntry(index)));
  const summary = dialog(page).getByRole("region", { name: "当前目录批次", exact: true });
  await expect(summary).toContainText("总计 130 项 · 完成 3 · 跳过 2 · 失败 1");
  expect(await sshCalls(page, "sftp_batch_entries")).toHaveLength(0);
  await fileActionAvailable(page,"上传目录",false,"directory");
  await fileActionAvailable(page,"上传文件",true,"directory");
  await summary.getByRole("button", { name: "查看批次明细", exact: true }).click();
  const details = summary.getByRole("region", { name: "目录批次当前页明细", exact: true });
  await expect(details.getByRole("listitem")).toHaveCount(64);
  await summary.getByRole("button", { name: "下一页明细", exact: true }).click();
  await expect(details.getByRole("listitem")).toHaveCount(64); await expect(details).toContainText("file-64.bin");
  await expect(details).not.toContainText("file-0.bin");
  await summary.getByRole("button", { name: "下一页明细", exact: true }).click();
  await expect(details.getByRole("listitem")).toHaveCount(2); await expect(details).toContainText("file-129.bin");
  await expect(summary.getByRole("button", { name: "下一页明细", exact: true })).toBeDisabled();
  await summary.getByRole("button", { name: "上一页明细", exact: true }).click();
  await expect(details.getByRole("listitem")).toHaveCount(64); await expect(details).toContainText("file-64.bin");
  const cursors = (await sshCalls(page, "sftp_batch_entries")).map(call => call.args.cursor);
  expect(cursors).toEqual(expect.arrayContaining([0, 64, 128])); expect((await sshCalls(page, "sftp_tasks")).every(call => call.args.cursor === 0)).toBeTruthy();
  await summary.getByRole("button", { name: "取消整批", exact: true }).click();
  expect((await sshCalls(page, "sftp_cancel_batch")).at(-1)!.args).toEqual({ jobId: id, batchId: "large" });
  await fileMore(page, "断开当前主机");
  const confirmation = page.getByRole("dialog", { name: "断开文件连接", exact: true });
  await expect(confirmation).toContainText("目录批次：large-tree"); expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});

test("long batch paths use actual short-page cursors for three-page forward and back navigation", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  const entries = Array.from({ length: 35 }, (_, index) => ({ ...batchEntry(index), path: `/root/long-${index}/` + "x".repeat(6000) }));
  await setBatch(page, id, batch("short-pages", "completed", { totalItems: entries.length }), entries);
  const summary = dialog(page).getByRole("region", { name: "当前目录批次", exact: true });
  await expect(summary).toContainText("short-pages-tree"); await summary.getByRole("button", { name: "查看批次明细", exact: true }).click();
  const detail = summary.getByRole("region", { name: "目录批次当前页明细", exact: true });
  const next = summary.getByRole("button", { name: "下一页明细", exact: true }); const previous = summary.getByRole("button", { name: "上一页明细", exact: true });
  await expect(detail.getByRole("listitem")).toHaveCount(10); await expect(previous).toBeDisabled();
  await next.click(); await expect(detail).toContainText("/root/long-10/"); await expect(summary).toContainText("第 11–20 项");
  await next.click(); await expect(detail).toContainText("/root/long-20/"); await expect(summary).toContainText("第 21–30 项");
  await previous.click(); await expect(detail).toContainText("/root/long-10/"); await expect(detail).not.toContainText("/root/long-0/");
  await previous.click(); await expect(detail).toContainText("/root/long-0/"); await expect(previous).toBeDisabled();
  const cursors = (await sshCalls(page, "sftp_batch_entries")).map(call => call.args.cursor);
  // Polling may refresh the same cursor between user actions. Preserve the exact
  // three-page navigation sequence while allowing those same-page reads.
  const changes=cursors.filter((cursor,index)=>index===0||cursor!==cursors[index-1]);
  expect(changes).toEqual([0,10,20,10,0]);
});

test("late batch pages remain owned by their host and are discarded when a new batch begins", async ({ page }) => {
  await seed(page); const one = await connect(page); await ready(page, one); await directory(page, one, []);
  await setBatch(page, one, batch("old", "completed"), [batchEntry(0, "completed", "OLD_PAGE")]);
  await expect(dialog(page).getByRole("region", { name: "当前目录批次", exact: true })).toContainText("old-tree");
  await page.evaluate(() => { (window as any).__sftpTest.holdPages = true; });
  await dialog(page).getByRole("button", { name: "查看批次明细", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__sftpTest.pageInflight)).toBeGreaterThan(0);
  const two = await connect(page, second.name); await ready(page, two); await directory(page, two, []);
  await setBatch(page, two, batch("second", "completed"), [batchEntry(0, "completed", "SECOND_PAGE")]);
  await expect(dialog(page).getByRole("region", { name: "当前目录批次", exact: true })).toContainText("second-tree");
  await page.evaluate(() => { const state = (window as any).__sftpTest; state.holdPages = false; for (const release of state.pendingPages.splice(0)) release(); });
  await expect(dialog(page)).not.toContainText("OLD_PAGE");
  await select(page, first.name); await expect(dialog(page)).toContainText("OLD_PAGE");
  await page.evaluate(() => { (window as any).__sftpTest.holdPages = true; });
  await dialog(page).getByRole("button", { name: "刷新本页明细", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__sftpTest.pageInflight)).toBeGreaterThan(0);
  await fileAction(page,"上传目录","directory"); await dialog(page).getByRole("button",{name:"选择本地目录"}).click();
  await setBatch(page, one, batch("replacement", "completed", { version: 2 }), [batchEntry(0, "completed", "NEW_PAGE")]);
  await page.evaluate(() => { const state = (window as any).__sftpTest; state.holdPages = false; for (const release of state.pendingPages.splice(0)) release(); });
  await expect(dialog(page).getByRole("region", { name: "当前目录批次", exact: true })).toContainText("replacement-tree");
  await expect(dialog(page)).not.toContainText("OLD_PAGE");
  await dialog(page).getByRole("button", { name: "查看批次明细", exact: true }).click();
  await expect(dialog(page)).toContainText("NEW_PAGE"); await expect(dialog(page)).not.toContainText("OLD_PAGE");
});

test("reconnection waits for final task, batch summary and the open detail page", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await tasks(page, id, [task("final-file", "transferring")]);
  await setBatch(page, id, batch("final"), [batchEntry(0, "transferring")]);
  await expect(dialog(page)).toContainText("final-tree");
  await dialog(page).getByRole("button", { name: "查看批次明细", exact: true }).click();
  const details = dialog(page).getByRole("region", { name: "目录批次当前页明细", exact: true });
  await expect(details.getByRole("listitem")).toHaveCount(1);
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.hold = true; state.holdStatus = true; state.holdPages = true;
    state.tasks[id] = state.tasks[id].map((value: any) => ({ ...value, state: "completed" })); state.batches[id] = { ...state.batches[id], state: "interrupted", version: 2 }; state.batchEntries[id][0].state = "paused";
  }, id);
  await emitSsh(page, id, { type: "finished", reason: "failed", exitCode: 255, message: "合成断线" });
  const reconnect = dialog(page).getByRole("button", { name: "连接", exact: true });
  await expect(reconnect).toBeDisabled(); await expect(dialog(page).getByRole("status", { name: "文件连接状态", exact: true })).toHaveText("收集结果");
  await page.evaluate(() => { const state = (window as any).__sftpTest; state.hold = false; for (const release of state.pending.splice(0)) release(); });
  await expect.poll(() => page.evaluate(() => (window as any).__sftpTest.statusInflight)).toBeGreaterThan(0); await expect(reconnect).toBeDisabled();
  await page.evaluate(() => { const state = (window as any).__sftpTest; state.holdStatus = false; for (const release of state.pendingStatus.splice(0)) release(); });
  await expect.poll(() => page.evaluate(() => (window as any).__sftpTest.pageInflight)).toBeGreaterThan(0); await expect(reconnect).toBeDisabled();
  await page.evaluate(() => { const state = (window as any).__sftpTest; state.holdPages = false; for (const release of state.pendingPages.splice(0)) release(); });
  await expect(reconnect).toBeEnabled(); await expect(details.getByRole("listitem", { name: "/root/tree/file-0.bin 已暂停", exact: true })).toBeVisible();
  await expect(dialog(page).getByRole("listitem", { name: "final-file.bin 已完成", exact: true })).toBeVisible();
});

test("unverified exact batch paths survive empty reconnections and acknowledge their original owner", async ({ page }) => {
  await seed(page); const original = await connect(page); await ready(page, original); await directory(page, original, [entry("plain.bin")]);
  const uncertainPath = "/exact/中文\nuncertain.bin";
  await setBatch(page, original, batch("uncertain", "uncertain", { uncertainPath, residual: "/exact/.temp-residual" }));
  await expect(dialog(page)).toContainText("/exact/中文\\nuncertain.bin");
  await emitSsh(page, original, { type: "finished", reason: "failed", exitCode: 255, message: "回执丢失" });
  const secondId = await connect(page); await ready(page, secondId); await directory(page, secondId, [entry("plain.bin"), entry("folder", "directory")]);
  const previous = dialog(page).getByRole("region", { name: "上次连接目录批次", exact: true });
  await expect(previous).toContainText("/exact/中文\\nuncertain.bin"); await expect(previous).toContainText("/exact/.temp-residual");
  await fileActionAvailable(page,"上传目录",false,"directory");
  await fileBrowse(page); await fileRow(page,"plain.bin").click({modifiers:["Control"]});
  await fileAction(page,"下载所选文件");
  expect((await sshCalls(page, "sftp_download")).at(-1)!.args.jobId).toBe(secondId);
  await fileRow(page,"folder").click({modifiers:["Control"]});
  await fileActionAvailable(page,"下载所选文件及目录",false);
  await emitSsh(page, secondId, { type: "finished", reason: "cancelled", exitCode: 0, message: "空连接结束" });
  const thirdId = await connect(page); await ready(page, thirdId); await directory(page, thirdId, []);
  await fileTransfers(page); await expect(previous).toContainText("/exact/中文\\nuncertain.bin");
  await previous.getByRole("button", { name: "已人工核实此批次结果", exact: true }).click();
  expect((await sshCalls(page, "sftp_acknowledge_batch")).at(-1)!.args).toEqual({ jobId: original, batchId: "uncertain" });
  await expect(previous).toContainText("已人工核实"); await fileActionAvailable(page,"上传目录",true,"directory");
  await expect(previous).toContainText("结果未确定");
  expect(await sshCalls(page, "sftp_upload_directories")).toHaveLength(0); expect(await sshCalls(page, "sftp_download_tree")).toHaveLength(0);
});

test("failed final batch reads preserve a warning through the next connection", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await setBatch(page, id, batch("unread")); await expect(dialog(page)).toContainText("unread-tree");
  await page.evaluate(() => { (window as any).__sftpTest.failStatus = true; });
  await emitSsh(page, id, { type: "finished", reason: "failed", exitCode: 255, message: "连接结束" });
  await expect(dialog(page)).toContainText("目录批次状态读取失败");
  await connect(page);
  await expect(dialog(page)).toContainText("上次连接的目录批次最终状态未读取，请人工核实");
  await expect(dialog(page)).toContainText("unread-tree");
});

test("released archived snapshots can be explicitly verified while other acknowledge errors stay unresolved", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await setBatch(page, id, batch("released", "uncertain", { uncertainPath: "/exact/released-result" }));
  await expect(dialog(page)).toContainText("/exact/released-result");
  await emitSsh(page, id, { type: "finished", reason: "failed", exitCode: 255, message: "回执丢失" });
  const replacement = await connect(page); await ready(page, replacement); await directory(page, replacement, []);
  const previous = dialog(page).getByRole("region", { name: "上次连接目录批次", exact: true });
  await page.evaluate(() => { (window as any).__sftpTest.failAcknowledge = true; });
  await previous.getByRole("button", { name: "已人工核实此批次结果", exact: true }).click();
  await expect(dialog(page)).toContainText("合成核实请求失败"); await fileActionAvailable(page,"上传目录",false,"directory");
  await expect(previous.getByRole("button", { name: "已人工核实此批次结果", exact: true })).toBeVisible();
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.failAcknowledge = false; state.releasedJobs.push(id); }, id);
  await previous.getByRole("button", { name: "已人工核实此批次结果", exact: true }).click();
  await expect(previous).toContainText("已人工核实"); await expect(previous).toContainText("/exact/released-result");
  await expect(dialog(page)).toContainText("原目录批次快照已释放；已按您的人工核实标记记录结果");
  await fileActionAvailable(page,"上传目录",true,"directory");
});

test("directory slots include pending pickers and retain uncertain hosts beyond ordinary history pruning", async ({ page }) => {
  await seed(page);
  const result = await page.evaluate(async template => {
    const modulePath = "/src/sftp-files.ts";
    const { SftpFilesManager, sftpBatchUsesSlot } = await import(modulePath);
    const state = (window as any).__sftpTest;
    const jobs: any[] = []; const listeners = new Set<() => void>(); const events = new Map<string, (event: any) => void>(); const initialized = new Set<string>();
    const tools = { subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); }, getSnapshot: () => jobs,
      startSftp: (host: any, _key: any, options: any) => {
        jobs.push({ id: options.id, status: "running" }); events.set(options.id, options.onEvent);
        if (host.id.startsWith("protected-") && !initialized.has(host.id)) { initialized.add(host.id); state.batches[options.id] = { ...template, id: host.id, uncertainPath: `/exact/${host.id}` }; }
        for (const listener of listeners) listener();
        options.onEvent({ type: "sftp", event: { type: "ready", path: "/", hardlink: true, posixRename: true } });
      }, cancel: () => {} };
    const manager = new SftpFilesManager(tools);
    const until = async (condition: () => boolean) => { const deadline = Date.now() + 5000; while (!condition()) { if (Date.now() > deadline) throw new Error("manager fixture timeout"); await new Promise(resolve => setTimeout(resolve, 10)); } };
    const host = (id: string) => ({ id, name: id, address: "192.0.2.20", port: 22, user: "fixture", group: "", note: "" });
    const finish = async (id: string) => { const job = jobs.find(value => value.id === id); job.status = "finished"; for (const listener of listeners) listener(); events.get(id)!({ type: "finished" }); await until(() => !manager.getSnapshot().find((value: any) => value.jobId === id)?.finalizing); };
    try {
      const protectedIds = Array.from({ length: 15 }, (_, index) => manager.start(host(`protected-${index}`), null));
      await until(() => manager.getSnapshot().filter((value: any) => value.batch?.state === "uncertain").length === 15);
      for (const id of protectedIds) await finish(id);
      for (let index = 0; index < 20; index++) await finish(manager.start(host(`ordinary-${index}`), null));
      const protectedCount = manager.getSnapshot().filter((value: any) => value.host.id.startsWith("protected-")).length;
      const ordinaryCount = manager.getSnapshot().filter((value: any) => value.host.id.startsWith("ordinary-")).length;
      const pendingId = manager.start(host("pending-picker"), null); state.holdBatchStart = true;
      const pending = manager.uploadDirectories(pendingId, "/");
      await until(() => state.pendingBatchStart.length === 1);
      const slotsWhilePicker = manager.getSnapshot().filter(sftpBatchUsesSlot).length;
      const browsingId = manager.start(host("browse-while-full"), null);
      let limitError = ""; try { await manager.downloadTree(browsingId, ["/folder"]); } catch (error) { limitError = String(error); }
      await manager.upload(browsingId, "/"); await manager.download(browsingId, ["/plain.bin"]); manager.list(browsingId, "/browse");
      state.holdStatus = true; state.holdBatchStart = false; for (const release of state.pendingBatchStart.splice(0)) release();
      await until(() => state.statusInflight > 0);
      const slotsBeforeFirstStatus = manager.getSnapshot().filter(sftpBatchUsesSlot).length;
      state.holdStatus = false; for (const release of state.pendingStatus.splice(0)) release(); await pending;
      const slotsAfterCancel = manager.getSnapshot().filter(sftpBatchUsesSlot).length;
      return { protectedCount, ordinaryCount, slotsWhilePicker, slotsBeforeFirstStatus, slotsAfterCancel, limitError, browsingId };
    } finally { manager.dispose(); }
  }, batch("slot", "uncertain"));
  expect(result.protectedCount).toBe(15); expect(result.ordinaryCount).toBeLessThanOrEqual(16);
  expect(result.slotsWhilePicker).toBe(16); expect(result.slotsBeforeFirstStatus).toBe(16); expect(result.slotsAfterCancel).toBe(15); expect(result.limitError).toContain("已有 16 项");
  expect((await sshCalls(page, "sftp_upload_directories"))).toHaveLength(1); expect(await sshCalls(page, "sftp_download_tree")).toHaveLength(0);
  expect((await sshCalls(page, "sftp_upload")).some(call => call.args.jobId === result.browsingId)).toBeTruthy();
  expect((await sshCalls(page, "sftp_download")).some(call => call.args.jobId === result.browsingId)).toBeTruthy();
  expect((await sshCalls(page, "sftp_action")).some(call => call.args.jobId === result.browsingId && call.args.action.path === "/browse")).toBeTruthy();
});

test("batch cancellation stays visible when progress changes to a deep current path", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await setBatch(page, id, batch("dynamic", "transferring", { currentPath: "/short/file.bin" }));
  const summary = dialog(page).getByRole("region", { name: "当前目录批次", exact: true });
  const cancel = summary.getByRole("button", { name: "取消整批", exact: true });
  await cancel.focus();
  const before = await cancel.boundingBox();
  const longPath = "/root/" + Array.from({ length: 12 }, (_, index) => `${index}-${"nested-path-".repeat(8)}`).join("/") + "/final.bin";
  await setBatch(page, id, batch("dynamic", "transferring", { version: 2, currentPath: longPath }));
  const current = summary.getByRole("region", { name: "目录批次当前项", exact: true });
  await expect(current).toHaveText(`当前项：${longPath}`);
  await expect(cancel).toBeFocused();
  const after = await cancel.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
  expect(await cancel.evaluate(element => {
    const rect = element.getBoundingClientRect(); const body = element.closest(".tool-sidebar-body")!.getBoundingClientRect();
    return rect.top >= body.top && rect.bottom <= body.bottom && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBeTruthy();
  await dialog(page).screenshot({ path: ".local/sftp-files/frontend-dynamic-current-path.png", animations: "disabled" });
  await current.focus(); await current.press("End");
  await expect.poll(async () => current.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await dialog(page).screenshot({ path: ".local/sftp-files/frontend-dynamic-current-path-scrolled.png", animations: "disabled" });
  await cancel.click();
  expect((await sshCalls(page, "sftp_cancel_batch")).at(-1)!.args).toEqual({ jobId: id, batchId: "dynamic" });
});

for (const theme of ["dark", "light"]) test(`full-height SFTP leaves the global entry clickable while modals cover it in ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await page.addInitScript(value => localStorage.setItem("mono-theme", value), theme);
  await seed(page); const id = await connect(page);
  const path = "/root/" + Array.from({ length: 6 }, (_, index) => `${index}-${"很长的目录名称".repeat(12)}`).join("/");
  await ready(page, id, path);
  await directory(page, id, [entry("notes.txt"), ...Array.from({ length: 12 }, (_, index) => entry(`directory-${index}`, "directory"))], false, path);
  await tasks(page, id, Array.from({ length: 20 }, (_, index) => task(`queue-${index}`, "completed", { direction: "download", path: `${path}/queue-${index}.bin` })));
  const files = dialog(page);
  const globalEntry = page.locator('.activity-bar button[aria-controls="sftp-panel"]');
  const queue = files.getByRole("region", { name: "当前连接传输任务", exact: true });
  await expect(queue.getByRole("listitem")).toHaveCount(20);
  await files.evaluate(element => (window as any).__fullHeightFiles = element);
  const hit = () => globalEntry.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const target = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    return { entry: element.contains(target), overlay: !!target?.closest(".sk-dialog-overlay") };
  });
  const geometry = await files.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const trigger = document.querySelector('button[aria-controls="sftp-panel"]')!.getBoundingClientRect();
    const rail = document.querySelector(".activity-bar")!.getBoundingClientRect();
    return { top: bounds.top - rail.top, height: bounds.height - rail.height, overlapsEntry: trigger.y + trigger.height / 2 >= bounds.top && trigger.y + trigger.height / 2 <= bounds.bottom && trigger.x + trigger.width / 2 >= bounds.left && trigger.x + trigger.width / 2 <= bounds.right };
  });
  expect(geometry.top).toBeCloseTo(0, 0); expect(geometry.height).toBeCloseTo(0, 0); expect(geometry.overlapsEntry).toBe(false);
  await expect.poll(hit).toEqual({ entry: true, overlay: false });
  await globalEntry.click();
  await expect(files).toBeHidden();
  await globalEntry.click();
  await expect(files).toBeVisible();
  expect(await files.evaluate(element => element === (window as any).__fullHeightFiles)).toBe(true);

  await queue.focus(); await queue.press("End");
  await expect.poll(() => queue.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThanOrEqual(1);
  const scrollTop = await queue.evaluate(element => element.scrollTop);
  await globalEntry.focus(); await globalEntry.press("Enter"); await expect(files).toBeHidden();
  await globalEntry.press("Enter"); await expect(files).toBeVisible();
  expect(await queue.evaluate(element => element.scrollTop)).toBe(scrollTop);
  await fileBrowse(page); await fileRow(page,"notes.txt").click({modifiers:["Control"]});
  await fileAction(page,"删除所选条目");
  const confirmation = page.getByRole("dialog", { name: "确认删除远端条目", exact: true });
  await expect(confirmation).toBeVisible(); await expect(globalEntry).toBeDisabled();
  await expect.poll(hit).toEqual({ entry: false, overlay: true });
  const focusInside = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'));
  await page.keyboard.press("Tab"); expect(await focusInside()).toBe(true);
  await expect(page.getByRole("button", { name: "任务", exact: true })).toHaveCount(0);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(globalEntry).toBeEnabled();
  await emitSsh(page, id, { type: "prompt", id: "full-height-auth", text: "Password" });
  const auth = page.getByRole("dialog", { name: "工具 SSH 认证", exact: true });
  await expect(auth.getByLabel("认证响应", { exact: true })).toBeFocused(); await expect(globalEntry).toBeDisabled();
  await expect.poll(hit).toEqual({ entry: false, overlay: true });
  await page.keyboard.press("Tab"); expect(await focusInside()).toBe(true);
  await auth.getByLabel("认证响应").fill("synthetic-response");
  await auth.getByRole("button", { name: "提交响应", exact: true }).click();
  await expect(auth).toHaveCount(0); await expect(files).toBeVisible(); await expect(globalEntry).toBeEnabled();
  await expect.poll(hit).toEqual({ entry: true, overlay: false });
  await globalEntry.click(); await expect(files).toBeHidden();
  await globalEntry.click(); await expect(files).toBeVisible();
  expect(await sshCalls(page, "tool_start")).toHaveLength(1); expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
});

for (const theme of ["dark", "light"]) test("compact tree and file properties at minimum width in " + theme, async ({page}) => {
  await page.setViewportSize({width:920,height:620});
  await page.emulateMedia({reducedMotion: "no-preference"});
  await page.addInitScript(theme => {localStorage.setItem("mono-theme",theme);localStorage.setItem("suterm.sidebar-width.v1","220");},theme);
  await seed(page); const id=await connect(page); await ready(page,id);
  const name="binary with a long readable name.dat";
  await directory(page,id,[entry(name), entry("目录", "directory")]);
  const tree = fileTree(page), sidebar = dialog(page);
  const geometry = () => Promise.all([
    sidebar.locator(".sftp-explorer-toolbar").boundingBox(),
    sidebar.locator("[data-sftp-root]").boundingBox(),
    tree.boundingBox(),
  ]);
  await expect(fileRow(page, "目录")).toBeVisible();
  await fileRow(page, "目录").hover();
  expect(await fileRow(page, "目录").getAttribute("title")).toBeNull();
  expect(await sidebar.locator("[data-sftp-root]").getAttribute("title")).toBeNull();
  await sidebar.getByRole("button", { name: "文件设置", exact: true }).click();
  await expect(page.getByRole("menu", { name: "文件设置" })).toHaveCSS("animation-name", "sk-pop-in");
  await page.keyboard.press("Escape");
  const before = await geometry();
  await fileRow(page,name).click(); await fileAction(page,"属性");
  const details = page.getByRole("dialog", { name: "文件属性", exact: true });
  await expect(details).toBeFocused();
  await expect(sidebar.getByRole("dialog", { name: "文件属性" })).toHaveCount(0);
  await expect(details).toContainText(name); await expect(details).toContainText("0644");
  await expect(details).toContainText("2023");
  expect(await geometry()).toEqual(before);
  expect(await tree.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({path:".local/sftp-explorer/" + theme + "-920.png"});
  await details.getByRole("button", { name: "关闭属性", exact: true }).click();
  await expect(details).toBeHidden();
  await expect(tree).toBeFocused();
  expect(await geometry()).toEqual(before);

  for (const option of ["前往路径", "目录排序", "连接选项"] as const) {
    const more = sidebar.getByRole("button", { name: "文件设置", exact: true });
    await fileMore(page, option === "前往路径" ? "前往路径…" : option);
    const options = fileOptionDialog(page, option);
    await expect(options).toBeFocused();
    expect(await geometry()).toEqual(before);
    if (option === "目录排序") {
      await options.getByRole("combobox", { name: "排序方式", exact: true }).click();
      await page.getByRole("option", { name: "名称降序", exact: true }).click();
    } else {
      await page.keyboard.press("Escape");
    }
    await expect(options).toBeHidden();
    await expect(more).toBeFocused();
    expect(await geometry()).toEqual(before);
  }
});
test("directory transfer mode is explicit, survives errors and never alters ordinary file commands", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, [entry("plain.bin"), entry("folder", "directory")]);
  await fileAction(page,"上传目录","directory");
  const mode = dialog(page).getByRole("combobox",{name:"新目录批次传输模式"});
  const choose = dialog(page).getByRole("button",{name:"选择本地目录"});
  await expect(mode).toContainText("安全可恢复（默认）");
  await page.evaluate(() => { (window as any).__sftpTest.failBatchStart = true; });
  await choose.click(); await expect(dialog(page)).toContainText("服务器能力不足，目录批次未开始");
  expect((await sshCalls(page,"sftp_upload_directories")).at(-1)!.args.recoverable).toBe(true);
  await fileAction(page,"上传目录","directory"); await mode.click(); await page.getByRole("option",{name:"仅本次传输，不支持恢复"}).click();
  await choose.click(); await expect(dialog(page)).toContainText("服务器能力不足，目录批次未开始");
  await page.evaluate(() => { (window as any).__sftpTest.failBatchStart = false; });
  await fileAction(page,"上传目录","directory"); await expect(mode).toContainText("仅本次传输，不支持恢复"); await choose.click();
  expect((await sshCalls(page,"sftp_upload_directories")).at(-1)!.args).toEqual({jobId:id,directory:"/home/remote",recoverable:false});
  await fileBrowse(page); await fileRow(page,"plain.bin").click({modifiers:["Control"]});
  await fileAction(page,"下载所选文件");
  expect((await sshCalls(page, "sftp_download")).at(-1)!.args).toEqual({ jobId: id, paths: ["/home/remote/plain.bin"] });
  await fileRow(page,"folder").click({modifiers:["Control"]});
  await fileAction(page,"下载所选文件及目录"); await dialog(page).getByRole("button",{name:"选择本地目录"}).click();
  expect((await sshCalls(page, "sftp_download_tree")).at(-1)!.args).toEqual({ jobId: id, paths: ["/home/remote/folder", "/home/remote/plain.bin"], recoverable: false });
});

test("one-time directory batches explain why safe pause is unavailable", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await setBatch(page, id, batch("write-only", "transferring", { recoverable: false, sealed: false, recoveryId: null }));
  const summary = dialog(page).getByRole("region", { name: "当前目录批次", exact: true });
  await expect(summary).toContainText("仅本次传输，不支持恢复");
  await expect(summary).toContainText("没有完整内容基线及目录恢复资料，不支持安全暂停或恢复");
  await expect(summary.getByRole("button", { name: "暂停目录批次", exact: true })).toBeDisabled();
  await expect(summary.getByRole("button", { name: "取消整批", exact: true })).toBeEnabled();
  expect(await sshCalls(page, "sftp_pause_batch")).toHaveLength(0);
});


test("two expanded branches retain independent pages, failures, identities and keyboard actions", async ({page}) => {
  await seed(page); const job = await connect(page); await ready(page,job,"/work");
  await directory(page,job,[entry("A","directory"),entry("B","directory"),entry("link","symlink")],false,"/work");
  const calls = async () => (await sshCalls(page,"sftp_action")).filter(call => call.args.jobId === job && call.args.action.type === "list");
  async function pageFor(path: string, names: string[], more: boolean) {
    const request=(await calls()).filter(call=>call.args.action.path===path).at(-1)!.args.action;
    await metadata(page,job,{type:"directory",requestId:request.requestId,path,entries:names.map(name=>entry(name)),more,append:request.more});
    return request.requestId;
  }
  expect(await calls()).toHaveLength(1);
  await fileRow(page,"A").click(); await fileTree(page).press("ArrowRight"); const firstPage=["same",...Array.from({length:255},(_,n)=>"aux-"+n)]; const a=await pageFor("/work/A",firstPage,true);
  await fileTree(page).focus(); await fileTree(page).press("End"); await page.getByRole("button",{name:"展开 B",exact:true}).click();
  const b=await pageFor("/work/B",firstPage,true);
  await fileTree(page).evaluate(node => {node.scrollTop=256*26;}); await fileRow(page,"加载更多条目").first().click(); expect((await calls()).at(-1)!.args.action).toMatchObject({requestId:a,path:"/work/A",more:true});
  await pageFor("/work/A",["A2"],false);
  await fileTree(page).focus(); await fileTree(page).press("End"); await fileRow(page,"加载更多条目").click(); expect((await calls()).at(-1)!.args.action).toMatchObject({requestId:b,path:"/work/B",more:true});
  await metadata(page,job,{type:"operation",requestId:b,path:"/work/B",outcome:"failed",message:"权限拒绝"});
  await fileTree(page).getByRole("treeitem",{name:/重试.*权限拒绝/}).click();
  await pageFor("/work/B",["same","B2"],false);
  await fileTree(page).focus(); await fileTree(page).press("End"); await fileRow(page,"same").last().click(); await fileTree(page).press("Shift+F10");
  await page.getByRole("menuitem",{name:"下载所选文件",exact:true}).click();
  expect((await sshCalls(page,"sftp_download")).at(-1)!.args).toEqual({jobId:job,paths:["/work/B/same"]});
  await fileTree(page).evaluate(node => {node.scrollTop=253*26;}); await fileRow(page,"same").first().click(); await fileAction(page,"重命名");
  const confirm=page.getByRole("dialog",{name:"重命名远端条目"});
  await confirm.getByRole("textbox",{name:"新的远端名称"}).fill("renamed"); await confirm.getByRole("button",{name:"确认",exact:true}).click();
  expect((await sshCalls(page,"sftp_action")).find(call=>call.args.action.type==="rename")!.args.action).toMatchObject({path:"/work/A/same",target:"/work/A/renamed"});
  await pageFor("/work/A",["renamed"],false); await expect(fileRow(page,"B2")).toBeVisible();
  expect((await calls()).filter(call => call.args.action.path==="/work")).toHaveLength(1);
  await fileRow(page,"link").dblclick(); await expect(page.getByRole("dialog",{name:"进入符号链接"})).toBeVisible();
  expect((await calls()).some(call=>call.args.action.path==="/work/link")).toBe(false);
});

test("20,000 remote entries keep keyboard navigation and a bounded rendered list", async ({page}) => {
  await seed(page); const job=await connect(page); await ready(page,job);
  const entries=Array.from({length:20_000},(_,n)=>entry("item-"+String(n).padStart(5,"0")));
  await directory(page,job,entries);
  await fileTree(page).focus(); await fileTree(page).press("End");
  await expect(fileRow(page,"item-19999")).toHaveAttribute("aria-selected","true");
  expect(await fileTree(page).getByRole("treeitem").count()).toBeLessThan(100);
  const startScroll = await fileTree(page).evaluate(node => node.scrollTop);
  await fileTree(page).press("Shift+F10"); await page.getByRole("menuitem",{name:"属性"}).click();
  const properties = page.getByRole("dialog", { name: "文件属性", exact: true });
  await expect(properties).toContainText("/home/remote/item-19999");
  await page.keyboard.press("Escape");
  await expect(properties).toBeHidden();
  await expect(fileTree(page)).toBeFocused();
  await expect(fileRow(page,"item-19999")).toHaveAttribute("aria-selected","true");
  expect(await fileTree(page).evaluate(node => node.scrollTop)).toBe(startScroll);
});

for (const theme of ["dark","light"]) test("file explorer keeps a single column at desktop and narrow sizes in " + theme, async ({page}) => {
  await page.addInitScript(value => localStorage.setItem("mono-theme",value),theme);
  await seed(page); const job = await connect(page);
  await ready(page,job,"/srv/project");
  await directory(page,job,[entry("assets","directory"),entry("reports","directory"),entry("README.md"),entry("settings.json"),entry("current","symlink")],false,"/srv/project");
  await page.getByRole("button",{name:"展开 reports",exact:true}).click();
  await directory(page,job,[entry("summary.csv"),entry("notes.txt")],false,"/srv/project/reports");
  await fileRow(page,"notes.txt").click();
  for (const size of [{width:920,height:620},{width:1280,height:880}]) {
    await page.setViewportSize(size);
    for (const zoom of [1,1.5]) {
      await page.evaluate(value=>{ document.documentElement.style.zoom=String(value); },zoom);
      await expect(fileRow(page,"notes.txt")).toHaveAttribute("aria-selected","true");
      await expect(fileTree(page).getByRole("treeitem")).toHaveCount(7);
      expect(await fileTree(page).evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      await dialog(page).screenshot({path:".local/sftp-explorer/tree-"+theme+"-"+size.width+"-"+zoom+".png"});
    }
  }
});
