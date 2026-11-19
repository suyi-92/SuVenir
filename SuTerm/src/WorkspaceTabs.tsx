import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { DropdownMenu, IconButton, type DropdownMenuItem } from "@mono-ui/core";
import { WorkbenchContextMenu, type WorkbenchMenuItem } from "./WorkbenchContextMenu";
import { isSessionActive, type SshStatus } from "./ssh";
import type { SessionSnapshot } from "./session-runtime";
import { panesInNode, type Workspace } from "./workspace";

export function NewSessionMenu({ disabled, onChooseHost, onLocalPowerShell }: {
  disabled: boolean;
  onChooseHost: () => void;
  onLocalPowerShell: () => void;
}) {
  const pending = useRef<(() => void) | null>(null);
  return <DropdownMenu align="start"
    onOpenChange={open => { if (open) pending.current = null; }}
    trigger={<IconButton icon="plus" size="sm" label="新建终端" disabled={disabled}
      onFocus={() => {
        const action = pending.current;
        pending.current = null;
        if (action) queueMicrotask(action);
      }} />}
    items={[
      { id: "ssh", label: "选择主机打开 SSH 会话", onSelect: () => { pending.current = onChooseHost; } },
      { id: "powershell", label: "本地 PowerShell", onSelect: () => { pending.current = onLocalPowerShell; } },
    ]}
  />;
}

export function TerminalSwitchMenu({ workspace, sessions, activeId, disabled, onSelect, onChooseHost, onLocalPowerShell }: {
  workspace: Workspace;
  sessions: readonly SessionSnapshot[];
  activeId: string;
  disabled: boolean;
  onSelect: (sessionId: string) => void;
  onChooseHost: () => void;
  onLocalPowerShell: () => void;
}) {
  const [open, setOpen] = useState(false);
  const pending = useRef<(() => void) | null>(null);
  const byId = new Map(sessions.map(session => [session.sessionId, session]));
  const latest = useRef({ disabled, byId, onSelect, onChooseHost, onLocalPowerShell });
  latest.current = { disabled, byId, onSelect, onChooseHost, onLocalPowerShell };
  useLayoutEffect(() => {
    if (disabled) {
      pending.current = null;
      setOpen(false);
    }
  }, [disabled]);

  function selectAfterClose(action: () => void) {
    if (!latest.current.disabled) pending.current = action;
  }

  const items: DropdownMenuItem[] = workspace.tabs.flatMap((tab, tabIndex) => {
    const panes = panesInNode(tab.root);
    return panes.flatMap((pane, paneIndex): DropdownMenuItem[] => {
      const session = byId.get(pane.sessionId);
      if (!session) return [];
      const current = session.sessionId === activeId;
      const position = `标签 ${tabIndex + 1}${panes.length > 1 ? ` · 分屏 ${paneIndex + 1}` : ""}`;
      return [{ id: session.sessionId, label: `${session.host.name} · ${position}${current ? " · 当前" : ""}`,
        icon: current ? "check" : undefined, onSelect: () => selectAfterClose(() => {
          if (latest.current.byId.has(session.sessionId)) latest.current.onSelect(session.sessionId);
        }) }];
    });
  });
  items.push({ id: "open-actions", type: "separator" },
    { id: "powershell", label: "打开本地 PowerShell", onSelect: () => selectAfterClose(() => latest.current.onLocalPowerShell()) },
    { id: "ssh", label: "选择 SSH 主机", onSelect: () => selectAfterClose(() => latest.current.onChooseHost()) });
  return <DropdownMenu items={items} open={open && !disabled} onOpenChange={next => {
    if (next) pending.current = null;
    setOpen(next && !latest.current.disabled);
  }}
    trigger={<IconButton icon="layers" size="sm" variant="ghost" label="切换终端" title="切换终端" disabled={disabled} onFocus={event => {
      const action = pending.current;
      if (!action) return;
      const dispatch = () => {
        if (pending.current !== action || latest.current.disabled) return;
        pending.current = null;
        action();
      };
      const closingEnhancements = event.currentTarget.ownerDocument.querySelector<HTMLElement>(
        '[data-ui-popover-content][data-state="closed"]:has(.terminal-enhancement-compact)');
      const exits = closingEnhancements?.getAnimations() ?? [];
      // Give an enhancement popup dismissed just before the selection time to return its focus.
      if (exits.length) void Promise.allSettled(exits.map(animation => animation.finished))
        .then(() => requestAnimationFrame(() => setTimeout(dispatch, 0)));
      else queueMicrotask(dispatch);
    }} />} />;
}

interface Tab {
  id: string;
  sessionId: string;
  name: string;
  number: number;
  count: number;
  status: SshStatus;
  statusLabel: string;
  restored?: boolean;
}

interface WorkspaceTabsProps {
  tabs: readonly Tab[];
  activeTabId: string | null;
  buttons: RefObject<Map<string, HTMLButtonElement>>;
  onSelect: (sessionId: string) => void;
  onClose: (tabId: string) => void;
  onMenuTarget: (sessionId: string) => void;
  menuItems: (tab: Tab) => WorkbenchMenuItem[];
  draggedTabId: string | null;
  onDragStart: (event: PointerEvent<HTMLButtonElement>, tabId: string, onTap: () => void) => void;
  onReorder: (sourceId: string, targetId: string, placement: "before" | "after") => void;
  onFocusTab: (tabId: string) => void;
  newSessionAction?: ReactNode;
}

export function WorkspaceTabs({ tabs, activeTabId, buttons, onSelect, onClose, onMenuTarget, menuItems, draggedTabId, onDragStart, onReorder, onFocusTab, newSessionAction }: WorkspaceTabsProps) {
  const [hoveredCloseId, setHoveredCloseId] = useState<string | null>(null);
  const latest = useRef({ tabs, onSelect });
  latest.current = { tabs, onSelect };
  useEffect(() => {
    if (activeTabId) buttons.current.get(activeTabId)?.closest(".session-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, buttons]);

  function selectTab(tabId: string) {
    const tab = latest.current.tabs.find(item => item.id === tabId);
    if (tab) latest.current.onSelect(tab.sessionId);
  }

  function navigate(event: KeyboardEvent, index: number) {
    if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
      && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const target = tabs[index + (event.key === "ArrowLeft" ? -1 : 1)];
      if (target) {
        onReorder(tabs[index].id, target.id, event.key === "ArrowLeft" ? "before" : "after");
        onFocusTab(tabs[index].id);
      }
      return;
    }
    let target: number;
    switch (event.key) {
      case "ArrowLeft": target = (index + tabs.length - 1) % tabs.length; break;
      case "ArrowRight": target = (index + 1) % tabs.length; break;
      case "Home": target = 0; break;
      case "End": target = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons.current.get(tabs[target].id)?.focus();
  }

  return (
    <div className="workspace-tab-strip" data-pane-tab-strip="">
      <nav className="session-tabs" aria-label="切换终端会话">
        {tabs.map((tab, index) => {
          const status = tab.restored ? "waiting" : tab.status;
          return (
            <div className="session-tab" data-active={tab.id === activeTabId || undefined} data-dock-tab-id={tab.id}
              data-tab-dragging={tab.id === draggedTabId || undefined} key={tab.id}>
              <WorkbenchContextMenu label={`${tab.name} 标签操作`} items={menuItems(tab)}
                onOpenChange={open => { if (open) onMenuTarget(tab.sessionId); }} trigger={<button
                className="session-tab-trigger"
                type="button"
                aria-pressed={tab.id === activeTabId}
                aria-label={`切换到 ${tab.name} 会话 ${tab.number}`}
                aria-description={`${tab.statusLabel}${tab.count > 1 ? `，${tab.count} 个分屏面板` : ""}`}
                aria-keyshortcuts="Control+Shift+ArrowLeft Control+Shift+ArrowRight Shift+F10 Alt+F10"
                ref={node => {
                  if (node) buttons.current.set(tab.id, node);
                  else buttons.current.delete(tab.id);
                }}
                onFocus={event => event.currentTarget.closest(".session-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" })}
                onKeyDown={event => navigate(event, index)}
                onPointerDown={event => onDragStart(event, tab.id, () => selectTab(tab.id))}
                onClick={event => { if (event.detail === 0) selectTab(tab.id); }}
              >
                <span className="session-tab-label">
                  <span className="session-dot" data-status={status} data-connected={isSessionActive(tab.status)} aria-hidden="true" />
                  <span className="session-tab-name">{tab.name}</span>
                  {tab.number > 1 && <small className="session-number">· {tab.number}</small>}
                  {tab.count > 1 && <small className="session-number">+{tab.count - 1}</small>}
                </span>
              </button>} />
              <span
                className="session-tab-close"
                onMouseEnter={() => setHoveredCloseId(tab.id)}
                onMouseLeave={() => setHoveredCloseId(null)}
              >
                <IconButton
                  icon="close"
                  size="sm"
                  variant={hoveredCloseId === tab.id ? "danger" : "ghost"}
                  label={`关闭 ${tab.name} 会话 ${tab.number}`}
                  onClick={() => {
                    setHoveredCloseId(null);
                    onClose(tab.id);
                  }}
                />
              </span>
            </div>
          );
        })}
      </nav>
      {newSessionAction && <span className="session-tabs-create">{newSessionAction}</span>}
    </div>
  );
}
