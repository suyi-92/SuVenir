import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import type { SftpHistoryRecord } from "../src/sftp-history.ts";

// History ownership uses the real manager activity predicates under Bundler resolution.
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
const { parseSftpHistoryPage, sftpHistoryConnection, sftpHistoryNeedsAttention, sftpHistoryRemotePath, sftpHistoryTargetText } = await import("../src/sftp-history.ts");

const record: SftpHistoryRecord = {
  id: "record-original", owner: "sftp", jobId: "job-old", taskId: "task-a", attemptId: "attempt-a", batchId: null,
  kind: "upload", target: { hostId: "removed-host", label: "原主机", address: "192.0.2.9", port: 2222, user: "original", sshAlias: "old-alias" },
  source: "C:\\Users\\local\\literal\nname.bin", destination: "/remote/literal\nname.bin", temporary: "/remote/.part\nexact", residual: "/remote/.part\nexact",
  state: "uncertain", phase: "publishIntent", message: "发布回执丢失", createdAt: 1_700_000_000_000, updatedAt: 1_700_000_001_000,
  acknowledged: false, active: false, completed: 0, failed: 0, skipped: 0, total: 1,
};
const page = (records: unknown[] = [record], next: number | null = null) => ({ records, next, issues: ["另一条记录损坏"] });

test("durable pages preserve independent attempts and literal evidence without using current hosts", () => {
  const retry = { ...record, id: "record-retry", attemptId: "attempt-b", state: "completed", phase: "terminal", residual: null };
  const parsed = parseSftpHistoryPage(page([record, retry], 781_231));
  assert.equal(parsed.records.length, 2);
  assert.equal(parsed.next, 781_231);
  assert.equal(parsed.records[0].destination, "/remote/literal\nname.bin");
  assert.equal(parsed.records[0].temporary, "/remote/.part\nexact");
  assert.deepEqual(parsed.records[0].target, record.target);
  assert.equal(parsed.records[0].state, "uncertain");
  assert.equal(parsed.records[1].state, "completed");
  assert.deepEqual(parsed.issues, ["另一条记录损坏"]);
  assert.equal(sftpHistoryTargetText(record.target), "原主机\noriginal@192.0.2.9:2222\nSSH config 别名：old-alias\n原主机 ID：removed-host");
});

test("incomplete or oversized history responses cannot silently look like reliable empty history", () => {
  for (const value of [null, {}, { records: [], next: null }, { ...page(), issues: [42] }, page([], 0), page([], -1), page([], 1.5),
    page(Array.from({ length: 33 }, (_, index) => ({ ...record, id: String(index) }))), page([record, record]),
    page([{ ...record, target: null }]), page([{ ...record, target: { ...record.target, port: 0 } }]), page([{ ...record, active: undefined }]),
    page([{ ...record, residual: 3 }]), page([{ ...record, completed: -1 }]), page([{ ...record, kind: "connect" }])]) {
    assert.throws(() => parseSftpHistoryPage(value));
  }
  assert.deepEqual(parseSftpHistoryPage({ records: [], next: null, issues: [] }), { records: [], next: null, issues: [] });
});

test("manual acknowledgment only changes attention while preserving uncertain or interrupted outcomes", () => {
  for (const state of ["uncertain", "interrupted", "failed", "partial"]) {
    assert.equal(sftpHistoryNeedsAttention({ ...record, state, residual: null }), true, state);
    assert.equal(sftpHistoryNeedsAttention({ ...record, state, acknowledged: true }), false, state);
  }
  for (const state of ["completed", "cancelled", "paused", "queued", "transferring"]) {
    assert.equal(sftpHistoryNeedsAttention({ ...record, state, residual: null }), false, state);
    assert.equal(sftpHistoryNeedsAttention({ ...record, state, residual: "/exact/.part" }), true, state);
  }
});

test("only an unchanged, already connected original target can locate a historical remote path", () => {
  const host = { id: record.target.hostId!, name: record.target.label, address: record.target.address, port: record.target.port, user: record.target.user, sshAlias: record.target.sshAlias!, group: "", note: "" };
  const connection = { jobId: "manual-job", host, ready: true, finalizing: false, job: { status: "running" } };
  assert.equal(sftpHistoryConnection(record.target, [connection], [host]).connection, connection);
  assert.equal(sftpHistoryConnection(record.target, [], [host]).connection, null);
  assert.equal(sftpHistoryConnection(record.target, [connection], []).connection, null);
  for (const fields of [{ name: "renamed" }, { address: "192.0.2.99" }, { port: 22 }, { user: "another" }, { sshAlias: "new-alias" }, { keyPath: "new-key" }, { auth: "common" as const }]) {
    assert.equal(sftpHistoryConnection(record.target, [connection], [{ ...host, ...fields }]).connection, null, JSON.stringify(fields));
  }
  for (const fields of [{ address: "192.0.2.99" }, { port: 22 }, { user: "another" }, { sshAlias: "new-alias" }, { name: "renamed" }]) {
    const changed = { ...host, ...fields };
    assert.equal(sftpHistoryConnection(record.target, [{ ...connection, host: changed }], [changed]).connection, null, JSON.stringify(fields));
  }
  for (const fields of [{ ready: false }, { finalizing: true }, { job: { status: "finished" } }]) {
    assert.equal(sftpHistoryConnection(record.target, [{ ...connection, ...fields }], [host]).connection, null);
  }
  assert.equal(sftpHistoryConnection({ ...record.target, hostId: null }, [connection, { ...connection, jobId: "ambiguous" }], [host]).connection, null);
});

test("remote location uses operation semantics and never splits a batch summary or mistakes a local path for remote", () => {
  assert.equal(sftpHistoryRemotePath(record, "destination"), record.destination);
  assert.equal(sftpHistoryRemotePath(record, "temporary"), record.temporary);
  assert.equal(sftpHistoryRemotePath(record, "source"), null);
  const download = { ...record, kind: "download" as const, source: "/literal\nremote.bin", destination: "/local/unix-path.bin", temporary: "/local/.part" };
  assert.equal(sftpHistoryRemotePath(download, "source"), "/literal\nremote.bin");
  assert.equal(sftpHistoryRemotePath(download, "destination"), null);
  assert.equal(sftpHistoryRemotePath(download, "temporary"), null);
  for (const kind of ["batchUpload", "batchDownload"] as const) {
    assert.equal(sftpHistoryRemotePath({ ...record, kind, source: "/root-one\n/root-two" }, "source"), null);
    assert.equal(sftpHistoryRemotePath({ ...record, kind }, "destination"), null);
  }
  assert.equal(sftpHistoryRemotePath({ ...record, kind: "batchUpload" }, "residual"), record.residual);
  assert.equal(sftpHistoryRemotePath({ ...record, kind: "batchDownload" }, "residual"), null);
  assert.equal(sftpHistoryRemotePath({ ...record, kind: "mkdir", source: "/remote/directory", destination: "/local/directory" }, "source"), "/remote/directory");
  assert.equal(sftpHistoryRemotePath({ ...record, kind: "mkdir", destination: "/local/directory" }, "destination"), null);
  assert.equal(sftpHistoryRemotePath({ ...record, destination: "relative/path" }, "destination"), null);
  assert.equal(sftpHistoryRemotePath({ ...record, destination: "/invalid\0path" }, "destination"), null);
});
