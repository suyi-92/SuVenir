import { NativeDownload } from "./native-view-protocol";
import { LinuxListenerDiscovery } from "./LinuxListenerDiscovery";
import { ToolSidebar } from "./ToolSidebar";
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { ActionButton, Badge, Button, Checkbox, Collapsible, Notice, SelectField, TextField } from "@sukit/primitives";
import { hostPickerOptions, type Host } from "./hosts";
import { isDesktop } from "./ssh";
import { discoveredForwardAddress, forwardActive, forwardRoute, isForwardRule, PortForwardManager, type ForwardAttempt, type ForwardRule } from "./port-forwarding";
import type { ForwardKind } from "./port-forward-rules";
import { forwardStorageKey, readForwardStorage, saveForwardRules } from "./port-forward-storage";
import "./port-forwarding.css";
import {useToolPresentation} from './use-tool-presentation';
import type {ToolRequest} from './tool-workflow';
import type { ToolJobManager } from "./tool-runtime";

interface Draft { id: string; name: string; hostId: string; kind: ForwardKind; localPort: string; target: string; targetPort: string; autoStart: boolean; autoReconnect: boolean }
const blank = (): Draft => ({ id: crypto.randomUUID(), name: "", hostId: "", kind: "local", localPort: "", target: "127.0.0.1", targetPort: "", autoStart: false, autoReconnect: false });
const states = { starting: "启动中", running: "监听中", cancelling: "正在停止", finished: "已停止" };
const forwardTypes = { local: "本地转发 (-L)", remote: "远端转发 (-R)", dynamic: "动态代理 (-D)" };
function forwardFailed(attempt?: ForwardAttempt): boolean {
  return !!(attempt?.error || attempt?.job?.error || attempt?.job?.result?.reason === "failed" || attempt?.job?.result?.reason === "timedOut"
    || attempt?.job?.result?.reason === "completed" && attempt.job.result.exitCode !== 0);
}

export const PortForwarding = memo(function PortForwarding({ open, onOpenChange, hosts, manager, tools, configRevision, hostMessage, onScan,request,blocked=false,onPresented=()=>{} }: {
  open: boolean; onOpenChange: (open: boolean) => void; hosts: readonly Host[]; manager: PortForwardManager;
  tools: ToolJobManager; configRevision?: string;
  hostMessage: (id: string) => string; onScan: () => void;
  request?:ToolRequest;blocked?:boolean;onPresented?:(request:ToolRequest,error?:string)=>void;
}) {
  const attempts = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const hostOptions = hostPickerOptions(hosts);
  const [storage, setStorage] = useState(readForwardStorage);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sourceRaw, setSourceRaw] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [copiedJobId, setCopiedJobId] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const [hostScope,setHostScope]=useState(''),[focusedRule,setFocusedRule]=useState('');
  const [expandedJobId, setExpandedJobId] = useState("");
  const ruleSections=useRef(new Map<string,HTMLElement>());
  const focusLocated = useRef(false);
  const addRuleButton = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (draft || !editTrigger.current) return;
    const trigger = editTrigger.current;
    editTrigger.current = null;
    if (!open || blocked || document.activeElement !== document.body) return;
    (trigger.isConnected && !trigger.disabled ? trigger : addRuleButton.current)?.focus();
  }, [draft, open, blocked]);
  useLayoutEffect(() => {
    if (!open || !focusedRule) return;
    const section = ruleSections.current.get(focusedRule);
    if (!section?.hasAttribute("data-located")) { focusLocated.current = false; return; }
    section?.scrollIntoView({ block: "nearest" });
    if (focusLocated.current) section?.focus({ preventScroll: true });
    focusLocated.current = false;
  }, [open, focusedRule, expandedJobId, request?.serial]);
  const dialogRef=useToolPresentation(open,request,blocked,value=>{
    if(value.jobId&&!attempts.some(attempt=>attempt.jobId===value.jobId&&attempt.rule.id===value.ruleId))return '此转发记录已释放或已被重试替换，请重新查看后台记录。';
    if(value.hostId){
      if(!hosts.some(host=>host.id===value.hostId)&&!attempts.some(attempt=>attempt.host.id===value.hostId))return '此主机已失效，请重新选择主机。';
      setHostScope(value.hostId);
    } else setHostScope("");
    setFocusedRule(value.ruleId??'');
    if (value.jobId) setExpandedJobId(value.jobId);
    if(draft)setError('未保存的规则草稿已保留；请先保存或取消，再新增或编辑其他规则。');
  },onPresented,value=>value.jobId&&!manager.getSnapshot().some(attempt=>attempt.jobId===value.jobId&&attempt.rule.id===value.ruleId)?'此转发记录已释放或已被重试替换，请重新查看后台记录。':value.hostId&&!hosts.some(host=>host.id===value.hostId)&&!manager.getSnapshot().some(attempt=>attempt.host.id===value.hostId)?'此主机已失效，请重新选择主机。':undefined);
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
  const rules = [...storage.rules, ...attempts.filter(attempt => (forwardActive(attempt) || attempt.retryAt || attempt.discovery)
    && !storage.rules.some(rule => rule.id === attempt.rule.id)).map(attempt => attempt.rule)];
  const scopedRules = rules.filter(rule => !hostScope || rule.hostId === hostScope || attempts.some(attempt => attempt.rule.id === rule.id
    && (attempt.host.id === hostScope || !!attempt.discovery && (forwardActive(attempt) || !!attempt.retryAt))));
  const otherFailures = attempts.filter(attempt => (attempt.retryAt || forwardFailed(attempt)) && !scopedRules.some(rule => rule.id === attempt.rule.id));
  const canSave = storage.status === "ready";
  const needsRescan = scopedRules.some(rule => !forwardActive(attempts.find(attempt => attempt.rule.id === rule.id)) && hostMessage(rule.hostId));
  const canStopAll = attempts.some(attempt => attempt.retryAt || forwardActive(attempt) && attempt.job?.status !== "cancelling");
  function locateAttempt(attempt: ForwardAttempt) {
    if (!manager.getSnapshot().some(current => current.jobId === attempt.jobId && current.rule.id === attempt.rule.id && current.host.id === attempt.host.id)) {
      setError("该转发作业已变化，请查看当前规则。"); return;
    }
    setHostScope(attempt.host.id);
    setFocusedRule(attempt.rule.id);
    setExpandedJobId(attempt.jobId);
    focusLocated.current = true;
  }
  async function copyAttempt(attempt: ForwardAttempt) {
    const current = manager.getSnapshot().find(item => item.rule.id === attempt.rule.id && item.jobId === attempt.jobId);
    const address = discoveredForwardAddress(current);
    if (!address) { setError("此本地监听已结束，请查看当前转发。"); return; }
    setError("");
    setCopiedJobId(undefined);
    try { await navigator.clipboard.writeText(address); setCopiedJobId(attempt.jobId); }
    catch { setError("无法复制地址，请选取已显示的本地地址并手动复制。"); }
  }
  function edit(trigger: HTMLButtonElement, rule?: ForwardRule) {
    if(draft){setError('请先保存或取消当前草稿。');return;}
    editTrigger.current = trigger;
    setError(""); setChanged(false); setSourceRaw(storage.raw);
    setDraft(rule ? { ...rule, localPort: String(rule.localPort), targetPort: String(rule.targetPort) } : {...blank(),hostId:hostScope});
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
    const rule = { ...draft, name: draft.name.trim(), target: draft.kind === "dynamic" ? "" : draft.target.trim(), localPort: Number(draft.localPort), targetPort: draft.kind === "dynamic" ? 0 : Number(draft.targetPort) };
    if (!/^\d+$/u.test(draft.localPort) || draft.kind !== "dynamic" && !/^\d+$/u.test(draft.targetPort) || !isForwardRule(rule)) {
      setError("请填写名称和主机，端口为 1–65535，远端监听允许 0 由服务端分配。目标使用 DNS 名称、IPv4 或 IPv6（不含方括号）。"); return;
    }
    if (forwardActive(attempts.find(attempt => attempt.rule.id === rule.id))) { setError("请先停止此规则并等待清理完成。"); return; }
    return commit([...storage.rules.filter(item => item.id !== rule.id), rule], sourceRaw);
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
  const reloadRules = <ActionButton action="refresh" label="重新读取规则" size="sm" disabled={saving} onClick={reload} />;
  const rescan = <Button size="sm" variant="secondary" onClick={onScan}>重新检测 SSH</Button>;
  const exportRules = storage.raw !== null && <NativeDownload label="导出规则存档原文" fileName="suterm-port-forwards-original.json" text={storage.raw} />;
  return <ToolSidebar panelId="forward-panel" ref={dialogRef} open={open} blocked={blocked} onOpenChange={onOpenChange} title="端口转发">
    <div className="port-forwarding" data-port-forwarding>
      <div className="forward-toolbar">
        <ActionButton ref={addRuleButton} action="create" label="新增转发规则" size="sm" disabled={!canSave || saving || !!draft} onClick={event => edit(event.currentTarget)} />
        {attempts.length > 0 && <Button size="sm" onClick={() => manager.stopAll()} disabled={!canStopAll}>全部停止转发</Button>}
      </div>
      {!isDesktop() && <Notice tone="warning">可在浏览器保存规则。启动转发需要 Windows 桌面应用。</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
      <LinuxListenerDiscovery hosts={hosts} hostOptions={hostOptions} hostScope={hostScope} requestSerial={request?.serial}
        hostMessage={hostMessage} tools={tools} configRevision={configRevision} manager={manager} attempts={attempts}
        onLocate={locateAttempt} onCopy={attempt => void copyAttempt(attempt)} copiedJobId={copiedJobId} />
      {hostScope && <div className="forward-scope"><p>规则筛选 · {hosts.find(host => host.id === hostScope)?.name ?? attempts.find(attempt => attempt.host.id === hostScope)?.host.name ?? "已移除主机"}</p>
        <Button size="sm" variant="ghost" onClick={() => { setHostScope(""); setFocusedRule(""); }}>查看全部主机规则</Button></div>}
      {!!otherFailures.length && <section aria-label="其他主机的转发异常" className="forward-list">
        {otherFailures.map(attempt => <div className="forward-rule" key={attempt.jobId}>
          <div className="forward-rule-heading"><strong>{attempt.rule.name}</strong>
            <Badge tone={attempt.retryAt ? "accent" : "danger"}>{attempt.retryAt ? "等待自动重连" : "连接结束"}</Badge></div>
          <p className="forward-note">{attempt.host.name} · {attempt.host.user}@{attempt.host.address}:{attempt.host.port}</p>
          <Button size="sm" variant="ghost" onClick={() => locateAttempt(attempt)}>查看 {attempt.rule.name} 的转发详情</Button>
        </div>)}
      </section>}
      {!canSave && <><Notice tone="warning">{storage.message}</Notice><div className="forward-toolbar">{reloadRules}{exportRules}</div></>}
      {changed && <><Notice tone="warning">规则已在其他窗口改变，当前草稿已保留。重新读取会放弃当前草稿。</Notice>{reloadRules}</>}
      {draft && <form className="forward-form" aria-label="转发规则表单" onSubmit={save}>
        <TextField label="规则名称" value={draft.name} maxLength={256} onChange={event => setDraft({ ...draft, name: event.target.value })} autoFocus />
        <SelectField label="SSH 主机" value={draft.hostId} onValueChange={hostId => setDraft({ ...draft, hostId })}
          options={[{ value: "", label: "选择已有主机", disabled: true }, ...hostOptions,
            ...draft.hostId && !hosts.some(host => host.id === draft.hostId) ? [{ value: draft.hostId, label: "原主机待核实 / 已移除", disabled: true }] : []]} />
        <SelectField label="转发类型" value={draft.kind} onValueChange={kind => setDraft({ ...draft, kind: kind as ForwardKind })} options={Object.entries(forwardTypes).map(([value, label]) => ({ value, label }))} />
        <TextField label={draft.kind === "remote" ? "远端监听端口（0 为服务端分配）" : "本地端口"} value={draft.localPort} inputMode="numeric" onChange={event => setDraft({ ...draft, localPort: event.target.value })} />
        {draft.kind !== "dynamic" && <><TextField label="目标地址" value={draft.target} maxLength={253} onChange={event => setDraft({ ...draft, target: event.target.value })} />
        <TextField label="目标端口" value={draft.targetPort} inputMode="numeric" onChange={event => setDraft({ ...draft, targetPort: event.target.value })} /></>}
        <p className="forward-note">{draft.kind === "remote" ? "请求远端 127.0.0.1 监听。服务端的 GatewayPorts 策略可能改变暴露范围，目标由本机连接。" : draft.kind === "dynamic" ? "本机 127.0.0.1 提供 SOCKS4/5 代理，域名由客户端或远端解析。" : "本机 127.0.0.1 接收入站连接，由 SSH 服务端连接目标。IPv6 地址无需方括号。"}</p>
        <div className="forward-options"><Checkbox label="启动 SuTerm 时自动启动此规则" checked={draft.autoStart} onCheckedChange={value => setDraft({ ...draft, autoStart: value === true })} />
          <Checkbox label="意外断线后自动重连" checked={draft.autoReconnect} onCheckedChange={value => setDraft({ ...draft, autoReconnect: value === true })} /></div>
        <div className="forward-form-actions"><ActionButton action="save" size="sm" label="保存转发规则" type="submit" disabled={changed} loading={saving} /><ActionButton action="cancel" size="sm" label="取消编辑" disabled={saving} onClick={() => { setDraft(null); setChanged(false); setError(""); setStorage(readForwardStorage()); }} /></div>
      </form>}
      {needsRescan && <div className="forward-rescan">{rescan}</div>}
      <div className="forward-list" role="region" aria-label="转发规则列表">
        {canSave && scopedRules.length === 0 && <p className="forward-note">{hostScope ? "此主机尚无转发规则。" : "尚无转发规则。"}</p>}
        {scopedRules.map(rule => {
          const attempt = attempts.find(attempt => attempt.rule.id === rule.id);
          const active = forwardActive(attempt);
          const shown = active ? attempt!.rule : rule;
          const job = attempt?.job;
          const discovered = !!attempt?.discovery;
          const localAddress = discoveredForwardAddress(attempt);
          const removed = !discovered && !storage.rules.some(item => item.id === rule.id);
          const missing = hostMessage(rule.hostId);
          const host = active ? attempt!.host : hosts.find(host => host.id === rule.hostId);
          const currentHost=hosts.find(host=>host.id===rule.hostId);
          const currentAttempt=!!attempt&&(['id','name','hostId','kind','localPort','target','targetPort','autoStart','autoReconnect'] as const).every(key=>rule[key]===attempt.rule[key])&&!!currentHost&&(['name','address','port','user','sshAlias','auth','keyPath'] as const).every(key=>(currentHost[key]??'')===(attempt.host[key]??''));
          const failed = forwardFailed(attempt);
          const status = attempt?.retryAt ? discovered ? "正在换端口" : "等待自动重连" : !active&&attempt&&!currentAttempt?'未启动'
            : failed ? "连接结束" : discovered && job?.status === "running" && !localAddress ? "等待监听确认"
            : job ? states[job.status] : active ? "启动中" : "未启动";
          const tone = status === "监听中" ? "positive" : status === "连接结束" ? "danger" : active || attempt?.retryAt ? "accent" : "neutral";
          const resultMessage = attempt?.error || job?.error || job?.result?.message;
          const detailsOpen = !!attempt && expandedJobId === attempt.jobId;
          const located = focusedRule === rule.id && detailsOpen;
          return <section key={rule.id} tabIndex={-1} data-native-located={located || undefined} data-native-location-token={located ? request?.serial : undefined} ref={node=>{if(node)ruleSections.current.set(rule.id,node);else ruleSections.current.delete(rule.id);}} className="forward-rule" aria-label={`${shown.name} 转发规则`} data-forward-rule={rule.id} data-located={located || undefined}>
            <div className="forward-rule-heading"><h2>{shown.name}</h2><Badge tone={tone}>{status}</Badge></div>
            <div className="forward-route"><p className="forward-note">{forwardTypes[shown.kind]} · {host?.name ?? "主机待核实 / 已移除"}</p>
              <p className="forward-endpoint">{discovered && !localAddress
                ? `远端侧 ${shown.target.includes(":") ? `[${shown.target}]` : shown.target}:${shown.targetPort}`
                : forwardRoute(shown, active ? job?.forwardReady?.listenPort : undefined)}</p></div>
            {localAddress && <p className="forward-note">网页服务可在浏览器中输入 http:// 或 https:// 加本地地址。其他服务请使用对应客户端。</p>}
            {active && !currentAttempt && <Notice tone="warning">当前转发使用启动时的主机与规则参数。存档配置已改变，请停止后按最新配置启动。{attempt?.reconnectEnabled ? "自动重连继续绑定原目标。" : "此作业的自动重连已关闭。"}</Notice>}
            {attempt?.retryAt && <p className="forward-note" role="status">{discovered ? "未能启动本地监听，正在尝试其他端口。" : `第 ${attempt.retryCount} 次重试预计于 ${new Date(attempt.retryAt).toLocaleTimeString()}。`}</p>}
            {removed && <p className="forward-note">规则已从存档移除。本次连接仍可在此停止。</p>}
            {!active && missing && <p className="forward-note">{missing}</p>}
            {resultMessage && !detailsOpen && (failed || active) && <p className="forward-result" role="status">{resultMessage}</p>}
            <div className="forward-rule-actions">{active || attempt?.retryAt
              ? <Button size="sm" variant="secondary" disabled={job?.status === "cancelling"} onClick={() => {
                if (manager.getSnapshot().find(current => current.rule.id === rule.id)?.jobId !== attempt?.jobId) {
                  setError("该转发作业已变化，请查看当前规则。"); return;
                }
                manager.stop(rule.id);
              }}>停止转发</Button>
              : !discovered && <Button size="sm" disabled={!isDesktop() || !!missing || draft?.id === rule.id} onClick={() => start(rule)}>{attempt&&currentAttempt ? "重试转发" : "启动转发"}</Button>}
              {localAddress && attempt && <Button size="sm" variant="secondary" onClick={() => void copyAttempt(attempt)}>{copiedJobId === attempt.jobId ? "已复制" : "复制本地地址"}</Button>}
              {!discovered && <><Button size="sm" variant="ghost" disabled={active || saving || !canSave || !!draft} onClick={event => edit(event.currentTarget, rule)}>编辑规则</Button>
                <Button size="sm" variant="ghost" disabled={active || saving || !canSave || !!draft} onClick={() => commit(storage.rules.filter(item => item.id !== rule.id), storage.raw)}>删除规则</Button></>}
            </div>
            {attempt ? <Collapsible title={active ? "连接诊断" : "原作业详情"} open={detailsOpen}
              onOpenChange={open => setExpandedJobId(open ? attempt.jobId : "")}>
              <section className="forward-result" aria-label={`${attempt.rule.name} ${active ? "当前转发作业" : "原转发作业"}`}>
                {!active && <><strong>{attempt.rule.name}</strong><p>{attempt.host.name} · {attempt.host.user}@{attempt.host.address}:{attempt.host.port}</p>
                  {(!discovered || job?.forwardReady) && <p>{forwardRoute(attempt.rule, job?.forwardReady?.listenPort)}</p>}
                  {!currentAttempt && <p>此结果属于存档更改前的转发作业。</p>}</>}
                <p>作业标识 <code>{attempt.jobId}</code></p>
                {resultMessage && <p role="status">{resultMessage}{job?.result && ` · 客户端退出码 ${job.result.exitCode ?? "未知"}`}</p>}
                {job?.truncated && <p>较早的连接诊断输出已截断。</p>}
                {!!job?.output.length && <pre className="forward-diagnostic sk-scroll" role="region" tabIndex={0} aria-label={`${attempt.rule.name} 连接诊断`}>{job.output.map(item => item.text).join("")}</pre>}
                {(shown.autoStart || shown.autoReconnect) && <p>{[shown.autoStart && "启动时自动运行", shown.autoReconnect && "断线自动重连"].filter(Boolean).join(" · ")}</p>}
              </section>
            </Collapsible> : (shown.autoStart || shown.autoReconnect) && <Collapsible title="启动与重连">
              <p className="forward-note">{[shown.autoStart && "启动时自动运行", shown.autoReconnect && "断线自动重连"].filter(Boolean).join(" · ")}</p>
            </Collapsible>}
          </section>;
        })}
      </div>
      <Collapsible title="转发设置与说明">
        <div className="forward-settings">
          <div className="forward-toolbar">{canSave && !draft && reloadRules}{!needsRescan && rescan}{canSave && storage.message && exportRules}</div>
          {canSave && storage.message && <p className="forward-note">{storage.message}</p>}
          <p>当前活动转发 {activeCount} 项。后台工具共用 16 个运行名额。</p>
          <p>“监听中”表示监听已就绪。远端转发已收到服务端确认，目标服务可达性以实际访问为准。启动与认证等待总计最多 60 秒。</p>
          <p>自动重连按 1–60 秒退避，等待旧作业清理。手动停止或取消认证会取消重试。刷新或退出 SuTerm 会停止转发。</p>
        </div>
      </Collapsible>
    </div>
  </ToolSidebar>;
});
