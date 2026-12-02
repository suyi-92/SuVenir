import { useRef, useState, type FormEvent } from "react";
import { Button, Dialog, Notice, Tabs, TextField } from "@sukit/primitives";
import { backupFileLimit, backupPassphraseMaximum, backupPassphraseMinimum, decryptHostBackup,
  encryptHostBackup, previewHostBackup, restoreHostBackup, type HostBackupPreview } from "./config-backup";
import { readHostStorage, type HostStorageSnapshot } from "./host-storage";
import { importForeignHosts } from "./host-import";
import type { Host } from "./hosts";
import { downloadText } from "./native-view-protocol";
import { WebDavHostSync } from "./WebDavHostSync";

interface Props {
  open: boolean;
  activationKey?: string | number;
  onOpenChange(open: boolean): void;
  onRestored(snapshot: HostStorageSnapshot): void;
}

type Prepared = { fileName: string; hosts: Host[]; preview: HostBackupPreview; invalidProfiles?: number };

function consumePassword(form: HTMLFormElement, name: string): string {
  const input = form.elements.namedItem(name);
  if (!(input instanceof HTMLInputElement)) return "";
  const password = input.value;
  input.value = "";
  return password;
}

function selectedBackup(form: HTMLFormElement): File {
  const field = form.elements.namedItem("backupFile");
  const file = field instanceof HTMLInputElement ? field.files?.[0] : undefined;
  if (!file) throw new Error("请先选择文件。");
  if (file.size > backupFileLimit) throw new Error("文件超过 3 MiB。");
  return file;
}

export function ConfigBackup({ open, activationKey, onOpenChange, onRestored }: Props) {
  const [page, setPage] = useState("export");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);

  function changeOpen(next: boolean) {
    if (inFlight.current) return;
    if (!next) {
      setPage("export");
      setFeedback(null);
      setPrepared(null);
    }
    onOpenChange(next);
  }

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try { await action(); }
    catch (reason) { setFeedback({ ok: false, message: reason instanceof Error ? reason.message : "备份操作未完成。" }); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function exportBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const passphrase = consumePassword(event.currentTarget, "passphrase");
    const repeat = consumePassword(event.currentTarget, "repeat");
    void run(async () => {
      if (passphrase !== repeat) throw new Error("两次输入的备份口令不一致。");
      const current = readHostStorage();
      if (current.status === "invalid" || current.status === "unavailable") throw new Error(current.message);
      if (!current.hosts.some(host => !host.removed)) throw new Error("当前没有可备份的本机主机资料。");
      const encrypted = await encryptHostBackup(current.hosts, passphrase);
      const day = new Date().toISOString().slice(0, 10);
      downloadText(encrypted, `suterm-hosts-${day}.suterm-backup.json`);
      setFeedback({ ok: true, message: "已生成加密备份。恢复时需要本次口令。" });
    });
  }

  function previewBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const passphrase = consumePassword(form, "passphrase");
    void run(async () => {
      const file = selectedBackup(form);
      const hosts = await decryptHostBackup(await file.text(), passphrase);
      setPrepared({ fileName: file.name, hosts, preview: previewHostBackup(hosts) });
    });
  }

  function previewMigration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    void run(async () => {
      const file = selectedBackup(form);
      const name = file.name.toLowerCase();
      const format = name.endsWith(".reg") ? "putty" : name.endsWith(".csv") ? "csv" : null;
      if (!format) throw new Error("请选择 PuTTY .reg 或 CSV 文件。");
      const { hosts, skipped } = importForeignHosts(new Uint8Array(await file.arrayBuffer()), format);
      setPrepared({ fileName: file.name, hosts, preview: previewHostBackup(hosts), invalidProfiles: skipped });
    });
  }

  function refreshPreview() {
    if (!prepared) return;
    void run(async () => {
      setPrepared({ ...prepared, preview: previewHostBackup(prepared.hosts) });
    });
  }

  function restore() {
    if (!prepared?.preview.additions.length) return;
    void run(async () => {
      const result = await restoreHostBackup(prepared.preview);
      if (!result.ok) throw new Error(result.message);
      onRestored(result.snapshot);
      setFeedback({ ok: true, message: `已导入 ${prepared.preview.additions.length} 台主机。` });
      setPrepared(null);
    });
  }

  const preview = prepared && <div className="host-form repair-preview">
    <p>文件 {prepared.fileName}</p>
    <p>可新增 {prepared.preview.additions.length} 台，跳过 {prepared.preview.conflicts.length} 台。</p>
    {!!prepared.invalidProfiles && <Notice tone="warning">{prepared.invalidProfiles} 条资料缺少有效的 SSH 主机、账户或端口，或采用了其他协议。</Notice>}
    {prepared.preview.additions.some(host => host.sshAlias || host.configTarget) &&
      <Notice tone="info">使用 SSH 别名的主机仍需本机 .ssh/config 提供对应连接配置。</Notice>}
    {(prepared.preview.additions.length > 0 || prepared.preview.conflicts.length > 0) && <ul style={{ maxHeight: "15rem", overflowY: "auto" }}>
      {prepared.preview.additions.map(host => <li key={host.id}>{host.name} · {host.user}@{host.address} · {host.port}</li>)}
      {prepared.preview.conflicts.map(({ host, reason }) => <li key={host.id}>
        跳过 {host.name} · {host.user}@{host.address} · {host.port} · {reason === "id" ? "主机 ID 已使用" : "已有相同连接配置"}
      </li>)}
    </ul>}
    <div className="setting-actions">
      <Button variant="secondary" disabled={busy} onClick={() => { setFeedback(null); setPrepared(null); }}>返回</Button>
      <Button variant="secondary" disabled={busy} onClick={refreshPreview}>重新核对</Button>
      <Button variant="primary" loading={busy} disabled={!prepared.preview.additions.length} onClick={restore}>确认新增主机</Button>
    </div>
  </div>;

  return <Dialog open={open} activationKey={activationKey} modal={false} draggable onOpenChange={changeOpen} title="连接备份与迁移" dismissOnOutsidePointer={false}
    footer={<Button variant="secondary" disabled={busy} onClick={() => changeOpen(false)}>关闭</Button>}>
    {open && <div className="config-backup-tabs">
      <Tabs label="连接备份与迁移操作" value={page} onValueChange={next => {
        if (!next || inFlight.current) return;
        setPage(next);
        setFeedback(null);
        setPrepared(null);
      }} items={[
        { value: "export", label: "导出备份", disabled: busy && page !== "export", content:
          <form className="host-form" autoComplete="off" onSubmit={exportBackup}>
            <p className="ssh-hint">加密保存本机主机资料、登录方式和私钥路径引用。恢复时需要本次口令。</p>
            <TextField label="备份口令" name="passphrase" type="password" autoComplete="off" required
              minLength={backupPassphraseMinimum} maxLength={backupPassphraseMaximum} disabled={busy} />
            <TextField label="确认备份口令" name="repeat" type="password" autoComplete="off" required
              minLength={backupPassphraseMinimum} maxLength={backupPassphraseMaximum} disabled={busy} />
            <div className="setting-actions"><Button type="submit" variant="primary" loading={busy}>加密并下载</Button></div>
          </form>,
        },
        { value: "import", label: "恢复备份", disabled: busy && page !== "import", content: preview ??
          <form className="host-form" autoComplete="off" onSubmit={previewBackup}>
            <p className="ssh-hint">预览后确认新增主机；已存在的资料会跳过。导入主机使用新的本机标识。</p>
            <TextField label="加密备份文件" name="backupFile" type="file" accept=".json,application/json" required disabled={busy} />
            <TextField label="备份口令" name="passphrase" type="password" autoComplete="off" required
              maxLength={backupPassphraseMaximum} disabled={busy} />
            <div className="setting-actions"><Button type="submit" variant="primary" loading={busy}>解密并预览</Button></div>
          </form>,
        },
        { value: "migrate", label: "迁移连接", disabled: busy && page !== "migrate", content: preview ??
          <form className="host-form" onSubmit={previewMigration}>
            <p className="ssh-hint">支持 PuTTY 会话导出（.reg）和 UTF-8 CSV。CSV 需要 name、address、user 三列，可选 port 和 group。</p>
            <TextField label="连接迁移文件" name="backupFile" type="file" accept=".reg,.csv,text/csv" required disabled={busy} />
            <div className="setting-actions"><Button type="submit" variant="primary" loading={busy}>读取并预览</Button></div>
          </form>,
        },
        { value: "webdav", label: "WebDAV 同步", disabled: busy && page !== "webdav", content:
          <WebDavHostSync busy={busy} run={run} report={message => setFeedback({ ok: true, message })} onRestored={onRestored} />,
        },
      ]} />
      {feedback && <Notice tone={feedback.ok ? "positive" : "danger"} announce>{feedback.message}</Notice>}
    </div>}
  </Dialog>;
}
