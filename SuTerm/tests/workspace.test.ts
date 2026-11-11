import assert from "node:assert/strict";
import test from "node:test";
import {
  activeWorkspaceTab,
  closeWorkspaceSession,
  createWorkspace,
  detachWorkspaceSession,
  layoutWorkspaceNode,
  MIN_PANE_HEIGHT,
  MIN_PANE_WIDTH,
  MAX_WORKSPACE_DEPTH,
  MAX_WORKSPACE_PANES,
  MAX_WORKSPACE_TABS,
  openWorkspaceTab,
  pairWorkspaceSessions,
  panesInNode,
  selectWorkspaceSession,
  separateWorkspaceTab,
  resizeWorkspaceSplit,
  SPLIT_GAP,
  splitWorkspacePane,
  workspacePanes,
  workspaceWithinLimits,
  type SplitNode,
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
