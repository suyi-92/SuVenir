import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { Button, DropdownMenu, IconButton, type DropdownMenuItem } from "@sukit/core";
import { WorkbenchContextMenu, type WorkbenchMenuItem } from "./WorkbenchContextMenu";
import { getLocalSshShells, isSessionActive, type LocalSshShellAvailability, type SshStatus } from "./ssh";
import { localSshShellLabels, localSshShells, type DetectedLocalSshShell, type LocalSshShell } from "./session-source";
import { UnavailableTerminalAction } from "./TerminalToolbarTooltip";
import { SuTermTooltipMenu } from "./SuTermTooltip";

type LocalShellAvailability = LocalSshShellAvailability[] | "failed" | null;

function useLocalShellAvailability() {
  const [installed, setInstalled] = useState<LocalShellAvailability>(null);
  const detection = useRef(0);
  const refresh = useCallback((clearPrevious = false) => {
    const request = ++detection.current;
    if (clearPrevious) setInstalled(null);
    void getLocalSshShells().then(shells => {
      if (detection.current === request) setInstalled(shells);
    }, () => {
      if (detection.current === request) setInstalled("failed");
    });
  }, []);
  useEffect(() => () => { detection.current++; }, []);
  return { installed, refresh };
}

function unavailableShellReason(installed: LocalShellAvailability, shell: DetectedLocalSshShell): string | undefined {
  if (installed === null) return "检测中…";
  if (installed === "failed") return "不可用：检测失败";
  const availability = installed.find(option => option.id === shell);
  return availability?.available ? undefined : `不可用：${availability?.reason || "未检测到可启动的终端"}`;
}

export function NewSessionMenu({ disabled, workbenchInert, onChooseHost, onLocalShell }: {
  disabled: boolean;
  workbenchInert?: boolean;
  onChooseHost?: () => void;
  onLocalShell: (shell?: DetectedLocalSshShell) => void;
}) {
  const { installed, refresh } = useLocalShellAvailability();
  const [open, setOpen] = useState(false);
  const pending = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (disabled) { pending.current = null; setOpen(false); }
  }, [disabled]);
  function runPending() {
    const action = pending.current;
    pending.current = null;
    if (!disabled && action) queueMicrotask(action);
  }
  const items: DropdownMenuItem[] = localSshShells.map(shell => {
    const reason = unavailableShellReason(installed, shell);
    return {
      id: shell, label: `${localSshShellLabels[shell]}${reason ? `（${reason}）` : ""}`, disabled: Boolean(reason),
      onSelect: () => { pending.current = () => onLocalShell(shell); },
    };
  });
  if (onChooseHost) items.unshift(
    { id: "ssh", label: "选择主机打开 SSH 会话", onSelect: () => { pending.current = onChooseHost; } },
    { id: "powershell", label: "本地 PowerShell", onSelect: () => { pending.current = () => onLocalShell(); } },
    { type: "separator", id: "local-shells" },
  );
  return <DropdownMenu align="start" open={open && !disabled}
    onOpenChange={next => {
      if (next && disabled) return;
      if (next) { pending.current = null; refresh(true); }
      setOpen(next);
    }}
    trigger={onChooseHost ? <IconButton icon="plus" size="sm" label="新建终端" disabled={disabled && !workbenchInert} onFocus={runPending} />
      : <Button variant="secondary" size="sm" disabled={disabled} onFocus={runPending}>选择本地终端</Button>}
    items={items} />;
}

type SshTerminalMode = "builtin" | LocalSshShell;
const sshTerminalLabels: Record<SshTerminalMode, string> = {
  ...localSshShellLabels,
  builtin: "SuTerm 内置 SSH",
};

export function LocalSshMenu({ target, current, blocked, disabledReason, onSelect }: {
  target: string;
  current?: LocalSshShell;
  blocked: boolean;
  disabledReason?: string;
  onSelect: (shell: LocalSshShell | undefined) => void;
}) {
  const disabled = blocked || Boolean(disabledReason);
  const currentMode = current ?? "builtin";
  const [openTarget, setOpenTarget] = useState<string | null>(null);
  const { installed, refresh } = useLocalShellAvailability();
  useEffect(() => { refresh(); }, [refresh]);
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
    const reason = mode === "builtin" || mode === "powerShell" ? undefined : unavailableShellReason(installed, mode);
    const state = mode === "builtin" ? active ? "（默认 · 当前）" : "（默认）"
      : reason ? `（${active ? "当前 · " : ""}${reason}）` : active ? "（当前）" : "";
    return { id: mode, label: `${sshTerminalLabels[mode]}${state}`, icon: active ? "check" : undefined, disabled: active || Boolean(reason),
      onSelect: () => { if (open && latest.current.target === target) selection.current = { target, mode }; } };
  });

  if (disabledReason) return <UnavailableTerminalAction icon="layers" label="切换终端" reason={disabledReason} />;
  return <SuTermTooltipMenu open={open} tooltip={`切换终端 · 当前为 ${sshTerminalLabels[currentMode]}，可为同一主机另开标签`} onOpenChange={next => {
    if (next && disabled) return;
    if (next) { selection.current = null; refresh(); }
    setOpenTarget(next ? target : null);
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
  unreadOutput?: boolean;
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
  dragging: boolean;
  onDragStart: (event: PointerEvent<HTMLButtonElement>, tabId: string, onTap: () => void) => void;
  onReorder: (sourceId: string, targetId: string, placement: "before" | "after") => void;
  onFocusTab: (tabId: string, pointerOrigin?: boolean) => void;
  newSessionAction?: ReactNode;
}

interface TabMetrics {
  available: number;
  overflow: number;
  gap: number;
  widths: Map<string, number>;
}

function fitTabs(tabs: readonly Tab[], metrics: TabMetrics | null, activeTabId: string | null, focusedTabId: string | null) {
  if (!metrics || !tabs.length) return { visible: tabs, widthLimit: undefined };
  const { available, overflow, gap } = metrics;
  const total = tabs.reduce((sum, tab) => sum + (metrics.widths.get(tab.id) ?? Infinity) + gap, -gap);
  if (!Number.isFinite(total) || total <= available) return { visible: tabs, widthLimit: undefined };

  const budget = Math.max(0, available - overflow);
  const active = tabs.find(tab => tab.id === activeTabId) ?? tabs[0];
  const visible = new Set([active.id]);
  // Keep both the pressed tab and the keyboard target when each can show its controls.
  if (focusedTabId && metrics.widths.has(focusedTabId) && budget >= 2 * 84 + gap) visible.add(focusedTabId);
  let remaining = budget + gap;
  for (const id of visible) remaining -= metrics.widths.get(id)! + gap;
  const widthLimit = remaining < 0 ? (budget - (visible.size - 1) * gap) / visible.size : undefined;
  for (const tab of tabs) {
    const cost = metrics.widths.get(tab.id)! + gap;
    if (visible.has(tab.id) || cost > remaining) continue;
    visible.add(tab.id);
    remaining -= cost;
  }
  return { visible: tabs.filter(tab => visible.has(tab.id)), widthLimit };
}

function TabLabel({ tab, measuring = false }: { tab: Tab; measuring?: boolean }) {
  return <span className="session-tab-label">
    <span className="session-dot" data-status={tab.restored ? "waiting" : tab.status}
      data-connected={isSessionActive(tab.status)} aria-hidden="true" />
    <span className={measuring ? undefined : "session-tab-name"}>{tab.name}</span>
    {tab.number > 1 && <small className="session-number">· {tab.number}</small>}
    {tab.count > 1 && <small className="session-number">+{tab.count - 1}</small>}
  </span>;
}

export function WorkspaceTabs({ tabs, activeTabId, buttons, onSelect, onClose, onMenuTarget, menuItems, draggedTabId, dragging, onDragStart, onReorder, onFocusTab, newSessionAction }: WorkspaceTabsProps) {
  const [hoveredCloseId, setHoveredCloseId] = useState<string | null>(null);
  const [focusedTabId, setFocusedTabId] = useState<string | null>(null);
  const [pointerFocusedTabId, setPointerFocusedTabId] = useState<string | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [metrics, setMetrics] = useState<TabMetrics | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLElement>(null);
  const sizing = useRef<HTMLDivElement>(null);
  const create = useRef<HTMLSpanElement>(null);
  const overflow = useRef<HTMLSpanElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const pendingSelection = useRef<string | null>(null);
  const overflowHasFocus = useRef(false);
  const tabOffsets = useRef(new Map<string, number>());
  const wasDragScrolling = useRef(false);
  const latest = useRef({ tabs, onSelect });
  latest.current = { tabs, onSelect };
  const { visible, widthLimit } = fitTabs(tabs, metrics, activeTabId, focusedTabId);
  const visibleIds = new Set(visible.map(tab => tab.id));
  const hidden = tabs.filter(tab => !visibleIds.has(tab.id));
  const dragScrolling = dragging && hidden.length > 0;
  const sizingKey = JSON.stringify(tabs.map(tab => [tab.id, tab.name, tab.number, tab.count]));

  const measure = useCallback(() => {
    const frame = strip.current;
    const probes = sizing.current;
    if (!frame || !probes || !list.current || !overflow.current) return;
    const controlGap = Number.parseFloat(getComputedStyle(frame).columnGap);
    const createSpan = create.current;
    const createWidth = createSpan ? createSpan.getBoundingClientRect().width
      + Number.parseFloat(getComputedStyle(createSpan).marginInlineEnd) + controlGap : 0;
    const available = frame.getBoundingClientRect().width - createWidth;
    const menuWidth = overflow.current.getBoundingClientRect().width + controlGap;
    const gap = Number.parseFloat(getComputedStyle(list.current).columnGap);
    const widths = new Map(Array.from(probes.children, child => [
      (child as HTMLElement).dataset.tabSize!,
      child.getBoundingClientRect().width,
    ]));
    setMetrics(current => current && current.available === available && current.overflow === menuWidth
      && current.gap === gap && current.widths.size === widths.size
      && Array.from(widths).every(([id, width]) => current.widths.get(id) === width)
      ? current : { available, overflow: menuWidth, gap, widths });
  }, []);

  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [strip.current, sizing.current, create.current, overflow.current]) {
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [measure, sizingKey]);

  useLayoutEffect(() => {
    const nav = list.current;
    if (!nav) return;
    if (dragScrolling) {
      if (!wasDragScrolling.current) {
        const anchor = draggedTabId ?? activeTabId;
        const tab = anchor && buttons.current.get(anchor)?.closest<HTMLElement>(".session-tab");
        const offset = anchor ? tabOffsets.current.get(anchor) : undefined;
        if (tab && offset !== undefined) nav.scrollLeft = tab.offsetLeft - offset;
      }
    } else {
      nav.scrollLeft = 0;
      tabOffsets.current = new Map(visible.map(tab => [
        tab.id, buttons.current.get(tab.id)?.closest<HTMLElement>(".session-tab")?.offsetLeft ?? 0,
      ]));
    }
    wasDragScrolling.current = dragScrolling;

    if (pendingFocus.current) {
      const id = pendingFocus.current;
      pendingFocus.current = null;
      if (visibleIds.has(id)) buttons.current.get(id)?.focus();
      else overflow.current?.querySelector("button")?.focus();
    } else if (!dragScrolling && focusedTabId && !visibleIds.has(focusedTabId)) {
      overflow.current?.querySelector("button")?.focus();
      setFocusedTabId(null);
    }
  });

  const hasOverflow = hidden.length > 0;
  useLayoutEffect(() => {
    if (!hasOverflow && !overflowOpen && overflowHasFocus.current && activeTabId) {
      overflowHasFocus.current = false;
      buttons.current.get(activeTabId)?.focus();
    }
  }, [hasOverflow, overflowOpen, activeTabId, buttons]);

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
    const id = tabs[target].id;
    if (visibleIds.has(id)) buttons.current.get(id)?.focus();
    else {
      pendingFocus.current = id;
      setFocusedTabId(id);
    }
  }

  return (
    <div className="workspace-tab-strip" data-pane-tab-strip="" data-overflow={hasOverflow || undefined} ref={strip}>
      <div className="session-tab-sizing-viewport" aria-hidden="true">
        <div className="session-tab-sizing" ref={sizing}>
          {tabs.map(tab => <div className="session-tab-sizer" data-tab-size={tab.id} key={tab.id}>
            <span className="session-tab-trigger-sizer"><TabLabel tab={tab} measuring /></span>
            <span className="session-tab-close" />
          </div>)}
        </div>
      </div>
      <nav className="session-tabs" aria-label="切换终端会话" data-drag-scroll={dragScrolling || undefined} ref={list}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTabId(null); }}>
        {tabs.map((tab, index) => {
          return (
            <div className="session-tab" data-active={tab.id === activeTabId || undefined} data-dock-tab-id={tab.id}
              hidden={!dragScrolling && !visibleIds.has(tab.id)}
              style={dragScrolling ? undefined : { maxWidth: widthLimit }}
              onFocus={() => setFocusedTabId(tab.id)}
              data-tab-dragging={tab.id === draggedTabId || undefined} key={tab.id}>
              <WorkbenchContextMenu label={`${tab.name} 标签操作`} items={menuItems(tab)}
                onOpenChange={open => { if (open) onMenuTarget(tab.sessionId); }} trigger={<button
                className="session-tab-trigger"
                type="button"
                aria-pressed={tab.id === activeTabId}
                aria-label={`切换到 ${tab.name} 会话 ${tab.number}`}
                aria-description={`${tab.statusLabel}${tab.count > 1 ? `，${tab.count} 个分屏面板` : ""}${tab.unreadOutput ? "，有新输出" : ""}`}
                data-unread-output={tab.unreadOutput || undefined}
                data-pointer-focus={pointerFocusedTabId === tab.id ? "" : undefined}
                aria-keyshortcuts="Control+Shift+ArrowLeft Control+Shift+ArrowRight Shift+F10 Alt+F10"
                ref={node => {
                  if (node) buttons.current.set(tab.id, node);
                  else buttons.current.delete(tab.id);
                }}
                onFocus={event => {
                  if (event.currentTarget.hasAttribute("data-pointer-focus")
                    || event.currentTarget.ownerDocument.documentElement.getAttribute("data-ui-input-modality") === "pointer") {
                    event.currentTarget.setAttribute("data-pointer-focus", "");
                    setPointerFocusedTabId(tab.id);
                  }
                }}
                onKeyDown={event => {
                  if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
                    && ((event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey
                      && (event.key === "ArrowLeft" || event.key === "ArrowRight"))
                      || ((event.altKey || event.shiftKey) && !event.ctrlKey && !event.metaKey && event.key === "F10")
                      || (!event.ctrlKey && !event.altKey && !event.metaKey
                        && ["Tab", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " ", "Spacebar", "F6", "F8", "F10", "ContextMenu"].includes(event.key)))) {
                    event.currentTarget.removeAttribute("data-pointer-focus");
                    setPointerFocusedTabId(null);
                  }
                  navigate(event, index);
                }}
                onPointerDown={event => {
                  event.currentTarget.setAttribute("data-pointer-focus", "");
                  setPointerFocusedTabId(tab.id);
                  onDragStart(event, tab.id, () => selectTab(tab.id));
                }}
                onBlur={event => {
                  if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
                    event.currentTarget.removeAttribute("data-pointer-focus");
                    setPointerFocusedTabId(current => current === tab.id ? null : current);
                  }
                }}
                onClick={event => { if (event.detail === 0) selectTab(tab.id); }}
              >
                <TabLabel tab={tab} />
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
      <span className="session-tabs-overflow" ref={overflow} data-session-overflow=""
        data-measure-only={!hasOverflow || undefined} inert={!hasOverflow && !overflowOpen}>
        <SuTermTooltipMenu open={hasOverflow && overflowOpen} tooltip="更多会话"
          trigger={<IconButton icon="more" size="sm" variant="ghost" label="更多会话" tabIndex={hasOverflow ? undefined : -1}
          onBlur={() => { if (!overflow.current?.inert) overflowHasFocus.current = false; }}
          onFocus={() => {
            overflowHasFocus.current = true;
            const selected = pendingSelection.current;
            pendingSelection.current = null;
            // A resize can close the menu. Keep its return target usable until
            // the shared menu hands focus back, then move to the active tab.
            if (!hasOverflow) {
              overflowHasFocus.current = false;
              setOverflowOpen(false);
              if (!selected && activeTabId) queueMicrotask(() => buttons.current.get(activeTabId)?.focus());
            }
            if (selected) queueMicrotask(() => selectTab(selected));
          }} />}
          onOpenChange={open => {
            if (open) pendingSelection.current = null;
            setOverflowOpen(open);
          }}
          items={hidden.map(tab => ({
            id: tab.id,
            label: `${tab.name} · 会话 ${tab.number}${tab.count > 1 ? ` · ${tab.count} 个分屏面板` : ""} · ${tab.statusLabel}${tab.unreadOutput ? " · 有新输出" : ""}`,
            onSelect: () => { pendingSelection.current = tab.id; },
          }))} />
      </span>
      {newSessionAction && <span className="session-tabs-create" ref={create}>{newSessionAction}</span>}
    </div>
  );
}
