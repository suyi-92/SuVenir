import { useState, useSyncExternalStore } from "react";
import { Badge, Button, Checkbox, Notice } from "@mono-ui/core";
import type { SharedRecoveryCoordinator } from "./shared-recovery";

const stateLabels = {
  online: "已就绪", connecting: "连接中", suspect: "探测中", waiting: "等待恢复", recovering: "恢复中",
  needsAction: "待操作", stopped: "已停止", finished: "已结束",
};

/** Expand this hook in the owner before publishing the native recovery window. */
export function useSharedRecoveryView(coordinator: SharedRecoveryCoordinator) {
  const snapshot = useSyncExternalStore(coordinator.subscribe, coordinator.getSnapshot);
  const [error, setError] = useState("");
  const run = async (id: string, intentId: string) => { setError(""); try { await coordinator.resume(id, intentId); } catch (error) { setError(String(error)); } };
  return <div style={{ display: "grid", gap: "16px" }}>
    {snapshot.error && <Notice tone="warning">{snapshot.error}</Notice>}
    {error && <Notice tone="danger">{error}</Notice>}
    <p>自动恢复开关仅作用于本次运行。疑似中断时保留原 channel 并探测 30 秒，明确断线后各消费者分别恢复。</p>
    {!snapshot.entries.length && <p>打开终端、文件服务或后台工具后显示共享连接与恢复状态。</p>}
    {snapshot.entries.map(entry => <section key={`${entry.id}:${entry.intentId}`} aria-label={`${entry.label} 共享恢复`}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
        <strong>{entry.label}</strong><Badge tone={entry.state === "online" ? "positive" : entry.state === "needsAction" ? "danger" : "neutral"}>{stateLabels[entry.state]}</Badge>
      </div>
      {entry.transportId && <p>Transport {entry.transportId} · epoch {entry.epoch?.slice(0, 12)}</p>}
      <p>{entry.target}</p>
      {entry.message && <p>{entry.message}</p>}
      {["tmux", "monitor", "sftp"].includes(entry.kind) && <Checkbox label="为此消费者启用本次运行自动恢复" checked={entry.enabled}
        onCheckedChange={checked => { setError(""); try { coordinator.setEnabled(entry.id, checked === true, entry.intentId); } catch (error) { setError(String(error)); } }} />}
      {entry.kind === "forward" && <p>{entry.enabled ? "已沿用转发规则的自动重连设置。" : "转发规则未启用自动重连。"}</p>}
      {entry.nextRetryAt && <p>下次尝试 {new Date(entry.nextRetryAt).toLocaleTimeString()} · 已失败 {entry.failures} 次</p>}
      <div style={{ display: "flex", gap: "8px" }}>
        {!["exec", "forward"].includes(entry.kind) && <Button size="sm" variant="secondary" disabled={["online", "connecting", "suspect", "recovering"].includes(entry.state)}
          onClick={() => { void run(entry.id, entry.intentId); }}>{entry.kind === "pty" ? "新建 Shell 会话" : "核实并继续"}</Button>}
        {entry.kind !== "exec" && <Button size="sm" variant="danger" disabled={entry.state === "stopped" || entry.state === "finished"} onClick={() => { setError(""); try { coordinator.stop(entry.id, entry.intentId); } catch (error) { setError(String(error)); } }}>停止并关闭自动恢复</Button>}
      </div>
      {entry.kind === "sftp" && <p>SFTP 恢复仅重建 subsystem。文件、编辑稿与发布结果继续通过现有恢复、重新授权及源目标校验处理。</p>}
    </section>)}
  </div>;
}
