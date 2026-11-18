import { NativeDownload } from "./native-view-protocol";
import { NativeDialog as Dialog } from "./native-windows";
import { useEffect,useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Badge, Button, Checkbox, Notice, SelectField, TextField } from "@mono-ui/core";
import { hostPickerOptions, type Host } from "./hosts";
import { isDesktop } from "./ssh";
import { forwardActive, forwardRoute, isForwardRule, PortForwardManager, type ForwardRule } from "./port-forwarding";
import type { ForwardKind } from "./port-forward-rules";
import { forwardStorageKey, readForwardStorage, saveForwardRules } from "./port-forward-storage";
import "./port-forwarding.css";
import {useToolPresentation} from './use-tool-presentation';
import type {ToolRequest} from './tool-workflow';

interface Draft { id: string; name: string; hostId: string; kind: ForwardKind; localPort: string; target: string; targetPort: string; autoStart: boolean; autoReconnect: boolean }
const blank = (): Draft => ({ id: crypto.randomUUID(), name: "", hostId: "", kind: "local", localPort: "", target: "127.0.0.1", targetPort: "", autoStart: false, autoReconnect: false });
const states = { starting: "启动中", running: "监听中", cancelling: "正在停止", finished: "已停止" };

export function PortForwarding({ open, onOpenChange, hosts, manager, hostMessage, onScan,request,blocked=false,onPresented=()=>{} }: {
  open: boolean; onOpenChange: (open: boolean) => void; hosts: readonly Host[]; manager: PortForwardManager;
  hostMessage: (id: string) => string; onScan: () => void;
  request?:ToolRequest;blocked?:boolean;onPresented?:(request:ToolRequest,error?:string)=>void;
}) {
  const attempts = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const hostOptions = hostPickerOptions(hosts);
  const [storage, setStorage] = useState(readForwardStorage);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sourceRaw, setSourceRaw] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const [hostScope,setHostScope]=useState(''),[focusedRule,setFocusedRule]=useState('');
  const [choosingReconnect, setChoosingReconnect] = useState(false);
  const ruleSections=useRef(new Map<string,HTMLElement>());
  useEffect(()=>{if(open&&focusedRule&&request?.ruleId===focusedRule)ruleSections.current.get(focusedRule)?.scrollIntoView({block:'nearest'});},[open,focusedRule,request?.serial]);
  const dialogRef=useToolPresentation(open,request,blocked,value=>{
    setChoosingReconnect(value.reconnectRules === true);
    if (value.reconnectRules) {
      setHostScope("");
      setFocusedRule("");
      if (draft) setError("请先保存或取消当前草稿，再选择转发规则。");
      return;
    }
    if(!value.hostId&&!value.ruleId&&!value.jobId)return;
    if(value.jobId&&!attempts.some(attempt=>attempt.jobId===value.jobId&&attempt.rule.id===value.ruleId))return '此转发记录已释放或已被重试替换，请重新查看后台记录。';
    if(value.hostId){
      if(!hosts.some(host=>host.id===value.hostId)&&!attempts.some(attempt=>attempt.host.id===value.hostId))return '此主机已失效，请重新选择主机。';
      setHostScope(value.hostId);
    }
    setFocusedRule(value.ruleId??'');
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
  const rules = [...storage.rules, ...attempts.filter(attempt => forwardActive(attempt)
    && !storage.rules.some(rule => rule.id === attempt.rule.id)).map(attempt => attempt.rule)];
  function edit(rule?: ForwardRule) {
    setError(""); setChanged(false); setSourceRaw(storage.raw);
    if(draft){setError('请先保存或取消当前草稿。');return;}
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
  function exportOriginal() {
    if (storage.raw === null) return;
    const url = URL.createObjectURL(new Blob([storage.raw], { type: "application/json;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "suterm-port-forwards-original.json"; anchor.click(); URL.revokeObjectURL(url);
  }
  return <Dialog nativeKind="forward" ref={dialogRef} open={open} onOpenChange={onOpenChange} title="端口转发" description="本地、远端与 SOCKS 转发 · 关闭窗口后继续运行" modal={false} draggable size="wide"
    footer={<><Button variant="secondary" onClick={() => manager.stopAll()} disabled={!activeCount && !attempts.some(attempt => attempt.retryAt)}>全部停止转发</Button><Button variant="secondary" onClick={() => onOpenChange(false)}>隐藏转发窗口</Button></>}>
    <div className="port-forwarding" data-port-forwarding>
      <div className="forward-toolbar"><p role="status">{activeCount} 项活动转发 · 共用 16 项工具配额</p><div>
        <Button size="sm" variant="ghost" onClick={onScan}>重新检测 SSH</Button>
        <Button size="sm" variant="secondary" disabled={saving} onClick={reload}>重新读取规则</Button>
        <Button size="sm" disabled={storage.status !== "ready" || saving} onClick={() => edit()}>新增转发规则</Button>
      </div></div>
      {!isDesktop() && <Notice tone="warning">浏览器可保存规则；请使用 Windows 桌面应用启动转发。</Notice>}
      {hostScope&&<p className="ssh-hint">当前主机：{hosts.find(host=>host.id===hostScope)?.name??attempts.find(attempt=>attempt.host.id===hostScope)?.host.name??'已移除主机'} <Button size="sm" variant="ghost" onClick={()=>{setHostScope('');setFocusedRule('');}}>查看全部主机规则</Button></p>}
      {storage.message && <Notice tone="warning">{storage.message}{storage.raw !== null && <NativeDownload label="导出规则存档原文" fileName="suterm-port-forwards-original.json" text={storage.raw} />}</Notice>}
      {changed && <Notice tone="warning">规则已在其他窗口改变，当前草稿已保留。重新读取会放弃当前草稿。</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
      {choosingReconnect && <section aria-label="选择转发重连规则">
        <SelectField label="选择转发规则" value={focusedRule} disabled={!!draft || saving}
          options={[{ value: "", label: "选择要设置自动重连的规则", disabled: true }, ...storage.rules.map(rule => ({
            value: rule.id, label: `${rule.name} · ${hostOptions.find(option => option.value === rule.hostId)?.label ?? rule.hostId} · ${forwardRoute(rule)}`
          }))]}
          onValueChange={id => {
            const rule = storage.rules.find(item => item.id === id);
            if (!rule || draft || saving) return;
            setFocusedRule(rule.id);
            if (forwardActive(attempts.find(item => item.rule.id === id))) {
              setError("此规则正在转发。请先停止，再编辑并保存自动重连设置。");
            } else { edit(rule); }
          }} />
        {!storage.rules.length && <p className="ssh-hint">尚无已保存的转发规则，可通过“新增转发规则”创建。</p>}
      </section>}
      {draft && <form className="forward-form" aria-label="转发规则表单" onSubmit={save}>
        <TextField label="规则名称" value={draft.name} maxLength={256} onChange={event => setDraft({ ...draft, name: event.target.value })} autoFocus />
        <SelectField label="SSH 主机" value={draft.hostId} onValueChange={hostId => setDraft({ ...draft, hostId })}
          options={[{ value: "", label: "选择已有主机", disabled: true }, ...hostOptions,
            ...draft.hostId && !hosts.some(host => host.id === draft.hostId) ? [{ value: draft.hostId, label: "原主机待核实 / 已移除", disabled: true }] : []]} />
        <SelectField label="转发类型" value={draft.kind} onValueChange={kind => setDraft({ ...draft, kind: kind as ForwardKind })} options={[{value:"local",label:"本地 -L"},{value:"remote",label:"远端 -R"},{value:"dynamic",label:"SOCKS -D"}]} />
        <TextField label={draft.kind === "remote" ? "远端监听端口（0 为服务端分配）" : "本地端口"} value={draft.localPort} inputMode="numeric" onChange={event => setDraft({ ...draft, localPort: event.target.value })} />
        {draft.kind !== "dynamic" && <><TextField label="目标地址" value={draft.target} maxLength={253} onChange={event => setDraft({ ...draft, target: event.target.value })} />
        <TextField label="目标端口" value={draft.targetPort} inputMode="numeric" onChange={event => setDraft({ ...draft, targetPort: event.target.value })} /></>}
        <Checkbox label="启动 SuTerm 时自动启动此规则" checked={draft.autoStart} onCheckedChange={value => setDraft({ ...draft, autoStart: value === true })} />
        <Checkbox label="意外断线后自动重连" checked={draft.autoReconnect} onCheckedChange={value => setDraft({ ...draft, autoReconnect: value === true })} />
        <p className="ssh-hint">{draft.kind === "remote" ? "请求远端 127.0.0.1 监听，服务端 GatewayPorts 策略可能改变暴露范围。目标由本机侧解析和连接。就绪须等待服务端接受，分配端口随后显示。" : draft.kind === "dynamic" ? "固定监听本机 127.0.0.1，支持 SOCKS4/5 TCP CONNECT。域名交给代理时由远端解析，客户端自行解析时使用客户端 DNS。" : "固定监听本机 127.0.0.1。目标地址由 SSH 服务端解析和连接；IPv6 无需方括号。"}</p>
        <div className="forward-form-actions"><Button type="submit" disabled={saving || changed}>保存转发规则</Button><Button variant="secondary" type="button" disabled={saving} onClick={() => { setDraft(null); setError(""); }}>取消编辑</Button></div>
      </form>}
      <div className="forward-list ui-scroll-area" role="region" aria-label="转发规则列表" tabIndex={0}>
        {rules.length === 0 && <p className="ssh-hint">尚无转发规则。新增并保存后，手动启动。</p>}
        {rules.filter(rule=>!hostScope||rule.hostId===hostScope||attempts.some(attempt=>attempt.rule.id===rule.id&&attempt.host.id===hostScope)).map(rule => {
          const attempt = attempts.find(attempt => attempt.rule.id === rule.id);
          const active = forwardActive(attempt);
          const shown = active ? attempt!.rule : rule;
          const job = attempt?.job;
          const removed = !storage.rules.some(item => item.id === rule.id);
          const missing = hostMessage(rule.hostId);
          const host = active ? attempt!.host : hosts.find(host => host.id === rule.hostId);
          const currentHost=hosts.find(host=>host.id===rule.hostId);
          const currentAttempt=!!attempt&&(['id','name','hostId','kind','localPort','target','targetPort','autoStart','autoReconnect'] as const).every(key=>rule[key]===attempt.rule[key])&&!!currentHost&&(['name','address','port','user','sshAlias','auth','keyPath'] as const).every(key=>(currentHost[key]??'')===(attempt.host[key]??''));
          const failed = !!attempt?.error || job?.result?.reason === "failed" || job?.result?.reason === "timedOut";
          const status = attempt?.retryAt ? "等待自动重连" : !active&&attempt&&!currentAttempt?'未启动':failed ? "连接结束" : job ? states[job.status] : active ? "启动中" : "未启动";
          return <section key={JSON.stringify([rule,host])} data-native-located={focusedRule === rule.id || undefined} data-native-location-token={focusedRule === rule.id ? request?.serial : undefined} ref={node=>{if(node)ruleSections.current.set(rule.id,node);else ruleSections.current.delete(rule.id);}} className="forward-rule" aria-label={`${shown.name} 转发规则`} data-forward-rule={rule.id} data-located={focusedRule===rule.id||undefined}>
            {focusedRule===rule.id&&<p role="status">已定位此转发规则</p>}
            <div className="forward-rule-heading"><strong>{shown.name}</strong><Badge>{status}</Badge></div>
            <div className="forward-route"><span>{host?.name ?? "主机待核实 / 已移除"}</span><span className="forward-endpoint">{forwardRoute(shown, active ? job?.forwardReady?.listenPort : undefined)}</span></div>
            {active && !currentAttempt && <Notice tone="warning">当前转发使用启动时的主机与规则参数。存档配置已改变，请停止后按最新配置启动。{attempt?.reconnectEnabled ? "自动重连继续绑定原目标。" : "此作业的自动重连已关闭。"}</Notice>}
            {(shown.autoStart || shown.autoReconnect) && <p className="ssh-hint">{[shown.autoStart && "启动时自动运行", shown.autoReconnect && "断线自动重连"].filter(Boolean).join(" · ")}</p>}
            {attempt?.retryAt && <p role="status">第 {attempt.retryCount} 次重试计划于 {new Date(attempt.retryAt).toLocaleTimeString()}。停止可取消此重试。</p>}
            {removed && <p className="ssh-hint">规则已从存档移除；本次连接继续使用启动快照，可在此停止。</p>}
            {!active && missing && <p className="ssh-hint">{missing}</p>}
            {attempt&&!active&&<section className="forward-result" aria-label={`${attempt.rule.name} 原转发作业`}>
              <strong>原转发作业 · {attempt.rule.name}</strong>
              <p>{attempt.host.name} · {attempt.host.user}@{attempt.host.address}:{attempt.host.port}</p>
              <p>{forwardRoute(attempt.rule, job?.forwardReady?.listenPort)}</p>
              <p>作业标识：{attempt.jobId}</p>
              {!currentAttempt&&<p>上方为当前规则配置，尚未启动；此处结果仅属于原作业快照。</p>}
              {(attempt.error||job?.error||job?.result)&&<p role="status">{attempt.error||job?.error||`${job?.result?.message} · 客户端退出码 ${job?.result?.exitCode??'未知'}`}</p>}
            </section>}
            {active&&(attempt?.error||job?.error||job?.result)&&<p className="forward-result" role="status">{attempt?.error||job?.error||job?.result?.message}</p>}
            {job?.output.length ? <details><summary>原作业连接诊断{job.truncated ? "（较早输出已截断）" : ""}</summary><pre className="forward-diagnostic ui-scroll-area" role="region" tabIndex={0} aria-label={`${attempt?.rule.name??shown.name} 连接诊断`}>{job.output.map(item => item.text).join("")}</pre></details> : null}
            <div className="forward-rule-actions">{active || attempt?.retryAt
              ? <Button size="sm" variant="secondary" disabled={job?.status === "cancelling"} onClick={() => manager.stop(rule.id)}>停止转发</Button>
              : <Button size="sm" disabled={!isDesktop() || !!missing} onClick={() => start(rule)}>{attempt&&currentAttempt ? "重试转发" : "启动转发"}</Button>}
              <Button size="sm" variant="ghost" disabled={active || saving || storage.status !== "ready"} onClick={() => edit(rule)}>编辑规则</Button>
              <Button size="sm" variant="ghost" disabled={active || saving || storage.status !== "ready"} onClick={() => commit(storage.rules.filter(item => item.id !== rule.id), storage.raw)}>删除规则</Button>
            </div>
          </section>;
        })}
      </div>
      <p className="ssh-hint">“监听中”表示监听已就绪，远端转发已收到服务端接受确认，目标服务以实际访问为准。启动等待含认证排队，最多 60 秒。自动重连按 1–60 秒退避并等待旧作业清理，手动停止和认证取消会取消重试。刷新页面或退出应用会停止本次转发。</p>
    </div>
  </Dialog>;
}
