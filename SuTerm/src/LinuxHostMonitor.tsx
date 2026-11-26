import { ToolSidebar } from "./ToolSidebar";
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge, Button, Collapsible, Dialog, Icon, IconButton, Notice, Popover, Progress, SearchField, SelectField, Tabs } from "@sukit/primitives";
import { hostPickerOptions, type Host } from "./hosts";
import { isDesktop } from "./ssh";
import type { MonitorHistoryPoint } from "./linux-monitor";
import { LinuxMonitorManager, monitorActive } from "./linux-monitor-runtime";
import type { ToolJobManager } from "./tool-runtime";
import { monitorHistoryTargets, queryMonitorHistory, type MonitorHistoryResult, type MonitorHistoryTarget } from "./monitor-history";
import { displayRemote } from "./sftp-display";
import "./linux-host-monitor.css";
import {useToolPresentation} from './use-tool-presentation';
import type {ToolRequest} from './tool-workflow';

const LinuxServiceTools = lazy(() => import("./LinuxServiceTools").then(module => ({ default: module.LinuxServiceTools })));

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
function seconds(value: number | null): string { return value === null ? "不可用" : `${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })} 秒`; }

interface ProcessSelection { hostId: string; attemptId: string | null; boot: string; pid: string; start: bigint }

function useResourcePage<T>(items: readonly T[], scope: string, label: string) {
  const pageSize = 100;
  const [selection, select] = useState({ scope, page: 0 });
  const pages = Math.ceil(items.length / pageSize);
  const page = selection.scope === scope ? Math.max(0, Math.min(selection.page, pages - 1)) : 0;
  return {
    items: items.slice(page * pageSize, (page + 1) * pageSize),
    control: pages > 1 && <SelectField label={label} hideLabel value={String(page)}
      onValueChange={value => select({ scope, page: Number(value) })}
      options={Array.from({ length: pages }, (_, index) => ({ value: String(index), label: `第 ${index + 1} / ${pages} 页` }))} />,
  };
}

function SampleTime({ label, value }: { label: string; value?: number }) {
  return <span>{label} {value === undefined ? <span className="monitor-time">—</span>
    : <time className="monitor-time" dateTime={new Date(value).toISOString()}>{time(value)}</time>}</span>;
}

function Trend({ history }: { history: readonly MonitorHistoryPoint[] }) {
  const first = history[0]!.time;
  const last = history.at(-1)!.time;
  const span = Math.max(30_000, Math.min(300_000, (last - first) * 1.15));
  function series(key: "cpu" | "memory") {
    let connected = false;
    return history.flatMap(point => {
      const value = point[key];
      if (value === null) { connected = false; return []; }
      const x = Math.max(0, 600 - (last - point.time) / span * 600);
      const y = 100 - Math.max(0, Math.min(100, value));
      const command = connected ? "L" : "M";
      connected = true;
      return [{ x, y, command }];
    });
  }
  return <section className="monitor-trend" aria-label="最近五分钟使用率趋势">
    <div className="monitor-section-heading"><h3>最近 5 分钟</h3>
      <span className="monitor-trend-legend"><span>CPU</span><span>内存</span></span></div>
    <svg viewBox="0 0 600 105" role="img" aria-label="CPU 与内存使用率，范围 0 至 100%" preserveAspectRatio="none">
      <path className="monitor-grid" d="M0 0H600 M0 50H600 M0 100H600" />
      {(["cpu", "memory"] as const).map(key => {
        const points = series(key);
        return <path key={key} className={`monitor-${key}-line`} strokeLinecap="round" d={points.map(({ x, y, command }, index) => {
          const position = `${x.toFixed(2)},${y.toFixed(2)}`;
          return command === "M" && points[index + 1]?.command !== "L" ? `M${position}L${position}` : `${command}${position}`;
        }).join(" ")} />;
      })}
    </svg>
    <div className="monitor-trend-axis"><span>0–100%</span><span>{time(last)}</span></div>
  </section>;
}

export const LinuxHostMonitor = memo(function LinuxHostMonitor({ open, onOpenChange, hosts, manager, tools, configRevision, hostMessage,
  request,blocked=false,onPresented=()=>{}, reconnectControl }: {
  open: boolean; onOpenChange: (open: boolean) => void; hosts: readonly Host[]; manager: LinuxMonitorManager;
  tools: ToolJobManager; configRevision?: string; hostMessage?(hostId: string): string;
  request?:ToolRequest;blocked?:boolean;onPresented?:(request:ToolRequest,error?:string)=>void;
  reconnectControl?: import("./SharedRecovery").ToolReconnectControl;
}) {
  const state = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const allStates = useSyncExternalStore(manager.subscribe, manager.getAllSnapshot);
  const [hostId, setHostId] = useState("");
  const [tab, setTab] = useState<string | null>("overview");
  const [sort, setSort] = useState("cpu");
  const [processPage, setProcessPage] = useState(0);
  const [processFilter, setProcessFilter] = useState("");
  const [processDetails, setProcessDetails] = useState<ProcessSelection | null>(null);
  const [error, setError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [mountDetails, setMountDetails] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const tabScroll = useRef(new Map<string | null, number>());
  const controls = useRef<HTMLDivElement>(null);
  const processHeading = useRef<HTMLParagraphElement>(null);
  const processTrigger = useRef<HTMLButtonElement>(null);
  const monitorAction = useRef<HTMLButtonElement>(null);
  const stopFocus = useRef<string | null>(null);
  const selected = hosts.find(host => host.id === hostId);
  const active = monitorActive(state);
  const stopping = state.status === "stopping";
  const actionLabel = active ? "停止监控" : state.status === "stopped" || state.status === "failed" ? "重试监控" : "开始监控";
  const showMessage = state.status === "failed" || state.status === "stale"
    || state.recoveryStopReason === "watchdog" || state.recoveryStopReason === "configuration";
  useLayoutEffect(() => {
    if (!open || blocked || stopFocus.current !== hostId) {
      stopFocus.current = null;
    } else if (!active) {
      stopFocus.current = null;
      // A native disabled button drops focus while the stop is being acknowledged.
      if (document.activeElement === document.body) monitorAction.current?.focus({ preventScroll: true });
    }
  }, [open, blocked, hostId, active]);
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = tabScroll.current.get(tab) ?? 0;
  }, [hostId, tab]);
  useLayoutEffect(() => {
    setSettingsOpen(false);
  }, [open, blocked, hostId, state.attemptId]);
  useLayoutEffect(() => {
    setMountDetails(null);
    setProcessDetails(null);
  }, [open, blocked, hostId, tab]);
  const otherTargets = allStates.filter(item => item.host?.id !== hostId);
  const historyContent = useMonitorHistoryView({ open: open && tab === "history", host: selected ?? state.host, manager });
  function chooseTarget(id:string){
    if (id !== hostId) {
      tabScroll.current.clear();
      setDetailsOpen(false);
      setProcessFilter("");
    }
    manager.select(id);setHostId(id);setError('');
  }
  function chooseTab(value: string | null) {
    if (value === tab) return;
    if (body.current) tabScroll.current.set(tab, body.current.scrollTop);
    setTab(value);
  }
  const dialogRef=useToolPresentation(open,request,blocked,value=>{
    if(value.jobId&&!manager.getAllSnapshot().some(item=>item.attemptId===value.jobId&&item.host?.id===value.hostId))return '此监控作业已结束或已被替换，请查看当前监控。';
    if(value.hostId){
      if(!hosts.some(host=>host.id===value.hostId)&&!manager.find(value.hostId))return '此主机已失效，请重新选择主机。';
      chooseTarget(value.hostId);
    } else if (!selected && !state.host) {
      const background = allStates.find(item => item.status === "failed" || item.status === "stale" || item.protocolError || item.historyError)
        ?? allStates.find(monitorActive);
      if (background?.host) chooseTarget(background.host.id);
    }
  },onPresented,value=>value.jobId&&!manager.getAllSnapshot().some(item=>item.attemptId===value.jobId&&item.host?.id===value.hostId)?'此监控作业已结束或已被替换，请查看当前监控。':value.hostId&&!value.jobId&&!hosts.some(host=>host.id===value.hostId)&&!manager.find(value.hostId)?'此主机已失效，请重新选择主机。':undefined);
  const sample = state.sample;
  const memory = sample?.memory;
  const usedMemory = memory && memory.available !== null ? memory.total - memory.available : null;
  const memoryPercent = usedMemory === null || !memory?.total ? null : usedMemory / memory.total * 100;
  const disk = state.disk;
  const filesystems = disk?.frame.filesystems ?? [];
  const resourceScope = `${hostId}:${state.attemptId ?? ""}`;
  const interfacePage = useResourcePage(sample?.interfaces ?? [], `${resourceScope}:${sample?.boot ?? ""}`, "网络接口页码");
  const filesystemPage = useResourcePage(filesystems, `${resourceScope}:${disk?.frame.boot ?? ""}`, "文件系统页码");
  const findProcess = processFilter.trim().toLowerCase();
  const processes = (sample?.processes ?? []).filter(value => !findProcess || value.pid.includes(findProcess) || value.name.toLowerCase().includes(findProcess)).sort((left, right) => {
    const a = sort === "cpu" ? left.cpu : left.rss;
    const b = sort === "cpu" ? right.cpu : right.rss;
    if (a === null && b !== null) return 1;
    if (b === null && a !== null) return -1;
    return (b ?? 0) - (a ?? 0) || Number(left.pid) - Number(right.pid);
  });
  const processPages = Math.max(1, Math.ceil(processes.length / 100));
  const shownProcessPage = Math.min(processPage, processPages - 1);
  const shownProcesses = processes.slice(shownProcessPage * 100, (shownProcessPage + 1) * 100);
  const sameProcessTarget = !!processDetails && processDetails.hostId === hostId && processDetails.attemptId === state.attemptId;
  const detailedProcess = sameProcessTarget && sample?.boot === processDetails.boot
    ? sample.processes.find(value => value.pid === processDetails.pid && value.start === processDetails.start) : undefined;
  useEffect(() => setProcessPage(0), [hostId, sort, processFilter]);
  function changeProcessPage(value: number) {
    setProcessPage(value);
    processHeading.current?.focus({ preventScroll: true });
    processHeading.current?.scrollIntoView({ block: "start", inline: "nearest" });
  }
  function start() {
    if (!selected) return;
    setError("");
    try {
      const key = selected.auth === "common" ? localStorage.getItem("suterm.ssh.common-key.v1")?.trim() || null : null;
      if (selected.auth === "common" && !key) throw new Error("请先在 SSH 设置中保存通用私钥路径。");
      manager.start(selected, key);
    } catch (error) { setError(String(error)); }
  }
  const overview = sample ? <div className="monitor-overview">
    <div className="monitor-resources">
      <div className="monitor-metric"><Progress label="CPU 使用率" value={sample.cpu}
        description={sample.cpu === null ? "等待区间样本" : "整机"} /></div>
      <div className="monitor-metric"><Progress label="内存使用率" value={memoryPercent}
        description={memory ? `${usedMemory === null ? "—" : bytes(usedMemory)} / ${bytes(memory.total)}` : "等待内存样本"} /></div>
    </div>
    {state.history.some(point => point.cpu !== null || point.memory !== null) && <Trend history={state.history} />}
    <Collapsible flush title="网络与磁盘" open={detailsOpen} onOpenChange={setDetailsOpen}><div className="monitor-details">
    <section aria-label="网络接口速率">
      <div className="monitor-section-heading"><h3>网络接口</h3>{interfacePage.control}</div>
      {sample.interfaces.length ? <div className="monitor-table-frame sk-scroll" role="region" aria-label="网络接口列表" tabIndex={0}><table className="monitor-table monitor-network-table">
        <colgroup><col /><col className="monitor-col-rate" /><col className="monitor-col-rate" /></colgroup>
        <thead><tr><th scope="col">接口</th><th scope="col" className="monitor-number">接收</th><th scope="col" className="monitor-number">发送</th></tr></thead>
        <tbody>{interfacePage.items.map(value => <tr key={value.name}><td><span className="monitor-row-label" title={value.name}>{displayRemote(value.name)}</span></td>
          <td className="monitor-number">{value.rx === null ? <abbr title="等待区间样本">—</abbr> : `${bytes(value.rx)}/s`}</td>
          <td className="monitor-number">{value.tx === null ? <abbr title="等待区间样本">—</abbr> : `${bytes(value.tx)}/s`}</td></tr>)}</tbody></table></div> : <p className="monitor-note">未取得网络接口数据。</p>}
    </section>
    <section aria-label="文件系统容量">
      <div className="monitor-section-heading"><h3>本地文件系统</h3>{filesystemPage.control}</div>
      {disk?.frame.status === "error" && <Notice tone="warning">文件系统采集失败或超过 3 秒，主指标继续采样。</Notice>}
      {disk?.frame.status === "unavailable" && <Notice tone="warning">GNU df、timeout 或临时目录能力不可用。</Notice>}
      {disk && filesystems.length > 0 && sample.seconds - disk.sampledSeconds > 15 && <Notice tone="warning">文件系统数据已过期。</Notice>}
      {filesystems.length ? <div className="monitor-table-frame sk-scroll" role="region" aria-label="文件系统列表" tabIndex={0}><table className="monitor-table monitor-filesystem-table">
        <colgroup><col /><col className="monitor-col-type" /><col className="monitor-col-capacity" /><col className="monitor-col-size" /><col className="monitor-col-percent" /></colgroup>
        <thead><tr><th scope="col">挂载点</th><th scope="col">类型</th><th scope="col" className="monitor-number">已用 / 总量</th><th scope="col" className="monitor-number">可用</th><th scope="col" className="monitor-number">使用率</th></tr></thead>
        <tbody>{filesystemPage.items.map(value => {
          const mountLabel = displayRemote(value.mount);
          return <tr key={`${value.type}:${value.mount}`}><td><Button variant="ghost" treatment="text" aria-haspopup="dialog"
            aria-label={`查看完整挂载路径 ${mountLabel}`} onClick={() => setMountDetails(value.mount)}><span className="monitor-row-label">{mountLabel}</span></Button></td>
            <td><span className="monitor-row-label" title={value.type}>{displayRemote(value.type)}</span></td>
            <td className="monitor-number">{bytes(value.used)} / {bytes(value.total)}</td><td className="monitor-number">{bytes(value.available)}</td><td className="monitor-number">{value.percent}%</td></tr>;
        })}</tbody></table></div>
        : !disk || disk.frame.status === "ok" ? <p className="monitor-note">{disk ? "没有可见的本地文件系统。" : "等待文件系统样本。"}</p> : null}
    </section>
    </div></Collapsible>
  </div> : <div className="monitor-empty"><Icon name="monitor" size={24} /><h3>{state.status === "starting" ? "等待首个样本" : "尚无监控样本"}</h3>
    {state.status === "idle" && <p>{selected ? "开始监控后即可查看资源使用情况。" : "选择要监控的 Linux 主机。"}</p>}</div>;
  const processView = sample ? <section className="monitor-processes">
    <div className="monitor-section-heading monitor-process-heading"><p ref={processHeading} tabIndex={-1} className="monitor-process-count">{findProcess
      ? `匹配 ${processes.length} / ${sample.processes.length} 项` : `已采到 ${sample.processes.length} 项 · 每页 100 项`}</p>
      <SelectField label="进程排序" value={sort} onValueChange={setSort} options={[{ value: "cpu", label: "CPU 从高到低" }, { value: "memory", label: "内存从高到低" }]} /></div>
    <SearchField label="搜索进程" placeholder="按进程名或 PID 搜索" value={processFilter} onValueChange={setProcessFilter} />
    <p className="ssh-hint">CPU 以单核 100% 计算，多核进程可超过 100%。RSS 为驻留内存。</p>
    {sample && !sample.ticksAvailable && <Notice tone="warning">CLK_TCK 不可用，进程 CPU 无法计算。</Notice>}
    {sample && (sample.unreadable > 0 || sample.limited) && <Notice tone="warning">
      {sample.unreadable} 项读取失败或已退出。{sample.limited && "已达到 2048 项采集上限。"}仅展示当前可见范围。</Notice>}
    <div className="monitor-table-frame sk-scroll" role="region" aria-label="进程列表" tabIndex={0}><table className="monitor-table monitor-process-table">
      <colgroup><col className="monitor-col-pid" /><col /><col className="monitor-col-process-cpu" /><col className="monitor-col-size" /></colgroup>
      <thead><tr><th scope="col" className="monitor-number">PID</th><th scope="col">进程名</th><th scope="col" className="monitor-number">区间 CPU</th><th scope="col" className="monitor-number">RSS</th></tr></thead>
      <tbody>{shownProcesses.map(value => <tr key={`${value.pid}:${value.start}`}><td className="monitor-number">{value.pid}</td><td>
        <Button variant="ghost" treatment="text" aria-haspopup="dialog" aria-label={`查看进程 ${displayRemote(value.name)}（PID ${value.pid}）`} onClick={event => {
          processTrigger.current = event.currentTarget;
          setProcessDetails({ hostId, attemptId: state.attemptId, boot: sample.boot, pid: value.pid, start: value.start });
        }}><span className="monitor-row-label" title={displayRemote(value.name)}>{displayRemote(value.name)}</span></Button></td>
        <td className="monitor-number">{percent(value.cpu)}</td><td className="monitor-number">{bytes(value.rss)}</td></tr>)}</tbody></table></div>
    {findProcess && !processes.length && <p className="monitor-note" role="status">没有匹配的进程。</p>}
    {processPages > 1 && <div className="monitor-pagination"><Button size="sm" variant="secondary" disabled={shownProcessPage === 0} onClick={() => changeProcessPage(shownProcessPage - 1)}>上一页进程</Button>
      <span>第 {shownProcessPage + 1} / {processPages} 页</span>
      <Button size="sm" variant="secondary" disabled={shownProcessPage + 1 >= processPages} onClick={() => changeProcessPage(shownProcessPage + 1)}>下一页进程</Button></div>}
  </section> : <p className="monitor-note">尚无进程样本。</p>;
  const connectionSetting = state.host?.id === hostId && state.attemptId ? reconnectControl?.("monitor", hostId, state.attemptId) : null;
  return <ToolSidebar panelId="monitor-panel" ref={dialogRef} bodyRef={body} open={open} blocked={blocked} onOpenChange={onOpenChange} title="Linux 主机监控"
    headerActions={<>
      <div className="monitor-header-status" role="status"><Badge tone={state.status === "running" ? "positive" : state.status === "stale" ? "accent" : state.status === "failed" ? "danger" : "neutral"}>{statusText[state.status]}</Badge></div>
      <Popover title="监控设置" open={open && !blocked && settingsOpen} onOpenChange={setSettingsOpen}
        trigger={<IconButton size="sm" variant="ghost" icon="settings" label="监控设置" />}>
        {connectionSetting || <p className="monitor-note">启动监控后可设置本次自动重连。</p>}
      </Popover>
    </>}
    statusFooter={<div className="monitor-sample-times">
      <SampleTime label="最后采样" value={sample?.receivedAt} />
      <SampleTime label="文件系统采样" value={filesystems.length ? disk?.sampledAt : undefined} />
    </div>}>
    <div className="linux-monitor">
      <div className="monitor-summary">
        <div className="monitor-controls" ref={controls}>
          <SelectField label="监控主机" hideLabel value={hostId} onValueChange={chooseTarget}
            options={[{ value: "", label: "选择已有主机", disabled: true }, ...hostPickerOptions(hosts, allStates.flatMap(item => item.host ? [item.host] : []))]} />
          <Button ref={monitorAction} variant={active ? "secondary" : "primary"} disabled={stopping || (!active && (!selected || !isDesktop()))}
            onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }} onClick={event => {
              if (event.detail > 1) return;
              if (active) {
                if (manager.find(hostId)?.attemptId !== state.attemptId) { setError("该监控作业已变化，请查看当前监控。"); return; }
                if (document.activeElement === event.currentTarget) stopFocus.current = hostId;
                manager.stop("", hostId);
              } else start();
            }}>{actionLabel}</Button>
        </div>
        {!isDesktop() && <Notice tone="warning">请使用 SuTerm Windows 桌面应用运行主机监控。</Notice>}
        {error && <Notice tone="danger">{error}</Notice>}
        {showMessage && state.message && <Notice tone={state.status === "failed" ? "danger" : "warning"}>{state.message}</Notice>}
        {state.historyError && <Notice tone="warning">{state.historyError}<Button size="sm" onClick={()=>void manager.retryHistory().catch(error=>setError(String(error)))}>重试历史存储</Button></Notice>}
      </div>
      <Tabs label="主机监控内容" value={tab} onValueChange={chooseTab} items={[
        { value: "overview", label: "概览", content: overview },
        { value: "processes", label: "进程", content: processView },
        { value: "history", label: "历史", content: historyContent },
        { value: "services", label: "服务", content: open && tab === "services"
          ? (!isDesktop()
            ? <p className="monitor-note">请使用 SuTerm Windows 桌面应用查看 Linux 服务工具。</p>
            : <Suspense fallback={<p role="status" className="ssh-hint">服务工具加载中</p>}>
              <LinuxServiceTools host={selected} tools={tools} configRevision={configRevision} hostMessage={hostMessage} />
            </Suspense>) : null },
      ]} />
      {otherTargets.length > 0 && <section aria-label="后台监控总览" className="monitor-background">
        <div className="monitor-section-heading"><h3>其他监控主机</h3><Button size="sm" variant="secondary" onClick={() => manager.stopAll()} disabled={!allStates.some(item => monitorActive(item) && item.status !== "stopping")}>停止全部监控</Button></div>
        <ul aria-label="后台监控列表">{otherTargets.map(item => <li key={item.host!.id}>
          <div><strong>{item.host!.name}</strong><p className="monitor-note">{statusText[item.status]}{item.sample && ` · ${time(item.sample.receivedAt)}`}{item.protocolError && " · 采样协议异常"}{item.historyError && " · 历史写入异常"}</p></div>
          <div className="monitor-background-actions"><Button size="sm" variant="ghost" onClick={() => {
            if (manager.find(item.host!.id)?.attemptId !== item.attemptId) { setError("该监控作业已变化，请查看当前监控。"); return; }
            chooseTarget(item.host!.id);
            controls.current?.querySelector<HTMLButtonElement>("button[role='combobox']")?.focus();
          }} aria-label={`查看 ${item.host!.name} 监控`}>查看</Button>
            <Button size="sm" variant="ghost" onClick={() => {
              if (manager.find(item.host!.id)?.attemptId !== item.attemptId) { setError("该监控作业已变化，请查看当前监控。"); return; }
              manager.stop("", item.host!.id);
            }} disabled={!monitorActive(item) || item.status === "stopping"} aria-label={`停止 ${item.host!.name} 监控`}>停止</Button></div>
        </li>)}</ul>
      </section>}
      {(state.diagnostic || state.protocolError) && <Collapsible flush title="采样诊断">
        {state.protocolError && <Notice tone="warning">{state.protocolError}</Notice>}
        {state.diagnostic && <pre className="monitor-diagnostic" role="region" aria-label="采样诊断输出" tabIndex={0}>{state.diagnostic}</pre>}
      </Collapsible>}
    </div>
    <Dialog title="完整挂载路径" modal={false} open={open && !blocked && mountDetails !== null} onOpenChange={value => { if (!value) setMountDetails(null); }}>
      <pre className="monitor-full-path">{mountDetails}</pre>
    </Dialog>
    <Dialog title="进程详情" modal={false} open={open && !blocked && tab === "processes" && sameProcessTarget} onOpenChange={value => {
      if (!value) {
        setProcessDetails(null);
        requestAnimationFrame(() => (processTrigger.current?.isConnected ? processTrigger.current : processHeading.current)?.focus());
      }
    }}>
      {detailedProcess && sample ? <dl className="monitor-process-details">
        <dt>进程名</dt><dd>{displayRemote(detailedProcess.name)}</dd>
        <dt>PID</dt><dd>{detailedProcess.pid}</dd>
        <dt>运行时长</dt><dd>{seconds(detailedProcess.ageSeconds)}</dd>
        <dt>累计 CPU 时间</dt><dd>{seconds(detailedProcess.cpuSeconds)}</dd>
        <dt>区间 CPU</dt><dd>{percent(detailedProcess.cpu)}</dd>
        <dt>驻留内存</dt><dd>{bytes(detailedProcess.rss)}</dd>
        <dt>样本时间</dt><dd>{time(sample.receivedAt)}</dd>
      </dl> : <p role="status" className="monitor-note">当前样本中已找不到原进程。</p>}
    </Dialog>
  </ToolSidebar>;
});

function useMonitorHistoryView({open,host,manager}:{open:boolean;host:Host|null|undefined;manager:LinuxMonitorManager}) {
  const [targets,setTargets]=useState<MonitorHistoryTarget[]>([]);
  const [targetKey,setTargetKey]=useState('');
  const [range,setRange]=useState('86400000');
  const [step,setStep]=useState('60000');
  const [result,setResult]=useState<MonitorHistoryResult|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const generation=useRef(0);
  const desktop = isDesktop();
  const identity=host?manager.identityFor(host,host.auth==='common'?localStorage.getItem('suterm.ssh.common-key.v1')?.trim()||null:null):undefined;
  useEffect(()=>{if(!open||!desktop)return;let live=true;void monitorHistoryTargets().then(value=>{if(live)setTargets(value);}).catch(error=>{if(live)setError(String(error));});return()=>{live=false;};},[open,desktop]);
  useEffect(()=>{generation.current++;setResult(null);setError('');setBusy(false);},[identity,targetKey,range,step]);
  useEffect(()=>()=>{generation.current++;},[]);
  if(!desktop)return <section className="monitor-history" aria-label="持久监控历史"><p className="monitor-note">请使用 SuTerm Windows 桌面应用查看持久监控历史。</p></section>;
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
      <div className="monitor-table-frame sk-scroll" role="region" aria-label="监控历史样本" tabIndex={0}><table className="monitor-table monitor-history-table">
        <colgroup><col /><col className="monitor-col-process-cpu" /><col className="monitor-col-process-cpu" /><col className="monitor-col-traffic" /><col className="monitor-col-capacity" /><col /></colgroup>
        <thead><tr><th scope="col">时间</th><th scope="col" className="monitor-number">CPU</th><th scope="col" className="monitor-number">内存</th><th scope="col" className="monitor-number">接收 / 发送</th><th scope="col" className="monitor-number">磁盘已用 / 总量</th><th scope="col">间断</th></tr></thead><tbody>{result.points.map(point=><tr key={point.time}><td>{new Date(point.time).toLocaleString('zh-CN')}</td><td className="monitor-number">{percent(point.cpu)}</td><td className="monitor-number">{percent(point.memory)}</td><td className="monitor-number">{bytes(point.networkRx)}/s / {bytes(point.networkTx)}/s</td><td className="monitor-number">{bytes(point.diskUsed)} / {bytes(point.diskTotal)}</td><td>{point.gap?'连接、重启或采样缺口':'—'}</td></tr>)}</tbody></table>{!result.points.length&&<p className="ssh-hint">所选范围没有样本。</p>}</div></>}
  </section>;
}
