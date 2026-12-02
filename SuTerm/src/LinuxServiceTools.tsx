import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge, Button, isImeComposingEvent, Notice, SearchField } from "@sukit/primitives";
import type { Host } from "./hosts";
import {
  actionForLinuxServiceRow, displayLinuxServiceText, followLinuxServiceLog, linuxServiceActions, linuxServiceActionNames as actionNames,
  linuxServiceLogLines, linuxServiceTarget, LinuxServiceTargetChangedError,
  measureSshCommandResponse, readLinuxServiceList, readLinuxServiceLog, type LinuxServiceKind, type LinuxServiceList,
  type LinuxServiceAction, type LinuxServiceActionFeedback, type LinuxServiceLog, type LinuxServiceLogFollow, type LinuxServiceRow, type LinuxServiceTarget, type SshCommandResponse,
} from "./linux-service-tools";
import { isDesktop } from "./ssh";
import type { ToolJobManager } from "./tool-runtime";
import "./linux-service-tools.css";

const commonKeyStorageKey = "suterm.ssh.common-key.v1";
const labels = { systemd: "systemd 服务", docker: "Docker 容器" };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function currentTarget(host: Host, configRevision?: string) {
  const key = host.auth === "common" ? localStorage.getItem(commonKeyStorageKey)?.trim() || null : null;
  return linuxServiceTarget(host, key, configRevision);
}

function describeHost(host: Host) {
  const address = host.address.includes(":") && !host.address.startsWith("[") ? `[${host.address}]` : host.address;
  const endpoint = `${host.useConfigUser ? "" : `${host.user}@`}${address}${host.useConfigPort ? "" : `:${host.port}`}`;
  return [host.name, host.configTarget ?? host.sshAlias, endpoint].filter(Boolean).join(" · ");
}

export function LinuxServiceTools({ host, tools, configRevision, hostMessage }: {
  host?: Host; tools: ToolJobManager; configRevision?: string; hostMessage?: (hostId: string) => string;
}) {
  const [, updateKeyStorage] = useState(0);
  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === commonKeyStorageKey || event.key === null) updateKeyStorage(value => value + 1);
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);
  if (!host || host.removed) return <p className="monitor-note">请选择当前可连接的 SSH 主机。</p>;
  if (!isDesktop()) return <p className="monitor-note">请在 SuTerm 桌面应用中读取远端服务和容器。</p>;
  const issue = hostMessage?.(host.id);
  if (issue) return <p className="monitor-note" role="status">{issue}</p>;

  let target: LinuxServiceTarget;
  try { target = currentTarget(host, configRevision); }
  catch (error) { return <Notice tone="warning">{errorText(error)}</Notice>; }
  return <ServiceLists key={target.fingerprint} target={target} tools={tools} configRevision={configRevision} />;
}

type Lists = Partial<Record<LinuxServiceKind, LinuxServiceList>>;
type ReadKind = LinuxServiceKind | "response";
interface Operation {
  kind: ReadKind;
  controller: AbortController;
  row?: LinuxServiceRow;
}
interface LogSelection {
  kind: LinuxServiceKind;
  row: LinuxServiceRow;
  trigger: HTMLButtonElement;
  data?: LinuxServiceLog | LinuxServiceLogFollow;
  latest?: LinuxServiceLog;
}
interface FollowSelection { selection: LogSelection; securityContext: string }
interface ServiceConfirmation {
  kind: LinuxServiceKind;
  row: LinuxServiceRow;
  action: LinuxServiceAction;
  securityContext: string;
}
function ServiceLists({ target, tools, configRevision }: {
  target: LinuxServiceTarget; tools: ToolJobManager; configRevision?: string;
}) {
  const pending = useRef<Operation | null>(null);
  const [reading, setReading] = useState<Operation>();
  const [lists, setLists] = useState<Lists>({});
  const [log, setLog] = useState<LogSelection>();
  const [follow, setFollow] = useState<FollowSelection>();
  const followController = useRef<AbortController | null>(null);
  const [response, setResponse] = useState<SshCommandResponse>();
  const [confirmation, setConfirmation] = useState<ServiceConfirmation>();
  const [error, setError] = useState<{ kind: ReadKind; text: string }>();
  const actions = linuxServiceActions(tools);
  const action = useSyncExternalStore(actions.subscribe, () => actions.get(target.fingerprint));
  const busy = !!reading || action?.status === "running";
  const logHeading = useRef<HTMLHeadingElement>(null);
  const logId = log?.row.id;
  useLayoutEffect(() => {
    if (logId) logHeading.current?.focus();
  }, [logId]);
  useLayoutEffect(() => () => {
    const operation = pending.current;
    pending.current = null;
    operation?.controller.abort();
  }, []);
  useLayoutEffect(() => {
    if (action?.status === "failed" && action.targetChanged) {
      clearTargetData();
    }
  }, [action]);

  function stopFollow() {
    followController.current?.abort();
    setFollow(undefined);
  }

  function clearTargetData() {
    stopFollow();
    setLists({});
    setLog(undefined);
    setResponse(undefined);
  }

  function verifyCurrentTarget() {
    const latest = currentTarget(target.host, configRevision);
    if (latest.fingerprint !== target.fingerprint) throw new LinuxServiceTargetChangedError();
  }

  useEffect(() => {
    if (!follow?.selection.data || !follow.selection.latest) return;
    const { selection, securityContext } = follow;
    const { kind, row } = selection;
    const controller = new AbortController();
    followController.current = controller;
    let previous = follow.selection.latest;
    const original = follow.selection.data;
    let displayed: LinuxServiceLogFollow = { ...original, gap: "gap" in original && original.gap, limited: "limited" in original && original.limited };
    let timer: number;
    async function poll() {
      try {
        verifyCurrentTarget();
        const current = await readLinuxServiceLog(tools, target, kind, row.id, securityContext, controller.signal);
        if (controller.signal.aborted) return;
        displayed = followLinuxServiceLog(displayed, previous, current);
        if (current.text) previous = current;
        const next = displayed, latest = previous;
        setLog(value => value?.row === row ? { ...value, data: next, latest } : value);
        timer = window.setTimeout(() => void poll(), 2500);
      } catch (reason) {
        if (controller.signal.aborted) return;
        if (reason instanceof LinuxServiceTargetChangedError) clearTargetData();
        else stopFollow();
        setError({ kind, text: errorText(reason) });
      }
    }
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      if (followController.current === controller) followController.current = null;
    };
  }, [follow, tools, target.fingerprint]);

  function toggleFollow() {
    if (follow) { stopFollow(); return; }
    if (!log?.data || pending.current || actions.get(target.fingerprint)?.status === "running") return;
    const list = lists[log.kind];
    if (!list?.rows.includes(log.row)) return;
    setError(undefined);
    setFollow({ selection: log, securityContext: list.securityContext });
  }

  async function read(kind: ReadKind, selection?: LogSelection) {
    if (pending.current || actions.get(target.fingerprint)?.status === "running") return;
    const list = kind === "response" ? undefined : lists[kind];
    if (selection && !list?.rows.includes(selection.row)) return;
    try {
      verifyCurrentTarget();
    } catch (error) {
      clearTargetData();
      setError({ kind, text: errorText(error) });
      return;
    }
    const controller = new AbortController();
    const operation = { kind, controller, row: selection?.row };
    pending.current = operation;
    stopFollow();
    setReading(operation);
    setError(undefined);
    if (kind === "response") setResponse(undefined);
    else {
      setLog(selection);
      if (!selection) setLists(previous => ({ ...previous, [kind]: undefined }));
    }
    try {
      if (kind === "response") {
        const data = await measureSshCommandResponse(tools, target, controller.signal);
        if (pending.current === operation) {
          actions.reconcile(target.fingerprint, data.securityContext);
          setResponse(data);
          setLists(previous => ({ systemd: keepContext(previous.systemd, data.securityContext), docker: keepContext(previous.docker, data.securityContext) }));
          if (log && !keepContext(lists[log.kind], data.securityContext)) setLog(undefined);
        }
      } else if (selection && list) {
        const data = await readLinuxServiceLog(tools, target, kind, selection.row.id, list.securityContext, controller.signal);
        if (pending.current === operation) setLog({ ...selection, data, latest: data });
      } else {
        const data = await readLinuxServiceList(tools, target, kind, controller.signal);
        if (pending.current === operation) {
          actions.reconcile(target.fingerprint, data.securityContext, kind);
          const other = kind === "systemd" ? "docker" : "systemd";
          setLists(previous => ({ [kind]: data, [other]: keepContext(previous[other], data.securityContext) }));
          setResponse(previous => keepContext(previous, data.securityContext));
        }
      }
    } catch (error) {
      if (pending.current !== operation || controller.signal.aborted) return;
      if (error instanceof LinuxServiceTargetChangedError) clearTargetData();
      setError({ kind, text: errorText(error) });
    } finally {
      if (pending.current === operation) { pending.current = null; setReading(undefined); }
    }
  }

  function askAction(kind: LinuxServiceKind, row: LinuxServiceRow, action: LinuxServiceAction) {
    if (pending.current || confirmation || actions.get(target.fingerprint)?.status === "running") return;
    const list = lists[kind];
    if (actionForLinuxServiceRow(kind, row) === (action === "restart" ? "stop" : action) && list?.rows.includes(row)) {
      setConfirmation({ kind, row, action, securityContext: list.securityContext });
    }
  }

  function confirmAction() {
    if (!confirmation || pending.current) return;
    const { kind, row, action, securityContext } = confirmation;
    setConfirmation(undefined);
    try {
      verifyCurrentTarget();
      const list = lists[kind];
      if (list?.securityContext !== securityContext || !list.rows.includes(row)) throw new LinuxServiceTargetChangedError();
    } catch (error) {
      clearTargetData();
      setError({ kind, text: errorText(error) });
      return;
    }
    if (!actions.start(target, kind, row, action, securityContext)) return;
    stopFollow();
    setError(undefined);
    setLog(undefined);
    setLists(previous => ({ ...previous, [kind]: undefined }));
  }

  function cancelRead() {
    pending.current?.controller.abort();
  }

  function closeLog() {
    stopFollow();
    if (pending.current?.row) {
      const operation = pending.current;
      pending.current = null;
      operation.controller.abort();
      setReading(undefined);
    }
    const trigger = log?.trigger;
    setLog(undefined);
    setError(undefined);
    requestAnimationFrame(() => trigger?.focus({ preventScroll: true }));
  }

  return <div className="linux-service-tools">
    <section className="linux-service-section" aria-label="SSH 命令响应">
      <div className="linux-service-heading">
        <h3>SSH 命令响应</h3>
        <Button size="sm" variant="secondary" aria-disabled={busy}
          onClick={() => { if (!busy) void read("response"); }}>测量 SSH 响应</Button>
      </div>
      <p className="monitor-note">包含本次所需的 SSH 连接、认证与命令返回时间。</p>
      {reading?.kind === "response" && <div className="linux-service-heading">
        <p className="monitor-note" role="status">正在测量…</p>
        <Button size="sm" variant="ghost" onClick={cancelRead}>取消测量</Button>
      </div>}
      {response && <p className="linux-service-response" role="status">{response.milliseconds.toFixed(1)} ms</p>}
      {error?.kind === "response" && <Notice tone="danger"><span className="linux-service-diagnostic">{error.text}</span></Notice>}
    </section>
    {(["systemd", "docker"] as const).map(kind => <ServiceSection key={kind} kind={kind} list={lists[kind]} busy={busy}
      reading={reading?.kind === kind} log={log?.kind === kind ? log : undefined} logHeading={logHeading}
      error={error?.kind === kind ? error.text : undefined} onRefresh={() => { void read(kind); }} onCancel={cancelRead}
      action={action?.kind === kind ? action : undefined}
      onReadLog={(row, trigger) => { void read(kind, { kind, row, trigger }); }} onCloseLog={closeLog}
      following={follow?.selection.kind === kind} onToggleFollow={toggleFollow}
      onAction={(row, serviceAction) => askAction(kind, row, serviceAction)} />)}
    {confirmation && <section
      role="alertdialog"
      aria-modal="false"
      aria-label={`确认${actionNames[confirmation.action]}${confirmation.kind === "docker" ? "容器" : "服务"}`}
      className="linux-service-confirm-card"
      ref={node => {
        if (node && !node.contains(document.activeElement)) {
          node.scrollIntoView({ block: "nearest" });
          node.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
        }
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && !isImeComposingEvent(event.nativeEvent)) {
          event.preventDefault();
          event.stopPropagation();
          setConfirmation(undefined);
        }
      }}
    >
      <div className="linux-service-heading">
        <h4>{`确认${actionNames[confirmation.action]}${confirmation.kind === "docker" ? "容器" : "服务"}`}</h4>
      </div>
      <p className="monitor-note">将通过当前 SSH 账户在所选主机上执行。</p>
      <div className="linux-service-confirmation">
        <dl>
          <dt>主机</dt><dd>{displayLinuxServiceText(describeHost(target.host))}</dd>
          <dt>目标</dt><dd><code>{displayLinuxServiceText(confirmation.row.name)}</code></dd>
          {confirmation.kind === "docker" && <><dt>容器 ID</dt><dd><code>{confirmation.row.id}</code></dd></>}
          <dt>列表状态</dt><dd>{confirmation.row.state}</dd>
        </dl>
        <p>{confirmation.kind === "systemd"
          ? `systemd 将${actionNames[confirmation.action]}此服务，并处理相关依赖。`
          : confirmation.action === "start" ? "Docker 将启动此容器。"
          : confirmation.action === "restart" ? "Docker 将停止并重新启动此容器，停止阶段等待 10 秒后可能强制结束容器进程。"
          : "Docker 将停止此容器，等待 10 秒后可能强制结束容器进程。"}</p>
      </div>
      <div className="linux-service-confirm-actions">
        <Button size="sm" variant="secondary" onClick={() => setConfirmation(undefined)}>取消</Button>
        <Button size="sm" variant="primary" onClick={confirmAction}>{`确认${actionNames[confirmation.action]}`}</Button>
      </div>
    </section>}
  </div>;
}

function keepContext<T extends { securityContext: string }>(data: T | undefined, securityContext: string): T | undefined {
  return data?.securityContext === securityContext ? data : undefined;
}

function statusTone(state: string) {
  if (["active", "running"].includes(state)) return "positive";
  if (["failed", "dead"].includes(state)) return "danger";
  if (["activating", "deactivating", "reloading", "paused", "restarting", "removing"].includes(state)) return "accent";
  return "neutral";
}

function ServiceSection({ kind, list, busy, reading, log, logHeading, action, error, onRefresh, onCancel, onReadLog, onCloseLog, following, onToggleFollow, onAction }: {
  kind: LinuxServiceKind; list?: LinuxServiceList; busy: boolean; reading: boolean;
  log?: LogSelection; logHeading: React.Ref<HTMLHeadingElement>; error?: string;
  action?: LinuxServiceActionFeedback;
  onRefresh: () => void; onCancel: () => void;
  onReadLog: (row: LinuxServiceRow, trigger: HTMLButtonElement) => void; onCloseLog: () => void;
  following: boolean; onToggleFollow: () => void;
  onAction: (row: LinuxServiceRow, action: LinuxServiceAction) => void;
}) {
  const [filter, setFilter] = useState("");
  const logContent = useRef<HTMLPreElement>(null);
  const logAtEnd = useRef(true);
  useLayoutEffect(() => {
    const content = logContent.current;
    if (following && logAtEnd.current && content) content.scrollTop = content.scrollHeight;
  }, [following, log?.data?.text]);
  const label = labels[kind];
  const find = filter.trim().toLowerCase();
  const rows = list?.rows.filter(row => [row.name, row.id, row.state, row.description]
    .some(value => value.toLowerCase().includes(find))) ?? [];
  return <section className="linux-service-section" aria-label={label}>
    <div className="linux-service-heading">
      <h3>{label}</h3>
      <Button size="sm" variant="secondary" aria-label={`刷新 ${label}`} aria-disabled={busy}
        onClick={() => { if (!busy) onRefresh(); }}>刷新</Button>
    </div>
    {action?.status === "running" && <p className="monitor-note" role="status">正在{actionNames[action.action]} {displayLinuxServiceText(action.name)} 并核对目标状态…</p>}
    {reading && !log && <div className="linux-service-heading">
      <p className="monitor-note" role="status">正在连接并读取列表…</p>
      <Button size="sm" variant="ghost" onClick={onCancel}>取消读取</Button>
    </div>}
    {action?.status === "completed" && <><Notice tone="positive">{displayLinuxServiceText(action.name)}的{actionNames[action.action]}命令已完成，当前状态为 {action.state}。</Notice>
      {action.diagnostic && <Notice tone="warning"><span className="linux-service-diagnostic">{action.diagnostic}</span></Notice>}</>}
    {action?.status === "failed" && <Notice tone="danger"><span className="linux-service-diagnostic">{action.error}</span></Notice>}
    {error && !log && <Notice tone="danger"><span className="linux-service-diagnostic">{error}</span></Notice>}
    {!list && !reading && !log && !error && action?.status !== "running" && <p className="monitor-note">{kind === "systemd" ? "刷新以读取已加载的服务。" : "刷新以读取运行中和已停止的容器。"}</p>}
    {log && <section className="linux-service-log" aria-label={`${displayLinuxServiceText(log.row.name)} 的日志`}>
      <div className="linux-service-heading">
        <h4 ref={logHeading} tabIndex={-1}>{displayLinuxServiceText(log.row.name)} · 最多 {linuxServiceLogLines} 条近期日志</h4>
        <div className="linux-service-row-actions">
          {log.data && <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
            logAtEnd.current = true;
            onToggleFollow();
          }}>{following ? "停止跟随" : "跟随日志"}</Button>}
          <Button size="sm" variant="ghost" onClick={onCloseLog}>关闭日志</Button>
        </div>
      </div>
      {kind === "docker" && <p className="monitor-note"><code>{log.row.id.slice(0, 12)}</code></p>}
      {reading && <p className="monitor-note" role="status">正在连接并读取日志…</p>}
      {following && <p className="monitor-note" role="status">正在跟随日志</p>}
      {error && <Notice tone="danger"><span className="linux-service-diagnostic">{error}</span></Notice>}
      {log.data?.diagnostic && <Notice tone="warning"><span className="linux-service-diagnostic">{log.data.diagnostic}</span></Notice>}
      {log.data && "gap" in log.data && log.data.gap && <Notice tone="warning">两次读取的日志没有重叠，中间可能存在未显示的日志。</Notice>}
      {log.data && "limited" in log.data && log.data.limited && <p className="monitor-note">已省略超出显示上限的较早日志。</p>}
      {log.data && (log.data.text ? <pre className="sk-scroll" ref={logContent} tabIndex={0} aria-label="日志内容" onScroll={event => {
        const node = event.currentTarget;
        logAtEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 4;
      }}>{log.data.text}</pre>
        : <p className="monitor-note" role="status">没有可读取的日志。</p>)}
    </section>}
    {list?.diagnostic && <Notice tone="warning"><span className="linux-service-diagnostic">{list.diagnostic}</span></Notice>}
    {list?.limited && <p className="monitor-note" role="status">显示前 {list.rows.length} 项。</p>}
    {list && list.rows.length > 0 && <SearchField label={`筛选 ${label}`} placeholder={kind === "systemd" ? "按名称、状态筛选" : "按名称、镜像、状态筛选"}
      value={filter} onValueChange={setFilter} />}
    {list && !rows.length && <p className="monitor-note" role="status">{list.rows.length ? "没有匹配的结果。"
      : kind === "systemd" ? "未找到已加载的服务。" : "未找到容器。"}</p>}
    {rows.length > 0 && <ul className="linux-service-list sk-scroll" aria-label={`${label}列表`}>
      {rows.map(row => {
        const availableAction = actionForLinuxServiceRow(kind, row);
        const name = displayLinuxServiceText(row.name);
        return <li key={row.id}>
          <div className="linux-service-row-description">
            <span className="linux-service-name" title={name}>{name}</span>
            {row.description && <span className="monitor-note" title={displayLinuxServiceText(row.description)}>{displayLinuxServiceText(row.description)}</span>}
            <span className="monitor-note">{displayLinuxServiceText(row.detail)}</span>
          </div>
          <div className="linux-service-row-actions">
            <Badge tone={statusTone(row.state)}>{displayLinuxServiceText(row.state)}</Badge>
            <Button size="sm" variant="ghost" aria-disabled={busy} aria-label={`查看 ${name} 的日志`}
              onClick={event => { if (!busy) onReadLog(row, event.currentTarget); }}>日志</Button>
            {availableAction && <Button size="sm" variant="ghost" aria-disabled={busy} aria-label={`${actionNames[availableAction]} ${name}`}
              onClick={() => { if (!busy) onAction(row, availableAction); }}>{actionNames[availableAction]}</Button>}
            {availableAction === "stop" && <Button size="sm" variant="ghost" aria-disabled={busy} aria-label={`重启 ${name}`}
              onClick={() => { if (!busy) onAction(row, "restart"); }}>重启</Button>}
          </div>
        </li>;
      })}
    </ul>}
  </section>;
}
