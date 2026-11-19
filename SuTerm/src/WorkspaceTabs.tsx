import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { DropdownMenu, IconButton, type DropdownMenuItem } from "@mono-ui/core";
import { WorkbenchContextMenu, type WorkbenchMenuItem } from "./WorkbenchContextMenu";
import { getLocalSshShells, isSessionActive, type LocalSshShellAvailability, type SshStatus } from "./ssh";
import { localSshShellLabels, localSshShells, type LocalSshShell } from "./session-source";
import { UnavailableTerminalAction } from "./TerminalToolbarTooltip";
import { SuTermTooltipMenu } from "./SuTermTooltip";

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

type SshTerminalMode = "builtin" | LocalSshShell;
const sshTerminalLabels: Record<SshTerminalMode, string> = {
  ...localSshShellLabels,
  builtin: "SuTerm 内置 SSH",
};

export function LocalSshMenu({ target, current, disabledReason, onSelect }: {
  target: string;
  current?: LocalSshShell;
  disabledReason?: string;
  onSelect: (shell: LocalSshShell | undefined) => void;
}) {
  const disabled = !!disabledReason;
  const currentMode = current ?? "builtin";
  const [openTarget, setOpenTarget] = useState<string | null>(null);
  const [installed, setInstalled] = useState<LocalSshShellAvailability[] | "failed" | null>(null);
  const detection = useRef(0);
  const refresh = useCallback(() => {
    const request = ++detection.current;
    void getLocalSshShells().then(shells => {
      if (detection.current === request) setInstalled(shells);
    }, () => {
      if (detection.current === request) setInstalled("failed");
    });
  }, []);
  useEffect(() => {
    refresh();
    return () => { detection.current++; };
  }, [refresh]);
  const selection = useRef<{ target: string; mode: SshTerminalMode } | null>(null);
  const latest = useRef({ target, disabled, onSelect });
  latest.current = { target, disabled, onSelect };
  useLayoutEffect(() => { selection.current = null; }, [target, disabled]);
  const open = openTarget === target && !disabled;
  useEffect(() => {
    if (openTarget !== null && !open) setOpenTarget(null);
  }, [openTarget, open]);

  const modes: SshTerminalMode[] = ["builtin", ...localSshShells];
  if (!modes.includes(currentMode)) modes.push(currentMode);
  const menuItems: DropdownMenuItem[] = modes.map(mode => {
    const active = mode === currentMode;
    const availability = Array.isArray(installed) ? installed.find(option => option.id === mode) : undefined;
    const unavailable = mode !== "builtin" && mode !== "powerShell" && !availability?.available;
    const reason = installed === null ? "检测中…" : installed === "failed" ? "不可用：检测失败"
      : `不可用：${availability?.reason || "未检测到可启动的终端"}`;
    const state = mode === "builtin" ? active ? "（默认 · 当前）" : "（默认）"
      : unavailable ? `（${active ? "当前 · " : ""}${reason}）` : active ? "（当前）" : "";
    return { id: mode, label: `${sshTerminalLabels[mode]}${state}`, icon: active ? "check" : undefined, disabled: active || unavailable,
      onSelect: () => { if (open && latest.current.target === target) selection.current = { target, mode }; } };
  });

  if (disabledReason) return <UnavailableTerminalAction icon="layers" label="切换终端" reason={disabledReason} />;
  return <SuTermTooltipMenu open={open} tooltip={`切换终端 · 当前为 ${sshTerminalLabels[currentMode]}，可为同一主机另开标签`} onOpenChange={next => {
    if (next) { selection.current = null; refresh(); }
    setOpenTarget(next && !disabled ? target : null);
  }} trigger={<IconButton size="sm" variant="ghost" icon="layers" label="切换终端" onFocus={() => {
    const chosen = selection.current;
    if (chosen) queueMicrotask(() => {
      if (selection.current !== chosen) return;
      selection.current = null;
      if (!latest.current.disabled && latest.current.target === chosen.target) latest.current.onSelect(chosen.mode === "builtin" ? undefined : chosen.mode);
    });
  }} />} items={menuItems} />;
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
