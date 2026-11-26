import { useEffect, useRef, useState } from "react";
import { Button, Notice, SelectField } from "@sukit/primitives";
import { readHostEncoding, saveHostEncoding } from "./host-encoding";
import { terminalEncodings, type TerminalEncoding } from "./terminal-protocols";
import type { Host } from "./hosts";

// Only the owner accesses storage. Returned controls can be sent to a native window.
export function useHostDefaultEncoding(host: Host | null, validate: (id: string) => boolean, open: boolean) {
  const [value, setValue] = useState<TerminalEncoding>("utf-8");
  const [base, setBase] = useState<string | null | undefined>(undefined);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useRef<string | null>(null);
  function read() {
    current.current = host?.id ?? null;
    setError(""); setMessage(""); setBusy(false); setBase(undefined);
    if (!host) return;
    try {
      const snapshot = readHostEncoding(host.id);
      setBase(snapshot.raw); setValue(snapshot.value);
    } catch (error) { setError(`无法读取主机编码。${String(error)}`); }
  }
  useEffect(() => { if (open) read(); else current.current = null; }, [host?.id, open]);
  if (!open) return null;
  async function save() {
    if (!host || base === undefined || busy || current.current !== host.id) return;
    const id = host.id;
    setBusy(true); setError(""); setMessage("");
    try {
      await saveHostEncoding(id, value, base, () => current.current === id && validate(id));
      if (current.current === id) { setBase(value); setMessage("主机默认编码已保存。"); }
    } catch (error) { if (current.current === id) setError(String(error)); }
    finally { if (current.current === id) setBusy(false); }
  }
  return <div data-setting-item="encoding" tabIndex={-1}>
    <SelectField label="主机默认编码" value={host ? value : ""} disabled={!host || busy || base === undefined}
      options={[...(!host ? [{ value: "", label: "请先选择主机" }] : []), ...terminalEncodings.map(encoding => ({ value: encoding, label: encoding.toUpperCase() }))]}
      onValueChange={encoding => { if (terminalEncodings.includes(encoding as TerminalEncoding)) { setValue(encoding as TerminalEncoding); setMessage(""); } }} />
    <p className="ssh-hint">仅用于此主机的新终端。已打开终端的编码可在当前面板调整。</p>
    {error && <Notice tone="danger">{error}</Notice>}{message && <p role="status">{message}</p>}
    <div className="setting-actions">
      <Button type="button" variant="primary" size="sm" disabled={!host || busy || base === undefined} onClick={() => void save()}>保存主机默认编码</Button>
      {error && <Button type="button" size="sm" variant="secondary" disabled={!host || busy} onClick={read}>重新读取编码</Button>}
    </div>
  </div>;
}
