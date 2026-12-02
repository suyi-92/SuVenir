import test from "node:test";
import assert from "node:assert/strict";
import { nativeModalState, nativeWindowBlocked, nativeWindowKinds } from "../src/native-window-registry.ts";

test("complete window inventory is finite and unique", () => {
  assert.equal(nativeWindowKinds.length, 31);
  assert.equal(new Set(nativeWindowKinds).size, 31);
});

test("utility and editor windows are modeless to main and other tools; host-support suspends only host", () => {
  for (const kind of ["help", "details", "terminal-settings", "ssh-settings", "host", "paste", "replacement", "sftp-history"] as const) {
    const single = nativeModalState([{ kind }]);
    assert.equal(single.mainBlocked, false, `${kind} should not block main`);
    assert.equal(single.toolsBlocked, false, `${kind} should not block tools`);
    assert.equal(single.mainModal, null);
    assert.equal(nativeWindowBlocked(kind, single), false);
    assert.equal(nativeWindowBlocked("sftp", single), false);
    assert.equal(nativeWindowBlocked("check", single), false);
  }
  const state = nativeModalState([{ kind: "host-support" }, { kind: "host" }]);
  assert.equal(state.mainModal, null);
  assert.equal(state.mainBlocked, false);
  assert.equal(state.hostSupportOpen, true);
  assert.equal(nativeWindowBlocked("host", state), true);
  assert.equal(nativeWindowBlocked("host-support", state), false);
  assert.equal(nativeWindowBlocked("check", state), false);
  assert.equal(nativeWindowBlocked("sftp", state), false);
  assert.equal(nativeModalState([{ kind: "host-support" }]).hostSupportOpen, false);
});

test("file properties and history acknowledgment do not block main, SFTP, or other tools", () => {
  for (const kind of ["sftp-properties", "sftp-history"] as const) {
    const state = nativeModalState([{ kind }]);
    assert.equal(state.mainBlocked, false);
    assert.equal(state.fileModal, null);
    assert.equal(nativeWindowBlocked(kind, state), false);
    assert.equal(nativeWindowBlocked("sftp", state), false);
    assert.equal(nativeWindowBlocked("forward", state), false);
  }
});

test("SSH authentication never blocks main or unrelated utility windows, scoping only to target tools", () => {
  const sftpAuth = nativeModalState([{ kind: "sftp" }, { kind: "auth", authOwner: "sftp" }]);
  assert.equal(sftpAuth.mainBlocked, false);
  assert.equal(nativeWindowBlocked("sftp", sftpAuth), true);
  assert.equal(nativeWindowBlocked("forward", sftpAuth), false);
  assert.equal(nativeWindowBlocked("host", sftpAuth), false);
  assert.equal(nativeWindowBlocked("auth", sftpAuth), false);

  for (const authOwner of ["monitor", "forward", "check"] as const) {
    const state = nativeModalState([{ kind: "auth", authOwner }]);
    assert.equal(state.mainBlocked, false);
    assert.equal(state.toolsBlocked, false);
    assert.equal(nativeWindowBlocked(authOwner, state), true);
    assert.equal(nativeWindowBlocked("host", state), false);
    assert.equal(nativeWindowBlocked("terminal-settings", state), false);
    assert.equal(nativeWindowBlocked("auth", state), false);
  }

  const shared = nativeModalState([{ kind: "auth", authOwner: "shared" }]);
  assert.equal(shared.mainBlocked, false);
  assert.equal(nativeWindowBlocked("sftp", shared), true);
  assert.equal(nativeWindowBlocked("forward", shared), true);
  assert.equal(nativeWindowBlocked("host", shared), false);
});

test("SFTP and editor confirmations scope only to their owning surface without blocking main or sibling tools", () => {
  const state = nativeModalState([{ kind: "sftp-confirm" }]);
  assert.equal(state.mainBlocked, false);
  assert.equal(state.toolsBlocked, false);
  assert.equal(nativeWindowBlocked("sftp-confirm", state), false);
  assert.equal(nativeWindowBlocked("sftp", state), true);
  assert.equal(nativeWindowBlocked("check", state), false);
  assert.equal(nativeWindowBlocked("forward", state), false);
  assert.equal(nativeWindowBlocked("sftp-editor", state), false);

  const editorClose = nativeModalState([{ kind: "sftp-editor-close" }]);
  assert.equal(editorClose.mainBlocked, false);
  assert.equal(nativeWindowBlocked("sftp-editor", editorClose), true);
  assert.equal(nativeWindowBlocked("sftp", editorClose), false);
});

test("global lifecycle modals still block main and interrupt file confirmations until closed", () => {
  const state = nativeModalState([{ kind: "sftp-confirm" }, { kind: "reload-workspace" }]);
  assert.equal(state.mainModal, "reload-workspace");
  assert.equal(state.mainBlocked, true);
  assert.equal(state.toolsBlocked, true);
  assert.equal(nativeWindowBlocked("sftp-confirm", state), true);
  assert.equal(nativeWindowBlocked("host", state), true);
  assert.equal(nativeWindowBlocked("reload-workspace", state), false);
  const remaining = nativeModalState([{ kind: "sftp-confirm" }]);
  assert.equal(remaining.mainBlocked, false);
  assert.equal(nativeWindowBlocked("sftp", remaining), true);
  assert.equal(nativeWindowBlocked("check", remaining), false);
});
