import { useEffect, useState, useSyncExternalStore } from "react";
import { Button, Notice, ThemeProvider, ToastProvider, TooltipProvider, useTheme } from "@sukit/primitives";
import { NativeSftpClient } from "./native-sftp-window";
import { SftpFiles } from "./SftpFiles";
import { ToolAuthentication } from "./ToolConnectionCheck";
import { WindowTheme } from "./WindowTheme";
import "./native-sftp-window.css";

function SftpWindowView() {
  const [client] = useState(() => new NativeSftpClient());
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const view = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const { setMode } = useTheme();
  useEffect(() => { if (view.ready) setMode(view.theme); }, [view.ready, view.theme, setMode]);
  useEffect(() => { if (view.ready) setHasSnapshot(true); }, [view.ready]);
  useEffect(() => {
    void client.connect();
    return () => client.dispose();
  }, [client]);
  return <div className="sftp-native-window">
    {view.bridgeError && <Notice tone="danger"><span role="alert">{view.bridgeError}</span><Button size="sm" onClick={client.clearError}>关闭提示</Button></Notice>}
    {view.error && <Notice tone={view.ready ? "danger" : "info"}>
      <span role="status">{view.error}</span>
      {!view.ready && <Button size="sm" onClick={() => void client.reconnect()}>重新连接文件视图</Button>}
    </Notice>}
    {(hasSnapshot || view.ready) && <>
      {view.ready && view.blocked && <Notice tone="info">主窗口有模态确认或其他工具的 SSH 认证，请先处理后再操作文件。<Button size="sm" onClick={client.hide}>隐藏文件窗口</Button></Notice>}
      <div className="sftp-native-window-view" inert={!view.ready || view.blocked || !!view.auth} aria-disabled={!view.ready || view.blocked || !!view.auth}>
      <SftpFiles open={view.ready} presentation="window" onOpenChange={open => { if (!open) client.hide(); }}
        hosts={view.hosts} manager={client.manager} invokePort={client.invoke}
        request={view.request} blocked={!view.ready || view.blocked || !!view.auth} interactionBlocked={!view.ready || view.blocked} externalBusyJobs={view.busyJobs}
        onPresented={client.presented} onModalChange={client.modal} />
      </div>
      {view.auth && <ToolAuthentication key={`${view.auth.job.id}:${view.auth.prompt.id}`}
        job={view.auth.job} prompt={view.auth.prompt} manager={client} />}
    </>}
  </div>;
}

export function NativeSftpWindow() {
  return <ThemeProvider defaultPreset="paper" defaultMode="dark" storageKey="suterm-theme-v2" legacyModeStorageKey="mono-theme"><TooltipProvider delayDuration={0}><ToastProvider duration={3200}>
    <WindowTheme /><SftpWindowView />
  </ToastProvider></TooltipProvider></ThemeProvider>;
}
