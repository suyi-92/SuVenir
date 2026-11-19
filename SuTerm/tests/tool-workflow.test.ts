import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import type { SftpBatch, SftpConnection } from "../src/sftp-files.ts";
import type { LinuxMonitorSnapshot } from "../src/linux-monitor-runtime.ts";

// The application uses Bundler resolution. Resolve its extensionless relative
// source imports when exercising the actual summary module in Node.
register(`data:text/javascript,${encodeURIComponent(`import { readFile } from "node:fs/promises";
import ts from "${new URL("../node_modules/typescript/lib/typescript.js", import.meta.url).href}";
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("./") && context.parentURL?.includes("/src/") && !/\\.[a-z]+$/u.test(specifier)) return nextResolve(specifier + ".ts", context);
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url.endsWith(".ts") && url.includes("/src/")) return { format: "module", shortCircuit: true,
    source: ts.transpileModule(await readFile(new URL(url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText };
  return nextLoad(url, context);
}`)}`);
const { toolRecords } = await import("../src/tool-workflow.ts");
const host = { id: "files", name: "Files", address: "192.0.2.1", port: 22, user: "user", group: "", note: "" };
const connection = (overrides: Partial<SftpConnection> = {}): SftpConnection => ({
  jobId: "job", host, job: { id: "job", owner: "sftp", host, status: "running", prompts: [], output: [], error: null, result: null } as unknown as SftpConnection["job"],
  ready: true, finalizing: false, error: "", path: "/", entries: [], more: false, listing: false, directoryValid: true, requestId: "list", hardlink: true, posixRename: true,
  tasks: [], previousTasks: [], pauseState: "running", notices: [], pollingError: "", batch: null, previousBatch: null, previousBatchJobId: null, batchPollingError: "", batchStarting: false,
  batchCursor: null, batchPage: null, batchPageLoading: false, batchPageError: "", batchPageHistory: [], ...overrides,
});
const summary = (value: SftpConnection) => toolRecords([], [value], [], { host: null } as LinuxMonitorSnapshot)[0];

test("only ready idle file connections are grouped apart from background work", () => {
  const idle = summary(connection());
  assert.equal(idle.idleFileConnection, true);
  assert.equal(idle.active, true);
  assert.equal(idle.status, "已连接");
  assert.equal(idle.jobId, "job");
  assert.deepEqual(idle.transferDetails, []);
  for (const state of [connection({ ready: false }), connection({ batchStarting: true }),
    connection({ finalizing: true }), connection({ pauseState: "paused" }), connection({ pollingError: "读取失败" })]) {
    assert.equal(summary(state).idleFileConnection, false);
  }
});

test("background overview counts verification as active work and describes content checking", () => {
  const value = summary(connection({ tasks: [{ id: "task", name: "source.bin", path: "/source.bin", direction: "upload", state: "verifying", bytes: 0, total: 2048, speed: 0, message: "", residual: null, phaseProgress: null }] }));
  assert.equal(value.active, true);
  assert.equal(value.idleFileConnection, false);
  assert.match(value.summary, /执行中 1/u);
  assert.match(value.summary, /source\.bin：正在校验内容/u);
});

test("background overview retains the connection quota and distinguishes pausing from durable pause", () => {
  for (const [pauseState, text] of [["pausing", "普通文件队列正在暂停"], ["paused", "普通文件队列已暂停"]] as const) {
    const value = summary(connection({ pauseState, tasks: [{ id: "task", name: "paused.bin", path: "/paused.bin", direction: "upload", state: "paused", bytes: 1024, total: 2048, speed: 0, message: "", residual: null, phaseProgress: null }] }));
    assert.equal(value.active, true);
    assert.match(value.summary, new RegExp(text, "u"));
    assert.match(value.summary, /执行中 0/u);
    assert.equal(value.status, "已连接");
  }
  assert.doesNotMatch(summary(connection()).summary, /正在暂停|已暂停/u);
});

const batch = (overrides: Partial<SftpBatch> = {}): SftpBatch => ({
  id: "tree", name: "tree", direction: "upload", state: "queued", version: 1, totalItems: 5, completed: 1, skipped: 0, failed: 0,
  bytes: 256, totalBytes: 4096, currentPath: null, message: "", uncertainPath: null, residual: null, verified: false,
  recoverable: true, pauseState: "running", phase: "transferring", sealed: true, recoveryId: "tree-recovery", phaseProgress: null, ...overrides,
});
test("background directory summaries use baseline and preflight phases while retaining wire state compatibility", () => {
  for (const [state, phase, text] of [["scanning", "baseline", "正在建立完整基线"], ["queued", "preflight", "正在整批校验"],
    ["baselining", "", "正在建立完整基线"], ["preflighting", "", "正在整批校验"]] as const) {
    const value = summary(connection({ batch: batch({ state, phase }) }));
    assert.equal(value.active, true);
    assert.match(value.summary, new RegExp(`目录批次${text}`, "u"));
    assert.doesNotMatch(value.summary, /undefined|目录批次排队/u);
  }
});
test("background directory summaries distinguish retained safe pause, pausing and interrupted recovery", () => {
  const paused = summary(connection({ batch: batch({ state: "paused", pauseState: "paused", phase: "preflight" }) }));
  assert.equal(paused.active, true);
  assert.match(paused.summary, /已安全暂停（仍占批次槽） · 阶段：整批校验/u);
  const pausing = summary(connection({ batch: batch({ pauseState: "pausing", phase: "baseline" }) }));
  assert.match(pausing.summary, /目录批次正在暂停 · 阶段：建立完整基线/u);
  assert.doesNotMatch(pausing.summary, /已安全暂停/u);
  const stopped = connection({ batch: batch({ state: "interrupted", phase: "preflight" }) });
  stopped.job = { ...stopped.job!, status: "finished" };
  const interrupted = summary(stopped);
  assert.equal(interrupted.active, false);
  assert.equal(interrupted.attention, true);
  assert.match(interrupted.summary, /目录批次已中断/u);
  assert.doesNotMatch(interrupted.summary, /正在整批校验/u);
  assert.match(summary(connection({ batch: batch({ state: "paused", recoverable: false }) })).summary, /目录批次已中断/u);
});
test("terminal directory errors never report an old hash phase as ongoing work", () => {
  const failed = summary(connection({ batch: batch({ state: "failed", phase: "baseline" }) }));
  assert.match(failed.summary, /目录批次失败/u);
  assert.doesNotMatch(failed.summary, /正在建立/u);
  const blocked = summary(connection({ batch: batch({ state: "paused", pauseState: "paused", phase: "blocked" }) }));
  assert.equal(blocked.attention, true);
  assert.match(blocked.summary, /整批校验存在差异/u);
});
test("background summaries keep processed phase bytes and transfer bytes distinct and freeze paused phases", () => {
  const phaseProgress = { stage: "preflight", role: "completedTarget", path: "/completed", done: 2048, total: 4096, checksDone: 2, checksTotal: 5 } as const;
  const task = { id: "t", name: "file.bin", path: "/file", direction: "download", state: "verifying", bytes: 256, total: 4096, speed: 0, message: "", residual: null, phaseProgress } as const;
  const active = summary(connection({ tasks: [task], batch: batch({ phaseProgress }) }));
  assert.match(active.summary, /完整校验已完成目标 · 2,048 \/ 4,096 字节 · 已检查 2 \/ 5 项/u);
  assert.match(active.summary, /传输量 256 \/ 4,096 字节/u);
  const paused = summary(connection({ tasks: [{ ...task, state: "paused" }], batch: batch({ state: "paused", pauseState: "paused", phaseProgress }) }));
  assert.match(paused.summary, /已暂停 · 阶段：完整校验已完成目标/u); assert.doesNotMatch(paused.summary, /正在完整校验已完成目标/u);
});
