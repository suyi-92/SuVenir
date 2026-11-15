import assert from "node:assert/strict";
import test from "node:test";
import { sameSftpPhaseProgress, sftpPhaseLabel, sftpPhaseSummary, validSftpPhaseProgress, type SftpPhaseProgress } from "../src/sftp-phase-progress.ts";
const sample: SftpPhaseProgress = { stage: "preflight", role: "source", path: "/literal\nsource", done: 512, total: 1024, checksDone: 2, checksTotal: 10 };
test("phase progress accepts bounded byte and check counters and rejects malformed native fields", () => {
  assert.equal(validSftpPhaseProgress(null), true); assert.equal(validSftpPhaseProgress(sample), true);
  assert.equal(validSftpPhaseProgress({ ...sample, total: null, checksTotal: null, path: null }), true);
  for (const change of [{ stage: "guess" }, { role: "target" }, { path: 1 }, { done: -1 }, { done: Infinity }, { done: 0.1 }, { done: 1025 },
    { total: undefined }, { checksDone: -1 }, { checksTotal: 1 }, { checksDone: undefined }]) assert.equal(validSftpPhaseProgress({ ...sample, ...change }), false, JSON.stringify(change));
  for (const value of [undefined, {}, [], "baseline"]) assert.equal(validSftpPhaseProgress(value), false);
});
test("every phase field change reaches the manager comparison while equal polling objects do not", () => {
  assert.equal(sameSftpPhaseProgress(sample, { ...sample }), true);
  for (const change of [{ stage: "verify" }, { role: "oldPrefix" }, { path: "/other" }, { done: 513 }, { total: 2048 }, { checksDone: 3 }, { checksTotal: 20 }]) {
    assert.equal(sameSftpPhaseProgress(sample, { ...sample, ...change } as SftpPhaseProgress), false);
  }
  assert.equal(sameSftpPhaseProgress(null, sample), false); assert.equal(sameSftpPhaseProgress(null, null), true);
});
test("phase summaries describe processed work, pause and unknown save/publish waits without claiming completion", () => {
  assert.match(sftpPhaseSummary(sample), /正在完整校验源文件 · 512 \/ 1,024 字节 · 已检查 2 \/ 10 项/u);
  assert.match(sftpPhaseSummary(sample, true), /已暂停 · 阶段：完整校验源文件/u);
  assert.doesNotMatch(sftpPhaseSummary(sample, true), /正在/u);
  for (const stage of ["saving", "publishing"] as const) {
    const text = sftpPhaseSummary({ ...sample, stage, role: "metadata", total: null, checksDone: null, checksTotal: null });
    assert.match(text, /等待结果/u); assert.doesNotMatch(text, /%|字节|已完成/u);
  }
  assert.equal(sftpPhaseLabel({ ...sample, role: "completedTarget" }), "完整校验已完成目标");
  assert.equal(sftpPhaseLabel({ ...sample, role: "oldPrefix" }), "校验可信旧前缀");
});
