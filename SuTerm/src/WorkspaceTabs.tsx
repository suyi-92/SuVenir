import { useEffect, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { IconButton } from "@mono-ui/core";
import { isSessionActive, type SshStatus } from "./ssh";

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
  newSessionAction?: ReactNode;
}

export function WorkspaceTabs({ tabs, activeTabId, buttons, onSelect, onClose, newSessionAction }: WorkspaceTabsProps) {
  const [hoveredCloseId, setHoveredCloseId] = useState<string | null>(null);
  useEffect(() => {
    if (activeTabId) buttons.current.get(activeTabId)?.closest(".session-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, buttons]);

  function navigate(event: KeyboardEvent, index: number) {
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
    <div className="workspace-tab-strip">
      <nav className="session-tabs" aria-label="切换终端会话">
        {tabs.map((tab, index) => {
          const status = tab.restored ? "waiting" : tab.status;
          const statusLabel = tab.restored ? "等待连接" : tab.statusLabel;
          return (
            <div className="session-tab" data-active={tab.id === activeTabId || undefined} key={tab.id}>
              <button
                className="session-tab-trigger"
                type="button"
                aria-pressed={tab.id === activeTabId}
                aria-label={`切换到 ${tab.name} 会话 ${tab.number}`}
                aria-description={`${statusLabel}${tab.count > 1 ? `，${tab.count} 个分屏面板` : ""}`}
                ref={node => {
                  if (node) buttons.current.set(tab.id, node);
                  else buttons.current.delete(tab.id);
                }}
                onFocus={event => event.currentTarget.closest(".session-tab")?.scrollIntoView({ block: "nearest", inline: "nearest" })}
                onKeyDown={event => navigate(event, index)}
                onClick={() => onSelect(tab.sessionId)}
              >
                <span className="session-tab-label">
                  <span className="session-dot" data-status={status} data-connected={isSessionActive(tab.status)} aria-hidden="true" />
                  <span className="session-tab-name">{tab.name}</span>
                  {tab.number > 1 && <small className="session-number">· {tab.number}</small>}
                  {tab.count > 1 && <small className="session-number">+{tab.count - 1}</small>}
                </span>
              </button>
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
