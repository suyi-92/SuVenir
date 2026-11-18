import { NativeDialog as Dialog } from "./native-windows";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge, Button, Notice, Progress, SelectField, Tabs } from "@mono-ui/core";
import { hostPickerOptions, type Host } from "./hosts";
import { isDesktop } from "./ssh";
import type { MonitorHistoryPoint } from "./linux-monitor";
import { LinuxMonitorManager, monitorActive } from "./linux-monitor-runtime";
import { monitorHistoryTargets, queryMonitorHistory, type MonitorHistoryResult, type MonitorHistoryTarget } from "./monitor-history";
import "./linux-host-monitor.css";
import {useToolPresentation} from './use-tool-presentation';
import type {ToolRequest} from './tool-workflow';

const statusText = { idle: "未开始", starting: "连接中", running: "采样中", stale: "采样停更",
  stopping: "正在停止", stopped: "已停止", failed: "连接结束" };

function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return "不可用";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const unit = Math.min(Math.floor(Math.log2(Math.max(1, value)) / 10), units.length - 1);
  return `${(value / 1024 ** unit).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} ${units[unit]}`;
}
function percent(value: number | null): string { return value === null ? "等待 / 不可用" : `${value.toFixed(1)}%`; }
function time(value: number): string { return new Date(value).toLocaleTimeString("zh-CN", { hour12: false }); }

function Trend({ history }: { history: readonly MonitorHistoryPoint[] }) {
  const last = history.at(-1)?.time ?? 0;
  function path(key: "cpu" | "memory") {
    let connected = false;
    return history.map(point => {
      if (point[key] === null) { connected = false; return ""; }
      const x = 600 - (last - point.time) / 300_000 * 600;
      const y = 100 - Math.max(0, Math.min(100, point[key]!));
      const command = connected ? "L" : "M";
      connected = true;
      return `${command}${x.toFixed(2)},${y.toFixed(2)}`;
    }).join(" ");
  }
  return <section className="monitor-trend" aria-label="最近五分钟使用率趋势">
    <div className="monitor-section-heading"><h3>最近 5 分钟</h3>
      <span className="monitor-trend-legend"><span>CPU</span><span>内存</span></span></div>
    <svg viewBox="0 0 600 105" role="img" aria-label="CPU 与内存使用率，范围 0 至 100%" preserveAspectRatio="none">
      <path className="monitor-grid" d="M0 0H600 M0 50H600 M0 100H600" />
      <path className="monitor-cpu-line" d={path("cpu")} />
      <path className="monitor-memory-line" d={path("memory")} />
    </svg>
    <div className="monitor-trend-axis"><span>0–100%</span><span>{last ? time(last) : "等待采样"}</span></div>
  </section>;
}

export function LinuxHostMonitor({ open, onOpenChange, hosts, manager,request,blocked=false,onPresented=()=>{}, reconnectControl }: {
  open: boolean; onOpenChange: (open: boolean) => void; hosts: readonly Host[]; manager: LinuxMonitorManager;
  request?:ToolRequest;blocked?:boolean;onPresented?:(request:ToolRequest,error?:string)=>void;
  reconnectControl?: import("./SharedRecovery").ToolReconnectControl;
}) {
  const state = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const allStates = useSyncExternalStore(manager.subscribe, manager.getAllSnapshot);
  const [hostId, setHostId] = useState("");
  const [tab, setTab] = useState<string | null>("overview");
  const [sort, setSort] = useState("cpu");
  const [processPage, setProcessPage] = useState(0);
  const [error, setError] = useState("");
  const selected = hosts.find(host => host.id === hostId);
  const active = ["starting", "running", "stale", "stopping"].includes(state.status);
  const historyContent = useMonitorHistoryView({ open: open && tab === "history", host: selected ?? state.host, manager });
  function chooseTarget(id:string){
    manager.select(id);setHostId(id);setError('');
  }
  const dialogRef=useToolPresentation(open,request,blocked,value=>{
    if(value.jobId&&!manager.getAllSnapshot().some(item=>item.attemptId===value.jobId&&item.host?.id===value.hostId))return '此监控作业已结束或已被替换，请查看当前监控。';
    if(value.hostId){
      if(!hosts.some(host=>host.id===value.hostId)&&!manager.find(value.hostId))return '此主机已失效，请重新选择主机。';
      chooseTarget(value.hostId);
    }
  },onPresented,value=>value.jobId&&!manager.getAllSnapshot().some(item=>item.attemptId===value.jobId&&item.host?.id===value.hostId)?'此监控作业已结束或已被替换，请查看当前监控。':value.hostId&&!value.jobId&&!hosts.some(host=>host.id===value.hostId)&&!manager.find(value.hostId)?'此主机已失效，请重新选择主机。':undefined);
  const sample = state.sample;
  const memoryPercent = sample?.memory?.available === null || !sample?.memory ? null
    : (sample.memory.total - sample.memory.available) / sample.memory.total * 100;
  const processes = [...sample?.processes ?? []].sort((left, right) => {
    const a = sort === "cpu" ? left.cpu : left.rss;
    const b = sort === "cpu" ? right.cpu : right.rss;
    if (a === null && b !== null) return 1;
    if (b === null && a !== null) return -1;
    return (b ?? 0) - (a ?? 0) || Number(left.pid) - Number(right.pid);
  });
  const processPages = Math.max(1, Math.ceil(processes.length / 100));
  const shownProcessPage = Math.min(processPage, processPages - 1);
  const shownProcesses = processes.slice(shownProcessPage * 100, (shownProcessPage + 1) * 100);
  useEffect(() => setProcessPage(0), [hostId, sort]);
  function start() {
    if (!selected) return;
    setError("");
    try {
      const key = selected.auth === "common" ? localStorage.getItem("suterm.ssh.common-key.v1")?.trim() || null : null;
      if (selected.auth === "common" && !key) throw new Error("请先在 SSH 设置中保存通用私钥路径。");
      manager.start(selected, key);
    } catch (error) { setError(String(error)); }
  }
  function changeOpen(value: boolean) {
    onOpenChange(value);
  }
  const overview = <div className="monitor-overview">
    <div className="monitor-resources">
      <Progress label="CPU 使用率" value={sample?.cpu} description={sample && sample.cpu !== null
        ? "整机 0–100% · 包含 steal" : "等待有效区间样本 · 整机 0–100% · 包含 steal"} />
      <Progress label="内存使用率" value={memoryPercent} description={sample?.memory
        ? `已用 ${bytes(sample.memory.available === null ? null : sample.memory.total - sample.memory.available)} · 可用 ${bytes(sample.memory.available)} · 总量 ${bytes(sample.memory.total)}`
        : "等待 / 不可用"} />
    </div>
    {Trend({history: state.history})}
    <section aria-label="网络接口速率">
      <div className="monitor-section-heading"><h3>网络接口</h3><span>按远端采样间隔计算</span></div>
      <div className="monitor-table-scroll ui-scroll-area" role="region" aria-label="网络接口列表" tabIndex={0}><table className="monitor-table"><thead><tr><th scope="col">接口</th><th scope="col" className="monitor-number">接收</th><th scope="col" className="monitor-number">发送</th></tr></thead>
        <tbody>{sample?.interfaces.map(value => <tr key={value.name}><td>{value.name}</td>
          <td className="monitor-number">{value.rx === null ? "等待区间样本" : `${bytes(value.rx)}/s`}</td><td className="monitor-number">{value.tx === null ? "等待区间样本" : `${bytes(value.tx)}/s`}</td></tr>)}</tbody></table>
        {!sample?.interfaces.length && <p className="ssh-hint">网络接口等待 / 不可用</p>}</div>
    </section>
    <section aria-label="文件系统容量">
      <div className="monitor-section-heading"><h3>本地文件系统</h3><span>{state.disk ? `采样于 ${time(state.disk.sampledAt)}` : "等待采样"}</span></div>
      {state.disk?.frame.status === "error" && <Notice tone="warning">文件系统采集失败或超过 3 秒，主指标继续采样。</Notice>}
      {state.disk?.frame.status === "unavailable" && <Notice tone="warning">GNU df、timeout 或临时目录能力不可用。</Notice>}
      {state.disk && sample && sample.seconds - state.disk.sampledSeconds > 15 && <Notice tone="warning">文件系统数据已过期。</Notice>}
      <div className="monitor-table-scroll ui-scroll-area" role="region" aria-label="文件系统列表" tabIndex={0}><table className="monitor-table"><thead><tr><th scope="col">挂载点</th><th scope="col">类型</th><th scope="col" className="monitor-number">已用 / 总量</th><th scope="col" className="monitor-number">可用</th><th scope="col" className="monitor-number">使用率</th></tr></thead>
        <tbody>{state.disk?.frame.filesystems.map(value => <tr key={`${value.type}:${value.mount}`}><td className="monitor-path">{value.mount}</td><td>{value.type}</td>
          <td className="monitor-number">{bytes(value.used)} / {bytes(value.total)}</td><td className="monitor-number">{bytes(value.available)}</td><td className="monitor-number">{value.percent}%</td></tr>)}</tbody></table></div>
    </section>
  </div>;
  const processView = <section className="monitor-processes">
    <div className="monitor-section-heading monitor-process-heading"><p className="monitor-process-count">{sample ? `已采到 ${sample.processes.length} 项 · 每页 100 项` : "等待进程样本"}</p>
      <SelectField label="进程排序" value={sort} onValueChange={setSort} options={[{ value: "cpu", label: "CPU 从高到低" }, { value: "memory", label: "内存从高到低" }]} /></div>
    <p className="ssh-hint">CPU 以单核 100% 计算，多核进程可超过 100%。RSS 为驻留内存。</p>
    {sample && !sample.ticksAvailable && <Notice tone="warning">CLK_TCK 不可用，进程 CPU 无法计算。</Notice>}
    {sample && (sample.unreadable > 0 || sample.limited) && <Notice tone="warning">
      {sample.unreadable} 项读取失败或已退出。{sample.limited && "已达到 2048 项采集上限。"}仅展示当前可见范围。</Notice>}
    <div className="monitor-table-scroll monitor-process-table ui-scroll-area" role="region" aria-label="进程列表" tabIndex={0}><table className="monitor-table"><thead><tr><th scope="col" className="monitor-number">PID</th><th scope="col">进程名</th><th scope="col" className="monitor-number">区间 CPU</th><th scope="col" className="monitor-number">RSS</th></tr></thead>
      <tbody>{shownProcesses.map(value => <tr key={value.pid}><td className="monitor-number">{value.pid}</td><td className="monitor-path">{value.name}</td><td className="monitor-number">{percent(value.cpu)}</td><td className="monitor-number">{bytes(value.rss)}</td></tr>)}</tbody></table></div>
    <div className="monitor-controls"><Button size="sm" variant="secondary" disabled={shownProcessPage === 0} onClick={() => setProcessPage(shownProcessPage - 1)}>上一页进程</Button>
      <span>第 {shownProcessPage + 1} / {processPages} 页</span>
      <Button size="sm" variant="secondary" disabled={shownProcessPage + 1 >= processPages} onClick={() => setProcessPage(shownProcessPage + 1)}>下一页进程</Button></div>
  </section>;
  return <Dialog nativeKind="monitor" ref={dialogRef} open={open} onOpenChange={changeOpen} title="Linux 主机监控" modal={false} draggable size="wide"
    description="每台主机使用独立 SSH exec 通道，每 5 秒采样。关闭窗口后继续采样，完全退出 SuTerm 时结束。">
    <div className="linux-monitor">
      <div className="monitor-summary">
        <div className="monitor-controls">
          <SelectField label="监控主机" value={hostId} onValueChange={chooseTarget}
            options={[{ value: "", label: "选择已有主机", disabled: true }, ...hostPickerOptions(hosts, allStates.flatMap(item => item.host ? [item.host] : []))]} />
          <Button key={JSON.stringify(selected)} onClick={start} disabled={!selected || active || !isDesktop()}>{state.status === "stopped" || state.status === "failed" ? "重试监控" : "开始监控"}</Button>
          <Button variant="secondary" onClick={() => manager.stop()} disabled={!active || state.status === "stopping"}>停止监控</Button>
        </div>
        {!isDesktop() && <Notice tone="warning">请使用 SuTerm Windows 桌面应用运行主机监控。</Notice>}
        {error && <Notice tone="danger">{error}</Notice>}
        <div className="monitor-status" role="status"><Badge tone={state.status === "running" ? "positive" : state.status === "stale" ? "accent" : state.status === "failed" ? "danger" : "neutral"}>{statusText[state.status]}</Badge>
          <span>{state.host?.name}{sample ? ` · 最后采样 ${time(sample.receivedAt)}` : ""}</span></div>
        {state.message && <p className="ssh-hint">{state.message}</p>}
        {state.historyError && <Notice tone="warning">{state.historyError}<Button size="sm" onClick={()=>void manager.retryHistory().catch(error=>setError(String(error)))}>重试历史存储</Button></Notice>}
      </div>
      {state.host?.id === hostId && state.attemptId && reconnectControl?.("monitor", hostId, state.attemptId)}
      {allStates.length>0&&<section aria-label="后台监控总览"><div className="monitor-section-heading"><h3>后台监控</h3><Button size="sm" variant="secondary" onClick={()=>manager.stopAll()} disabled={!allStates.some(monitorActive)}>停止全部监控</Button></div>
        <div className="monitor-table-scroll ui-scroll-area" role="region" aria-label="后台监控列表" tabIndex={0}><table className="monitor-table"><thead><tr><th>主机与状态</th><th>最后采样</th><th>操作</th></tr></thead><tbody>{allStates.map(item=><tr key={item.host!.id}><td>{item.host!.name} · {statusText[item.status]}{item.historyError?' · 历史写入异常':''}</td><td>{item.sample?time(item.sample.receivedAt):'等待采样'}</td><td><Button size="sm" variant="ghost" onClick={()=>chooseTarget(item.host!.id)} aria-label={`查看 ${item.host!.name} 监控`}>查看</Button><Button size="sm" variant="ghost" onClick={()=>manager.stop('',item.host!.id)} disabled={!monitorActive(item)||item.status==='stopping'} aria-label={`停止 ${item.host!.name} 监控`}>停止</Button></td></tr>)}</tbody></table></div></section>}
      <Tabs label="主机监控内容" value={tab} onValueChange={setTab} items={[{ value: "overview", label: "概览", content: overview }, { value: "processes", label: "进程", content: processView }, {value:"history",label:"历史",content:historyContent}]} />
      {(state.diagnostic || state.protocolError) && <details className="monitor-diagnostics"><summary>采样诊断</summary>
        {state.protocolError && <p>{state.protocolError}</p>}<pre className="ui-scroll-area" role="region" aria-label="采样诊断输出" tabIndex={0}>{state.diagnostic}</pre></details>}
    </div>
  </Dialog>;
}

function useMonitorHistoryView({open,host,manager}:{open:boolean;host:Host|null|undefined;manager:LinuxMonitorManager}) {
  const [targets,setTargets]=useState<MonitorHistoryTarget[]>([]);
  const [targetKey,setTargetKey]=useState('');
  const [range,setRange]=useState('86400000');
  const [step,setStep]=useState('60000');
  const [result,setResult]=useState<MonitorHistoryResult|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const generation=useRef(0);
  const identity=host?manager.identityFor(host,host.auth==='common'?localStorage.getItem('suterm.ssh.common-key.v1')?.trim()||null:null):undefined;
  useEffect(()=>{if(!open)return;let live=true;void monitorHistoryTargets().then(value=>{if(live)setTargets(value);}).catch(error=>{if(live)setError(String(error));});return()=>{live=false;};},[open]);
  useEffect(()=>{generation.current++;setResult(null);setError('');setBusy(false);},[identity,targetKey,range,step]);
  useEffect(()=>()=>{generation.current++;},[]);
  async function query(){
    if(!targetKey&&!host)return;
    const attempt=++generation.current;
    setBusy(true);setError('');
    try{
      await manager.flushHistory();
      const to=Date.now()+1;
      const value=await queryMonitorHistory({...(targetKey?{targetKey}:{identity}),from:to-Number(range),to,stepMs:Number(step)});
      if(attempt===generation.current)setResult(value);
    }catch(error){if(attempt===generation.current)setError(String(error));}finally{if(attempt===generation.current)setBusy(false);}
  }
  return <section className="monitor-history" aria-label="持久监控历史">
    <p className="ssh-hint">目标按连接参数代际分开保存。细粒度目标保留 24 小时，分钟汇总目标保留 30 天，总容量上限 512 MiB。实际覆盖范围受容量裁剪影响。网络为接口速率合计，磁盘为可见文件系统容量合计。</p>
    <div className="monitor-history-controls"><SelectField label="历史目标" value={targetKey} onValueChange={value=>{setTargetKey(value);setResult(null);}} options={[{value:'',label:host?`${host.name} · 当前连接参数`:'选择历史目标',disabled:!host},...targets.map(target=>({value:target.key,label:`${target.name} · ${target.endpoint} · ${new Date(target.lastTime).toLocaleString('zh-CN')}`}))]}/>
      <SelectField label="历史范围" value={range} onValueChange={setRange} options={[{value:'3600000',label:'最近 1 小时'},{value:'86400000',label:'最近 24 小时'},{value:'604800000',label:'最近 7 天'},{value:'2592000000',label:'最近 30 天'}]}/>
      <SelectField label="历史粒度" value={step} onValueChange={setStep} options={[{value:'5000',label:'5 秒'},{value:'60000',label:'1 分钟'},{value:'300000',label:'5 分钟'},{value:'3600000',label:'1 小时'}]}/><Button onClick={()=>void query()} disabled={busy||!targetKey&&!host}>{busy?'查询中':'查询历史'}</Button></div>
    {error&&<Notice tone="warning">{error}<Button size="sm" onClick={()=>void manager.retryHistory().then(()=>setError('')).catch(error=>setError(String(error)))}>重试历史存储</Button></Notice>}
    {result&&<><p className="ssh-hint">{result.firstTime===null?'此目标尚无持久化样本':`实际覆盖 ${new Date(result.firstTime).toLocaleString('zh-CN')} — ${new Date(result.lastTime!).toLocaleString('zh-CN')}`} · 本次粒度 {result.stepMs/1000} 秒 · 存储 {bytes(result.databaseBytes)} / {bytes(result.budgetBytes)}</p>
      <div className="monitor-table-scroll monitor-history-table ui-scroll-area" role="region" aria-label="监控历史样本" tabIndex={0}><table className="monitor-table"><thead><tr><th>时间</th><th className="monitor-number">CPU</th><th className="monitor-number">内存</th><th className="monitor-number">接收 / 发送</th><th className="monitor-number">磁盘已用 / 总量</th><th>间断</th></tr></thead><tbody>{result.points.map(point=><tr key={point.time}><td>{new Date(point.time).toLocaleString('zh-CN')}</td><td className="monitor-number">{percent(point.cpu)}</td><td className="monitor-number">{percent(point.memory)}</td><td className="monitor-number">{bytes(point.networkRx)}/s / {bytes(point.networkTx)}/s</td><td className="monitor-number">{bytes(point.diskUsed)} / {bytes(point.diskTotal)}</td><td>{point.gap?'连接、重启或采样缺口':'—'}</td></tr>)}</tbody></table>{!result.points.length&&<p className="ssh-hint">所选范围没有样本。</p>}</div></>}
  </section>;
}
