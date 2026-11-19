import test from "node:test";
import assert from "node:assert/strict";
import { nativeModalState, nativeWindowBlocked, nativeWindowKinds } from "../src/native-window-registry.ts";

test("complete window inventory is finite and unique", () => {
  assert.equal(nativeWindowKinds.length, 31);
  assert.equal(new Set(nativeWindowKinds).size, 31);
});
test("host details suspend the editor until the owned window closes", () => {
  const state = nativeModalState([{kind: "host-support"}, {kind: "host"}]);
  assert.equal(state.mainModal, "host-support");
  assert.equal(nativeWindowBlocked("host", state), true);
  assert.equal(nativeWindowBlocked("host-support", state), false);
  assert.equal(nativeWindowBlocked("check", state), true);
  assert.equal(nativeModalState([{kind: "host-support"}]).mainModal, null);
  assert.equal(nativeWindowBlocked("host", nativeModalState([{kind: "host"}])), false);
});
test("file properties are independently owned and do not block other tools", () => {
  const state = nativeModalState([{kind: "sftp-properties"}]);
  assert.equal(state.mainBlocked, false);
  assert.equal(state.fileModal, null);
  assert.equal(nativeWindowBlocked("sftp-properties", state), false);
  assert.equal(nativeWindowBlocked("forward", state), false);
});
test("SFTP authentication blocks tools while preserving main terminal interaction", () => {
  const state = nativeModalState([{kind:"sftp"}, {kind:"auth", authOwner:"sftp"}]);
  assert.equal(state.mainBlocked, false);
  assert.equal(nativeWindowBlocked("sftp", state), true);
  assert.equal(nativeWindowBlocked("forward", state), true);
  assert.equal(nativeWindowBlocked("auth", state), false);
});
test("other tool authentication preserves the original main modal scope", () => {
  for (const authOwner of ["monitor", "forward", "check"]) {
    const state = nativeModalState([{kind:"auth", authOwner}]);
    assert.equal(state.mainBlocked, true);
    assert.equal(state.toolsBlocked, true);
    assert.equal(nativeWindowBlocked("auth", state), false);
  }
});
test("file confirmation blocks conflicting tools without blocking main", () => {
  const state = nativeModalState([{kind:"sftp-confirm"}]);
  assert.equal(state.mainBlocked, false);
  assert.equal(state.toolsBlocked, true);
  assert.equal(nativeWindowBlocked("sftp-confirm",state), false);
  assert.equal(nativeWindowBlocked("check",state), true);
});
test("main modal interrupts file confirmations; removing it releases only its scope", () => {
  const state = nativeModalState([{kind:"sftp-confirm"}, {kind:"host"}]);
  assert.equal(state.mainBlocked, true);
  assert.equal(nativeWindowBlocked("sftp-confirm",state), true);
  assert.equal(nativeWindowBlocked("host",state), false);
  const remaining = nativeModalState([{kind:"sftp-confirm"}]);
  assert.equal(remaining.mainBlocked, false);
  assert.equal(remaining.toolsBlocked, true);
});
