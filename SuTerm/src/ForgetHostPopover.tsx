import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { ActionButton, Button, IconButton, Notice, Popover, TextField } from "@mono-ui/core";
import { invoke } from "@tauri-apps/api/core";
import { SuTermTooltip } from "./SuTermTooltip";

interface Preview {
  ip: string;
  count: number;
  revision: string;
}

interface Result {
  count: number;
  errors: string[];
}

const label = "忘记主机";

function ForgetHostTrigger({ tipDisabled, ...props }: Omit<ComponentProps<typeof IconButton>, "icon" | "label"> & {
  tipDisabled: boolean;
}) {
  return <SuTermTooltip content={label} side="right" disabled={tipDisabled}>
    <IconButton {...props} icon="trash" label={label} size="sm" />
  </SuTermTooltip>;
}

export function ForgetHostPopover({ blocked, workbenchInert }: { blocked: boolean; workbenchInert: boolean }) {
  const available = !blocked && !workbenchInert;
  const [open, setOpen] = useState(false);
  const [tipSuppressed, setTipSuppressed] = useState(false);
  const [ip, setIp] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<(Result & { ip: string }) | null>(null);
  const [error, setError] = useState("");
  const [operation, setOperation] = useState<{ kind: "preview" | "forget"; ip: string } | null>(null);
  const pending = useRef<{ dismissed: boolean } | null>(null);
  const form = useRef<HTMLFormElement>(null);

  function reset() {
    if (pending.current) pending.current.dismissed = true;
    setOpen(false);
    setIp("");
    setPreview(null);
    setResult(null);
    setError("");
  }

  useLayoutEffect(() => {
    if (!available && open) reset();
  }, [available, open]);

  async function run(kind: "preview" | "forget") {
    const target = kind === "forget" ? preview?.ip : ip.trim();
    if (!available || !open || !target || pending.current || (kind === "forget" && !preview?.count)) return;
    const request = { dismissed: false };
    pending.current = request;
    form.current?.querySelector("input")?.focus({ preventScroll: true });
    setOperation({ kind, ip: target });
    setResult(null);
    setError("");
    try {
      if (kind === "forget" && preview) {
        const next = await invoke<Result>("ssh_known_hosts_forget", { ip: target, revision: preview.revision });
        setResult({ ...next, ip: target });
        setPreview(null);
      } else {
        const next = await invoke<Preview>("ssh_known_hosts_preview", { ip: target });
        if (!request.dismissed) setPreview(next);
      }
    } catch (reason) {
      if (kind === "forget" || !request.dismissed) {
        setPreview(null);
        setError(kind === "forget" ? `${target} · ${String(reason)}` : String(reason));
      }
    } finally {
      pending.current = null;
      setOperation(null);
    }
  }

  const busy = operation !== null;
  return <Popover title={label} side="right" align="end" open={available && open} onOpenChange={next => {
    if (!next) reset();
    else if (available) {
      setTipSuppressed(true);
      setOpen(true);
    }
  }} trigger={<ForgetHostTrigger tipDisabled={!available || tipSuppressed} disabled={blocked && !workbenchInert}
    onPointerEnter={() => { if (!open) setTipSuppressed(false); }}
    onBlur={() => { if (!open) setTipSuppressed(false); }} />}>
    <form ref={form} className="forget-host-form" autoComplete="off" onSubmit={event => { event.preventDefault(); void run("preview"); }}>
      <TextField label="主机 IP" placeholder="IPv4 或 IPv6" required maxLength={45} value={ip} readOnly={busy}
        onChange={event => { setIp(event.target.value); setPreview(null); setResult(null); setError(""); }} />
      <p className="ssh-hint">按 IP 清除用户 known_hosts 中所有端口的指纹。新的 SSH 握手会重新核对指纹。</p>
      {preview && <Notice tone={preview.count ? "warning" : "info"}>
        {preview.count ? `找到 ${preview.ip} 的 ${preview.count} 条主机指纹记录，确认后将清除。` : `未找到 ${preview.ip} 的主机指纹记录。`}
      </Notice>}
      {operation?.kind === "forget" && !preview && <Notice tone="info">正在清除 {operation.ip} 的主机指纹记录。</Notice>}
      {result && <Notice tone={result.errors.length ? "danger" : "positive"}>
        <span>{result.ip} · 已清除 {result.count} 条主机指纹记录。</span>
        {!!result.errors.length && <ul>{result.errors.map((message, index) => <li key={index}>{message}</li>)}</ul>}
      </Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="forget-host-actions">
        <Button type="submit" size="sm" variant="secondary" loading={operation?.kind === "preview"} disabled={!ip.trim() || busy}>
          查找指纹
        </Button>
        {!!preview?.count && <ActionButton key={preview.revision} action="delete" type="button" size="sm" label="忘记所有端口"
          loading={operation?.kind === "forget"} disabled={busy} onClick={() => void run("forget")} />}
      </div>
    </form>
  </Popover>;
}
