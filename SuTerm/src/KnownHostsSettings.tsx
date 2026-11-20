import { useRef, useState, type FormEvent } from "react";
import { ActionButton, Button, Notice, TextField } from "@mono-ui/core";
import { invoke } from "@tauri-apps/api/core";

interface Preview {
  ip: string;
  count: number;
  revision: string;
}

interface Result {
  count: number;
  errors: string[];
}

export function useKnownHostsSettings(desktop: boolean) {
  const [open, setOpen] = useState(false);
  const [ip, setIp] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [operation, setOperation] = useState<"preview" | "forget" | null>(null);
  const pending = useRef(false);

  function reset() {
    setOpen(false);
    setIp("");
    setPreview(null);
    setResult(null);
    setError("");
  }

  async function run(kind: "preview" | "forget") {
    const target = ip.trim();
    if (!desktop || !target || pending.current || (kind === "forget" && !preview?.count)) return;
    pending.current = true;
    setOperation(kind);
    setResult(null);
    setError("");
    try {
      if (kind === "forget" && preview) {
        setResult(await invoke<Result>("ssh_known_hosts_forget", { ip: target, revision: preview.revision }));
        setPreview(null);
      } else {
        setPreview(await invoke<Preview>("ssh_known_hosts_preview", { ip: target }));
      }
    } catch (reason) {
      setPreview(null);
      setError(String(reason));
    } finally {
      pending.current = false;
      setOperation(null);
    }
  }

  const busy = operation !== null;
  const entry = <span data-setting-item="forget-host" tabIndex={-1}>
    <Button variant="secondary" type="button" aria-expanded={open} aria-controls="settings-known-hosts" disabled={busy}
      onClick={() => { if (open) reset(); else setOpen(true); }}>忘记主机</Button>
  </span>;
  const view = open && (desktop ? <form id="settings-known-hosts" className="host-form settings-known-hosts" autoComplete="off"
    onSubmit={(event: FormEvent) => { event.preventDefault(); return run("preview"); }}>
    <TextField label="主机 IP" placeholder="IPv4 或 IPv6" required maxLength={45} value={ip} disabled={busy}
      onChange={event => { setIp(event.target.value); setPreview(null); setResult(null); setError(""); }} />
    <p className="ssh-hint">按 IP 清除用户 known_hosts 中所有端口的指纹。新的 SSH 握手会重新核对指纹。</p>
    {preview && <Notice tone={preview.count ? "warning" : "info"}>
      {preview.count ? `找到 ${preview.ip} 的 ${preview.count} 条主机指纹记录，确认后将清除。` : `未找到 ${preview.ip} 的主机指纹记录。`}
    </Notice>}
    {result && <Notice tone={result.errors.length ? "danger" : "positive"}>
      <span>已清除 {result.count} 条主机指纹记录。</span>
      {!!result.errors.length && <ul>{result.errors.map((message, index) => <li key={index}>{message}</li>)}</ul>}
    </Notice>}
    {error && <Notice tone="danger">{error}</Notice>}
    <div className="setting-actions">
      <Button type="submit" variant="secondary" loading={operation === "preview"} disabled={!ip.trim() || busy}>查找指纹</Button>
      {!!preview?.count && <ActionButton key={preview.revision} action="delete" type="button" label="忘记所有端口" loading={operation === "forget"} disabled={busy}
        onClick={() => run("forget")} />}
    </div>
  </form> : <p id="settings-known-hosts" className="ssh-hint">请在 SuTerm 桌面应用中忘记主机。</p>);
  return { entry, view, busy, isBusy: () => pending.current, reset };
}
