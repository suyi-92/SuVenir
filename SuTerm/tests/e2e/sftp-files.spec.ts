import { openBackground, setConnectionPanelOpen } from "./ssh-fixture";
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
  await dialog(page).getByRole("button", { name: "收起SFTP 文件管理侧栏", exact: true }).click();
  await openBackground(page);
  const hub = page.getByRole("complementary", { name: "后台", exact: true });
  await expect(hub).toContainText("正在确认发布结果 · 等待结果");
  await hub.getByRole("button", { name: `打开并管理 SFTP · ${first.name}`, exact: true }).click();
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
  const row = dialog(page).getByRole("listitem", { name: "valid-phase.bin 正在完整校验", exact: true });
  await expect(row).toContainText("512 B / 2 KiB");
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.tasks[id][0].phaseProgress.done = -1; state.batches[id].phaseProgress.stage = "invented"; }, id);
  await expect(dialog(page)).toContainText("任务阶段进度无效"); await expect(dialog(page)).toContainText("目录批次摘要无效");
  await expect(row).toContainText("512 B / 2 KiB");
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.tasks[id][0].phaseProgress.done = 1024; state.batches[id].phaseProgress.stage = "verify"; }, id);
  await expect(row).toContainText("1 KiB / 2 KiB");
  await expect(dialog(page)).not.toContainText("任务阶段进度无效"); await expect(dialog(page)).not.toContainText("目录批次摘要无效");
});

async function seed(page: Page) {
  await installSshMock(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    const state = { tasks: {} as Record<string, any[]>, operations: {} as Record<string, any[]>, hold: false, pending: [] as Array<() => void>, inflight: 0, maximum: 0, sequence: 0, pageSize: 16, cursorTokens: [] as number[],
      batches: {} as Record<string, any>, batchEntries: {} as Record<string, any[]>, holdStatus: false, pendingStatus: [] as Array<() => void>, statusInflight: 0, failStatus: false,
      holdPages: false, pendingPages: [] as Array<() => void>, pageInflight: 0, failPages: false,
      failBatchStart: false, holdBatchStart: false, pendingBatchStart: [] as Array<() => void>, releasedJobs: [] as string[], failAcknowledge: false };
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
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), [first, second]);
  await page.reload(); await chooseApplicationAction(page, "SFTP 文件管理");
}
const dialog = (page: Page) => page.getByRole("complementary", { name: "SFTP 文件管理", exact: true });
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
async function setBatch(page: Page, jobId: string, value: any, entries: any[] = []) {
  await page.evaluate(({ jobId, value, entries }) => { const state = (window as any).__sftpTest; state.batches[jobId] = value; state.batchEntries[jobId] = entries; }, { jobId, value, entries });
}

test("file confirmation ignores background clicks while explicit cancellation sends no mutation", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, [entry("保留文件.txt")]);
  const files = dialog(page); await files.getByRole("checkbox", { name: "选择 保留文件.txt", exact: true }).check();
  await files.getByRole("button", { name: "删除所选条目", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "确认删除远端条目", exact: true }); await expect(modal).toBeVisible();
  const browse = page.getByText("浏览全部主机", { exact: true });
  await expect(browse).toBeDisabled();
  await browse.evaluate(button => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "T", ctrlKey: true, shiftKey: true, bubbles: true }));
  });
  await expect(page.locator(".workbench")).toHaveAttribute("data-sidebar", "sftp");
  expect(await page.evaluate(() => !!document.elementFromPoint(8, 8)?.closest(".ui-dialog-overlay"))).toBe(true);
  await page.mouse.click(8, 8); await expect(modal).toHaveAttribute("data-state", "open");
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
  await modal.getByRole("button", { name: "取消", exact: true }).click(); await expect(modal).toHaveCount(0);
  await expect(files.getByRole("checkbox", { name: "选择 保留文件.txt", exact: true })).toBeChecked();
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});

test("SFTP waits for negotiation, passes raw special paths and keeps polling while hidden", async ({ page }) => {
  await seed(page); const id = await connect(page);
  expect((await sshCalls(page, "tool_start")).at(-1)!.args.request).toMatchObject({ sftp: true, sftpTarget: { hostId: first.id, label: first.name }, command: "", forward: null, timeoutMs: null });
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
  await dialog(page).getByRole("button", { name: "收起SFTP 文件管理侧栏" }).click();
  await tasks(page, id, [task("hidden-transfer", "transferring")]);
  await expect.poll(async () => (await sshCalls(page, "sftp_tasks")).length).toBeGreaterThan(before);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  await chooseApplicationAction(page, "SFTP 文件管理 · 1");
  await expect(dialog(page).getByText("↑ 上传 hidden-transfer.bin", { exact: true })).toBeVisible();
  await dialog(page).screenshot({ path: ".local/sftp-files/frontend-window.png" });
  expect((await sshCalls(page, "tool_ack")).map(call => call.args.sequence)).toEqual(expect.arrayContaining([10, 11]));
});

test("hiding files clears only selections that become invisible", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id);
  await directory(page, id, [entry("visible.bin"), entry(".hidden-one"), entry(".hidden-two")]);
  const files = dialog(page);
  await files.getByRole("checkbox", { name: "显示隐藏文件", exact: true }).click();
  for (const name of ["visible.bin", ".hidden-one", ".hidden-two"]) await files.getByRole("checkbox", { name: `选择 ${name}`, exact: true }).check();
  await expect(files).toContainText("已选 3 项");
  await files.getByRole("checkbox", { name: "显示隐藏文件", exact: true }).click();
  await expect(files.getByRole("checkbox", { name: "选择 visible.bin", exact: true })).toBeChecked();
  await expect(files).toContainText("显示 1 项，已选 1 项");
  await files.getByRole("button", { name: "删除所选条目", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "确认删除远端条目", exact: true });
  await expect(confirmation.getByRole("region", { name: "待确认项目", exact: true }).getByRole("listitem")).toHaveText(["visible.bin"]);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await files.getByRole("checkbox", { name: "显示隐藏文件", exact: true }).click();
  for (const name of [".hidden-one", ".hidden-two"]) await expect(files.getByRole("checkbox", { name: `选择 ${name}`, exact: true })).not.toBeChecked();
  await files.getByRole("button", { name: "清除选择", exact: true }).click();
  await expect(files).toContainText("已选 0 项");
  await expect(files.getByRole("button", { name: "下载所选文件", exact: true })).toBeDisabled();
  await expect(files.getByRole("button", { name: "删除所选条目", exact: true })).toBeDisabled();
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
});

test("pending native pickers keep busy state with their own connection", async ({ page }) => {
  await seed(page); const one = await connect(page); await ready(page, one); await directory(page, one, []);
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const previous = runtime.invoke;
    (window as any).__uiHolds = [];
    runtime.invoke = (command: string, args: any) => command === "sftp_upload"
      ? new Promise(resolve => (window as any).__uiHolds.push({ jobId: args.jobId, resolve })) : previous(command, args);
  });
  const upload = dialog(page).getByRole("button", { name: "上传文件", exact: true });
  await upload.click(); await expect(upload).toBeDisabled();
  const two = await connect(page, second.name); await ready(page, two); await directory(page, two, []);
  await upload.click(); await expect(upload).toBeDisabled();
  await select(page, first.name); await expect(upload).toBeDisabled();
  await page.evaluate(id => (window as any).__uiHolds.find((value: any) => value.jobId === id).resolve(), one);
  await expect(upload).toBeEnabled();
  await select(page, second.name); await expect(upload).toBeDisabled();
  await expect(dialog(page).getByRole("button", { name: "刷新目录", exact: true })).toBeEnabled();
  await dialog(page).getByRole("button", { name: "刷新目录", exact: true }).click(); await directory(page, two, []);
  await expect(upload).toBeDisabled();
  await page.evaluate(id => (window as any).__uiHolds.find((value: any) => value.jobId === id).resolve(), two);
  await expect(upload).toBeEnabled();
});

test('context and overview switches preserve a pending picker with its original job and directory',async({page})=>{
  await seed(page);const one=await connect(page);await ready(page,one);await directory(page,one,[]);
  await page.evaluate(()=>{const runtime=(window as any).__TAURI_INTERNALS__,previous=runtime.invoke;(window as any).__contextPickers=[];runtime.invoke=(command:string,args:any)=>command==='sftp_upload'?new Promise(resolve=>(window as any).__contextPickers.push({...args,resolve})):previous(command,args);});
  await dialog(page).getByRole('button',{name:'上传文件',exact:true}).click();await dialog(page).getByRole('button',{name:'收起SFTP 文件管理侧栏'}).click();
  await setConnectionPanelOpen(page, true);await page.getByRole('button',{name:`${second.name} 操作`,exact:true}).click();await page.getByRole('menuitem',{name:'SFTP 文件管理',exact:true}).click();
  const two=await connect(page,second.name);await ready(page,two);await directory(page,two,[]);await expect(dialog(page).getByRole('button',{name:'上传文件',exact:true})).toBeEnabled();
  await openBackground(page);const hub=page.getByRole("complementary", { name: "后台", exact: true });await hub.getByRole('button',{name:`打开并管理 SFTP · ${first.name}`,exact:true}).click();
  await expect(dialog(page).getByRole('combobox',{name:'文件主机',exact:true})).toContainText(first.name);await expect(dialog(page).getByRole('button',{name:'上传文件',exact:true})).toBeDisabled();
  const request=await page.evaluate(()=>(window as any).__contextPickers.map(({jobId,directory}:any)=>({jobId,directory})));expect(request).toEqual([{jobId:one,directory:'/home/remote'}]);
  await page.evaluate(()=>(window as any).__contextPickers[0].resolve());await expect(dialog(page).getByRole('button',{name:'上传文件',exact:true})).toBeEnabled();expect(await sshCalls(page,'tool_cancel')).toHaveLength(0);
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
  await dialog(page).getByRole("button", { name: "上传文件", exact: true }).click();
  expect((await sshCalls(page, "sftp_upload")).at(-1)!.args.jobId).toBe(id);
});

test("metadata generations and multiple hosts preserve exact target ownership", async ({ page }) => {
  await seed(page); const one = await connect(page); await ready(page, one);
  const oldRequest = await directory(page, one, [entry("old.bin")], true);
  await dialog(page).getByRole("button", { name: "加载更多条目", exact: true }).click();
  expect((await sshCalls(page, "sftp_action")).at(-1)!.args.action.requestId).toBe(oldRequest);
  await directory(page, one, [entry("page-two.bin")]);
  await dialog(page).getByRole("textbox", { name: "远端路径", exact: true }).fill("/new");
  await expect(dialog(page)).toContainText("尚未前往输入路径；当前路径：/home/remote");
  await dialog(page).getByRole("button", { name: "前往", exact: true }).click();
  await directory(page, one, [entry("new.bin")], false, "/new");
  await expect(dialog(page)).not.toContainText("尚未前往输入路径");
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
  await expect(dialog(page).getByRole("textbox", { name: "远端路径", exact: true })).toHaveValue("/resolved/actual");
  await dialog(page).getByRole("button", { name: "连接信息与传输说明", exact: true }).click();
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
  await directory(page, id, []);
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
  await setConnectionPanelOpen(page, true);
  await page.getByRole("button", { name: `打开 ${first.name} 终端`, exact: true }).click();
  await chooseApplicationAction(page, "SFTP 文件管理");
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
  const backgroundFiles = page.locator("#sftp-panel");
  await expect(backgroundFiles.getByText("正在连接", { exact: true })).toHaveText("正在连接");
  await expect(backgroundFiles.locator("button").filter({ hasText: /^上传文件$/u })).toBeDisabled();
  await authentication.getByRole("button", { name: "取消此工具作业", exact: true }).click();
  await expect(authentication).not.toBeVisible();
  await check.getByRole("button", { name: "关闭工具检查", exact: true }).click();
  await chooseApplicationAction(page, "SFTP 文件管理");
  await expect(dialog(page).getByText("正在连接", { exact: true })).toBeVisible();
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
  await dialog(page).getByText("上次连接的任务记录", { exact: true }).click();
  for (const [name, state] of [["last-completed", "已完成"], ["last-uncertain", "结果未确定"], ["last-paused", "已暂停"]]) await expect(dialog(page).getByRole("listitem", { name: `${name}.bin ${state}`, exact: true })).toBeVisible();
  await expect(dialog(page)).toContainText("结果未确定：/exact/final-mutation：最终回执未确定");
});

test("directory upload and mixed downloads use batch commands while plain files retain native save behavior", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, [entry("file '中文.bin"), entry("folder", "directory"), entry("link", "symlink")]);
  await dialog(page).getByRole("button", { name: "上传目录", exact: true }).click();
  expect((await sshCalls(page, "sftp_upload_directories")).at(-1)!.args).toEqual({ jobId: id, directory: "/home/remote", recoverable: true });
  await dialog(page).getByRole("checkbox", { name: "选择 file '中文.bin", exact: true }).click();
  await dialog(page).getByRole("button", { name: "下载所选文件", exact: true }).click();
  expect((await sshCalls(page, "sftp_download")).at(-1)!.args).toEqual({ jobId: id, paths: ["/home/remote/file '中文.bin"] });
  await dialog(page).getByRole("checkbox", { name: "选择 folder", exact: true }).click();
  await dialog(page).getByRole("button", { name: "下载所选文件及目录", exact: true }).click();
  expect((await sshCalls(page, "sftp_download_tree")).at(-1)!.args).toEqual({ jobId: id, paths: ["/home/remote/file '中文.bin", "/home/remote/folder"], recoverable: true });
  await dialog(page).getByRole("checkbox", { name: "选择 link", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "下载所选文件及目录", exact: true })).toBeDisabled();
  expect(await sshCalls(page, "sftp_download")).toHaveLength(1); expect(await sshCalls(page, "sftp_download_tree")).toHaveLength(1);
});

test("large directory batches retain only one 64-item page and cancel or disconnect the whole batch", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, []);
  await setBatch(page, id, batch("large"), Array.from({ length: 130 }, (_, index) => batchEntry(index)));
  const summary = dialog(page).getByRole("region", { name: "当前目录批次", exact: true });
  await expect(summary).toContainText("总计 130 项 · 完成 3 · 跳过 2 · 失败 1");
  expect(await sshCalls(page, "sftp_batch_entries")).toHaveLength(0);
  await expect(dialog(page).getByRole("button", { name: "上传目录", exact: true })).toBeDisabled();
  await expect(dialog(page).getByRole("button", { name: "上传文件", exact: true })).toBeEnabled();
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
  await dialog(page).getByRole("button", { name: "断开当前主机", exact: true }).click();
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
  await dialog(page).getByRole("button", { name: "上传目录", exact: true }).click();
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
  const reconnect = dialog(page).getByRole("button", { name: "重新连接", exact: true });
  await expect(reconnect).toBeDisabled(); await expect(dialog(page)).toContainText("正在收集最终结果");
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
  await expect(dialog(page).getByRole("button", { name: "上传目录", exact: true })).toBeDisabled();
  await dialog(page).getByRole("checkbox", { name: "选择 plain.bin", exact: true }).click();
  await dialog(page).getByRole("button", { name: "下载所选文件", exact: true }).click();
  expect((await sshCalls(page, "sftp_download")).at(-1)!.args.jobId).toBe(secondId);
  await dialog(page).getByRole("checkbox", { name: "选择 folder", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "下载所选文件及目录", exact: true })).toBeDisabled();
  await emitSsh(page, secondId, { type: "finished", reason: "cancelled", exitCode: 0, message: "空连接结束" });
  const thirdId = await connect(page); await ready(page, thirdId); await directory(page, thirdId, []);
  await expect(previous).toContainText("/exact/中文\\nuncertain.bin");
  await previous.getByRole("button", { name: "已人工核实此批次结果", exact: true }).click();
  expect((await sshCalls(page, "sftp_acknowledge_batch")).at(-1)!.args).toEqual({ jobId: original, batchId: "uncertain" });
  await expect(previous).toContainText("已人工核实"); await expect(dialog(page).getByRole("button", { name: "上传目录", exact: true })).toBeEnabled();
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
  await expect(dialog(page)).toContainText("合成核实请求失败"); await expect(dialog(page).getByRole("button", { name: "上传目录", exact: true })).toBeDisabled();
  await expect(previous.getByRole("button", { name: "已人工核实此批次结果", exact: true })).toBeVisible();
  await page.evaluate(id => { const state = (window as any).__sftpTest; state.failAcknowledge = false; state.releasedJobs.push(id); }, id);
  await previous.getByRole("button", { name: "已人工核实此批次结果", exact: true }).click();
  await expect(previous).toContainText("已人工核实"); await expect(previous).toContainText("/exact/released-result");
  await expect(dialog(page)).toContainText("原目录批次快照已释放；已按您的人工核实标记记录结果");
  await expect(dialog(page).getByRole("button", { name: "上传目录", exact: true })).toBeEnabled();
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
  await tasks(page, id, Array.from({ length: 20 }, (_, index) => task(`queue-${index}`, "completed", { path: `${path}/queue-${index}.bin` })));
  const files = dialog(page); const globalEntry = page.locator('button[aria-label="后台"]');
  const queue = files.getByRole("region", { name: "当前连接传输任务", exact: true });
  await expect(queue.getByRole("listitem")).toHaveCount(20);
  await files.evaluate(element => (window as any).__fullHeightFiles = element);
  const hit = () => globalEntry.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const target = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    return { entry: element.contains(target), overlay: !!target?.closest(".ui-dialog-overlay") };
  });
  const geometry = await files.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const trigger = document.querySelector('button[aria-label="后台"]')!.getBoundingClientRect();
    const rail = document.querySelector(".activity-bar")!.getBoundingClientRect();
    return { top: bounds.top - rail.top, height: bounds.height - rail.height, overlapsEntry: trigger.y + trigger.height / 2 >= bounds.top && trigger.y + trigger.height / 2 <= bounds.bottom && trigger.x + trigger.width / 2 >= bounds.left && trigger.x + trigger.width / 2 <= bounds.right };
  });
  expect(geometry.top).toBeCloseTo(0, 0); expect(geometry.height).toBeCloseTo(0, 0); expect(geometry.overlapsEntry).toBe(false);
  await expect.poll(hit).toEqual({ entry: true, overlay: false });
  await globalEntry.click();
  const hub = page.getByRole("complementary", { name: "后台", exact: true });
  await expect(hub).toBeVisible();
  await hub.getByRole("button", { name: `打开并管理 SFTP · ${first.name}`, exact: true }).click();
  await expect(hub).toBeHidden();
  expect(await files.evaluate(element => element === (window as any).__fullHeightFiles)).toBe(true);
  await expect(files.getByRole("textbox", { name: "远端路径", exact: true })).toHaveValue(path);
  await queue.focus(); await queue.press("End");
  await expect.poll(() => queue.evaluate(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop))).toBeLessThanOrEqual(1);
  const scrollTop = await queue.evaluate(element => element.scrollTop);
  await globalEntry.focus(); await globalEntry.press("Enter"); await expect(hub).toBeVisible();
  const manage = hub.getByRole("button", { name: `打开并管理 SFTP · ${first.name}`, exact: true });
  await manage.focus(); await manage.press("Enter"); await expect(hub).toBeHidden();
  expect(await queue.evaluate(element => element.scrollTop)).toBe(scrollTop);
  await files.getByRole("checkbox", { name: "选择 notes.txt", exact: true }).check();
  await files.getByRole("button", { name: "删除所选条目", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "确认删除远端条目", exact: true });
  await expect(confirmation).toBeVisible(); await expect(globalEntry).toBeDisabled();
  await expect.poll(hit).toEqual({ entry: false, overlay: true });
  const focusInside = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"][aria-modal="true"]'));
  await page.keyboard.press("Tab"); expect(await focusInside()).toBe(true); await expect(page.locator("#background-panel")).toHaveJSProperty("hidden", true);
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(globalEntry).toBeEnabled();
  await emitSsh(page, id, { type: "prompt", id: "full-height-auth", text: "Password" });
  const auth = page.getByRole("dialog", { name: "工具 SSH 认证", exact: true });
  await expect(auth).toBeFocused(); await expect(globalEntry).toBeDisabled();
  await expect.poll(hit).toEqual({ entry: false, overlay: true });
  await page.keyboard.press("Tab"); expect(await focusInside()).toBe(true);
  await auth.getByLabel("认证响应").fill("synthetic-response");
  await auth.getByRole("button", { name: "提交响应", exact: true }).click();
  await expect(auth).toHaveCount(0); await expect(hub).toBeHidden(); await expect(globalEntry).toBeEnabled();
  await expect.poll(hit).toEqual({ entry: true, overlay: false });
  await globalEntry.click(); await expect(hub).toBeVisible();
  await globalEntry.click(); await expect(hub).toBeHidden();
  expect(await sshCalls(page, "tool_start")).toHaveLength(1); expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
  expect((await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "remove")).toHaveLength(0);
});

for (const theme of ["dark", "light"]) test(`file layout wraps full names, aligns fields and keyboard-scrolls queues in ${theme}`, async ({ page }) => {
  await page.addInitScript(value => localStorage.setItem("mono-theme", value), theme);
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page); const id = await connect(page); await ready(page, id);
  await directory(page, id, [entry("archive", "directory"), entry("notes.txt"), entry("report.csv")]);
  await expect(dialog(page).getByRole("checkbox", { name: "选择 notes.txt", exact: true })).toBeVisible();
  const normalLayout = await dialog(page).evaluate(element => {
    const body = element.querySelector(".tool-sidebar-body")!; body.scrollTop = 0;
    const visible = body.getBoundingClientRect();
    return [...element.querySelectorAll('.sftp-table thead, .sftp-table tbody [role="checkbox"]')].map(item => {
      const rect = item.getBoundingClientRect(); return Math.max(visible.top - rect.top, rect.bottom - visible.bottom);
    });
  });
  expect(normalLayout).toHaveLength(4); expect(Math.max(...normalLayout)).toBeLessThanOrEqual(0);
  await dialog(page).screenshot({ path: `.local/sftp-files/frontend-normal-${theme}-920.png`, animations: "disabled" });
  await directory(page, id, [entry("long-directory-" + "x".repeat(220), "directory"), entry("plain-file-" + "y".repeat(220))]);
  await tasks(page, id, Array.from({ length: 20 }, (_, index) => task(`queue-${index}`, "completed")));
  const queue = dialog(page).getByRole("region", { name: "当前连接传输任务", exact: true });
  await expect(queue.getByRole("listitem")).toHaveCount(20);
  for (const viewport of [{ width: 1280, height: 880 }, { width: 920, height: 620 }, { width: 560, height: 720 }]) {
    await page.setViewportSize(viewport);
    const layout = await dialog(page).evaluate(element => {
      const body = element.querySelector(".tool-sidebar-body")!;
      body.scrollTop = 0;
      const directory = element.querySelector(".sftp-directory")!;
      const table = element.querySelector(".sftp-table")!;
      const toolbar = element.querySelector(".sftp-toolbar")!;
      const select = toolbar.querySelector('[role="combobox"]')!;
      const button = [...toolbar.querySelectorAll("button")].find(value => value.textContent === "重新连接")!;
      const label = element.querySelector(".sftp-entry-label")!;
      return { bodyOverflow: body.scrollWidth - body.clientWidth, tableOverflow: table.getBoundingClientRect().width - directory.clientWidth,
        stacked: button.getBoundingClientRect().top >= select.getBoundingClientRect().bottom,
        compact: element.clientWidth <= 590, baseline: Math.abs(button.getBoundingClientRect().bottom - select.getBoundingClientRect().bottom), labelOverflow: label.scrollWidth - label.clientWidth, labelHeight: label.getBoundingClientRect().height };
    });
    expect(layout.bodyOverflow).toBeLessThanOrEqual(1); expect(layout.tableOverflow).toBeLessThanOrEqual(1);
    if (layout.compact) expect(layout.stacked).toBe(true); else expect(layout.baseline).toBeLessThanOrEqual(1); expect(layout.labelOverflow).toBeLessThanOrEqual(1); expect(layout.labelHeight).toBeGreaterThan(22);
    await expect(queue).toHaveAttribute("tabindex", "0"); await expect(queue).toHaveClass(/ui-scroll-area/u);
    await queue.focus(); await queue.press("End");
    await expect.poll(async () => queue.evaluate(value => value.scrollTop)).toBeGreaterThan(0);
    await dialog(page).screenshot({ path: `.local/sftp-files/frontend-${theme}-${viewport.width}.png`, animations: "disabled" });
  }
});

test("compact file rows keep timestamps and permissions inside their own cells at minimum sidebar width", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("suterm.sidebar-width.v1", "180"));
  await seed(page);
  const id = await connect(page);
  await ready(page, id);
  await directory(page, id, [entry("binary with a long readable name.dat")]);
  const cells = dialog(page).locator(".sftp-table tbody tr").first().locator("td");
  await expect(cells).toHaveCount(6);
  const date = cells.nth(4), mode = cells.nth(5);
  await expect(date).toContainText("2023");
  await expect(mode).toHaveText("0644");
  const metrics = await date.evaluate(cell => {
    const date = document.createRange();
    date.selectNodeContents(cell);
    const edge = cell.nextElementSibling!.getBoundingClientRect().left;
    return { wrap: getComputedStyle(cell).whiteSpace, overflow: cell.scrollWidth - cell.clientWidth,
      overlaps: [...date.getClientRects()].some(rect => rect.right > edge + 1) };
  });
  expect(metrics.wrap).toBe("normal");
  expect(metrics.overflow).toBeLessThanOrEqual(1);
  expect(metrics.overlaps).toBe(false);
});

test("directory transfer mode is explicit, survives errors and never alters ordinary file commands", async ({ page }) => {
  await seed(page); const id = await connect(page); await ready(page, id); await directory(page, id, [entry("plain.bin"), entry("folder", "directory")]);
  const mode = dialog(page).getByRole("combobox", { name: "新目录批次传输模式", exact: true });
  await expect(mode).toContainText("安全可恢复（默认）");
  await page.evaluate(() => { (window as any).__sftpTest.failBatchStart = true; });
  await dialog(page).getByRole("button", { name: "上传目录", exact: true }).click();
  await expect(dialog(page)).toContainText("服务器能力不足，目录批次未开始");
  await expect(mode).toContainText("安全可恢复（默认）");
  expect((await sshCalls(page, "sftp_upload_directories")).at(-1)!.args.recoverable).toBe(true);
  await mode.click(); await page.getByRole("option", { name: "仅本次传输，不支持恢复", exact: true }).click();
  await dialog(page).getByRole("button", { name: "上传目录", exact: true }).click();
  await expect(dialog(page)).toContainText("服务器能力不足，目录批次未开始"); await expect(mode).toContainText("仅本次传输，不支持恢复");
  await page.evaluate(() => { (window as any).__sftpTest.failBatchStart = false; });
  await dialog(page).getByRole("button", { name: "上传目录", exact: true }).click();
  expect((await sshCalls(page, "sftp_upload_directories")).at(-1)!.args).toEqual({ jobId: id, directory: "/home/remote", recoverable: false });
  await dialog(page).getByRole("checkbox", { name: "选择 plain.bin", exact: true }).check();
  await dialog(page).getByRole("button", { name: "下载所选文件", exact: true }).click();
  expect((await sshCalls(page, "sftp_download")).at(-1)!.args).toEqual({ jobId: id, paths: ["/home/remote/plain.bin"] });
  await dialog(page).getByRole("checkbox", { name: "选择 folder", exact: true }).check();
  await dialog(page).getByRole("button", { name: "下载所选文件及目录", exact: true }).click();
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
