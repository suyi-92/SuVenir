export interface WorkspacePane {
  id: string;
  sessionId: string;
  number: number;
}

export type SplitDirection = "horizontal" | "vertical";
export type PaneDropSide = "left" | "right" | "top" | "bottom";

export type SplitNode =
  | { type: "pane"; pane: WorkspacePane }
  | {
    type: "split";
    id: string;
    direction: SplitDirection;
    ratio: number;
    children: readonly [SplitNode, SplitNode];
  };

export interface WorkspaceTab {
  id: string;
  root: SplitNode;
  activePaneId: string;
}

export interface Workspace {
  tabs: readonly WorkspaceTab[];
  activeTabId: string | null;
}

export const MIN_PANE_WIDTH = 240;
export const MIN_PANE_HEIGHT = 140;
export const SPLIT_GAP = 6;
export const MAX_WORKSPACE_TABS = 50;
export const MAX_WORKSPACE_PANES = 200;
export const MAX_WORKSPACE_DEPTH = 20;
export const MAX_WORKSPACE_PANE_NUMBER = 100_000;

interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PaneLayout extends LayoutRect {
  pane: WorkspacePane;
}

export interface SplitDivider extends LayoutRect {
  id: string;
  direction: SplitDirection;
  ratio: number;
  minRatio: number;
  maxRatio: number;
  bounds: LayoutRect;
}

export function createWorkspace(): Workspace {
  return { tabs: [], activeTabId: null };
}

export function panesInNode(node: SplitNode): WorkspacePane[] {
  if (node.type === "pane") return [node.pane];
  return node.children.flatMap(panesInNode);
}

export function workspacePanes(workspace: Workspace): WorkspacePane[] {
  return workspace.tabs.flatMap(tab => panesInNode(tab.root));
}

export function workspaceWithinLimits(workspace: Workspace): boolean {
  if (workspace.tabs.length > MAX_WORKSPACE_TABS) return false;
  let panes = 0;
  function withinLimits(node: SplitNode, depth: number): boolean {
    if (depth > MAX_WORKSPACE_DEPTH) return false;
    if (node.type === "pane") return ++panes <= MAX_WORKSPACE_PANES;
    return node.children.every(child => withinLimits(child, depth + 1));
  }
  return workspace.tabs.every(tab => withinLimits(tab.root, 0));
}

export function activeWorkspaceTab(workspace: Workspace): WorkspaceTab | undefined {
  return workspace.tabs.find(tab => tab.id === workspace.activeTabId);
}

export function openWorkspaceTab(workspace: Workspace, tabId: string, pane: WorkspacePane): Workspace {
  if (workspace.tabs.some(tab => tab.id === tabId)
    || workspacePanes(workspace).some(item => item.id === pane.id || item.sessionId === pane.sessionId)) {
    return workspace;
  }
  const next: Workspace = {
    tabs: [...workspace.tabs, { id: tabId, root: { type: "pane", pane }, activePaneId: pane.id }],
    activeTabId: tabId,
  };
  return workspaceWithinLimits(next) ? next : workspace;
}

export function reorderWorkspaceTab(
  workspace: Workspace,
  sourceTabId: string,
  targetTabId: string,
  placement: "before" | "after",
): Workspace {
  if (placement !== "before" && placement !== "after") return workspace;
  const sourceIndex = workspace.tabs.findIndex(tab => tab.id === sourceTabId);
  const targetIndex = workspace.tabs.findIndex(tab => tab.id === targetTabId);
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return workspace;
  const insertionIndex = targetIndex + (placement === "after" ? 1 : 0) - (sourceIndex < targetIndex ? 1 : 0);
  if (insertionIndex === sourceIndex) return workspace;
  const tabs = [...workspace.tabs];
  const [source] = tabs.splice(sourceIndex, 1);
  tabs.splice(insertionIndex, 0, source);
  return { ...workspace, tabs };
}

export function selectWorkspaceSession(workspace: Workspace, sessionId: string): Workspace {
  const tab = workspace.tabs.find(item => panesInNode(item.root).some(pane => pane.sessionId === sessionId));
  const pane = tab && panesInNode(tab.root).find(item => item.sessionId === sessionId);
  if (!tab || !pane) return workspace;
  return {
    ...workspace,
    activeTabId: tab.id,
    tabs: workspace.tabs.map(item => item.id === tab.id ? { ...item, activePaneId: pane.id } : item),
  };
}

function removePane(node: SplitNode, paneId: string): SplitNode | null {
  if (node.type === "pane") return node.pane.id === paneId ? null : node;
  const first = removePane(node.children[0], paneId);
  const second = removePane(node.children[1], paneId);
  if (!first) return second;
  if (!second) return first;
  if (first === node.children[0] && second === node.children[1]) return node;
  return { ...node, children: [first, second] };
}

export function closeWorkspaceSession(workspace: Workspace, sessionId: string): Workspace {
  const index = workspace.tabs.findIndex(tab => panesInNode(tab.root).some(pane => pane.sessionId === sessionId));
  if (index < 0) return workspace;
  const tab = workspace.tabs[index];
  const pane = panesInNode(tab.root).find(item => item.sessionId === sessionId)!;
  const root = removePane(tab.root, pane.id);
  const tabs = [...workspace.tabs];
  if (root) {
    const panes = panesInNode(root);
    tabs[index] = {
      ...tab,
      root,
      activePaneId: panes.some(item => item.id === tab.activePaneId) ? tab.activePaneId : panes[0].id,
    };
  } else {
    tabs.splice(index, 1);
  }
  return {
    tabs,
    activeTabId: tabs.some(item => item.id === workspace.activeTabId)
      ? workspace.activeTabId
      : (tabs[Math.min(index, tabs.length - 1)]?.id ?? null),
  };
}

function splitPane(node: SplitNode, targetId: string, sibling: SplitNode, splitId: string, direction: SplitDirection, before: boolean, ratio = 0.5): SplitNode {
  if (node.type === "pane") {
    if (node.pane.id !== targetId) return node;
    return {
      type: "split",
      id: splitId,
      direction,
      ratio,
      children: before ? [sibling, node] : [node, sibling],
    };
  }
  const first = splitPane(node.children[0], targetId, sibling, splitId, direction, before, ratio);
  const second = splitPane(node.children[1], targetId, sibling, splitId, direction, before, ratio);
  if (first === node.children[0] && second === node.children[1]) return node;
  return { ...node, children: [first, second] };
}

function hasSplitId(node: SplitNode, splitId: string): boolean {
  return node.type === "split"
    && (node.id === splitId || node.children.some(child => hasSplitId(child, splitId)));
}

function insertWorkspacePane(
  workspace: Workspace,
  targetSessionId: string,
  pane: WorkspacePane,
  splitId: string,
  direction: SplitDirection,
  before: boolean,
  ratio = 0.5,
): Workspace {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return workspace;
  const panes = workspacePanes(workspace);
  const target = panes.find(item => item.sessionId === targetSessionId);
  if (!target || panes.some(item => item.id === pane.id || item.sessionId === pane.sessionId)
    || workspace.tabs.some(tab => hasSplitId(tab.root, splitId))) return workspace;
  const tab = workspace.tabs.find(item => panesInNode(item.root).some(item => item.id === target.id))!;
  const next: Workspace = {
    ...workspace,
    activeTabId: tab.id,
    tabs: workspace.tabs.map(item => item.id === tab.id
      ? { ...item, root: splitPane(item.root, target.id, { type: "pane", pane }, splitId, direction, before, ratio), activePaneId: pane.id }
      : item),
  };
  return workspaceWithinLimits(next) ? next : workspace;
}

export function splitWorkspacePane(
  workspace: Workspace,
  targetSessionId: string,
  pane: WorkspacePane,
  splitId: string,
  direction: SplitDirection = "horizontal",
): Workspace {
  return insertWorkspacePane(workspace, targetSessionId, pane, splitId, direction, false);
}

export function moveWorkspaceSession(
  workspace: Workspace,
  sourceSessionId: string,
  targetSessionId: string,
  splitId: string,
  side: PaneDropSide,
  ratio = 0.5,
): Workspace {
  if (sourceSessionId === targetSessionId || !["left", "right", "top", "bottom"].includes(side)) return workspace;
  const panes = workspacePanes(workspace);
  const source = panes.find(pane => pane.sessionId === sourceSessionId);
  const target = panes.find(pane => pane.sessionId === targetSessionId);
  if (!source || !target || workspace.tabs.some(tab => hasSplitId(tab.root, splitId))) return workspace;
  const detached = closeWorkspaceSession(workspace, sourceSessionId);
  const direction = side === "left" || side === "right" ? "horizontal" : "vertical";
  const before = side === "left" || side === "top";
  const moved = insertWorkspacePane(detached, targetSessionId, source, splitId, direction, before, ratio);
  return moved === detached ? workspace : moved;
}

export function dockWorkspaceTab(
  workspace: Workspace,
  sourceTabId: string,
  targetSessionId: string,
  splitId: string,
  side: PaneDropSide,
  ratio = 0.5,
): Workspace {
  if (!["left", "right", "top", "bottom"].includes(side) || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return workspace;
  const source = workspace.tabs.find(tab => tab.id === sourceTabId);
  const target = workspace.tabs.find(tab => panesInNode(tab.root).some(pane => pane.sessionId === targetSessionId));
  if (!source || !target || source.id === target.id || workspace.tabs.some(tab => hasSplitId(tab.root, splitId))) return workspace;
  const targetPane = panesInNode(target.root).find(pane => pane.sessionId === targetSessionId)!;
  const direction = side === "left" || side === "right" ? "horizontal" : "vertical";
  const before = side === "left" || side === "top";
  const next: Workspace = {
    ...workspace,
    activeTabId: target.id,
    tabs: workspace.tabs.filter(tab => tab.id !== source.id).map(tab => tab.id === target.id
      ? { ...tab, root: splitPane(tab.root, targetPane.id, source.root, splitId, direction, before, ratio), activePaneId: source.activePaneId }
      : tab),
  };
  return workspaceWithinLimits(next) ? next : workspace;
}

// Moving a pane changes layout ownership while preserving its logical session.
export function pairWorkspaceSessions(
  workspace: Workspace,
  primaryId: string,
  secondaryId: string,
  splitId: string,
  direction: SplitDirection = "horizontal",
): Workspace {
  const side = direction === "horizontal" ? "right" : "bottom";
  const paired = moveWorkspaceSession(workspace, secondaryId, primaryId, splitId, side);
  return paired === workspace ? workspace : selectWorkspaceSession(paired, primaryId);
}

export function detachWorkspaceSession(workspace: Workspace, sessionId: string, newTabId: string): Workspace {
  const source = workspace.tabs.find(tab => panesInNode(tab.root).some(pane => pane.sessionId === sessionId));
  if (!source || workspace.tabs.some(tab => tab.id === newTabId)) return workspace;
  if (source.root.type === "pane") return selectWorkspaceSession(workspace, sessionId);
  const pane = panesInNode(source.root).find(item => item.sessionId === sessionId)!;
  const detached = closeWorkspaceSession(workspace, sessionId);
  const next = openWorkspaceTab(detached, newTabId, pane);
  return next === detached ? workspace : next;
}

function resizeNode(node: SplitNode, splitId: string, ratio: number): SplitNode {
  if (node.type === "pane") return node;
  if (node.id === splitId) return node.ratio === ratio ? node : { ...node, ratio };
  const first = resizeNode(node.children[0], splitId, ratio);
  const second = resizeNode(node.children[1], splitId, ratio);
  if (first === node.children[0] && second === node.children[1]) return node;
  return { ...node, children: [first, second] };
}

export function resizeWorkspaceSplit(workspace: Workspace, splitId: string, ratio: number): Workspace {
  if (!Number.isFinite(ratio)) return workspace;
  const clamped = Math.max(0, Math.min(1, ratio));
  const tabs = workspace.tabs.map(tab => {
    const root = resizeNode(tab.root, splitId, clamped);
    return root === tab.root ? tab : { ...tab, root };
  });
  if (tabs.every((tab, index) => tab === workspace.tabs[index])) return workspace;
  return { ...workspace, tabs };
}

export function layoutWorkspaceNode(root: SplitNode, width: number, height: number): {
  panes: PaneLayout[];
  dividers: SplitDivider[];
  minWidth: number;
  minHeight: number;
} {
  const minimums = new Map<SplitNode, { width: number; height: number }>();
  function measure(node: SplitNode): { width: number; height: number } {
    let size = { width: MIN_PANE_WIDTH, height: MIN_PANE_HEIGHT };
    if (node.type === "split") {
      const first = measure(node.children[0]);
      const second = measure(node.children[1]);
      size = node.direction === "horizontal"
        ? { width: first.width + SPLIT_GAP + second.width, height: Math.max(first.height, second.height) }
        : { width: Math.max(first.width, second.width), height: first.height + SPLIT_GAP + second.height };
    }
    minimums.set(node, size);
    return size;
  }
  const minimum = measure(root);
  const panes: PaneLayout[] = [];
  const dividers: SplitDivider[] = [];
  function position(node: SplitNode, bounds: LayoutRect) {
    if (node.type === "pane") {
      panes.push({ pane: node.pane, ...bounds });
      return;
    }
    const horizontal = node.direction === "horizontal";
    const axis = horizontal ? "width" : "height";
    const available = bounds[axis] - SPLIT_GAP;
    const minRatio = minimums.get(node.children[0])![axis] / available;
    const maxRatio = 1 - minimums.get(node.children[1])![axis] / available;
    const preferred = Number.isFinite(node.ratio) ? node.ratio : 0.5;
    const ratio = Math.max(minRatio, Math.min(maxRatio, preferred));
    const firstSize = available * ratio;
    const secondSize = available - firstSize;
    const divider = horizontal
      ? { x: bounds.x + firstSize, y: bounds.y, width: SPLIT_GAP, height: bounds.height }
      : { x: bounds.x, y: bounds.y + firstSize, width: bounds.width, height: SPLIT_GAP };
    dividers.push({ id: node.id, direction: node.direction, ratio, minRatio, maxRatio, ...divider, bounds });
    position(node.children[0], { ...bounds, [axis]: firstSize });
    position(node.children[1], horizontal
      ? { ...bounds, x: bounds.x + firstSize + SPLIT_GAP, width: secondSize }
      : { ...bounds, y: bounds.y + firstSize + SPLIT_GAP, height: secondSize });
  }
  position(root, {
    x: 0,
    y: 0,
    width: Math.max(minimum.width, Number.isFinite(width) ? width : 0),
    height: Math.max(minimum.height, Number.isFinite(height) ? height : 0),
  });
  return { panes, dividers, minWidth: minimum.width, minHeight: minimum.height };
}

export function separateWorkspaceTab(workspace: Workspace, newTabIds: readonly string[]): Workspace {
  const tab = activeWorkspaceTab(workspace);
  if (!tab || tab.root.type === "pane") return workspace;
  const panes = panesInNode(tab.root);
  if (newTabIds.length !== panes.length - 1
    || new Set(newTabIds).size !== newTabIds.length
    || newTabIds.some(id => workspace.tabs.some(item => item.id === id))) return workspace;
  const tabs = panes.map((pane, index) => ({
    id: index === 0 ? tab.id : newTabIds[index - 1],
    root: { type: "pane" as const, pane },
    activePaneId: pane.id,
  }));
  const next: Workspace = {
    tabs: workspace.tabs.flatMap(item => item.id === tab.id ? tabs : [item]),
    activeTabId: tabs.find(item => item.activePaneId === tab.activePaneId)!.id,
  };
  return workspaceWithinLimits(next) ? next : workspace;
}
