export interface WorkspacePane {
  id: string;
  sessionId: string;
  number: number;
}

export type SplitNode =
  | { type: "pane"; pane: WorkspacePane }
  | {
    type: "split";
    id: string;
    direction: "horizontal" | "vertical";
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

export function activeWorkspaceTab(workspace: Workspace): WorkspaceTab | undefined {
  return workspace.tabs.find(tab => tab.id === workspace.activeTabId);
}

export function openWorkspaceTab(workspace: Workspace, tabId: string, pane: WorkspacePane): Workspace {
  if (workspace.tabs.some(tab => tab.id === tabId)
    || workspacePanes(workspace).some(item => item.id === pane.id || item.sessionId === pane.sessionId)) {
    return workspace;
  }
  return {
    tabs: [...workspace.tabs, { id: tabId, root: { type: "pane", pane }, activePaneId: pane.id }],
    activeTabId: tabId,
  };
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

function splitPane(node: SplitNode, targetId: string, sibling: WorkspacePane, splitId: string): SplitNode {
  if (node.type === "pane") {
    if (node.pane.id !== targetId) return node;
    return {
      type: "split",
      id: splitId,
      direction: "horizontal",
      ratio: 0.5,
      children: [node, { type: "pane", pane: sibling }],
    };
  }
  return {
    ...node,
    children: [
      splitPane(node.children[0], targetId, sibling, splitId),
      splitPane(node.children[1], targetId, sibling, splitId),
    ],
  };
}

// The current shell can pair existing sessions. Moving their panes changes
// ownership in the layout only, and keeps each session's runtime untouched.
export function pairWorkspaceSessions(workspace: Workspace, primaryId: string, secondaryId: string, splitId: string): Workspace {
  if (primaryId === secondaryId) return workspace;
  const panes = workspacePanes(workspace);
  const primary = panes.find(pane => pane.sessionId === primaryId);
  const secondary = panes.find(pane => pane.sessionId === secondaryId);
  if (!primary || !secondary) return workspace;
  const detached = closeWorkspaceSession(workspace, secondaryId);
  const selected = selectWorkspaceSession(detached, primaryId);
  return {
    ...selected,
    tabs: selected.tabs.map(tab => tab.id === selected.activeTabId
      ? { ...tab, root: splitPane(tab.root, primary.id, secondary, splitId) }
      : tab),
  };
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
  return {
    tabs: workspace.tabs.flatMap(item => item.id === tab.id ? tabs : [item]),
    activeTabId: tabs.find(item => item.activePaneId === tab.activePaneId)!.id,
  };
}
