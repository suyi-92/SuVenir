import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import type { SftpConnection } from "../src/sftp-files.ts";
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

test("background overview counts verification as active work and describes content checking", () => {
  const value = summary(connection({ tasks: [{ id: "task", name: "source.bin", path: "/source.bin", direction: "upload", state: "verifying", bytes: 0, total: 2048, speed: 0, message: "", residual: null }] }));
  assert.equal(value.active, true);
  assert.match(value.summary, /执行中 1/u);
  assert.match(value.summary, /source\.bin：正在校验内容/u);
});

test("background overview retains the connection quota and distinguishes pausing from durable pause", () => {
  for (const [pauseState, text] of [["pausing", "普通文件队列正在暂停"], ["paused", "普通文件队列已暂停"]] as const) {
    const value = summary(connection({ pauseState, tasks: [{ id: "task", name: "paused.bin", path: "/paused.bin", direction: "upload", state: "paused", bytes: 1024, total: 2048, speed: 0, message: "", residual: null }] }));
    assert.equal(value.active, true);
    assert.match(value.summary, new RegExp(text, "u"));
    assert.match(value.summary, /执行中 0/u);
    assert.equal(value.status, "已连接");
  }
  assert.doesNotMatch(summary(connection()).summary, /正在暂停|已暂停/u);
});
