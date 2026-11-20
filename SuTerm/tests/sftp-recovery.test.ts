import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import type { SftpTreeRecoveryRecord, SftpRecoveryRecord } from "../src/sftp-history.ts";
import type { SftpConnection } from "../src/sftp-files.ts";

// Exercise the actual manager activity predicates with the application's Bundler resolution.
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
const { parseSftpRecoveryPage, sftpRecoveryAvailable, sftpRecoveryCanContinue, sftpRecoveryConnectionEligible, sftpRecoveryConflictTarget, parseSftpTreeRecoveryPage, parseSftpTreeRecoveryEntries, sftpTreeRecoveryAvailable, sftpTreeRecoveryCanContinue, sftpRecoveryOwnedHere, sftpTreeRecoveryOwnedHere } = await import("../src/sftp-history.ts");

const host = { id: "original", name: "Original", address: "192.0.2.1", port: 2222, user: "user", sshAlias: "original-alias", group: "", note: "", auth: "dedicated" as const, keyPath: "C:\\keys\\key" };
const record: SftpRecoveryRecord = {
  id: "checkpoint", rootId: "checkpoint", parentId: null, retired: false, jobId: "old-job", taskId: "old-task", direction: "upload",
  target: { hostId: host.id, label: host.name, address: host.address, port: host.port, user: host.user, sshAlias: host.sshAlias },
  source: "C:\\literal\nsource.bin", destination: "/literal\nfinal.bin", temporary: "/literal\n.part", total: 256,
  sha256: "a".repeat(64), offset: 128, prefixSha256: "b".repeat(64), state: "interrupted", phase: "checkpoint", message: "Disconnected", updatedAt: 1_700_000_000_000, active: false,
};
const page = (records: unknown[] = [record], next: number | null = null) => ({ records, next, issues: ["another checkpoint is damaged"] });

test("recovery pages retain exact checkpoint authority independently of history", () => {
  const parsed = parseSftpRecoveryPage(page([record], 72_901));
  assert.deepEqual(parsed.records[0], record);
  assert.equal(parsed.records[0].temporary, "/literal\n.part");
  assert.equal(parsed.next, 72_901);
  assert.deepEqual(parsed.issues, ["another checkpoint is damaged"]);
});

test("invalid, duplicate or oversized recovery data fails visibly", () => {
  for (const value of [null, {}, { ...page(), issues: [4] }, page([], 0), page([], -1), page([], 0.5), page([record, record]),
    page(Array.from({ length: 33 }, (_, index) => ({ ...record, id: String(index) }))),
    ...[{ rootId: undefined }, { retired: undefined }, { offset: 257 }, { offset: -1 }, { sha256: "same-size" }, { prefixSha256: "0" }, { total: -1 },
      { active: undefined }, { direction: "directory" }, { state: "unknown" }, { target: { ...record.target, port: 0 } }].map(fields => page([{ ...record, ...fields }]))]) {
    assert.throws(() => parseSftpRecoveryPage(value));
  }
  assert.deepEqual(parseSftpRecoveryPage({ records: [], next: null, issues: [] }), { records: [], next: null, issues: [] });
});

test("uncertain publication, live ownership and retired lineages cannot continue", () => {
  assert.equal(sftpRecoveryCanContinue(record), true);
  for (const fields of [{ active: true }, { retired: true }, { state: "uncertain" }, { state: "completed" }, { state: "abandoned" }, { state: "superseded" },
    { state: "preparing" }, { state: "transferring" }, { offset: 0 }, { sha256: null }, { prefixSha256: null }, { temporary: null }]) {
    assert.equal(sftpRecoveryCanContinue({ ...record, ...fields }), false, JSON.stringify(fields));
  }
  assert.equal(sftpRecoveryAvailable({ ...record, state: "uncertain" }), true, "uncertain checkpoints may only be abandoned");
  assert.equal(sftpRecoveryAvailable({ ...record, retired: true }), false);
});

test("recovery requires the current configured and already authenticated original connection", () => {
  const connection = { jobId: "new-job", host, ready: true, finalizing: false, job: { status: "running" } };
  assert.equal(sftpRecoveryConnectionEligible(record.target, connection, [host]), true);
  assert.equal(sftpRecoveryConnectionEligible(record.target, connection, [{ ...host, name: "renamed label" }]), true);
  assert.equal(sftpRecoveryConnectionEligible(record.target, connection, []), false);
  assert.equal(sftpRecoveryConnectionEligible({ ...record.target, hostId: null }, connection, [host]), false);
  for (const fields of [{ address: "192.0.2.2" }, { port: 22 }, { user: "changed" }, { sshAlias: "changed" }, { keyPath: "new-key" }, { auth: "common" as const }]) {
    assert.equal(sftpRecoveryConnectionEligible(record.target, connection, [{ ...host, ...fields }]), false, JSON.stringify(fields));
  }
  for (const fields of [{ ready: false }, { finalizing: true }, { job: { status: "finished" } }, { host: { ...host, id: "another" } }]) {
    assert.equal(sftpRecoveryConnectionEligible(record.target, { ...connection, ...fields }, [host]), false, JSON.stringify(fields));
  }
});

test("quick SFTP recovery uses the authenticated endpoint across promotion to a saved host", () => {
  const quick = { id: "quick-ssh:fixture", name: "alias", address: "alias", port: 22, useConfigPort: true as const,
    user: "", group: "", note: "" };
  const saved = { ...quick, name: "收藏的主机", user: "deployer", port: 2227, configTarget: "alias", useConfigUser: true as const };
  const effective = { hostname: ["machine.example.test"], user: ["deployer"], port: ["2227"] };
  const connection = { jobId: "sftp", ready: true, finalizing: false, host: quick, job: { status: "running", effectiveConfig: effective } };
  const target = { hostId: quick.id, label: quick.name, user: "deployer", port: 2227, address: "machine.example.test", sshAlias: "alias" };
  assert.ok(sftpRecoveryConnectionEligible(target, connection, [saved]));
  for (const key of ["hostname", "port", "user"] as const) {
    assert.equal(sftpRecoveryConnectionEligible(target, { ...connection, job: { ...connection.job, effectiveConfig: { ...effective, [key]: ["changed"] } } }, [saved]), false);
  }
  assert.equal(sftpRecoveryConnectionEligible(target, { ...connection, job: { status: "running" } }, [saved]), false);
  assert.equal(sftpRecoveryConnectionEligible(target, connection, [{ ...saved, useConfigPort: undefined }]), false);
  assert.equal(sftpRecoveryConnectionEligible(target, connection, [{ ...saved, useConfigUser: undefined }]), false);
});

test("download overwrite conflicts retain only a structured exact path for fresh picker confirmation", () => {
  const target = "C:\\local\\literal\nactual.bin";
  const conflict = `SFTP_RECOVERY_CONFLICT:${JSON.stringify({ path: target })}`;
  assert.equal(sftpRecoveryConflictTarget(conflict), target);
  assert.equal(sftpRecoveryConflictTarget(new Error(conflict)), target);
  for (const error of ["ordinary error C:\\guess.bin", "prefix " + conflict, "SFTP_RECOVERY_CONFLICT:{", "SFTP_RECOVERY_CONFLICT:{}",
    "SFTP_RECOVERY_CONFLICT:" + JSON.stringify({ path: "" }), "SFTP_RECOVERY_CONFLICT:" + JSON.stringify({ path: "bad\0path" }),
    "SFTP_RECOVERY_CONFLICT:" + JSON.stringify({ path: 4 })]) assert.equal(sftpRecoveryConflictTarget(error), null);
});

const treeRecord: SftpTreeRecoveryRecord = {
  id: "tree", rootId: "tree", parentId: null, jobId: "old-job", name: "literal\nroot", direction: "upload", target: record.target,
  state: "interrupted", phase: "transferring", message: "", updatedAt: 1, active: false, retired: false, sealed: true,
  totalItems: 20_000, completed: 2, skipped: 1, failed: 1, bytes: 128, totalBytes: 256, currentPath: "/tree/current", uncertainPath: null, residual: "/tree/.old.part", differences: 0,
  roots: [{ id: "stable-root", local: "C:\\literal\nroot", remote: "/literal\nroot", relative: "literal\nroot", identity: [1, 18_446_744_073_709_551_615] }],
};
const treePage = (records: unknown[] = [treeRecord], next: number | null = null) => ({ records, next, issues: [] });
test("directory recovery retains bounded plans, exact root labels and native-only large identities", () => {
  const parsed = parseSftpTreeRecoveryPage(treePage([treeRecord], 91_032));
  assert.deepEqual(parsed.records[0], treeRecord);
  assert.equal(parsed.next, 91_032);
  for (const change of [{ totalItems: 20_001 }, { totalItems: 3 }, { completed: -1 }, { sealed: undefined }, { retired: undefined },
    { roots: [...treeRecord.roots, ...treeRecord.roots] }, { roots: [{ ...treeRecord.roots[0], identity: [1, Infinity] }] },
    { roots: Array.from({ length: 65 }, (_, index) => ({ ...treeRecord.roots[0], id: String(index) })) }, { state: "invented" }]) {
    assert.throws(() => parseSftpTreeRecoveryPage(treePage([{ ...treeRecord, ...change }])));
  }
  assert.throws(() => parseSftpTreeRecoveryPage(treePage([treeRecord, treeRecord])));
  assert.throws(() => parseSftpTreeRecoveryPage(treePage(Array.from({ length: 33 }, (_, index) => ({ ...treeRecord, id: String(index) })))));
});
test("blocked and unsealed directory plans can recheck; uncertain and retired chains never replay", () => {
  for (const change of [{}, { state: "blocked" }, { sealed: false }, { state: "paused" }]) assert.equal(sftpTreeRecoveryCanContinue({ ...treeRecord, ...change }), true);
  for (const change of [{ active: true }, { retired: true }, { state: "uncertain" }, { state: "completed" }, { state: "cancelled" }, { state: "abandoned" }, { state: "superseded" }, { state: "preflighting" }]) {
    assert.equal(sftpTreeRecoveryCanContinue({ ...treeRecord, ...change }), false);
  }
  assert.equal(sftpTreeRecoveryAvailable({ ...treeRecord, state: "uncertain" }), true, "uncertain chains allow abandonment only");
});
test("directory recovery entries and differences retain only valid single pages of at most 64 items", () => {
  const entry = (index: number) => ({ index, path: `/tree/file-${index}`, kind: "file", state: "queued", bytes: 0, total: 1024, message: "", residual: null });
  const value = { recoveryId: treeRecord.id, entries: Array.from({ length: 64 }, (_, index) => entry(index + 64)), next: 128 };
  assert.deepEqual(parseSftpTreeRecoveryEntries(value, treeRecord.id, 64, false), value);
  const differences = { recoveryId: treeRecord.id, entries: [{ ...entry(19_999), kind: "difference", state: "failed", message: "无法核实原子树" }], next: 1 };
  assert.deepEqual(parseSftpTreeRecoveryEntries(differences, treeRecord.id, 0, true), differences);
  for (const invalid of [{ ...value, recoveryId: "other" }, { ...value, next: 64 }, { ...value, next: 129 }, { ...value, entries: Array.from({ length: 65 }, (_, index) => entry(index + 64)) },
    { ...value, entries: [entry(63)] }, { ...value, entries: [{ ...entry(64), bytes: -1 }] }]) assert.throws(() => parseSftpTreeRecoveryEntries(invalid, treeRecord.id, 64, false));
  assert.throws(() => parseSftpTreeRecoveryEntries({ ...differences, entries: [entry(0)] }, treeRecord.id, 0, true));
});

test("directory differences support the complete 40,064-row bound independently of node pages", () => {
  const entries = Array.from({ length: 64 }, (_, offset) => ({ index: 40_000 + offset, path: `/unverified/${offset}`, kind: "difference", state: "failed", bytes: 0, total: null, message: "", residual: null }));
  const page = { recoveryId: treeRecord.id, entries, next: null };
  assert.equal(parseSftpTreeRecoveryEntries(page, treeRecord.id, 40_000, true).entries.length, 64);
  assert.throws(() => parseSftpTreeRecoveryEntries(page, treeRecord.id, 40_000, false));
  assert.throws(() => parseSftpTreeRecoveryEntries({ ...page, next: 40_064 }, treeRecord.id, 40_000, true));
  assert.throws(() => parseSftpTreeRecoveryEntries({ ...page, entries: [{ ...entries[0], index: 40_064 }] }, treeRecord.id, 40_064, true));
});
test("active claims only describe current ownership when exact current manager jobs and task/batch match", () => {
  const connection = { jobId: record.jobId, job: { status: "running" }, tasks: [{ id: record.taskId, state: "verifying" }], batch: { recoveryId: treeRecord.id, state: "transferring", recoverable: true } } as SftpConnection;
  assert.equal(sftpRecoveryOwnedHere({ ...record, active: true }, [connection]), true);
  assert.equal(sftpTreeRecoveryOwnedHere({ ...treeRecord, active: true }, [connection]), true);
  for (const snapshot of [[], [{ ...connection, jobId: "other-instance-job" }], [{ ...connection, job: { status: "finished" } }]]) {
    assert.equal(sftpRecoveryOwnedHere({ ...record, active: true }, snapshot as SftpConnection[]), false);
    assert.equal(sftpTreeRecoveryOwnedHere({ ...treeRecord, active: true }, snapshot as SftpConnection[]), false);
  }
  assert.equal(sftpRecoveryOwnedHere({ ...record, active: true }, [{ ...connection, tasks: [{ id: "different-task" }] } as SftpConnection]), false);
  assert.equal(sftpTreeRecoveryOwnedHere({ ...treeRecord, active: true }, [{ ...connection, batch: { recoveryId: "new-attempt" } } as SftpConnection]), false);
  // A foreign picker claim has not adopted the record yet, so its old job/task IDs still match.
  for (const state of ["failed", "interrupted", "completed", "cancelled", "uncertain"]) {
    assert.equal(sftpRecoveryOwnedHere({ ...record, active: true }, [{ ...connection, tasks: [{ id: record.taskId, state }] } as SftpConnection]), false, state);
  }
  for (const state of ["failed", "interrupted", "partial", "completed", "cancelled", "uncertain"]) {
    assert.equal(sftpTreeRecoveryOwnedHere({ ...treeRecord, active: true }, [{ ...connection, batch: { recoveryId: treeRecord.id, state, recoverable: true } } as SftpConnection]), false, state);
  }
  assert.equal(sftpTreeRecoveryOwnedHere({ ...treeRecord, active: true }, [{ ...connection, batch: { recoveryId: treeRecord.id, state: "paused", recoverable: false } } as SftpConnection]), false);
  assert.equal(sftpTreeRecoveryOwnedHere({ ...treeRecord, active: true }, [{ ...connection, batch: { recoveryId: treeRecord.id, state: "paused", recoverable: true } } as SftpConnection]), true);
  assert.equal(sftpRecoveryOwnedHere({ ...record, active: true }, [{ ...connection, tasks: [{ id: record.taskId, state: "paused" }] } as SftpConnection]), true);
});
