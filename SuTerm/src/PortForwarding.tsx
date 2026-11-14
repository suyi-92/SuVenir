import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { Badge, Button, Dialog, Notice, SelectField, TextField } from "@mono-ui/core";
import type { Host } from "./hosts";
import { isDesktop } from "./ssh";
import { forwardActive, isForwardRule, PortForwardManager, type ForwardRule } from "./port-forwarding";
import { forwardStorageKey, readForwardStorage, saveForwardRules } from "./port-forward-storage";
import "./port-forwarding.css";

interface Draft { id: string; name: string; hostId: string; localPort: string; target: string; targetPort: string }
const blank = (): Draft => ({ id: crypto.randomUUID(), name: "", hostId: "", localPort: "", target: "127.0.0.1", targetPort: "" });
const states = { starting: "启动中", running: "监听中", cancelling: "正在停止", finished: "已停止" };

export function PortForwarding({ open, onOpenChange, hosts, manager, hostMessage, onScan }: {
  open: boolean; onOpenChange: (open: boolean) => void; hosts: readonly Host[]; manager: PortForwardManager;
  hostMessage: (id: string) => string; onScan: () => void;
}) {
  const attempts = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const [storage, setStorage] = useState(readForwardStorage);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sourceRaw, setSourceRaw] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key !== forwardStorageKey && event.key !== null) return;
      if (draft) setChanged(true);
      else { setStorage(readForwardStorage()); setChanged(false); }
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [draft]);
  useEffect(() => { manager.syncRules(storage.rules); }, [manager, storage.rules]);
  const activeCount = attempts.filter(forwardActive).length;
  const rules = [...storage.rules, ...attempts.filter(attempt => forwardActive(attempt)
    && !storage.rules.some(rule => rule.id === attempt.rule.id)).map(attempt => attempt.rule)];
  function edit(rule?: ForwardRule) {
    setError(""); setChanged(false); setSourceRaw(storage.raw);
    setDraft(rule ? { ...rule, localPort: String(rule.localPort), targetPort: String(rule.targetPort) } : blank());
  }
  async function commit(rules: ForwardRule[], raw: string | null) {
    setSaving(true); setError("");
    const result = await saveForwardRules(rules, raw);
    setSaving(false);
    if (result.ok) { setStorage(result.snapshot); setDraft(null); setChanged(false); }
    else setError(result.message);
  }
  function save(event: FormEvent) {
    event.preventDefault(); if (!draft || saving) return;
    const rule = { ...draft, name: draft.name.trim(), target: draft.target.trim(), localPort: Number(draft.localPort), targetPort: Number(draft.targetPort) };
    if (!/^\d+$/u.test(draft.localPort) || !/^\d+$/u.test(draft.targetPort) || !isForwardRule(rule)) {
      setError("请填写名称和主机，端口为 1–65535，目标使用 DNS 名称、IPv4 或 IPv6（不含方括号）。"); return;
    }
    if (forwardActive(attempts.find(attempt => attempt.rule.id === rule.id))) { setError("请先停止此规则并等待清理完成。"); return; }
    void commit([...storage.rules.filter(item => item.id !== rule.id), rule], sourceRaw);
  }
  function start(rule: ForwardRule) {
    setError("");
    const message = hostMessage(rule.hostId);
    if (message) { setError(message); return; }
    const host = hosts.find(host => host.id === rule.hostId);
    if (!host) { setError("主机待核实或已移除，请重新检测或编辑规则选择主机。"); return; }
    try {
      const key = host.auth === "common" ? localStorage.getItem("suterm.ssh.common-key.v1")?.trim() || null : null;
      if (host.auth === "common" && !key) throw new Error("请先在 SSH 设置中保存通用私钥路径。");
      manager.start(rule, host, key);
    } catch (error) { setError(String(error)); }
  }
  function reload() { setStorage(readForwardStorage()); setDraft(null); setChanged(false); setError(""); }
  function exportOriginal() {
    if (storage.raw === null) return;
    const url = URL.createObjectURL(new Blob([storage.raw], { type: "application/json;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "suterm-port-forwards-original.json"; anchor.click(); URL.revokeObjectURL(url);
  }
  return <Dialog open={open} onOpenChange={onOpenChange} title="端口转发" description="本地 TCP 转发 · 关闭窗口后继续运行" modal={false} draggable size="wide"
    footer={<><Button variant="secondary" onClick={() => manager.stopAll()} disabled={!activeCount}>全部停止转发</Button><Button variant="secondary" onClick={() => onOpenChange(false)}>隐藏转发窗口</Button></>}>
    <div className="port-forwarding" data-port-forwarding>
      <div className="forward-toolbar"><p role="status">{activeCount} 项活动转发 · 共用 16 项工具配额</p><div>
        <Button size="sm" variant="ghost" onClick={onScan}>重新检测 SSH</Button>
        <Button size="sm" variant="secondary" disabled={saving} onClick={reload}>重新读取规则</Button>
        <Button size="sm" disabled={storage.status !== "ready" || saving} onClick={() => edit()}>新增转发规则</Button>
      </div></div>
      {!isDesktop() && <Notice tone="warning">浏览器可保存规则；请使用 Windows 桌面应用启动转发。</Notice>}
      {storage.message && <Notice tone="warning">{storage.message}{storage.raw !== null && <Button size="sm" variant="ghost" onClick={exportOriginal}>导出规则存档原文</Button>}</Notice>}
      {changed && <Notice tone="warning">规则已在其他窗口改变，当前草稿已保留。重新读取会放弃当前草稿。</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
      {draft && <form className="forward-form" aria-label="转发规则表单" onSubmit={save}>
        <TextField label="规则名称" value={draft.name} maxLength={256} onChange={event => setDraft({ ...draft, name: event.target.value })} autoFocus />
        <SelectField label="SSH 主机" value={draft.hostId} onValueChange={hostId => setDraft({ ...draft, hostId })}
          options={[{ value: "", label: "选择已有主机", disabled: true }, ...hosts.map(host => ({ value: host.id, label: host.name })),
            ...draft.hostId && !hosts.some(host => host.id === draft.hostId) ? [{ value: draft.hostId, label: "原主机待核实 / 已移除", disabled: true }] : []]} />
        <TextField label="本地端口" value={draft.localPort} inputMode="numeric" onChange={event => setDraft({ ...draft, localPort: event.target.value })} />
        <TextField label="目标地址" value={draft.target} maxLength={253} onChange={event => setDraft({ ...draft, target: event.target.value })} />
        <TextField label="目标端口" value={draft.targetPort} inputMode="numeric" onChange={event => setDraft({ ...draft, targetPort: event.target.value })} />
        <p className="ssh-hint">固定监听 127.0.0.1。目标地址由 SSH 服务端解析和连接；IPv6 无需方括号。</p>
        <div className="forward-form-actions"><Button type="submit" disabled={saving || changed}>保存转发规则</Button><Button variant="secondary" type="button" disabled={saving} onClick={() => { setDraft(null); setError(""); }}>取消编辑</Button></div>
      </form>}
      <div className="forward-list ui-scroll-area" role="region" aria-label="转发规则列表" tabIndex={0}>
        {rules.length === 0 && <p className="ssh-hint">尚无转发规则。新增并保存后，手动启动。</p>}
        {rules.map(rule => {
          const attempt = attempts.find(attempt => attempt.rule.id === rule.id);
          const active = forwardActive(attempt);
          const shown = active ? attempt!.rule : rule;
          const job = attempt?.job;
          const removed = !storage.rules.some(item => item.id === rule.id);
          const missing = hostMessage(rule.hostId);
          const host = active ? attempt!.host : hosts.find(host => host.id === rule.hostId);
          const failed = !!attempt?.error || job?.result?.reason === "failed" || job?.result?.reason === "timedOut";
          const status = failed ? "连接结束" : job ? states[job.status] : active ? "启动中" : "未启动";
          return <section key={rule.id} className="forward-rule" aria-label={`${shown.name} 转发规则`} data-forward-rule={rule.id}>
            <div className="forward-rule-heading"><strong>{shown.name}</strong><Badge>{status}</Badge></div>
            <div className="forward-route"><span className="forward-endpoint">127.0.0.1:{shown.localPort}</span><span aria-hidden>→</span><span>{host?.name ?? "主机待核实 / 已移除"}</span><span aria-hidden>→</span><span className="forward-endpoint">{shown.target.includes(":") ? `[${shown.target}]` : shown.target}:{shown.targetPort}</span></div>
            {removed && <p className="ssh-hint">规则已从存档移除；本次连接继续使用启动快照，可在此停止。</p>}
            {!active && missing && <p className="ssh-hint">{missing}</p>}
            {(attempt?.error || job?.error || job?.result) && <p className="forward-result" role="status">{attempt?.error || job?.error || `${job?.result?.message} · 客户端退出码 ${job?.result?.exitCode ?? "未知"}`}</p>}
            {job?.output.length ? <details><summary>连接诊断{job.truncated ? "（较早输出已截断）" : ""}</summary><pre className="forward-diagnostic ui-scroll-area" role="region" tabIndex={0} aria-label={`${shown.name} 连接诊断`}>{job.output.map(item => item.text).join("")}</pre></details> : null}
            <div className="forward-rule-actions">{active
              ? <Button size="sm" variant="secondary" disabled={job?.status === "cancelling"} onClick={() => manager.stop(rule.id)}>停止转发</Button>
              : <Button size="sm" disabled={!isDesktop() || !!missing} onClick={() => start(rule)}>{attempt ? "重试转发" : "启动转发"}</Button>}
              <Button size="sm" variant="ghost" disabled={active || saving || storage.status !== "ready"} onClick={() => edit(rule)}>编辑规则</Button>
              <Button size="sm" variant="ghost" disabled={active || saving || storage.status !== "ready"} onClick={() => void commit(storage.rules.filter(item => item.id !== rule.id), storage.raw)}>删除规则</Button>
            </div>
          </section>;
        })}
      </div>
      <p className="ssh-hint">“监听中”表示本地监听已就绪，目标服务是否可用以实际访问为准。启动等待含认证排队，最多 60 秒；断线后手动重试。刷新页面或退出应用会停止转发。</p>
    </div>
  </Dialog>;
}
