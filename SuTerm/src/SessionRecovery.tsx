import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge, Button, Notice, SelectField, TextField } from "@mono-ui/core";
import { NativeDialog as Dialog } from "./native-windows";
import { NativeDownload } from "./native-view-protocol";
import type { Host } from "./hosts";
import { isDesktop } from "./ssh";
import type { ToolJobManager } from "./tool-runtime";
import { useToolPresentation } from "./use-tool-presentation";
import { recentToolJobs, type ToolRequest } from "./tool-workflow";
import { createRecoveryRecord, endTmuxCommand, listTmuxCommand, managedSessionFor, parseTmuxSessions, readRecoveryStorage,
  recoveryStorageKey, saveRecoveryRecords, targetMatchesRecord, validTmuxIdentity, type ManagedSession, type RecoveryLayout, type RecoveryRecord, type TmuxSession } from "./session-recovery";
import "./port-forwarding.css";

interface Operation { id: string; kind: "list" | "end"; host: Host; record?: RecoveryRecord; configRevision?: string }
export interface SessionRecoveryProps {
  open: boolean; onOpenChange: (open:boolean) => void; hosts: readonly Host[]; tools: ToolJobManager;
  hostMessage: (id:string) => string;
  onAttach: (record:RecoveryRecord, action:ManagedSession["action"]) => void | Promise<void>;
  onDetach?: (record:RecoveryRecord) => void;
  onRecoverableChange?: (available: boolean) => void;
  activeSessionIds?: readonly string[];
  activeRecordIds?: readonly string[];
  captureLayout?: () => RecoveryLayout | null;
  request?: ToolRequest;
  onPresented?: (request: ToolRequest, error?: string) => void;
  blocked?: boolean;
  configRevision?: string;
}
const stateNames = {unverified:"待核实",available:"已核实存在",missing:"会话缺失或身份变化",ended:"已明确结束"};

export function SessionRecovery({open,onOpenChange,hosts,tools,hostMessage,onAttach,onDetach,onRecoverableChange,activeSessionIds=[],activeRecordIds,captureLayout=()=>null,request,onPresented=()=>{},blocked=false,configRevision}:SessionRecoveryProps) {
  const jobs = useSyncExternalStore(tools.subscribe,tools.getSnapshot);
  const [storage,setStorage] = useState(readRecoveryStorage);
  useEffect(() => {
    onRecoverableChange?.(storage.records.some(record => record.state !== "ended"));
  }, [storage, onRecoverableChange]);
  const [hostId,setHostId] = useState("");
  const [name,setName] = useState("");
  const [sessions,setSessions] = useState<{host:Host;items:TmuxSession[];configRevision?:string}|null>(null);
  const [operation,setOperation] = useState<Operation|null>(null);
  const [error,setError] = useState("");
  const [saving,setSaving] = useState(false);
  const [ending,setEnding] = useState<RecoveryRecord|null>(null);
  const [confirmation,setConfirmation] = useState("");
  const guard = useRef(false);
  const processed = useRef("");
  const host = hosts.find(host=>host.id===hostId);
  const job = jobs.find(job=>job.id===operation?.id);
  const busy = saving || !!operation;
  const [locatedJobId,setLocatedJobId] = useState("");
  const locatedJob = jobs.find(item => item.id === locatedJobId && item.owner === "recovery");
  const recentJobs = recentToolJobs(jobs, "recovery");
  const dialogRef = useToolPresentation(open, request, blocked, target => {
    setLocatedJobId(target.jobId ?? "");
    setError("");
    if (target.hostId && !busy && target.hostId !== hostId && hosts.some(host => host.id === target.hostId)) { setHostId(target.hostId); setSessions(null); }
  }, onPresented, target => {
    if (target.jobId && !tools.getSnapshot().some(item => item.id === target.jobId && item.owner === "recovery" && item.host.id === target.hostId)) return "此恢复作业已释放。";
  });
  const selectedRevision = host?.targetRevision ?? configRevision;
  useEffect(() => setSessions(null), [selectedRevision]);
  useEffect(()=>{
    const update = (event:Event) => {
      if (event instanceof StorageEvent && event.key !== recoveryStorageKey && event.key !== null) return;
      setStorage(readRecoveryStorage());
    };
    window.addEventListener("storage",update); window.addEventListener(recoveryStorageKey,update);
    return ()=>{window.removeEventListener("storage",update);window.removeEventListener(recoveryStorageKey,update);};
  },[]);
  async function persist(records:RecoveryRecord[],raw=storage.raw):Promise<boolean> {
    setSaving(true);
    const result = await saveRecoveryRecords(records,raw);
    setSaving(false);
    if (result.ok) setStorage(result.snapshot);
    else setError(result.message);
    return result.ok;
  }
  useEffect(()=>{
    if (!operation || job?.status !== "finished" || processed.current === operation.id) return;
    processed.current = operation.id;
    const completed = operation;
    function fail(message: string) {
      setError(message);
      tools.reportRecoveryFailure(completed.id, message);
    }
    setOperation(null); guard.current=false;
    if ((completed.host.auth ?? "default") === "default" && completed.configRevision !== (hosts.find(item => item.id === completed.host.id)?.targetRevision ?? configRevision)) {
      fail("SSH 配置代际已变化，本次远端结果已停止写回，请重新检测原目标。");
      return;
    }
    if (job.result?.reason !== "completed" || job.result.exitCode !== 0 || job.truncated) {
      const message = [job.result?.message,job.error,job.output.map(item=>item.text).join("")].filter(Boolean).join("\n") || "远端操作失败，请查看主机诊断。";
      if (job.result?.reason === "cancelled") setError(message);
      else fail(message);
      return;
    }
    const output=job.output.filter(item=>item.stream==="stdout").map(item=>item.text).join("");
    if (completed.kind === "list") {
      try {
        const items=parseTmuxSessions(output);
        setSessions({host:completed.host,items,configRevision:completed.configRevision});
        const latest=readRecoveryStorage();
        if (latest.status!=="ready") { setStorage(latest);return; }
        const records=latest.records.map(record=>{
          if (!targetMatchesRecord(record,completed.host,configRevision) || record.state === "ended") return record;
          const found=items.find(item=>validTmuxIdentity(record.tmuxIdentity) ? item.identity===record.tmuxIdentity : !record.tmuxIdentity && item.sessionId===record.sessionId);
          return {...record,state:found?"available" as const:"missing" as const,lastVerifiedAt:Date.now(),tmuxIdentity:found?.identity??record.tmuxIdentity,
            ...(found?{sessionId:found.sessionId,requiresVerification:false}:{})};
        });
        void persist(records,latest.raw);
      } catch(error) {fail(String(error));}
    } else if (completed.record && output.split(/\r?\n/u).includes("SUTERM_TMUX_ENDED_V1")) {
      const latest=readRecoveryStorage();
      if (latest.status!=="ready") {setStorage(latest);return;}
      void persist(latest.records.map(record=>record.id===completed.record!.id?{...record,state:"ended",lastVerifiedAt:Date.now()}:record),latest.raw);
      setEnding(null);setConfirmation("");
      onDetach?.(completed.record);
    } else fail("结束操作缺少成功回执，请重新核实远端会话。");
  },[job,operation]);
  function run(kind:Operation["kind"],targetHost:Host,record?:RecoveryRecord) {
    if (guard.current || busy || blocked) return;
    const message=hostMessage(targetHost.id);
    if (message) {setError(message);return;}
    if (record && !targetMatchesRecord(record,targetHost,configRevision)) {setError("主机地址、端口、账户或别名已改变，请使用原目标核实恢复记录。");return;}
    const key=targetHost.auth==="common"?localStorage.getItem("suterm.ssh.common-key.v1")?.trim()||null:null;
    if(targetHost.auth==="common"&&!key){setError("请先在 SSH 设置中保存通用私钥路径。");return;}
    const id=crypto.randomUUID();
    try {
      const expectedConfigRevision = (targetHost.auth ?? "default") === "default" ? record?.target.configRevision ?? targetHost.targetRevision ?? configRevision : undefined;
      guard.current=true;setLocatedJobId("");setError("");setOperation({id,kind,host:{...targetHost},record,configRevision:targetHost.targetRevision ?? configRevision});
      tools.startExec(targetHost,key,{id,owner:"recovery",label:kind==="list"?"核实 tmux 恢复会话":`结束 tmux 会话 · ${record!.name}`,command:kind==="list"?listTmuxCommand:endTmuxCommand(record!),timeoutMs:60_000,expectedConfigRevision});
    }catch(error){guard.current=false;setOperation(null);setError(String(error));}
  }
  async function attach(record:RecoveryRecord,action:ManagedSession["action"]="attach") {
    if(guard.current||busy||blocked)return;
    const target=hosts.find(host=>host.id===record.target.hostId);
    if(!target||!targetMatchesRecord(record,target,configRevision)){setError("原主机已移除，或地址、端口、账户、别名已改变，请先核实原目标。");return;}
    if(hostMessage(target.id)){setError(hostMessage(target.id));return;}
    try {
      managedSessionFor(record,action);
      guard.current=true;setError("");
      await onAttach(record,action);
    }catch(error){setError(String(error));}finally{guard.current=false;}
  }
  async function add(session?:TmuxSession) {
    if(!host||guard.current||busy||blocked)return;
    if(!session&&!name.trim()){setError("请填写可恢复终端名称。");return;}
    if (session && (host.auth ?? "default") === "default" && sessions?.configRevision !== selectedRevision) { setError("远端列表的 SSH 配置代际已变化，请重新读取并核实目标。"); return; }
    if(session&&(!sessions||!targetMatchesRecord({target:{hostId:sessions.host.id,address:sessions.host.address,port:sessions.host.port,user:sessions.host.user,sshAlias:sessions.host.sshAlias}} as RecoveryRecord,host))){setError("主机配置已改变，请重新读取远端会话列表。");return;}
    const existing=session&&storage.records.find(record=>targetMatchesRecord(record,host,configRevision)&&record.tmuxIdentity===session.identity&&record.state!=="ended"&&!record.requiresVerification);
    if(existing){await attach(existing);return;}
    const record=createRecoveryRecord(host,session?session.sessionId:name,session,captureLayout(),configRevision);
    if(await persist([...storage.records,record])) {setName("");await attach(record,session?"attach":"create");}
  }
  return <Dialog ref={dialogRef} nativeKind="session-recovery" open={open} onOpenChange={onOpenChange} title="终端现场恢复" description="tmux 托管远端终端 · 手动创建与恢复" modal={false} draggable size="wide"
    footer={<><Button variant="secondary" disabled={!operation} onClick={()=>operation&&tools.cancel(operation.id)}>取消远端操作</Button><Button variant="secondary" onClick={()=>onOpenChange(false)}>隐藏恢复窗口</Button></>}>
    <div className="port-forwarding">
      <p>可恢复终端由远端 tmux 保持运行。关闭面板、断线或退出 SuTerm 会断开附着，后续可从此处恢复。tmux 进程或远端主机重启后，原现场结束。已有普通终端可新建 tmux 托管终端。</p>
      {!isDesktop()&&<Notice tone="warning">请使用桌面应用连接和恢复远端终端。</Notice>}
      {storage.message&&<Notice tone="warning">{storage.message}{storage.raw!==null&&<NativeDownload label="导出恢复记录原文" fileName="suterm-session-recovery-original.json" text={storage.raw}/>}</Notice>}
      {error&&<Notice tone="danger">{error}</Notice>}
      <div className="forward-form">
        <SelectField label="恢复主机" value={hostId} disabled={busy} onValueChange={value=>{setHostId(value);setSessions(null);setError("");}} options={[{value:"",label:"选择 SSH 主机",disabled:true},...hosts.map(host=>({value:host.id,label:host.name}))]}/>
        <TextField label="可恢复终端名称" value={name} maxLength={256} disabled={busy} onChange={event=>setName(event.target.value)}/>
        <div className="forward-form-actions"><Button disabled={!isDesktop()||!host||busy||blocked||storage.status!=="ready"} onClick={()=>void add()}>新建可恢复终端</Button>
        <Button variant="secondary" disabled={!isDesktop()||!host||busy||blocked} onClick={()=>host&&run("list",host)}>读取远端 tmux 会话</Button>
        <Button variant="ghost" disabled={busy} onClick={()=>{setStorage(readRecoveryStorage());setError("");}}>重新读取恢复记录</Button></div>
      </div>
      {recentJobs.length > 1 && <SelectField label="最近的恢复作业" value={recentJobs.some(item => item.id === locatedJobId) ? locatedJobId : ""}
        onValueChange={setLocatedJobId} options={[{ value: "", label: "选择恢复作业", disabled: true },
          ...recentJobs.map(item => ({ value: item.id, label: `${item.label} · ${item.host.name} · ${item.id.slice(-8)}` }))]} />}
      {locatedJob && <section aria-label="已定位的恢复作业" data-native-located data-native-location-token={request?.jobId === locatedJob.id ? request.serial : undefined}>
        <strong>{locatedJob.label} · {locatedJob.host.name}</strong>
        <p role="status">{locatedJob.error || locatedJob.result?.message || "正在执行"}</p>
        {locatedJob.status === "finished" && !!locatedJob.output.some(item => item.stream === "stderr") && <details><summary>恢复诊断</summary>
          <pre className="forward-diagnostic ui-scroll-area" tabIndex={0}>{locatedJob.output.filter(item => item.stream === "stderr").map(item => item.text).join("")}</pre>
        </details>}
      </section>}
      {operation&&<p role="status">{operation.host.name} · {operation.kind==="list"?"正在核实远端会话":"正在结束远端会话"} · 认证由工具认证队列处理</p>}
      {sessions&&<section className="forward-rule" aria-label="远端 tmux 会话列表"><strong>{sessions.host.name} 的远端会话</strong>
        {!sessions.items.length&&<p>当前账户没有可见的 tmux 会话。</p>}
        {sessions.items.map(session=><div key={session.sessionId} className="forward-rule-actions"><span>{session.sessionId} · {session.windows} 个窗口 · {session.attached} 个附着客户端</span><Button size="sm" disabled={busy||blocked||storage.status!=="ready"||hostId!==sessions.host.id} onClick={()=>void add(session)}>绑定并附着 {session.sessionId}</Button></div>)}
      </section>}
      <div className="forward-list ui-scroll-area" role="region" aria-label="恢复记录列表" tabIndex={0}>
        {!storage.records.length&&<p>尚无恢复记录。新建可恢复终端，或从远端列表绑定已有 tmux 会话。</p>}
        {storage.records.map(record=>{
          const target=hosts.find(host=>host.id===record.target.hostId), matches=!!target&&targetMatchesRecord(record,target,configRevision);
          const active=activeRecordIds ? activeRecordIds.includes(record.id) : activeSessionIds.includes(record.sessionId);
          return <section className="forward-rule" key={record.id} aria-label={`${record.name} 恢复记录`}>
            <div className="forward-rule-heading"><strong>{record.name}</strong><Badge>{active?"本机已附着":stateNames[record.state]}</Badge></div>
            <p>{target?.name??record.target.hostId} · {record.target.user}@{record.target.address}:{record.target.port} · tmux {record.sessionId}</p>
            <p>{record.lastVerifiedAt?`最后核实 ${new Date(record.lastVerifiedAt).toLocaleString()}`:"尚未核实远端创建结果，请读取远端会话以记录真实身份。"}{record.layout?" · 已保存标签和分屏布局":""}</p>
            {record.layout?.managed && <p>布局含 {record.layout.managed.length} 个托管终端面板和 {record.layout.sessions.length - record.layout.managed.length} 个普通面板。普通面板载入后等待手动连接。</p>}
            {record.requiresVerification&&<Notice tone="warning">此记录需要重新核实远端身份，请读取远端列表并明确绑定当前会话。</Notice>}
            {!matches&&<Notice tone="warning">原主机已移除或目标身份已改变，恢复已暂停。</Notice>}
            <div className="forward-rule-actions"><Button size="sm" disabled={!isDesktop()||busy||blocked||!matches||active||record.state==="ended"||record.requiresVerification===true} onClick={()=>void attach(record)}>附着恢复</Button>
              {active&&onDetach&&<Button size="sm" variant="secondary" disabled={busy||blocked} onClick={()=>onDetach(record)}>断开附着</Button>}
              <Button size="sm" variant="secondary" disabled={!isDesktop()||busy||blocked||!matches||record.state==="ended"} onClick={()=>target&&run("list",target)}>核实远端会话</Button>
              <Button size="sm" variant="ghost" disabled={!isDesktop()||busy||blocked||!matches||record.state==="ended"||record.requiresVerification===true} onClick={()=>{setEnding(record);setConfirmation("");}}>结束远端会话</Button>
              <Button size="sm" variant="ghost" disabled={busy||blocked||active||storage.status!=="ready"} onClick={()=>void persist(storage.records.filter(item=>item.id!==record.id))}>移除恢复记录</Button>
            </div>
            {ending?.id===record.id&&<div className="forward-form"><p>结束会终止此 tmux 会话中的 Shell、命令和编辑器。请输入会话名称确认本次操作。</p>
              <TextField label="确认结束的 tmux 会话名称" value={confirmation} disabled={busy} onChange={event=>setConfirmation(event.target.value)}/>
              <div className="forward-form-actions"><Button disabled={busy||blocked||confirmation!==record.sessionId||!target} onClick={()=>target&&run("end",target,ending)}>确认结束远端会话</Button><Button variant="secondary" disabled={busy} onClick={()=>{setEnding(null);setConfirmation("");}}>取消结束</Button></div>
            </div>}
          </section>;
        })}
      </div>
    </div>
  </Dialog>;
}
