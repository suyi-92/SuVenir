import { fileMore, fileRow, fileOptionDialog } from "./sftp-explorer-fixture";
import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, sshCalls } from "./ssh-fixture";

const host = { id: "maintenance-host", name: "维护测试主机", address: "192.0.2.44", port: 22, user: "tester", group: "测试", note: "" };
test("editor regex replaces captured text and previews remote Markdown and source safely", async ({ page }) => {
  const raw = "# Hello\r\nkey=12\rkey=34\n<img src=x onerror=alert(1)>";
  const editor = await open(page, raw, false, undefined, false, ["readme.md", "example.ts"]);
  await editor.getByRole("checkbox", { name: "正则表达式" }).check();
  await editor.getByRole("textbox", { name: "查找", exact: true }).fill("key=(\\d+)");
  await editor.getByRole("textbox", { name: "替换为", exact: true }).fill("value-$1");
  await editor.getByRole("button", { name: "全部替换", exact: true }).click();
  await expect(editor.getByText("已替换 2 处。", { exact: true })).toBeVisible();

  const picker = editor.getByRole("combobox", { name: "打开当前目录中的文件" });
  await picker.click();
  await page.getByRole("option", { name: "readme.md", exact: true }).click();
  await editor.getByRole("button", { name: "Markdown 预览" }).click();
  const preview = editor.getByRole("region", { name: "Markdown 内容" });
  await expect(preview.getByRole("heading", { name: "Hello" })).toBeVisible();
  await expect(preview).toContainText("<img src=x onerror=alert(1)>");
  await expect(preview.locator("img")).toHaveCount(0);

  await picker.click();
  await page.getByRole("option", { name: "example.ts", exact: true }).click();
  await editor.getByRole("button", { name: "语法预览" }).click();
  await expect(editor.getByRole("region", { name: "语法预览内容" }).locator(".sftp-syntax-number")).toHaveText(["12", "34", "1"]);

  await editor.getByRole("button", { name: "切换到文件 /remote/编辑.txt", exact: true }).click();
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__maintenance.saves.at(-1)?.text))
    .toBe(raw.replace(/key=(\d+)/gu, "value-$1"));
});

test("editor times out an expensive regex while keeping draft operations responsive", async ({ page }) => {
  const raw = "a".repeat(90) + "X";
  const editor = await open(page, raw);
  await editor.getByRole("checkbox", { name: "正则表达式" }).check();
  await editor.getByRole("textbox", { name: "查找", exact: true }).fill("(a+)+$");
  await editor.getByRole("button", { name: "查找下一个", exact: true }).click();
  await expect(editor.getByText(/查找超时/u)).toBeVisible();
  const content = editor.getByRole("textbox", { name: "文件内容" });
  await expect(content).toHaveValue(raw);
  await editor.getByRole("textbox", { name: "查找", exact: true }).fill("X");
  await editor.getByRole("button", { name: "查找下一个", exact: true }).click();
  await expect(content).toBeFocused();
  await expect(content).toHaveJSProperty("selectionStart", raw.length - 1);
  await expect(content).toHaveJSProperty("selectionEnd", raw.length);
});

test("editor project navigation opens a lazily listed file and keeps per-document undo", async ({ page }) => {
  const editor = await open(page, "original", false, undefined, false, [], ["project"]);
  const text = editor.getByRole("textbox", { name: "文件内容" });
  await text.fill("first draft");
  await editor.getByRole("button", { name: "以当前 SFTP 目录为项目根" }).click();
  const project = editor.getByRole("region", { name: "远端项目导航" });
  await expect(project.getByRole("button", { name: "项目上级目录" })).toBeDisabled();
  const chooser = project.getByRole("combobox", { name: "打开项目文件或目录" });
  await chooser.click();
  await page.getByRole("option", { name: "project/", exact: true }).click();
  await expect(project.getByText("正在读取项目目录…")).toBeVisible();
  const list = async () => (await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "list" && call.args.action.path === "/remote/project").at(-1);
  await expect.poll(async () => Boolean(await list())).toBe(true);
  const entry = (await list())!;
  await emitSsh(page, entry.args.jobId, { type: "sftp", sequence: 12, event: { type: "directory",
    requestId: entry.args.action.requestId, path: "/remote/project", entries: [
      { name: "nested.txt", kind: "file", size: 8, modified: 1700000000, permissions: 0o644 },
    ], append: false, more: false } });
  await chooser.click();
  await page.getByRole("option", { name: "nested.txt", exact: true }).click();
  await expect(text).toHaveValue("original");
  await text.fill("second draft");
  await editor.getByRole("button", { name: "切换到文件 /remote/编辑.txt", exact: true }).click();
  await expect(text).toHaveValue("first draft");
  await editor.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(text).toHaveValue("original");
  await editor.getByRole("button", { name: "重做", exact: true }).click();
  await expect(text).toHaveValue("first draft");
  await editor.getByRole("button", { name: "切换到文件 /remote/project/nested.txt", exact: true }).click();
  await expect(text).toHaveValue("second draft");
  await editor.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(text).toHaveValue("original");
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  await emitSsh(page, entry.args.jobId, { type: "finished", reason: "failed", exitCode: null, message: "synthetic disconnect" });
  await expect(project.getByText("项目连接已变化，请重新选择项目根目录。")).toBeVisible();
  await expect(chooser).toHaveCount(0);
  await expect(text).toHaveValue("original");
});

async function open(page: Page, raw: string, autoRecover = false, securityContext?: string, lifecycleTest = false, extraFiles: string[] = [], extraDirectories: string[] = []) {
  await installSshMock(page);
  await page.addInitScript(({ raw, lifecycleTest }) => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    const state = { raw, saves: [] as any[], saveJobs: [] as string[], saveState: "completed", requests: [] as any[] };
    (window as any).__maintenance = state;
    const lifecycleCallbacks = new Map<number, (event: unknown) => void>(); let lifecycleHandler = 0;
    if (lifecycleTest) {
      const transform = runtime.transformCallback;
      runtime.transformCallback = (...args: any[]) => { const id = transform(...args); lifecycleCallbacks.set(id, args[0]); return id; };
      (state as any).requestLifecycle = () => { const callback = lifecycleCallbacks.get(lifecycleHandler); if (!callback) throw Error("Lifecycle listener was not registered"); callback({ payload: { id: 101, action: "close" } }); };
    }
    runtime.invoke = async (command: string, args: any = {}) => {
      if (lifecycleTest && command === "plugin:event|listen" && args.event === "app-lifecycle-request") { lifecycleHandler = args.handler; return args.handler; }
      if (command === "sftp_tasks") return { tasks: [], operations: [], next: null, pauseState: "running" };
      if (command === "sftp_batch_status") return { batch: null };
      if (command === "sftp_maintenance_request") {
        const request = args.request;
        state.requests.push(structuredClone(request));
        if (request.type === "open") return { path: request.path, text: state.raw, encoding: "utf8", bom: false, sha: "a".repeat(64), permissions: 0o6751, bytes: new TextEncoder().encode(state.raw).length };
        if (request.type === "save") { state.saves.push(structuredClone(request)); state.saveJobs.push(args.jobId); return { state: state.saveState, sha: state.saveState === "completed" ? "b".repeat(64) : undefined, message: state.saveState === "completed" ? "" : "合成保存失败，草稿保留", path: request.path, temporary: "/remote/.suterm-edit-exact.part" }; }
        if (request.type === "plans") return { plans: [], issues: [] };
      }
      return await previous(command, args);
    };
  }, { raw, lifecycleTest });
  await page.goto("/");
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), host);
  await page.reload();
  if (autoRecover) await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await chooseApplicationAction(page, "文件");
  const files = page.getByRole("complementary", { name: "文件", exact: true });
  await files.getByRole("combobox", { name: "文件主机", exact: true }).click();
  await page.getByRole("option", { name: host.name, exact: true }).click();
  await files.getByRole("button", { name: "连接", exact: true }).click();
  const jobId = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  if (securityContext) await emitSsh(page, jobId, { type: "transport", transportId: "editor-transport-a", epoch: "editor-epoch-a", channelId: 1, pid: 12345, securityContext, effectiveConfig: { hostname: ["192.0.2.44"], user: ["tester"], port: ["22"] } });
  await emitSsh(page, jobId, { type: "sftp", sequence: 10, event: { type: "ready", path: "/remote", hardlink: true, posixRename: true } });
  await expect.poll(async () => (await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "list").length).toBeGreaterThan(0);
  const action = (await sshCalls(page, "sftp_action")).filter(call => call.args.action.type === "list").at(-1)!.args.action;
  await emitSsh(page, jobId, { type: "sftp", sequence: 11, event: { type: "directory", requestId: action.requestId, path: "/remote", entries:
    [...["编辑.txt", ...extraFiles].map(name => ({ name, kind: "file", size: raw.length, modified: 1_700_000_000, permissions: 0o6751 })),
      ...extraDirectories.map(name => ({ name, kind: "directory", size: null, modified: 1_700_000_000, permissions: 0o755 }))], more: false, append: false } });
  if (autoRecover) {
    await fileMore(page,"连接选项");
    await fileOptionDialog(page, "连接选项").getByRole("checkbox", { name: `${host.name} · SFTP断线后自动重连（仅本次运行）`, exact: true }).check();
  }
  await fileRow(page,"编辑.txt").dblclick();
  const editor = page.getByRole("dialog", { name: "内置文本编辑", exact: true });
  await expect(editor.getByRole("textbox", { name: "文件内容", exact: true })).toBeEnabled();
  return editor;
}

test("switching between remote document tabs keeps each unsaved draft and save target", async ({ page }) => {
  const editor = await open(page, "original", false, undefined, false, ["另一个.txt"]);
  const content = editor.getByRole("textbox", { name: "文件内容", exact: true });
  await content.fill("first draft");
  await editor.getByRole("combobox", { name: "打开当前目录中的文件" }).click();
  await page.getByRole("option", { name: "另一个.txt", exact: true }).click();
  const tabs = editor.getByRole("group", { name: "已打开的远端文件" });
  const second = tabs.getByRole("button", { name: "切换到文件 /remote/另一个.txt", exact: true });
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await expect(content).toHaveValue("original");
  await content.fill("second draft");
  await tabs.getByRole("button", { name: "切换到文件 /remote/编辑.txt", exact: true }).click();
  await expect(content).toHaveValue("first draft");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__maintenance.saves.at(-1)?.path)).toBe("/remote/编辑.txt");
  await second.click();
  await expect(content).toHaveValue("second draft");
});

for (const [label, raw] of [["CRLF", "a\r\nb"], ["CR", "a\rb"], ["mixed", "中\r\n文\r😀\nlast"]]) {
  test(`editor ${label} DOM last input is included before save-and-close with original line endings`, async ({ page }) => {
    const editor = await open(page, raw);
    const content = editor.getByRole("textbox", { name: "文件内容", exact: true });
    await content.focus(); await content.press("Control+End"); await content.pressSequentially("末尾X");
    await editor.getByRole("button", { name: "关闭编辑稿", exact: true }).click();
    const close = page.getByRole("dialog", { name: "关闭未保存编辑稿", exact: true });
    await close.getByRole("button", { name: "保存并关闭", exact: true }).click();
    await expect(editor).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__maintenance.saves.at(-1).text)).toBe(raw + "末尾X");
  });
}
test("2MiB input, final tail, undo/redo and immediate close remain bounded and save the whole document", async ({ page }) => {
  const editor = await open(page, "");
  const content = editor.getByRole("textbox", { name: "文件内容", exact: true });
  const input = "x".repeat(2 * 1024 * 1024 - 64);
  const began = Date.now();
  await content.fill(input); await content.press("Control+End"); await content.pressSequentially("TAIL");
  await content.press("Control+z"); await content.press("Control+y");
  await editor.getByRole("button", { name: "关闭编辑稿", exact: true }).click();
  await page.getByRole("dialog", { name: "关闭未保存编辑稿", exact: true }).getByRole("button", { name: "保存并关闭", exact: true }).click();
  await expect(editor).toHaveCount(0);
  const saved = await page.evaluate(() => { const text = (window as any).__maintenance.saves.at(-1).text; return { length: text.length, tail: text.slice(-4) }; });
  expect(saved).toEqual({ length: input.length + 4, tail: "TAIL" });
  expect(Date.now() - began).toBeLessThan(10_000);
});
test("failed save retains dirty text and close cancellation returns to editing", async ({ page }) => {
  const editor = await open(page, "original\r\ntext");
  const content = editor.getByRole("textbox", { name: "文件内容", exact: true });
  await content.focus(); await content.press("Control+End"); await content.pressSequentially("!");
  await editor.getByRole("button", { name: "关闭编辑稿", exact: true }).click();
  const close = page.getByRole("dialog", { name: "关闭未保存编辑稿", exact: true });
  await close.getByRole("button", { name: "取消关闭", exact: true }).click();
  await expect(content).toBeEnabled(); await expect(content).toHaveValue("original\ntext!");
  await page.evaluate(() => { (window as any).__maintenance.saveState = "failed"; });
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editor).toContainText("合成保存失败，草稿保留");
  await expect(content).toHaveValue("original\ntext!");
});
test("same-run SFTP same-context reconnection explicitly rebinds the latest draft and preserves the original SHA", async ({ page }) => {
  const editor = await open(page, "original\r\ntext", true, "context-a");
  const content = editor.getByRole("textbox", { name: "文件内容", exact: true });
  await content.fill("local\nedit");
  const originalJob = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  await emitSsh(page, originalJob, { type: "finished", reason: "failed", exitCode: null, message: "合成断线" });
  await expect.poll(async () => (await sshCalls(page, "tool_start")).length).toBe(2);
  const nextJob = (await sshCalls(page, "tool_start")).at(-1)!.args.request.jobId;
  expect(nextJob).not.toBe(originalJob);
  await emitSsh(page, nextJob, { type: "transport", transportId: "editor-transport-b", epoch: "editor-epoch-b", channelId: 1, pid: 12346, securityContext: "context-a", effectiveConfig: { hostname: ["192.0.2.44"], user: ["tester"], port: ["22"] } });
  await emitSsh(page, nextJob, { type: "sftp", sequence: 10, event: { type: "ready", path: "/remote", hardlink: true, posixRename: true } });
  const rebind = editor.getByRole("button", { name: "绑定当前原目标连接", exact: true });
  await expect(editor).toContainText("当前实际目标 tester@192.0.2.44:22");
  await expect(rebind).toBeEnabled();
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editor).toContainText("请先绑定当前原目标连接再保存");
  expect(await page.evaluate(() => (window as any).__maintenance.saves.length)).toBe(0);
  await content.press("Control+End"); await content.pressSequentially("最后输入");
  await page.evaluate(() => { window.addEventListener("native-editor-flush", event => { (event as CustomEvent).detail.waitUntil(Promise.reject(new Error("SYNTHETIC_REBIND_FLUSH_FAILURE"))); }, { once: true }); });
  await rebind.click();
  await expect(editor).toContainText("SYNTHETIC_REBIND_FLUSH_FAILURE"); await expect(content).toBeEnabled();
  await expect(content).toHaveValue("local\nedit最后输入"); await expect(rebind).toBeEnabled();
  await rebind.click();
  await expect(rebind).toHaveCount(0);
  await expect(content).toHaveValue("local\nedit最后输入");
  await expect(content).toBeEnabled();
  await content.press("Control+End"); await content.pressSequentially("重绑后尾字");
  await page.evaluate(() => { (window as any).__maintenance.saveState = "conflict"; });
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(editor).toContainText("合成保存失败，草稿保留");
  await expect(content).toHaveValue("local\nedit最后输入重绑后尾字");
  const result = await page.evaluate(() => ({ request: (window as any).__maintenance.saves.at(-1), job: (window as any).__maintenance.saveJobs.at(-1) }));
  expect(result.job).toBe(nextJob);
  expect(result.request.baselineSha).toBe("a".repeat(64));
  expect(result.request.text).toBe("local\r\nedit最后输入重绑后尾字");
});

test("editor freeze tokens survive older releases and legacy thaw until every owning operation releases", async ({ page }) => {
  const editor = await open(page, "retained draft"), content = editor.getByRole("textbox", { name: "文件内容", exact: true });
  const freeze = async (detail: boolean | { token: string; frozen: boolean }) => page.evaluate(detail => window.dispatchEvent(new CustomEvent("native-editor-freeze", { detail })), detail);
  await freeze({ token: "operation-a", frozen: true }); await freeze({ token: "operation-b", frozen: true });
  await expect(content).toBeDisabled();
  await freeze({ token: "operation-a", frozen: false }); await freeze(false); await freeze({ token: "unrelated", frozen: false });
  await expect(content).toBeDisabled(); await expect(content).toHaveValue("retained draft");
  await freeze({ token: "operation-b", frozen: false }); await expect(content).toBeEnabled();
  await freeze(true); await freeze({ token: "operation-c", frozen: true }); await freeze(false);
  await expect(content).toBeDisabled();
  await freeze({ token: "operation-c", frozen: false }); await expect(content).toBeEnabled();
  await content.press("Control+End"); await content.pressSequentially(" intact"); await expect(content).toHaveValue("retained draft intact");
});

test("cancelling exit after a partial input flush failure releases only the lifecycle handle", async ({ page }) => {
  const editor = await open(page, "original", false, undefined, true), content = editor.getByRole("textbox", { name: "文件内容", exact: true });
  await content.fill("dirty final tail 😀");
  await page.evaluate(() => {
    window.addEventListener("native-editor-flush", event => { (event as CustomEvent).detail.waitUntil(Promise.reject(new Error("SYNTHETIC_EXIT_FLUSH_FAILURE"))); }, { once: true });
    (window as any).__maintenance.requestLifecycle();
  });
  const exit = page.getByRole("dialog", { name: "退出 SuTerm", exact: true });
  await expect(exit).toBeVisible(); await expect(exit).toContainText("SYNTHETIC_EXIT_FLUSH_FAILURE");
  await expect(page.locator(".sftp-editor textarea")).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("native-editor-freeze", { detail: { token: "other-operation", frozen: true } })));
  await exit.getByRole("button", { name: "取消", exact: true }).click(); await expect(exit).not.toBeVisible();
  await expect(content).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("native-editor-freeze", { detail: { token: "other-operation", frozen: false } })));
  await expect(content).toBeEnabled(); await expect(content).toHaveValue("dirty final tail 😀");
  await content.press("Control+End"); await content.pressSequentially(" continued"); await expect(content).toHaveValue("dirty final tail 😀 continued");
});

test("local plan cleanup works offline and retries persisted cleanup intent after refresh", async ({ page }) => {
  await installSshMock(page);
  await page.addInitScript(() => {
    const previous = (window as any).__TAURI_INTERNALS__.invoke;
    const target = { hostId: "deleted-host", label: "已移除原主机", address: "192.0.2.90", port: 22, user: "tester", sshAlias: null, configRevision: "old-config" };
    const pending = localStorage.getItem("test.cleanupPending") === "true";
    const summary = { id: "offline-plan", kind: "delete", target, remote: "", roots: ["/original/file"], rootCount: 1, localLabel: null, total: 1, counts: { delete: 1 }, issues: [], state: pending ? "cleanupPending" : "preview", completed: 0, uncertain: false, removable: true, cleanupPending: pending };
    (window as any).__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (command === "sftp_maintenance_plans") {
        if (args.planId) return { plan: summary, cursor: 0, entries: pending ? [] : [{ index: 0, path: "/original/file", action: "delete", source: null, destination: { kind: "file" }, result: { state: "pending", message: "", temporary: null } }], next: null };
        return { plans: localStorage.getItem("test.cleanupRemoved") === "true" ? [] : [summary], issues: [], cursor: 0, next: null };
      }
      if (command === "sftp_maintenance_forget") {
        if (!pending) { localStorage.setItem("test.cleanupPending", "true"); throw new Error("合成本地清理中断，容量仍保留"); }
        localStorage.setItem("test.cleanupRemoved", "true"); return { id: args.planId, removed: true };
      }
      return await previous(command, args);
    };
  });
  await page.goto("/");
  for (const attempt of [0, 1]) {
    if (attempt) await page.reload();
    await chooseApplicationAction(page, "文件");
    const files = page.getByRole("complementary", { name: "文件", exact: true });
    await fileMore(page, "本地维护计划");
    await files.getByRole("button", { name: /已移除原主机.*offline-plan/u }).click();
    const plan = page.getByRole("dialog", { name: "递归删除完整计划", exact: true });
    await expect(plan).toContainText("已移除原主机");
    await expect(plan.getByRole("button", { name: "确认执行已预览计划", exact: true })).toBeDisabled();
    await plan.getByRole("button", { name: "移除本地计划材料并释放容量", exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: "移除本地维护计划", exact: true });
    await confirmation.getByRole("button", { name: "确认移除本地计划材料", exact: true }).click();
    if (!attempt) await expect(confirmation).toContainText("合成本地清理中断，容量仍保留");
    else { await expect(confirmation).toHaveCount(0); await expect(files).toContainText("当前页没有可读取的本地维护计划。"); }
    expect(await sshCalls(page, "tool_start")).toHaveLength(0);
    expect(await sshCalls(page, "sftp_action")).toHaveLength(0);
  }
});
test("mirror target extras have a separate exact preview without a connection", async ({ page }) => {
  await installSshMock(page);
  await page.addInitScript(() => {
    const previous = (window as any).__TAURI_INTERNALS__.invoke;
    const plan = { id: "mirror-plan", kind: "mirrorupload", target: { hostId: "original-host", label: "原目标", address: "192.0.2.70", port: 22, user: "tester", sshAlias: null }, remote: "/mirror", roots: [], rootCount: 0, localLabel: "E:/synthetic/source", total: 3, counts: { new: 1, extra: 2 }, issues: [], state: "preview", completed: 0, uncertain: false, removable: true, cleanupPending: false };
    const entries = ["new.txt", "extra/file.txt", "extra"].map((path, index) => ({ index, path, action: index ? "extra" : "new", source: index ? null : { kind: "file" }, destination: index ? { kind: index === 2 ? "directory" : "file" } : null, result: { state: "pending", message: "", temporary: null } }));
    (window as any).__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (command === "sftp_maintenance_plans") return args.planId ? { plan, cursor: 0, entries: args.extrasOnly ? entries.filter(entry => entry.action === "extra") : entries, next: null } : { plans: [plan], issues: [], cursor: 0, next: null };
      return await previous(command, args);
    };
  });
  await page.goto("/"); await chooseApplicationAction(page, "文件");
  const files = page.getByRole("complementary", { name: "文件", exact: true });
  await fileMore(page, "本地维护计划");
  await files.getByRole("button", { name: /mirror-plan/u }).click();
  const plan = page.getByRole("dialog", { name: "单向镜像完整计划", exact: true });
  await plan.getByRole("button", { name: "单独查看目标多余项清单", exact: true }).click();
  const extras = plan.getByRole("region", { name: "目标多余项独立分页清单", exact: true });
  await expect(extras.getByRole("listitem")).toHaveCount(2); await expect(extras).toContainText("extra/file.txt"); await expect(extras).not.toContainText("new.txt");
  await expect(plan.getByRole("checkbox", { name: "确认本次完整计划及精确范围", exact: true })).toBeEnabled();
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
});

test("undo and redo restore the original mixed line-ending bytes", async ({ page }) => {
  const raw = "a\r\nb\rc";
  const editor = await open(page, raw);
  const content = editor.getByRole("textbox", { name: "文件内容", exact: true });
  await content.focus();
  await content.press("Control+Home");
  await content.press("ArrowDown");
  await content.press("End");
  await content.press("Delete");
  await expect(content).toHaveValue("a\nbc");
  await editor.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(content).toHaveValue("a\nb\nc");
  await editor.getByRole("button", { name: "重做", exact: true }).click();
  await editor.getByRole("button", { name: "撤销", exact: true }).click();
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__maintenance.saves.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__maintenance.saves[0].text)).toBe(raw);
});

test("composition replacement uses the complete DOM edit when its selection is at the composition end", async ({ page }) => {
  const editor = await open(page, "start 你好 end");
  const content = editor.getByRole("textbox", { name: "文件内容", exact: true });
  await content.evaluate(element => {
    const input = element as HTMLTextAreaElement;
    input.focus(); input.setSelectionRange(8, 8);
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "insertCompositionText", data: "世界", isComposing: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "start 世界 end");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: "世界", isComposing: true }));
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "世界" }));
  });
  await expect(content).toHaveValue("start 世界 end");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__maintenance.saves.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__maintenance.saves[0].text)).toBe("start 世界 end");
});
