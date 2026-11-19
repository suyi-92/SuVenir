import { useState, useSyncExternalStore } from "react";
import { Badge, Button, Checkbox, Notice, SelectField } from "@mono-ui/core";
import type { SharedRecoveryCoordinator, SharedRecoveryEntry } from "./shared-recovery";

export type ReconnectScope = "all" | "monitor" | "sftp";
export type ToolReconnectControl = (kind: "monitor" | "sftp", hostId: string, attemptId: string) => React.ReactNode;

function reconnectControl(entry: SharedRecoveryEntry, coordinator: SharedRecoveryCoordinator, onError: (message: string) => void) {
  return <Checkbox key={entry.intentId} label={`${entry.label}断线后自动重连（仅本次运行）`} checked={entry.enabled}
    onCheckedChange={checked => {
      onError("");
      try { coordinator.setEnabled(entry.id, checked === true, entry.intentId); } catch (error) { onError(String(error)); }
    }} />;
}

const stateLabels = {
  online: "已就绪", connecting: "连接中", suspect: "探测中", waiting: "等待恢复", recovering: "恢复中",
  needsAction: "待操作", stopped: "已停止", finished: "已结束",
};

/** Expand this hook in the owner before publishing the native recovery window. */
export function useSharedRecoveryView(coordinator: SharedRecoveryCoordinator, scope: ReconnectScope, selectedId: string, onSelect: (id: string) => void, intentId?: string) {
  const snapshot = useSyncExternalStore(coordinator.subscribe, coordinator.getSnapshot);
  const [error, setError] = useState("");
  const run = async (id: string, intentId: string) => { setError(""); try { await coordinator.resume(id, intentId); } catch (error) { setError(String(error)); } };
  const entries = snapshot.entries.filter(entry => scope === "all" || entry.kind === scope);
  const entry = entries.find(entry => entry.id === selectedId && (!intentId || entry.intentId === intentId));
  const toolControl: ToolReconnectControl = (kind, hostId, attemptId) => {
    const entry = snapshot.entries.find(value => value.kind === kind && value.hostId === hostId && value.attempt === attemptId);
    if (!entry) return null;
    return <>{reconnectControl(entry, coordinator, setError)}{error && <Notice tone="warning">{error}</Notice>}</>;
  };
  const view = <div style={{ display: "grid", gap: "16px" }}>
    {snapshot.error && <Notice tone="warning">{snapshot.error}</Notice>}
    {error && <Notice tone="danger">{error}</Notice>}
    {intentId && !entry && <Notice tone="warning">原恢复作业已变化，请选择当前连接。</Notice>}
    <SelectField label={scope === "all" ? "选择连接" : scope === "sftp" ? "选择 SFTP 连接" : "选择主机监控"} value={entry?.id ?? ""}
      onValueChange={id => { setError(""); onSelect(id); }}
      options={[{ value: "", label: "选择要查看的对象", disabled: true }, ...entries.map(entry => ({ value: entry.id, label: `${entry.label} · ${entry.target} · ${entry.id.slice(-8)}` }))]} />
    {!entries.length && <p>{scope === "sftp" ? "尚无文件连接。在 SFTP 中连接文件服务后可设置本次重连。" : scope === "monitor" ? "尚无监控作业。启动监控后可设置本次重连。" : "打开终端或启动工具后可查看连接状态。"}</p>}
    {entry && <section key={entry.intentId} aria-label={`${entry.label} 共享恢复`}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
        <strong>{entry.label}</strong><Badge tone={entry.state === "online" ? "positive" : entry.state === "needsAction" ? "danger" : "neutral"}>{stateLabels[entry.state]}</Badge>
      </div>
      <p>{entry.target}</p>
      {entry.message && <p>{entry.message}</p>}
      {["tmux", "monitor", "sftp"].includes(entry.kind) && reconnectControl(entry, coordinator, setError)}
      {entry.kind === "forward" && <p>{entry.enabled ? "已沿用转发规则的自动重连设置。" : "转发规则未启用自动重连。"}</p>}
      {entry.nextRetryAt && <p>下次尝试 {new Date(entry.nextRetryAt).toLocaleTimeString()} · 已失败 {entry.failures} 次</p>}
      <div style={{ display: "flex", gap: "8px" }}>
        {!["exec", "forward"].includes(entry.kind) && <Button size="sm" variant="secondary" disabled={["online", "connecting", "suspect", "recovering"].includes(entry.state)}
          onClick={() => { void run(entry.id, entry.intentId); }}>{entry.kind === "pty" ? "新建 Shell 会话" : "核实并继续"}</Button>}
        {entry.kind !== "exec" && <Button size="sm" variant="danger" disabled={entry.state === "stopped" || entry.state === "finished"} onClick={() => { setError(""); try { coordinator.stop(entry.id, entry.intentId); } catch (error) { setError(String(error)); } }}>停止并关闭自动恢复</Button>}
      </div>
      {entry.kind === "sftp" && <p>自动重连会重新打开文件服务。中断的文件传输可在 SFTP 的“继续中断的传输”中核实并继续。</p>}
      {entry.transportId && <details><summary>连接诊断</summary>
        <p>传输标识 <code>{entry.transportId}</code></p>
        {entry.epoch && <p>连接代际 <code>{entry.epoch}</code></p>}
      </details>}
    </section>}
  </div>;
  return { view, toolControl };
}
