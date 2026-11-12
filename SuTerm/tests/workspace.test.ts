import assert from "node:assert/strict";
import test from "node:test";
import {
  activeWorkspaceTab,
  closeWorkspaceSession,
  createWorkspace,
  detachWorkspaceSession,
  dockWorkspaceTab,
  layoutWorkspaceNode,
  MIN_PANE_HEIGHT,
  MIN_PANE_WIDTH,
  MAX_WORKSPACE_DEPTH,
  MAX_WORKSPACE_PANES,
  MAX_WORKSPACE_TABS,
  moveWorkspaceSession,
  openWorkspaceTab,
  pairWorkspaceSessions,
  panesInNode,
  selectWorkspaceSession,
  separateWorkspaceTab,
  resizeWorkspaceSplit,
  reorderWorkspaceTab,
  SPLIT_GAP,
  splitWorkspacePane,
  workspacePanes,
  workspaceWithinLimits,
  type SplitNode,
  type PaneDropSide,
  type Workspace,
  type WorkspacePane,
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

function pane(name: string): WorkspacePane {
  return { id: `pane-${name}`, sessionId: `session-${name}`, number: 1 };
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

test("docking presets retain requested split proportions and session ownership", () => {
  const workspace = threeTabs();
  for (const ratio of [0.5, 2 / 3, 1 / 3]) {
    for (const side of ["left", "right", "top", "bottom"] as const) {
      const moved = moveWorkspaceSession(workspace, "session-b", "session-a", "preset-pane", side, ratio);
      assertOwnership(moved);
      const movedRoot = activeWorkspaceTab(moved)!.root;
      assert.equal(movedRoot.type, "split");
      if (movedRoot.type === "split") assert.equal(movedRoot.ratio, ratio);
      assert.equal(workspacePanes(moved).find(item => item.sessionId === "session-b"), workspacePanes(workspace)[1]);

      const docked = dockWorkspaceTab(workspace, "tab-b", "session-a", "preset-tab", side, ratio);
      assertOwnership(docked);
      const dockedRoot = activeWorkspaceTab(docked)!.root;
      assert.equal(dockedRoot.type, "split");
      if (dockedRoot.type === "split") assert.equal(dockedRoot.ratio, ratio);
      assert.deepEqual(new Set(workspacePanes(docked)), new Set(workspacePanes(workspace)));
    }
  }
  for (const invalid of [0, 1, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(moveWorkspaceSession(workspace, "session-b", "session-a", "invalid-pane", "left", invalid), workspace);
    assert.equal(dockWorkspaceTab(workspace, "tab-b", "session-a", "invalid-tab", "right", invalid), workspace);
  }
});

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

test("reordering tabs preserves complete split trees, selected panes and session identities", () => {
  let original = splitWorkspacePane(threeTabs(), "session-b", pane("d"), "split-bd", "vertical");
  original = splitWorkspacePane(original, "session-d", pane("e"), "split-de");
  original = resizeWorkspaceSplit(original, "split-bd", 0.35);
  original = selectWorkspaceSession(original, "session-d");
  const before = workspacePanes(original);
  const cases = [
    { source: "a", target: "c", placement: "before", order: ["b", "a", "c"] },
    { source: "a", target: "c", placement: "after", order: ["b", "c", "a"] },
    { source: "c", target: "a", placement: "before", order: ["c", "a", "b"] },
    { source: "c", target: "a", placement: "after", order: ["a", "c", "b"] },
    { source: "b", target: "a", placement: "before", order: ["b", "a", "c"] },
    { source: "b", target: "c", placement: "after", order: ["a", "c", "b"] },
  ] as const;
  for (const { source, target, placement, order } of cases) {
    const reordered = reorderWorkspaceTab(original, `tab-${source}`, `tab-${target}`, placement);
    assertOwnership(reordered);
    assert.deepEqual(reordered.tabs.map(tab => tab.id), order.map(id => `tab-${id}`));
    assert.equal(reordered.activeTabId, original.activeTabId);
    assert.equal(activeWorkspaceTab(reordered)!.activePaneId, "pane-d");
    for (const tab of original.tabs) assert.equal(reordered.tabs.find(item => item.id === tab.id), tab);
    assert.deepEqual(new Set(workspacePanes(reordered)), new Set(before));
  }
  assert.deepEqual(original.tabs.map(tab => tab.id), ["tab-a", "tab-b", "tab-c"]);
});

test("tab reordering rejects invalid targets and no-op drops while remaining valid at capacity", () => {
  const workspace = threeTabs();
  for (const placement of ["before", "after"] as const) {
    assert.equal(reorderWorkspaceTab(workspace, "missing", "tab-a", placement), workspace);
    assert.equal(reorderWorkspaceTab(workspace, "tab-a", "missing", placement), workspace);
    assert.equal(reorderWorkspaceTab(workspace, "tab-a", "tab-a", placement), workspace);
  }
  assert.equal(reorderWorkspaceTab(workspace, "tab-a", "tab-b", "before"), workspace);
  assert.equal(reorderWorkspaceTab(workspace, "tab-b", "tab-a", "after"), workspace);
  assert.equal(reorderWorkspaceTab(workspace, "tab-b", "tab-c", "before"), workspace);
  assert.equal(reorderWorkspaceTab(workspace, "tab-c", "tab-b", "after"), workspace);
  assert.equal(reorderWorkspaceTab(workspace, "tab-a", "tab-c", "invalid" as "before"), workspace);
  const empty = createWorkspace();
  assert.equal(reorderWorkspaceTab(empty, "tab-a", "tab-b", "before"), empty);
  let full = createWorkspace();
  for (let index = 0; index < MAX_WORKSPACE_TABS; index++) full = addTab(full, String(index));
  const reordered = reorderWorkspaceTab(full, `tab-${MAX_WORKSPACE_TABS - 1}`, "tab-0", "before");
  assertOwnership(reordered);
  assert.equal(reordered.tabs.length, MAX_WORKSPACE_TABS);
  assert.equal(reordered.tabs[0], full.tabs[MAX_WORKSPACE_TABS - 1]);
  assert.equal(reordered.activeTabId, full.activeTabId);
  assert.equal(workspaceWithinLimits(reordered), true);
});

test("docking a tab on any pane edge preserves its entire split tree and selected pane", () => {
  let original = splitWorkspacePane(threeTabs(), "session-b", pane("d"), "split-bd", "vertical");
  original = splitWorkspacePane(original, "session-d", pane("e"), "split-de");
  original = resizeWorkspaceSplit(original, "split-bd", 0.35);
  original = resizeWorkspaceSplit(original, "split-de", 0.65);
  original = splitWorkspacePane(original, "session-a", pane("f"), "split-af", "vertical");
  original = selectWorkspaceSession(original, "session-d");
  const source = original.tabs[1];
  const targetRoot = original.tabs[0].root;
  assert.equal(targetRoot.type, "split");
  if (targetRoot.type !== "split") return;
  const before = workspacePanes(original);
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const docked = dockWorkspaceTab(original, source.id, "session-f", `dock-${side}`, side);
    assertOwnership(docked);
    assert.deepEqual(docked.tabs.map(tab => tab.id), ["tab-a", "tab-c"]);
    assert.equal(docked.activeTabId, "tab-a");
    assert.equal(activeWorkspaceTab(docked)!.activePaneId, source.activePaneId);
    assert.equal(docked.tabs[1], original.tabs[2]);
    assert.deepEqual(new Set(workspacePanes(docked)), new Set(before));
    const root = docked.tabs[0].root;
    assert.equal(root.type, "split");
    if (root.type !== "split") continue;
    assert.equal(root.id, targetRoot.id);
    assert.equal(root.ratio, targetRoot.ratio);
    assert.equal(root.children[0], targetRoot.children[0]);
    const inserted = root.children[1];
    assert.equal(inserted.type, "split");
    if (inserted.type !== "split") continue;
    assert.equal(inserted.id, `dock-${side}`);
    assert.equal(inserted.direction, side === "left" || side === "right" ? "horizontal" : "vertical");
    assert.equal(inserted.ratio, 0.5);
    const sourceIndex = side === "left" || side === "top" ? 0 : 1;
    assert.equal(inserted.children[sourceIndex], source.root);
    assert.equal(inserted.children[1 - sourceIndex], targetRoot.children[1]);
  }
  assert.deepEqual(original.tabs.map(tab => tab.id), ["tab-a", "tab-b", "tab-c"]);
  const simple = threeTabs();
  const joined = dockWorkspaceTab(simple, "tab-b", "session-a", "dock-leaf", "right");
  const joinedRoot = activeWorkspaceTab(joined)!.root;
  assert.equal(joinedRoot.type, "split");
  if (joinedRoot.type === "split") {
    assert.equal(joinedRoot.children[0], simple.tabs[0].root);
    assert.equal(joinedRoot.children[1], simple.tabs[1].root);
  }
});

test("tab docking rejects invalid, self-containing and over-depth drops without losing its source", () => {
  const grouped = splitWorkspacePane(threeTabs(), "session-b", pane("d"), "split-bd");
  for (const side of ["left", "right", "top", "bottom"] as const) {
    assert.equal(dockWorkspaceTab(grouped, "missing", "session-a", "dock", side), grouped);
    assert.equal(dockWorkspaceTab(grouped, "tab-b", "missing", "dock", side), grouped);
    assert.equal(dockWorkspaceTab(grouped, "tab-b", "session-b", "dock", side), grouped);
    assert.equal(dockWorkspaceTab(grouped, "tab-b", "session-d", "dock", side), grouped);
    assert.equal(dockWorkspaceTab(grouped, "tab-b", "session-a", "split-bd", side), grouped);
    assert.equal(dockWorkspaceTab(grouped, "tab-a", "session-b", "split-bd", side), grouped);
  }
  assert.equal(dockWorkspaceTab(grouped, "tab-b", "session-a", "dock", "invalid" as PaneDropSide), grouped);
  let deep = addTab(createWorkspace(), "deep-0");
  for (let depth = 1; depth <= MAX_WORKSPACE_DEPTH; depth++) {
    deep = splitWorkspacePane(deep, `session-deep-${depth - 1}`, pane(`deep-${depth}`), `split-deep-${depth}`);
  }
  deep = addTab(deep, "target");
  for (const side of ["left", "right", "top", "bottom"] as const) {
    assert.equal(dockWorkspaceTab(deep, "tab-deep-0", "session-target", "dock-source-depth", side), deep);
    assert.equal(dockWorkspaceTab(deep, "tab-target", `session-deep-${MAX_WORKSPACE_DEPTH}`, "dock-target-depth", side), deep);
  }
  const atBoundary = closeWorkspaceSession(deep, `session-deep-${MAX_WORKSPACE_DEPTH}`);
  const docked = dockWorkspaceTab(atBoundary, "tab-deep-0", "session-target", "dock-boundary", "bottom");
  assertOwnership(docked);
  assert.equal(docked.tabs.length, 1);
  assert.equal(workspaceWithinLimits(docked), true);
  const root = activeWorkspaceTab(docked)!.root;
  assert.equal(root.type, "split");
  if (root.type === "split") assert.equal(root.children[1], atBoundary.tabs[0].root);
});

test("opening, detaching and separating never exceed the restorable tab limit", () => {
  let workspace = createWorkspace();
  for (let index = 0; index < MAX_WORKSPACE_TABS; index++) workspace = addTab(workspace, String(index));
  assert.equal(workspace.tabs.length, MAX_WORKSPACE_TABS);
  assert.equal(workspaceWithinLimits(workspace), true);
  assert.equal(addTab(workspace, "extra"), workspace);

  workspace = splitWorkspacePane(workspace, "session-0", pane("split"), "split-at-limit");
  assert.equal(detachWorkspaceSession(workspace, "session-split", "tab-detached"), workspace);
  assert.equal(separateWorkspaceTab(workspace, ["tab-separated"]), workspace);
  assertOwnership(workspace);
  assert.equal(workspacePanes(workspace).length, MAX_WORKSPACE_TABS + 1);
});

test("opening and splitting stop at the restorable pane limit", () => {
  let workspace = createWorkspace();
  for (let tab = 0; tab < 10; tab++) {
    workspace = addTab(workspace, `${tab}-0`);
    for (let index = 1; index < MAX_WORKSPACE_PANES / 10; index++) {
      workspace = splitWorkspacePane(workspace, `session-${tab}-${index - 1}`, pane(`${tab}-${index}`), `split-${tab}-${index}`);
    }
  }
  assert.equal(workspacePanes(workspace).length, MAX_WORKSPACE_PANES);
  assert.equal(workspaceWithinLimits(workspace), true);
  assert.equal(addTab(workspace, "extra"), workspace);
  assert.equal(splitWorkspacePane(workspace, "session-0-0", pane("extra"), "split-extra"), workspace);
  assertOwnership(workspace);
});

test("depth limits keep failed pane moves atomic and preserve every existing owner", () => {
  let workspace = addTab(createWorkspace(), "depth-0");
  for (let depth = 1; depth <= MAX_WORKSPACE_DEPTH; depth++) {
    workspace = splitWorkspacePane(workspace, `session-depth-${depth - 1}`, pane(`depth-${depth}`), `split-depth-${depth}`);
  }
  const deepestSession = `session-depth-${MAX_WORKSPACE_DEPTH}`;
  assert.equal(workspacePanes(workspace).length, MAX_WORKSPACE_DEPTH + 1);
  assert.equal(workspaceWithinLimits(workspace), true);
  assert.equal(splitWorkspacePane(workspace, deepestSession, pane("extra"), "split-extra"), workspace);
  workspace = addTab(workspace, "move-source");
  const moved = pairWorkspaceSessions(workspace, deepestSession, "session-move-source", "split-move");
  assert.equal(moved, workspace);
  for (const side of ["left", "right", "top", "bottom"] as const) {
    assert.equal(moveWorkspaceSession(workspace, "session-move-source", deepestSession, "split-drop", side), workspace);
  }
  assertOwnership(moved);
  assert.equal(workspacePanes(moved).length, MAX_WORKSPACE_DEPTH + 2);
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

test("dropping an existing pane on each side transfers its identity and focuses its destination", () => {
  const source = { ...pane("source"), number: 7 };
  const original = addTab(openWorkspaceTab(addTab(createWorkspace(), "target"), "tab-source", source), "other");
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const moved = moveWorkspaceSession(original, source.sessionId, "session-target", `drop-${side}`, side);
    assertOwnership(moved);
    assert.equal(moved.activeTabId, "tab-target");
    assert.equal(activeWorkspaceTab(moved)!.activePaneId, source.id);
    assert.equal(workspacePanes(moved).find(item => item.sessionId === source.sessionId), source);
    assert.equal(moved.tabs[1], original.tabs[2]);
    const root = activeWorkspaceTab(moved)!.root;
    assert.equal(root.type, "split");
    if (root.type !== "split") continue;
    assert.equal(root.direction, side === "left" || side === "right" ? "horizontal" : "vertical");
    assert.equal(root.ratio, 0.5);
    const expected = side === "left" || side === "top"
      ? [source.sessionId, "session-target"]
      : ["session-target", source.sessionId];
    assert.deepEqual(panesInNode(root).map(item => item.sessionId), expected);
  }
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

test("new panes split the selected leaf in either direction and keep other tabs independent", () => {
  const original = threeTabs();
  const horizontal = splitWorkspacePane(original, "session-a", pane("d"), "split-ad");
  assertOwnership(horizontal);
  assert.equal(horizontal.tabs[1], original.tabs[1]);
  assert.equal(horizontal.tabs[2], original.tabs[2]);
  assert.equal(horizontal.activeTabId, "tab-a");
  assert.equal(activeWorkspaceTab(horizontal)!.activePaneId, "pane-d");
  const horizontalRoot = activeWorkspaceTab(horizontal)!.root;
  const nested = splitWorkspacePane(horizontal, "session-d", pane("e"), "split-de", "vertical");
  assertOwnership(nested);
  const root = activeWorkspaceTab(nested)!.root;
  assert.equal(root.type, "split");
  if (root.type !== "split") return;
  assert.equal(root.direction, "horizontal");
  assert.equal(root.children[0], horizontalRoot.type === "split" ? horizontalRoot.children[0] : undefined);
  assert.equal(root.children[1].type, "split");
  if (root.children[1].type === "split") assert.equal(root.children[1].direction, "vertical");
  assert.equal(activeWorkspaceTab(nested)!.activePaneId, "pane-e");
  assert.equal(splitWorkspacePane(nested, "missing", pane("f"), "new-split"), nested);
  assert.equal(splitWorkspacePane(nested, "session-a", pane("a"), "new-split"), nested);
  assert.equal(splitWorkspacePane(nested, "session-a", { ...pane("f"), id: "pane-e" }, "new-split"), nested);
  assert.equal(splitWorkspacePane(nested, "session-a", { ...pane("f"), sessionId: "session-e" }, "new-split"), nested);
  assert.equal(splitWorkspacePane(nested, "session-a", pane("f"), "split-ad"), nested);
  assert.equal(pairWorkspaceSessions(nested, "session-a", "session-b", "split-de"), nested);
});

test("moving a pane inside its own nested tab collapses the old branch and preserves every session", () => {
  let workspace = splitWorkspacePane(threeTabs(), "session-a", pane("d"), "split-ad");
  workspace = splitWorkspacePane(workspace, "session-d", pane("e"), "split-de", "vertical");
  const before = workspacePanes(workspace);
  const moved = pairWorkspaceSessions(workspace, "session-a", "session-e", "split-ae", "vertical");
  assertOwnership(moved);
  assert.equal(moved.tabs.length, workspace.tabs.length);
  assert.deepEqual(new Set(workspacePanes(moved)), new Set(before));
  const root = activeWorkspaceTab(moved)!.root;
  assert.equal(root.type, "split");
  if (root.type !== "split") return;
  assert.equal(root.id, "split-ad");
  assert.equal(root.children[0].type, "split");
  if (root.children[0].type === "split") {
    assert.equal(root.children[0].direction, "vertical");
    assert.deepEqual(panesInNode(root.children[0]).map(item => item.sessionId), ["session-a", "session-e"]);
  }
  assert.equal(root.children[1].type, "pane");
  assert.equal(activeWorkspaceTab(moved)!.activePaneId, "pane-a");
  const closed = closeWorkspaceSession(moved, "session-e");
  assertOwnership(closed);
  assert.deepEqual(panesInNode(activeWorkspaceTab(closed)!.root).map(item => item.sessionId), ["session-a", "session-d"]);
});

test("dragging within a nested tab collapses the source branch and rejects invalid drops atomically", () => {
  let workspace = splitWorkspacePane(threeTabs(), "session-a", pane("d"), "split-ad");
  workspace = splitWorkspacePane(workspace, "session-d", pane("e"), "split-de", "vertical");
  workspace = resizeWorkspaceSplit(workspace, "split-ad", 0.4);
  const before = workspacePanes(workspace);
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const moved = moveWorkspaceSession(workspace, "session-e", "session-a", "split-drop", side);
    assertOwnership(moved);
    assert.equal(moved.tabs.length, workspace.tabs.length);
    assert.deepEqual(new Set(workspacePanes(moved)), new Set(before));
    assert.equal(moved.tabs[1], workspace.tabs[1]);
    assert.equal(moved.tabs[2], workspace.tabs[2]);
    assert.equal(activeWorkspaceTab(moved)!.activePaneId, "pane-e");
    const root = activeWorkspaceTab(moved)!.root;
    assert.equal(root.type, "split");
    if (root.type !== "split") continue;
    assert.equal(root.id, "split-ad");
    assert.equal(root.ratio, 0.4);
    assert.equal(root.children[0].type, "split");
    assert.equal(root.children[1].type, "pane");
    const order = side === "left" || side === "top"
      ? ["session-e", "session-a", "session-d"]
      : ["session-a", "session-e", "session-d"];
    assert.deepEqual(panesInNode(root).map(item => item.sessionId), order);
  }
  assert.equal(moveWorkspaceSession(workspace, "session-a", "session-a", "unused", "left"), workspace);
  assert.equal(moveWorkspaceSession(workspace, "missing", "session-a", "unused", "right"), workspace);
  assert.equal(moveWorkspaceSession(workspace, "session-a", "missing", "unused", "top"), workspace);
  assert.equal(moveWorkspaceSession(workspace, "session-e", "session-a", "split-de", "left"), workspace);
  assert.equal(moveWorkspaceSession(workspace, "session-e", "session-a", "unused", "invalid" as PaneDropSide), workspace);
});

test("detaching only the chosen pane preserves its identity and the remaining split", () => {
  let workspace = splitWorkspacePane(threeTabs(), "session-a", pane("d"), "split-ad");
  workspace = splitWorkspacePane(workspace, "session-d", pane("e"), "split-de", "vertical");
  const selectedPane = workspacePanes(workspace).find(item => item.sessionId === "session-d")!;
  const detached = detachWorkspaceSession(workspace, "session-d", "tab-detached");
  assertOwnership(detached);
  assert.equal(detached.activeTabId, "tab-detached");
  assert.equal(activeWorkspaceTab(detached)!.activePaneId, "pane-d");
  assert.equal(activeWorkspaceTab(detached)!.root.type, "pane");
  assert.equal(panesInNode(activeWorkspaceTab(detached)!.root)[0], selectedPane);
  assert.deepEqual(panesInNode(detached.tabs[0].root).map(item => item.sessionId), ["session-a", "session-e"]);
  assert.equal(detachWorkspaceSession(workspace, "missing", "tab-new"), workspace);
  assert.equal(detachWorkspaceSession(workspace, "session-d", "tab-b"), workspace);
  const single = detachWorkspaceSession(detached, "session-b", "tab-unused");
  assertOwnership(single);
  assert.equal(single.tabs.length, detached.tabs.length);
  assert.equal(single.activeTabId, "tab-b");
});

test("resizing changes only its split ratio and rejects non-finite or missing targets", () => {
  let workspace = splitWorkspacePane(threeTabs(), "session-a", pane("d"), "split-ad");
  workspace = splitWorkspacePane(workspace, "session-d", pane("e"), "split-de", "vertical");
  const root = activeWorkspaceTab(workspace)!.root;
  assert.equal(root.type, "split");
  if (root.type !== "split") return;
  const resized = resizeWorkspaceSplit(workspace, "split-de", 0.7);
  assertOwnership(resized);
  const resizedRoot = activeWorkspaceTab(resized)!.root;
  assert.equal(resizedRoot.type, "split");
  if (resizedRoot.type !== "split") return;
  assert.equal(resizedRoot.ratio, 0.5);
  assert.equal(resizedRoot.children[0], root.children[0]);
  assert.equal(resizedRoot.children[1].type, "split");
  if (resizedRoot.children[1].type === "split") assert.equal(resizedRoot.children[1].ratio, 0.7);
  assert.equal(resized.tabs[1], workspace.tabs[1]);
  assert.equal(resized.tabs[2], workspace.tabs[2]);
  assert.equal(resizeWorkspaceSplit(resized, "split-de", 0.7), resized);
  assert.equal(resizeWorkspaceSplit(resized, "missing", 0.7), resized);
  for (const ratio of [NaN, Infinity, -Infinity]) assert.equal(resizeWorkspaceSplit(resized, "split-de", ratio), resized);
  const lower = activeWorkspaceTab(resizeWorkspaceSplit(workspace, "split-ad", -10))!.root;
  const upper = activeWorkspaceTab(resizeWorkspaceSplit(workspace, "split-ad", 10))!.root;
  if (lower.type === "split" && upper.type === "split") {
    assert.equal(lower.ratio, 0);
    assert.equal(upper.ratio, 1);
  }
});

function nestedLayoutRoot(): SplitNode {
  let workspace = splitWorkspacePane(addTab(createWorkspace(), "a"), "session-a", pane("b"), "split-ab");
  workspace = splitWorkspacePane(workspace, "session-b", pane("c"), "split-bc", "vertical");
  return activeWorkspaceTab(workspace)!.root;
}

test("layout computes nested pane bounds, both divider orientations and recursive minimums", () => {
  const root = nestedLayoutRoot();
  const layout = layoutWorkspaceNode(root, 1000, 600);
  assert.equal(layout.minWidth, 2 * MIN_PANE_WIDTH + SPLIT_GAP);
  assert.equal(layout.minHeight, 2 * MIN_PANE_HEIGHT + SPLIT_GAP);
  assert.deepEqual(layout.panes.map(({ pane: item, ...bounds }) => ({ sessionId: item.sessionId, ...bounds })), [
    { sessionId: "session-a", x: 0, y: 0, width: 497, height: 600 },
    { sessionId: "session-b", x: 503, y: 0, width: 497, height: 297 },
    { sessionId: "session-c", x: 503, y: 303, width: 497, height: 297 },
  ]);
  assert.deepEqual(layout.dividers.map(({ id, direction, x, y, width, height, bounds }) => ({ id, direction, x, y, width, height, bounds })), [
    { id: "split-ab", direction: "horizontal", x: 497, y: 0, width: 6, height: 600, bounds: { x: 0, y: 0, width: 1000, height: 600 } },
    { id: "split-bc", direction: "vertical", x: 503, y: 297, width: 497, height: 6, bounds: { x: 503, y: 0, width: 497, height: 600 } },
  ]);
  for (const divider of layout.dividers) {
    assert.equal(divider.ratio, 0.5);
    assert.ok(divider.ratio >= divider.minRatio && divider.ratio <= divider.maxRatio);
  }
  assert.equal(root.type === "split" && root.ratio, 0.5);
});

test("layout clamps ratios to recursive subtree sizes and reports the ratio actually displayed", () => {
  let workspace = splitWorkspacePane(addTab(createWorkspace(), "a"), "session-a", pane("b"), "split-ab");
  workspace = splitWorkspacePane(workspace, "session-a", pane("c"), "split-ac");
  workspace = resizeWorkspaceSplit(workspace, "split-ab", 0.05);
  const root = activeWorkspaceTab(workspace)!.root;
  const layout = layoutWorkspaceNode(root, 1000, 400);
  assert.equal(layout.minWidth, 3 * MIN_PANE_WIDTH + 2 * SPLIT_GAP);
  const divider = layout.dividers[0];
  assert.equal(divider.minRatio, (2 * MIN_PANE_WIDTH + SPLIT_GAP) / (1000 - SPLIT_GAP));
  assert.equal(divider.ratio, divider.minRatio);
  assert.equal(layout.panes[0].width, MIN_PANE_WIDTH);
  assert.equal(layout.panes[1].width, MIN_PANE_WIDTH);
  for (const item of layout.panes) {
    assert.ok(item.width >= MIN_PANE_WIDTH - 1e-9);
    assert.ok(item.height >= MIN_PANE_HEIGHT - 1e-9);
  }
  assert.equal(root.type === "split" && root.ratio, 0.05);
});

test("wide layouts can resize all the way to their actual minimum and maximum ratios", () => {
  const workspace = splitWorkspacePane(addTab(createWorkspace(), "a"), "session-a", pane("b"), "split-ab");
  const root = activeWorkspaceTab(workspace)!.root;
  const divider = layoutWorkspaceNode(root, 6000, 600).dividers[0];
  assert.ok(divider.minRatio < 0.05);
  assert.ok(divider.maxRatio > 0.95);
  for (const ratio of [divider.minRatio, divider.maxRatio]) {
    const resized = resizeWorkspaceSplit(workspace, divider.id, ratio);
    const resizedRoot = activeWorkspaceTab(resized)!.root;
    assert.equal(resizedRoot.type, "split");
    if (resizedRoot.type !== "split") return;
    assert.equal(resizedRoot.ratio, ratio);
    const layout = layoutWorkspaceNode(resizedRoot, 6000, 600);
    assert.equal(layout.dividers[0].ratio, ratio);
    const smallestPane = Math.min(...layout.panes.map(item => item.width));
    assert.ok(Math.abs(smallestPane - MIN_PANE_WIDTH) < 1e-9);
  }
});

test("small or invalid viewport sizes expand to finite minimum bounds with every pane reachable", () => {
  for (const [width, height] of [[100, 80], [0, -1], [NaN, Infinity]]) {
    const layout = layoutWorkspaceNode(nestedLayoutRoot(), width, height);
    assert.equal(layout.minWidth, 486);
    assert.equal(layout.minHeight, 286);
    for (const item of [...layout.panes, ...layout.dividers]) {
      assert.ok([item.x, item.y, item.width, item.height].every(Number.isFinite));
      assert.ok(item.x >= 0 && item.y >= 0);
      assert.ok(item.x + item.width <= 486 + 1e-9);
      assert.ok(item.y + item.height <= 286 + 1e-9);
    }
    assert.ok(layout.panes.every(item => item.width >= MIN_PANE_WIDTH - 1e-9 && item.height >= MIN_PANE_HEIGHT - 1e-9));
  }
  const leaf = layoutWorkspaceNode({ type: "pane", pane: pane("only") }, 800, 500);
  assert.deepEqual(leaf.dividers, []);
  assert.deepEqual(leaf.panes, [{ pane: pane("only"), x: 0, y: 0, width: 800, height: 500 }]);
});
