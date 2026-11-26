import { useEffect, useRef, useState } from "react";
import { ActionButton, Badge, Button, Notice, SelectField } from "@sukit/primitives";
import type { Host } from "./hosts";
import { discoverLinuxListeners, listenerDiscoveryTarget, type LinuxListener, type ListenerDiscovery } from "./linux-listeners";
import { discoveredForward, discoveredForwardAddress, forwardActive, type ForwardAttempt, type PortForwardManager } from "./port-forwarding";
import { isDesktop } from "./ssh";
import type { ToolJobManager } from "./tool-runtime";

const serviceGuesses: Partial<Record<number, string>> = {
  22: "SSH", 80: "HTTP", 443: "HTTPS", 3000: "Web 开发服务", 3306: "MySQL", 5432: "PostgreSQL", 6379: "Redis", 8080: "HTTP", 8443: "HTTPS",
};

function targetFor(host: Host, configRevision?: string) {
  const key = host.auth === "common" ? localStorage.getItem("suterm.ssh.common-key.v1")?.trim() || null : null;
  if (host.auth === "common" && !key) throw new Error("请先在 SSH 设置中保存通用私钥路径。");
  return listenerDiscoveryTarget(host, key, configRevision);
}

export function LinuxListenerDiscovery({ hosts, hostOptions, hostScope, requestSerial, hostMessage, tools, configRevision, manager, attempts, onLocate, onCopy, copiedJobId }: {
  hosts: readonly Host[];
  hostOptions: { value: string; label: string }[];
  hostScope: string;
  requestSerial?: number;
  hostMessage: (id: string) => string;
  tools: ToolJobManager;
  configRevision?: string;
  manager: PortForwardManager;
  attempts: readonly ForwardAttempt[];
  onLocate: (attempt: ForwardAttempt) => void;
  onCopy: (attempt: ForwardAttempt) => void;
  copiedJobId?: string;
}) {
  const [selection, setSelection] = useState<{ scope: string; serial?: number; id: string }>();
  const hostId = selection?.scope === hostScope && selection.serial === requestSerial ? selection.id
    : hosts.find(host => host.id === hostScope)?.id ?? (hosts.length === 1 ? hosts[0].id : "");
  const host = hosts.find(host => host.id === hostId);
  const [, updateKeyStorage] = useState(0);
  const pending = useRef<{ fingerprint: string; controller: AbortController } | null>(null);
  const [query, setQuery] = useState<{ fingerprint: string; running: boolean; result?: ListenerDiscovery }>();
  const [feedback, setFeedback] = useState<{ fingerprint: string; text: string }>();
  let target: ReturnType<typeof targetFor> | undefined;
  let targetIssue = host ? hostMessage(host.id) : "";
  if (host && !targetIssue && isDesktop()) {
    try { target = targetFor(host, configRevision); }
    catch (error) { targetIssue = error instanceof Error ? error.message : String(error); }
  }
  const fingerprint = target?.fingerprint ?? "";
  const visibleQuery = fingerprint && query?.fingerprint === fingerprint ? query : undefined;

  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === "suterm.ssh.common-key.v1" || event.key === null) updateKeyStorage(current => current + 1);
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);
  useEffect(() => {
    setQuery(current => current?.fingerprint === fingerprint ? current : undefined);
    return () => {
      if (pending.current?.fingerprint !== fingerprint) return;
      const { controller } = pending.current;
      pending.current = null;
      controller.abort();
    };
  }, [fingerprint]);

  async function refresh() {
    if (!host || !target || pending.current) return;
    const controller = new AbortController();
    const attempt = { fingerprint, controller };
    pending.current = attempt;
    setQuery({ fingerprint, running: true });
    setFeedback(undefined);
    try {
      const result = await discoverLinuxListeners(tools, target, crypto.randomUUID(), controller.signal);
      if (pending.current === attempt) setQuery({ fingerprint, running: false, result });
    } catch (error) {
      if (pending.current !== attempt) return;
      setQuery({ fingerprint, running: false });
      if (!controller.signal.aborted) setFeedback({ fingerprint, text: error instanceof Error ? error.message : String(error) });
    } finally { if (pending.current === attempt) pending.current = null; }
  }

  function start(listener: LinuxListener) {
    const result = visibleQuery?.result;
    if (!host || pending.current || !result || !result.listeners.includes(listener)) return;
    setFeedback(undefined);
    try {
      const issue = hostMessage(host.id);
      if (issue) throw new Error(issue);
      const current = targetFor(host, configRevision);
      if (current.fingerprint !== fingerprint) throw new Error("主机或密钥设置已变化，请刷新监听端口后重试。");
      manager.startDiscovered(listener, current, result.securityContext);
    } catch (error) { setFeedback({ fingerprint, text: error instanceof Error ? error.message : String(error) }); }
  }

  const result = visibleQuery?.result;
  return <section className="forward-discovery" aria-label="远端监听端口">
    <header className="forward-discovery-heading">
      <h2>远端监听端口</h2>
      <ActionButton action="refresh" label="刷新监听端口" size="sm" disabled={!target} title={!target ? (targetIssue || "请先选择可连接的 SSH 主机") : undefined} loading={visibleQuery?.running} onClick={() => void refresh()} />
    </header>
    <SelectField label="发现监听的 SSH 主机" value={host?.id ?? ""}
      onValueChange={id => {
        if (id === hostId) return;
        setSelection({ scope: hostScope, serial: requestSerial, id });
        setQuery(undefined);
        setFeedback(undefined);
      }} options={[{ value: "", label: "选择主机", disabled: true }, ...hostOptions]} />
    {targetIssue && <p className="forward-note" role="status">{targetIssue}</p>}
    {feedback && feedback.fingerprint === fingerprint && <Notice tone="danger">{feedback.text}</Notice>}
    {visibleQuery?.running && <div className="forward-toolbar">
      <span className="forward-note" role="status">正在读取 TCP 监听端口…</span>
      <Button size="sm" variant="ghost" onClick={() => pending.current?.controller.abort()}>取消刷新</Button>
    </div>}
    {!visibleQuery && isDesktop() && !targetIssue && <p className="forward-note">刷新后查看 Linux 主机正在监听的 TCP 端口，并在本机临时访问所选服务。</p>}
    {result && <>
      <p className="forward-note" role="status">{result.limited ? `已列出 ${result.listeners.length} 个端口，更多监听可在终端查看。`
        : result.listeners.length ? `${result.listeners.length} 个 TCP 监听。通配监听使用对应的远端回环地址。` : "此 Linux 主机当前没有 TCP 监听端口。"}</p>
      {!!result.listeners.length && <ul className="forward-listeners sk-scroll" aria-label="TCP 监听结果">
        {result.listeners.map(listener => {
          const attempt = attempts.find(attempt => discoveredForward(attempt, listener, fingerprint, result.securityContext));
          const inProgress = forwardActive(attempt) || !!attempt?.retryAt;
          const address = discoveredForwardAddress(attempt);
          const service = listener.processes.length ? listener.processes.join(" · ") : serviceGuesses[listener.port] ? `常见用途 ${serviceGuesses[listener.port]}` : "";
          return <li key={listener.endpoint} className="forward-listener">
            <div className="forward-listener-detail">
              <code className="forward-endpoint">{listener.endpoint}</code>
              {service && <span className="forward-note">{service}</span>}
              {listener.unavailable && <span className="forward-note">{listener.unavailable}</span>}
              {address && <Badge tone="positive">本机 {address}</Badge>}
            </div>
            {inProgress && attempt ? <div className="forward-listener-actions">
              {address && <Button size="sm" variant="secondary" onClick={() => onCopy(attempt)}
                aria-label={`复制 ${listener.endpoint} 的本地地址`}>{copiedJobId === attempt.jobId ? "已复制" : "复制地址"}</Button>}
              <Button size="sm" variant="ghost" onClick={() => onLocate(attempt)} aria-label={`查看 ${listener.endpoint} 的转发`}>查看转发</Button>
            </div>
              : listener.target && <Button size="sm" variant="secondary" onClick={() => start(listener)} aria-label={`转发 ${listener.endpoint} 到本机`}>
                {attempt ? "重试转发" : "转发到本机"}</Button>}
          </li>;
        })}
      </ul>}
    </>}
  </section>;
}
