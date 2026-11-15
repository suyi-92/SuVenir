import assert from "node:assert/strict";
import test from "node:test";
import { parseSftpRecoveryPage, sftpRecoveryAvailable, sftpRecoveryCanContinue, sftpRecoveryConnectionEligible, sftpRecoveryConflictTarget, type SftpRecoveryRecord } from "../src/sftp-history.ts";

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

test("download overwrite conflicts retain only a structured exact path for fresh picker confirmation", () => {
  const target = "C:\\local\\literal\nactual.bin";
  const conflict = `SFTP_RECOVERY_CONFLICT:${JSON.stringify({ path: target })}`;
  assert.equal(sftpRecoveryConflictTarget(conflict), target);
  assert.equal(sftpRecoveryConflictTarget(new Error(conflict)), target);
  for (const error of ["ordinary error C:\\guess.bin", "prefix " + conflict, "SFTP_RECOVERY_CONFLICT:{", "SFTP_RECOVERY_CONFLICT:{}",
    "SFTP_RECOVERY_CONFLICT:" + JSON.stringify({ path: "" }), "SFTP_RECOVERY_CONFLICT:" + JSON.stringify({ path: "bad\0path" }),
    "SFTP_RECOVERY_CONFLICT:" + JSON.stringify({ path: 4 })]) assert.equal(sftpRecoveryConflictTarget(error), null);
});
