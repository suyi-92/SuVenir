import { useCallback, useEffect, useRef, useState } from "react";
import { SuDexPanel } from "@sudex/ui";
import "@sudex/ui/styles.css";
import type { SessionManager } from "./session-runtime";
import type { SftpFilesManager } from "./sftp-files";
import { createSuTermSuDexBridge } from "./sudex-client";
import "./sudex-drawer.css";

export interface SuDexDrawerProps {
  open: boolean;
  activeSessionId: string | null;
  activeScopeLabel: string;
  sessionManager: SessionManager;
  sftpManager: SftpFilesManager;
  onClose: () => void;
}

export function SuDexDrawer({
  open,
  activeSessionId,
  activeScopeLabel,
  sessionManager,
  sftpManager,
  onClose,
}: SuDexDrawerProps) {
  const [contextAttached, setContextAttached] = useState<boolean>(
    Boolean(activeScopeLabel),
  );
  const latestSourceRef = useRef({
    sessionManager,
    sftpManager,
    activeSessionId,
    contextAttached: Boolean(activeScopeLabel),
  });
  latestSourceRef.current = {
    sessionManager,
    sftpManager,
    activeSessionId,
    contextAttached,
  };

  const [bridge] = useState(() =>
    createSuTermSuDexBridge(() => latestSourceRef.current),
  );

  useEffect(() => bridge.bindTailResponder(), [bridge]);

  const scheduleSyncRef = useRef<number | null>(null);
  const triggerThrottledSync = useCallback(() => {
    if (scheduleSyncRef.current !== null) return;
    scheduleSyncRef.current = window.setTimeout(() => {
      scheduleSyncRef.current = null;
      void bridge.syncWorkbenchNow();
    }, 150);
  }, [bridge]);

  useEffect(() => {
    void bridge.syncWorkbenchNow();
  }, [bridge, open, activeSessionId, activeScopeLabel, contextAttached]);

  useEffect(() => {
    const unsubSessions = sessionManager.subscribe(triggerThrottledSync);
    const unsubSftp = sftpManager.subscribe(triggerThrottledSync);
    return () => {
      unsubSessions();
      unsubSftp();
      if (scheduleSyncRef.current !== null) {
        window.clearTimeout(scheduleSyncRef.current);
        scheduleSyncRef.current = null;
      }
    };
  }, [sessionManager, sftpManager, triggerThrottledSync]);

  return (
    <div
      id="sudex-panel"
      className="sudex-drawer"
      role="complementary"
      aria-label="SuDex 助手"
      hidden={!open}
      data-testid="suterm-sudex-drawer"
    >
      <SuDexPanel
        client={bridge.client}
        presentation="sidebar"
        defaultScopeLabel={activeScopeLabel}
        onContextChipChange={setContextAttached}
        onClose={onClose}
      />
    </div>
  );
}
