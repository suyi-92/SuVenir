import { useEffect, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Dialog, Notice, SelectField, TextField } from "@sukit/primitives";
import { isDesktop } from "./ssh";

type Protocol = "rdp" | "vnc";
const defaultPort = { rdp: "3389", vnc: "5900" };

export function RemoteDesktop({ initialHost, activationKey, onClose }: { initialHost: string; activationKey?: string | number; onClose(): void }) {
  const [protocol, setProtocol] = useState<Protocol>("rdp");
  const [host, setHost] = useState(initialHost);
  useEffect(() => {
    setHost(initialHost);
  }, [initialHost, activationKey]);
  const [ports, setPorts] = useState(defaultPort);
  const [viewer, setViewer] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const desktop = isDesktop();

  async function run(action: () => Promise<void>) {
    if (busy || !desktop) return;
    setBusy(true);
    setFeedback(null);
    try { await action(); }
    catch (error) { setFeedback({ ok: false, text: error instanceof Error ? error.message : String(error) }); }
    finally { setBusy(false); }
  }

  function launch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const port = Number(ports[protocol]);
      if (!host.trim() || !/^\d{1,5}$/u.test(ports[protocol]) || port < 1 || port > 65535)
        throw new Error("请填写主机与 1 到 65535 之间的端口。");
      if (protocol === "vnc" && !viewer) throw new Error("请先选择本机 VNC 查看器。");
      await invoke("launch_remote_desktop", { protocol, host: host.trim(), port });
      setFeedback({ ok: true, text: "已打开本机客户端。登录与连接状态在该客户端中处理。" });
    });
  }

  return <Dialog title="远程桌面" open activationKey={activationKey} modal={false} dismissOnOutsidePointer={false} draggable onOpenChange={open => { if (!open && !busy) onClose(); }}
    footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>关闭</Button>
      <Button type="submit" form="remote-desktop-form" disabled={!desktop || busy || protocol === "vnc" && !viewer}>打开远程桌面</Button></>}>
    <form id="remote-desktop-form" className="host-form" onSubmit={launch}>
      <SelectField label="桌面协议" value={protocol} disabled={busy} onValueChange={value => {
        setProtocol(value === "vnc" ? "vnc" : "rdp");
        setFeedback(null);
      }} options={[{ value: "rdp", label: "RDP · Windows 远程桌面" }, { value: "vnc", label: "VNC · 本机查看器" }]} />
      <div className="host-form-address">
        <TextField label="远程桌面主机" value={host} maxLength={253} required disabled={busy}
          onChange={event => setHost(event.target.value)} />
        <TextField label="端口" value={ports[protocol]} inputMode="numeric" maxLength={5} required disabled={busy}
          onChange={event => setPorts(current => ({ ...current, [protocol]: event.target.value }))} />
      </div>
      {protocol === "vnc" && <div className="host-form">
        <Button type="button" variant="secondary" disabled={!desktop || busy} onClick={() => void run(async () => {
          const selected = await invoke<string | null>("pick_vnc_viewer");
          if (selected) setViewer(selected);
        })}>选择 VNC 查看器</Button>
        {viewer && <p className="sftp-path">{viewer}</p>}
      </div>}
      {(!desktop || feedback) && <Notice tone={feedback?.ok ? "positive" : "warning"}>
        {feedback?.text ?? "请在 Windows 桌面版打开远程桌面。"}
      </Notice>}
    </form>
  </Dialog>;
}
