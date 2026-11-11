import assert from "node:assert/strict";
import test from "node:test";
import {
  activeWorkspaceTab,
  closeWorkspaceSession,
  createWorkspace,
  openWorkspaceTab,
  pairWorkspaceSessions,
  panesInNode,
  selectWorkspaceSession,
  separateWorkspaceTab,
  workspacePanes,
  type Workspace,
} from "../src/workspace.ts";

function addTab(workspace: Workspace, name: string): Workspace {
  return openWorkspaceTab(workspace, `tab-${name}`, {
    id: `pane-${name}`,
    sessionId: `session-${name}`,
    number: 1,
  });
}

function threeTabs(): Workspace {
  return ["a", "b", "c"].reduce(addTab, createWorkspace());
}

function assertOwnership(workspace: Workspace) {
  const panes = workspacePanes(workspace);
  assert.equal(new Set(workspace.tabs.map(tab => tab.id)).size, workspace.tabs.length);
  assert.equal(new Set(panes.map(pane => pane.id)).size, panes.length);
  assert.equal(new Set(panes.map(pane => pane.sessionId)).size, panes.length);
  for (const tab of workspace.tabs) {
    assert.ok(panesInNode(tab.root).some(pane => pane.id === tab.activePaneId));
  }
  assert.equal(Boolean(activeWorkspaceTab(workspace)), workspace.tabs.length > 0);
}

test("opening tabs keeps distinct pane, tab and session identities and rejects duplicate ownership", () => {
  const workspace = threeTabs();
  assertOwnership(workspace);
  assert.equal(workspace.activeTabId, "tab-c");
  assert.equal(openWorkspaceTab(workspace, "tab-new", {
    id: "pane-new", sessionId: "session-a", number: 1,
  }), workspace);
  assert.equal(openWorkspaceTab(workspace, "tab-new", {
    id: "pane-a", sessionId: "session-new", number: 1,
  }), workspace);
  assert.equal(openWorkspaceTab(workspace, "tab-a", {
    id: "pane-new", sessionId: "session-new", number: 1,
  }), workspace);
  assert.equal(workspace.tabs.length, 3);
});

test("pairing transfers pane ownership and selecting a split changes focus without swapping its tree", () => {
  const original = threeTabs();
  const paired = pairWorkspaceSessions(original, "session-a", "session-b", "split-ab");
  assertOwnership(paired);
  assert.deepEqual(paired.tabs.map(tab => tab.id), ["tab-a", "tab-c"]);
  const root = activeWorkspaceTab(paired)!.root;
  assert.equal(root.type, "split");
  if (root.type !== "split") return;
  assert.equal(root.direction, "horizontal");
  assert.equal(root.ratio, 0.5);
  assert.deepEqual(panesInNode(root).map(pane => pane.sessionId), ["session-a", "session-b"]);
  const focused = selectWorkspaceSession(paired, "session-b");
  assert.equal(activeWorkspaceTab(focused)!.root, root);
  assert.equal(activeWorkspaceTab(focused)!.activePaneId, "pane-b");
  const other = selectWorkspaceSession(focused, "session-c");
  const restored = selectWorkspaceSession(other, "session-b");
  assert.equal(activeWorkspaceTab(restored)!.root, root);
  assert.equal(original.tabs.length, 3);
  assert.equal(original.tabs[0].root.type, "pane");
});

test("closing leaves collapses nested splits and preserves valid active panes and adjacent tabs", () => {
  let workspace = pairWorkspaceSessions(threeTabs(), "session-a", "session-b", "split-ab");
  workspace = pairWorkspaceSessions(workspace, "session-b", "session-c", "split-bc");
  workspace = selectWorkspaceSession(workspace, "session-b");
  assertOwnership(workspace);
  const closed = closeWorkspaceSession(workspace, "session-b");
  assertOwnership(closed);
  assert.deepEqual(workspacePanes(closed).map(pane => pane.sessionId), ["session-a", "session-c"]);
  const root = activeWorkspaceTab(closed)!.root;
  assert.equal(root.type, "split");
  if (root.type === "split") assert.equal(root.children[1].type, "pane");
  const single = closeWorkspaceSession(closed, "session-a");
  assertOwnership(single);
  assert.equal(activeWorkspaceTab(single)!.root.type, "pane");
  const empty = closeWorkspaceSession(single, "session-c");
  assert.deepEqual(empty, createWorkspace());
  assert.equal(closeWorkspaceSession(empty, "missing"), empty);
  const adjacent = closeWorkspaceSession(threeTabs(), "session-c");
  assert.equal(adjacent.activeTabId, "tab-b");
});

test("leaving a split retains each pane and session and focuses its new owning tab", () => {
  const paired = selectWorkspaceSession(
    pairWorkspaceSessions(threeTabs(), "session-a", "session-b", "split-ab"),
    "session-b",
  );
  const before = workspacePanes(paired);
  const separate = separateWorkspaceTab(paired, ["tab-restored-b"]);
  assertOwnership(separate);
  assert.deepEqual(workspacePanes(separate), before);
  assert.equal(separate.activeTabId, "tab-restored-b");
  assert.ok(separate.tabs.every(tab => tab.root.type === "pane"));
  assert.equal(separateWorkspaceTab(paired, []), paired);
  assert.equal(separateWorkspaceTab(paired, ["tab-c"]), paired);
});

test("moving a pane between existing splits leaves independent valid tab layouts", () => {
  let workspace = addTab(threeTabs(), "d");
  workspace = pairWorkspaceSessions(workspace, "session-a", "session-b", "split-ab");
  workspace = pairWorkspaceSessions(workspace, "session-c", "session-d", "split-cd");
  workspace = pairWorkspaceSessions(workspace, "session-c", "session-b", "split-cb");
  assertOwnership(workspace);
  assert.equal(workspace.tabs.length, 2);
  assert.equal(workspace.tabs[0].root.type, "pane");
  assert.deepEqual(panesInNode(workspace.tabs[1].root).map(pane => pane.sessionId), ["session-c", "session-b", "session-d"]);
  assert.equal(pairWorkspaceSessions(workspace, "session-c", "session-c", "unused"), workspace);
  assert.equal(pairWorkspaceSessions(workspace, "missing", "session-b", "unused"), workspace);
  assert.equal(selectWorkspaceSession(workspace, "missing"), workspace);
});
