import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { ActionButton, Button, Dialog, IconButton, Notice, Popover, TextField } from "@sukit/primitives";
import { invoke } from "@tauri-apps/api/core";
import type { Host } from "./hosts";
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

export interface ForgetHostTarget {
  host: Host;
  entry: HTMLElement | null;
  initialAddress?: string;
  onReconnect?(): void;
  intent?: number;
}

const label = "忘记主机";

function isBareIp(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(trimmed)) {
    return trimmed.split(".").every(part => Number(part) <= 255);
  }
  return trimmed.includes(":") && /^[0-9a-fA-F:.]+$/u.test(trimmed);
}

function previewArgs(target: string, allowHostname: boolean) {
  return allowHostname && !isBareIp(target) ? { ip: target, allowHostname: true } : { ip: target };
}

function forgetArgs(target: string, revision: string, allowHostname: boolean) {
  return allowHostname && !isBareIp(target)
    ? { ip: target, revision, allowHostname: true }
    : { ip: target, revision };
}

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
      {operation?.kind === "forget" ? <Notice tone="info">正在清除 {operation.ip} 的主机指纹记录。</Notice>
        : operation?.kind === "preview" ? <Notice tone="info">正在查找 {operation.ip} 的主机指纹记录…</Notice>
        : error ? <Notice tone="danger">{error}</Notice>
        : result ? <Notice tone={result.errors.length ? "danger" : "positive"}>
          <span>{result.ip} · 已清除 {result.count} 条主机指纹记录。</span>
          {!!result.errors.length && <ul>{result.errors.map((message, index) => <li key={index}>{message}</li>)}</ul>}
        </Notice>
        : preview ? <Notice tone={preview.count ? "warning" : "info"}>
          {preview.count ? `找到 ${preview.ip} 的 ${preview.count} 条主机指纹记录，确认后将清除。` : `未找到 ${preview.ip} 的主机指纹记录。`}
        </Notice> : null}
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

export function ForgetHostDialog({ target, blocked, onClose }: {
  target: ForgetHostTarget | null;
  blocked: boolean;
  onClose(): void;
}) {
  const open = target !== null && !blocked;
  const [address, setAddress] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<(Result & { ip: string }) | null>(null);
  const [error, setError] = useState("");
  const [operation, setOperation] = useState<{ kind: "preview" | "forget"; ip: string } | null>(null);
  const pending = useRef<{ dismissed: boolean } | null>(null);
  const returnEntry = useRef<HTMLElement | null>(null);
  const form = useRef<HTMLFormElement>(null);

  function closeDialog() {
    if (operation?.kind === "forget") return;
    if (pending.current) pending.current.dismissed = true;
    const entry = returnEntry.current;
    returnEntry.current = null;
    onClose();
    if (entry) {
      requestAnimationFrame(() => {
        if (entry.isConnected && !entry.closest('[hidden], [inert], [aria-hidden="true"]')) {
          entry.focus({ preventScroll: true });
        }
      });
    }
  }

  async function runPreview(rawTarget: string) {
    const value = rawTarget.trim();
    if (!value || pending.current) return;
    const request = { dismissed: false };
    pending.current = request;
    setOperation({ kind: "preview", ip: value });
    setPreview(null);
    setResult(null);
    setError("");
    try {
      const next = await invoke<Preview>("ssh_known_hosts_preview", previewArgs(value, true));
      if (!request.dismissed) setPreview(next);
    } catch (reason) {
      if (!request.dismissed) {
        setPreview(null);
        setError(String(reason));
      }
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setOperation(null);
      }
    }
  }

  async function runForget() {
    if (!preview || !preview.count || pending.current) return;
    const targetAddress = preview.ip;
    const revision = preview.revision;
    const request = { dismissed: false };
    pending.current = request;
    form.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    setOperation({ kind: "forget", ip: targetAddress });
    setResult(null);
    setError("");
    try {
      const next = await invoke<Result>("ssh_known_hosts_forget", forgetArgs(targetAddress, revision, true));
      if (!request.dismissed) {
        setResult({ ...next, ip: targetAddress });
        setPreview(null);
      }
    } catch (reason) {
      if (!request.dismissed) {
        setPreview(null);
        setError(`${targetAddress} · ${String(reason)}`);
      }
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setOperation(null);
      }
    }
  }

  useLayoutEffect(() => {
    if (blocked && target) {
      if (pending.current) pending.current.dismissed = true;
      returnEntry.current = null;
      onClose();
    }
  }, [blocked, target, onClose]);

  useLayoutEffect(() => {
    if (!open || !target) {
      if (pending.current) pending.current.dismissed = true;
      pending.current = null;
      setOperation(null);
      setPreview(null);
      setResult(null);
      setError("");
      return;
    }
    returnEntry.current = target.entry;
    const initial = (target.initialAddress ?? target.host.address).trim();
    setAddress(initial);
    setPreview(null);
    setResult(null);
    setError("");
    if (initial) void runPreview(initial);
  }, [open, target]);

  const busy = operation !== null;
  const host = target?.host;
  const description = host
    ? host.name === host.address ? host.address : `${host.name} · ${host.address}`
    : undefined;
  const canReconnect = Boolean(
    target?.onReconnect && !busy && ((result && !result.errors.length) || (preview && preview.count === 0)),
  );

  function reconnectFromDialog() {
    const callback = target?.onReconnect;
    if (!callback || operation?.kind === "forget") return;
    returnEntry.current = null;
    onClose();
    callback();
  }

  return <Dialog
    open={open}
    activationKey={target?.intent}
    onOpenChange={next => { if (!next) closeDialog(); }}
    title={label}
    description={description}
    modal={false}
    draggable
    dismissOnOutsidePointer={false}
    footer={<>
      <Button type="button" variant="secondary" disabled={operation?.kind === "forget"} onClick={closeDialog}>关闭</Button>
      {canReconnect && <Button type="button" icon="refresh" onClick={reconnectFromDialog}>重新连接</Button>}
      {!!preview?.count && <ActionButton key={preview.revision} action="delete" type="button" label="忘记所有端口"
        loading={operation?.kind === "forget"} disabled={busy} onClick={() => void runForget()} />}
    </>}
  >
    {open && <form ref={form} className="forget-host-form" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      void runPreview(address);
    }}>
      <TextField label="主机 IP 或主机名" placeholder="IPv4、IPv6 或主机名" required maxLength={253} value={address} readOnly={busy}
        onChange={event => { setAddress(event.target.value); setPreview(null); setResult(null); setError(""); }} />
      <p className="ssh-hint">按主机地址清除用户 known_hosts 中所有端口的指纹。新的 SSH 握手会重新核对指纹。</p>
      {operation?.kind === "forget" ? <Notice tone="info">正在清除 {operation.ip} 的主机指纹记录。</Notice>
        : operation?.kind === "preview" ? <Notice tone="info">正在查找 {operation.ip} 的主机指纹记录…</Notice>
        : error ? <Notice tone="danger">{error}</Notice>
        : result ? <Notice tone={result.errors.length ? "danger" : "positive"}>
          <span>{result.ip} · 已清除 {result.count} 条主机指纹记录。</span>
          {!!result.errors.length && <ul>{result.errors.map((message, index) => <li key={index}>{message}</li>)}</ul>}
        </Notice>
        : preview ? <Notice tone={preview.count ? "warning" : "info"}>
          {preview.count ? `找到 ${preview.ip} 的 ${preview.count} 条主机指纹记录，确认后将清除。` : `未找到 ${preview.ip} 的主机指纹记录。`}
        </Notice> : null}
      <div className="forget-host-actions">
        <Button type="submit" size="sm" variant="secondary" loading={operation?.kind === "preview"} disabled={!address.trim() || busy}>
          查找指纹
        </Button>
      </div>
    </form>}
  </Dialog>;
}
