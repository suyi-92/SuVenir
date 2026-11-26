import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Badge, Button, Checkbox, SettingRow, Notice, TextField } from "@sukit/primitives";
import { isDesktop } from "./ssh";
import { NativeAsyncAction, NativeDownload } from "./native-view-protocol";
import { TerminalRecordingPlayer } from "./TerminalRecordingPlayer";
import type { RecordingSource, TerminalRecordingManager } from "./terminal-recording";
import type { RecordingSettings } from "./terminal-recording-model";
import "./terminal-recording.css";

export function useTerminalRecordingView({ manager, source, open, onOpenPolicy }: { manager: TerminalRecordingManager; source: RecordingSource | null; open: boolean; onOpenPolicy(): void }): ReactNode {
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const [title, setTitle] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [removeId, setRemoveId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [protectedId, setProtectedId] = useState<number | null>(null);
  useEffect(() => { if (open && isDesktop()) void manager.refresh(); }, [open, manager]);
  useEffect(() => {
    if (!open || selectedId === null) { setProtectedId(null); return; }
    let live = true, release: (() => Promise<void>) | undefined;
    void manager.protect(selectedId).then(remove => { if (!live) { void remove(); return; } release = remove; setProtectedId(selectedId); })
      .catch(error => { if (live) setError(String(error)); });
    return () => { live = false; setProtectedId(null); if (release) void release().catch(error => setError(String(error))); };
  }, [open, selectedId, manager]);
  if (!open) return null;
  const selected = snapshot.recordings.find(recording => recording.id === selectedId);
  const active = snapshot.active;
  const capturing = !!active && ["starting", "recording", "paused", "stopping"].includes(active.state);
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); } catch (error) { setError(String(error)); } finally { setBusy(false); }
  }
  return <div className="terminal-recordings" data-terminal-recordings>
    {!isDesktop() && <Notice tone="warning">真实终端录制和本地文件导入导出需要 SuTerm 桌面应用。</Notice>}
    {snapshot.message && <Notice tone="warning">{snapshot.message}</Notice>}
    {error && <Notice tone="danger">{error}</Notice>}
    <div className="recording-toolbar"><TextField label="新录制名称" value={title} maxLength={256} onChange={event => setTitle(event.target.value)} />
      <Button name={`${source?.sessionId}:${source?.getSnapshot().attempt}:${source?.getSnapshot().tmux?.activePaneId ?? ""}`} disabled={!isDesktop() || busy || capturing || !source || source.getSnapshot().status !== "connected" || !!active?.queueBytes} onClick={() => void run(() => manager.start(source!, title.trim() || source!.getSnapshot().host.name))}>开始录制 {source?.getSnapshot().host.name ?? "当前终端"}</Button>
      <Button variant="secondary" disabled={!isDesktop() || busy || snapshot.loading} onClick={() => void run(() => manager.refresh())}>刷新列表</Button>
      <NativeAsyncAction actionId="recording-import" label="导入 asciicast" disabled={!isDesktop() || busy} onExecute={() => run(async () => { const id = await manager.import(); if (id !== null) setSelectedId(id); })} />
    </div>
    {active && <section className="recording-active" aria-label="本次录制状态"><strong>{active.title}</strong><Badge>{({ starting: "准备录制", recording: "录制中", paused: "已暂停", stopping: "正在保存", stopped: "已结束", failed: "写入失败" })[active.state]}</Badge>
      <p role="status">已采集 {active.frames} 帧 · 待写入 {(active.queueBytes / 1024).toFixed(1)} KiB{active.paneId ? ` · tmux pane ${active.paneId}` : ""}{active.message ? ` · ${active.message}` : ""}</p>
      <div className="recording-toolbar"><Button variant="secondary" disabled={busy || active.state !== "recording" && active.state !== "paused"} onClick={() => void run(async () => { if (active.state === "paused") await manager.resume(); else manager.pause(); })}>{active.state === "paused" ? "继续录制" : "暂停录制"}</Button>
        <Button variant="secondary" disabled={busy || !active.id || active.state === "stopped" || active.state === "starting"} onClick={() => void run(() => active.state === "failed" ? manager.retry() : manager.stop())}>{active.state === "failed" ? "重试写入并停止" : "停止并保存"}</Button></div>
    </section>}
    <p>默认录制输出与尺寸变化。暂停区间从录制时间线扣除。当前单条限额 {snapshot.policy.settings.fileBytes / 1024 / 1024} MiB，全局限额 {snapshot.policy.settings.totalBytes / 1024 / 1024} MiB。{snapshot.policy.settings.rotate ? "单条达到限额时轮转并继续。" : "达到容量后停止并保留已保存的可读记录。"}</p>
    <p>输出可能包含远端回显的秘密。回放和跳转仅更新播放器画面。</p>
    <Button variant="secondary" onClick={onOpenPolicy}>设置录制容量与保留策略</Button>
    <div className="recording-list">{snapshot.recordings.map(recording => <section key={recording.id} className="recording-item"><strong>{recording.title || "终端录制"}</strong>
      <p>{new Date(recording.created * 1000).toLocaleString()} · {(recording.bytes / 1024 / 1024).toFixed(2)} MiB · {recording.frames} 帧 · {recording.stopped ? "已结束" : "尚未结束"}</p>
      <div className="recording-toolbar"><Button size="sm" variant="secondary" disabled={busy || !recording.stopped} onClick={() => setSelectedId(recording.id)}>打开回放</Button>
        <NativeAsyncAction actionId={`recording-export-${recording.id}`} label="导出 asciicast" disabled={busy || !recording.stopped} onExecute={() => run(() => manager.export(recording.id))} />
        {!recording.stopped && recording.id !== active?.id && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => manager.finalize(recording.id))}>结束未归属录制</Button>}
        <Button size="sm" variant="ghost" disabled={busy || !recording.stopped || selectedId === recording.id} onClick={() => setRemoveId(recording.id)}>删除录制</Button></div>
      {removeId === recording.id && <Notice tone="warning">删除此条应用录制。<div className="recording-confirm-actions"><Button size="sm" variant="danger" disabled={busy} onClick={() => void run(async () => { await manager.remove(recording.id); setRemoveId(null); if (selectedId === recording.id) setSelectedId(null); })}>确认删除</Button><Button size="sm" variant="secondary" onClick={() => setRemoveId(null)}>取消</Button></div></Notice>}
    </section>)}</div>
    {selected && <><Button variant="secondary" onClick={() => setSelectedId(null)}>关闭当前播放器</Button>{protectedId === selected.id
      ? <TerminalRecordingPlayer key={selected.id} recordingId={selected.id} cols={selected.cols} rows={selected.rows} frameCount={selected.frames} title={selected.title} onRequestPage={after => manager.page(selected.id, after)} />
      : <p role="status">正在取得播放引用。</p>}</>}
  </div>;
}

export function useRecordingPolicyView(manager: TerminalRecordingManager, open: boolean) {
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [policy, setPolicy] = useState<RecordingSettings>(() => ({ ...snapshot.policy.settings }));
  const [policyRaw, setPolicyRaw] = useState(snapshot.policy.raw);
  const [policyDirty, setPolicyDirty] = useState(false);
  useEffect(() => { if (open && isDesktop()) void manager.refreshPolicy(); else if (!open) { setPolicyDirty(false); setError(""); setFeedback(""); } }, [open, manager]);
  useEffect(() => { if (!policyDirty) { setPolicy({ ...snapshot.policy.settings }); setPolicyRaw(snapshot.policy.raw); } }, [snapshot.policy.raw, policyDirty]);
  if (!open) return { busy, view: null };
  function editPolicy(change: Partial<RecordingSettings>) { setFeedback(""); if (!policyDirty) setPolicyRaw(snapshot.policy.raw); setPolicyDirty(true); setPolicy(current => ({ ...current, ...change })); }
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); } catch (error) { setError(String(error)); } finally { setBusy(false); }
  }
  const view = <fieldset disabled={busy} className="recording-policy">
      {error && <Notice tone="danger">{error}</Notice>}
      {feedback && <p role="status">{feedback}</p>}
      {snapshot.policy.message && <Notice tone="warning">{snapshot.policy.message}{snapshot.policy.raw !== null && snapshot.policy.status === "invalid" && <NativeDownload text={snapshot.policy.raw} fileName="suterm-recording-policy-original.json" label="导出策略原文" />}</Notice>}
      {policyDirty && policyRaw !== snapshot.policy.raw && <Notice tone="warning">录制策略已在其他窗口改变，当前编辑稿已保留。保存将报告冲突，请核对最新策略。</Notice>}
      <div data-setting-item="file-cap" tabIndex={-1}><SettingRow label="单条录制限额，MiB"><div className="settings-control"><TextField hideLabel label="单条录制限额，MiB" type="number" min={1} max={256} step={1} value={String(policy.fileBytes / 1024 / 1024)} onChange={event => editPolicy({ fileBytes: Number(event.target.value) * 1024 * 1024 })} /></div></SettingRow></div>
      <div data-setting-item="total-cap" tabIndex={-1}><SettingRow label="全局录制限额，MiB"><div className="settings-control"><TextField hideLabel label="全局录制限额，MiB" type="number" min={1} max={1024} step={1} value={String(policy.totalBytes / 1024 / 1024)} onChange={event => editPolicy({ totalBytes: Number(event.target.value) * 1024 * 1024 })} /></div></SettingRow></div>
      <div data-setting-item="rotate" tabIndex={-1}><SettingRow label="单条录制达到限额时自动轮转"><div className="settings-control"><Checkbox hideLabel label="单条录制达到限额时自动轮转" checked={policy.rotate} onCheckedChange={value => editPolicy({ rotate: value === true })} /></div></SettingRow></div>
      <div data-setting-item="prune" tabIndex={-1}><SettingRow label="启用自动保留策略，允许清理已结束录制"><div className="settings-control"><Checkbox hideLabel label="启用自动保留策略，允许清理已结束录制" checked={policy.autoPrune} onCheckedChange={value => editPolicy({ autoPrune: value === true })} /></div></SettingRow></div>
      <div data-setting-item="days" tabIndex={-1}><SettingRow label="保留天数"><div className="settings-control"><TextField hideLabel label="保留天数" type="number" min={1} max={3650} step={1} value={String(policy.retentionDays)} onChange={event => editPolicy({ retentionDays: Number(event.target.value) })} /></div></SettingRow></div>
      <div data-setting-item="count" tabIndex={-1}><SettingRow label="保留数量"><div className="settings-control"><TextField hideLabel label="保留数量" type="number" min={1} max={1000} step={1} value={String(policy.retentionCount)} onChange={event => editPolicy({ retentionCount: Number(event.target.value) })} /></div></SettingRow></div>
      <p>自动清理默认关闭。启用后按天数、数量及全局容量清理较早的已结束记录，正在录制、播放或导出的记录保留。</p>
      <div className="recording-toolbar"><Button variant="primary" icon="check" disabled={!isDesktop() || busy || snapshot.loading || !policyDirty || snapshot.policy.status !== "ready"} onClick={() => void run(async () => { await manager.saveSettings(policy, policyRaw); setPolicyDirty(false); setFeedback("录制策略已保存"); })}>保存录制策略</Button><Button variant="secondary" disabled={busy} onClick={() => void run(async () => { await manager.refreshPolicy(); setPolicyDirty(false); setFeedback(""); })}>重新读取策略</Button></div>
    </fieldset>;
  return { busy, view };
}
