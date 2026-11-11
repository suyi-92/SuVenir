import { useEffect, type KeyboardEvent, type RefObject } from "react";
import { Button, IconButton } from "@mono-ui/core";
import { Terminal } from "lucide-react";
import { isSessionActive, type SshStatus } from "./ssh";

interface Tab {
  id: string;
  sessionId: string;
  name: string;
  number: number;
  count: number;
  status: SshStatus;
  statusLabel: string;
}

interface WorkspaceTabsProps {
  tabs: readonly Tab[];
  activeTabId: string | null;
  buttons: RefObject<Map<string, HTMLButtonElement>>;
  onSelect: (sessionId: string) => void;
  onClose: (tabId: string) => void;
}

export function WorkspaceTabs({ tabs, activeTabId, buttons, onSelect, onClose }: WorkspaceTabsProps) {
  useEffect(() => {
    if (activeTabId) buttons.current.get(activeTabId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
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
    <nav className="session-tabs" aria-label="切换终端会话">
      {tabs.map((tab, index) => (
        <div className="session-tab" data-active={tab.id === activeTabId || undefined} key={tab.id}>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={tab.id === activeTabId}
            aria-label={`切换到 ${tab.name} 会话 ${tab.number}`}
            aria-description={`${tab.statusLabel}${tab.count > 1 ? `，${tab.count} 个分屏面板` : ""}`}
            title={`${tab.name} · ${tab.statusLabel}`}
            ref={node => {
              if (node) buttons.current.set(tab.id, node);
              else buttons.current.delete(tab.id);
            }}
            onFocus={event => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}
            onKeyDown={event => navigate(event, index)}
            onClick={() => onSelect(tab.sessionId)}
          >
            <span className="session-tab-label">
              <Terminal size={14} aria-hidden="true" />
              <span className="session-tab-name">{tab.name}</span>
              {tab.number > 1 && <small className="session-number">· {tab.number}</small>}
              {tab.count > 1 && <small className="session-number">+{tab.count - 1}</small>}
              <span className="session-dot" data-connected={isSessionActive(tab.status)} aria-hidden="true" />
            </span>
          </Button>
          <IconButton icon="close" size="sm" label={`关闭 ${tab.name} 会话 ${tab.number}`} onClick={() => onClose(tab.id)} />
        </div>
      ))}
    </nav>
  );
}
