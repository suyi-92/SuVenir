import { memo, useEffect, useRef, useState } from "react";
import { Button, Notice, SelectField } from "@sukit/primitives";
import { NativeDialog as Dialog } from "./native-windows";
import type { Host } from "./hosts";
import { terminalEndpoint } from "./session-source";
import { cancelSshConfigPreview, resolveSshConfig, sshConfigPreviewCurrent, type SshConfigPreviewResult } from "./ssh";

export const SshConfigPreview = memo(function SshConfigPreview({ origin, open, activationKey, onOpenChange, host, commonKeyPath, hosts, onSelectHost, existingConfigOnly }: {
  origin: "draft" | "check" | "session";
  open: boolean;
  activationKey?: string | number;
  onOpenChange: (open: boolean) => void;
  host: Host | null;
  commonKeyPath: string | null;
  hosts?: readonly Host[];
  onSelectHost?: (id: string) => void;
  existingConfigOnly?: boolean;
}) {
  const [preview, setPreview] = useState<{ fingerprint: string; result: SshConfigPreviewResult } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<string | null>(null);
  const fingerprint = JSON.stringify([host, commonKeyPath]);
  const result = preview?.fingerprint === fingerprint ? preview.result : null;

  function cancel() {
    const requestId = active.current;
    active.current = null;
    setBusy(false);
    if (requestId) void cancelSshConfigPreview(requestId).catch(() => {});
  }

  useEffect(() => {
    cancel();
    setPreview(null);
    setError("");
    return () => {
      const requestId = active.current;
      active.current = null;
      if (requestId) void cancelSshConfigPreview(requestId).catch(() => {});
    };
  }, [open, fingerprint]);

  useEffect(() => {
    if (!open || !result) return;
    let disposed = false;
    let checking = false;
    const timer = window.setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const current = await sshConfigPreviewCurrent(result.requestId);
        if (!disposed && !current) {
          setPreview(null);
          setError("SSH 配置来源已变化，请重新执行解析。");
        }
      } catch (failure) {
        const msg = failure instanceof Error ? failure.message : String(failure);
        if (!disposed) { setPreview(null); setError(`无法核实配置预览，请重新解析。${msg}`); }
      } finally { checking = false; }
    }, 2000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [open, result]);

  async function resolve() {
    if (!host || active.current) return;
    const requestId = crypto.randomUUID();
    active.current = requestId;
    setBusy(true);
    setPreview(null);
    setError("");
    try {
      const report = await resolveSshConfig(requestId, host, commonKeyPath);
      if (active.current === requestId && report.requestId === requestId) setPreview({ fingerprint, result: report });
    } catch (failure) {
      const msg = failure instanceof Error ? failure.message : String(failure);
      if (active.current === requestId) setError(msg);
    } finally {
      if (active.current === requestId) { active.current = null; setBusy(false); }
    }
  }

  const footer = <>
    {busy && <Button variant="secondary" onClick={cancel}>取消解析</Button>}
    <Button variant="secondary" onClick={() => onOpenChange(false)}>关闭</Button>
    <Button variant="primary" disabled={!host || busy} onClick={() => void resolve()}>{result ? "重新解析" : "执行配置解析"}</Button>
  </>;

  return <Dialog open={open} activationKey={activationKey} onOpenChange={onOpenChange} nativeKind="ssh-config-preview" nativeSource={origin} modal={false} dismissOnOutsidePointer={false} draggable title="SSH 有效配置" description={host?.name ?? "请选择主机后主动解析"} footer={footer}>
    {hosts && onSelectHost && <SelectField label="解析主机" value={host?.id ?? ""} onValueChange={onSelectHost} options={[{value: "", label: "选择主机", disabled: true}, ...hosts.map(item => ({value: item.id, label: item.name}))]} />}
    {existingConfigOnly && <p>当前预览使用磁盘上已保存的配置。新主机保存后可查看实际生效的参数。</p>}
    <p>解析使用内置 OpenSSH 和此主机的连接参数。配置中的 Match exec 会执行本地命令，解析也可能查询 DNS。运行限时 15 秒，输出总量限 512 KiB。</p>
    <p>自动发现只列出可枚举的显式别名。通配或动态规则可以通过填写具体别名后解析。</p>
    <p>结果保存本次解析的配置快照。Match exec 和动态 Include 在下次执行时可能产生不同结果，可主动重新解析。</p>
    {busy && <p role="status">正在执行 OpenSSH 配置解析…</p>}
    {error && <Notice tone="danger">{error}</Notice>}
    {result && <section aria-label="OpenSSH 有效配置结果">
      <p>输入 {result.input} · {result.clientVersion} · {new Date(result.resolvedAt).toLocaleString()}</p>
      <p>来源为本次受管客户端的有效配置报告。IdentityFile 等可重复字段逐项列出。</p>
      {host && <SshConnectionRoute host={host} effective={result.values} overrides={result.overrides} />}
      {result.overrides && <Notice tone="info">{result.overrideReason}。{Object.entries(result.overrides).map(([key, value]) => `${key}=${value}`).join("，")}</Notice>}
      {result.warnings.map(warning => <Notice key={warning} tone="warning">{warning}</Notice>)}
      {result.sources.length > 0 && <details><summary>配置来源与内容版本</summary><ul>{result.sources.map(source => <li key={`${source.path}:${source.sha256}`}>{source.path}<br /><code>{source.sha256}</code></li>)}</ul></details>}
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "45vh", overflow: "auto" }}>{Object.entries(result.values).flatMap(([name, values]) => values.map(value => `${name} ${value}`)).join("\n")}</pre>
    </section>}
  </Dialog>;
});

function SshConnectionRoute({ host, effective, overrides }: {
  host: Host;
  effective: Record<string, string[]>;
  overrides?: Record<string, string>;
}) {
  const value = (key: string) => (overrides?.[key] === undefined ? effective[key] : [overrides[key]])
    ?.find(item => item.trim() && item.trim().toLowerCase() !== "none")?.trim();
  const proxyCommand = value("proxycommand");
  const jumps = proxyCommand ? [] : (value("proxyjump") ?? "").split(",").map(part => part.trim()).filter(Boolean);
  const endpoint = terminalEndpoint(host, effective).label;
  const hops = ["本机", ...jumps, ...(proxyCommand ? [overrides?.proxycommand ?? "ProxyCommand"] : []), endpoint];
  return <section className="ssh-connection-route" aria-label="SSH 连接路径">
    <h3>SSH 连接路径</h3>
    <ol>{hops.map((hop, index) => <li key={`${index}:${hop}`}><code>{hop}</code></li>)}</ol>
  </section>;
}
