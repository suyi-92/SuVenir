import { useRef, useState, type FormEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Button, Notice, TextField } from "@sukit/primitives";
import { backupPassphraseMaximum, backupPassphraseMinimum, decryptHostBackup, encryptHostBackup,
  mergeHostBackup, previewHostBackup, restoreHostBackup, type HostBackupPreview } from "./config-backup";
import { readHostStorage, type HostStorageSnapshot } from "./host-storage";
import type { Host } from "./hosts";

type Endpoint = { url: string; credentials?: { username: string; password: string } };
type Remote = { kind: "missing" } | { kind: "present"; data: string; etag: string | null };
type Precondition = { kind: "missing" } | { kind: "existing"; etag: string };
type PublishPlan = { data: string; precondition: Precondition; additions: Host[]; sourceRaw: string | null };
type SyncPreview = {
  url: string;
  missing: boolean;
  pull: HostBackupPreview;
  push: PublishPlan | null;
  pushMessage: string;
  remoteConflicts: number;
};

interface Props {
  formId: string;
  busy: boolean;
  onPreviewChange(previewing: boolean): void;
  run(action: () => Promise<void>): Promise<void>;
  report(message?: string): void;
  onRestored(snapshot: HostStorageSnapshot): void;
}

function secret(form: HTMLFormElement, name: string): string {
  const field = form.elements.namedItem(name);
  if (!(field instanceof HTMLInputElement)) return "";
  const value = field.value;
  field.value = "";
  return value;
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "WebDAV 操作未完成。";
}

function HostList({ hosts }: { hosts: readonly Host[] }) {
  if (!hosts.length) return null;
  return <ul className="backup-host-list">
    {hosts.map(host => <li key={host.id}>{host.name} · {host.user}@{host.address} · {host.port}</li>)}
  </ul>;
}

export function WebDavHostSync({ formId, busy, run, report, onRestored, onPreviewChange }: Props) {
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const publishingEndpoint = useRef<Endpoint | null>(null);

  if (!isTauri()) return <Notice tone="info">WebDAV 主机同步在 SuTerm 桌面应用中使用。</Notice>;

  function readPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const url = String(values.get("url") ?? "").trim();
    const username = String(values.get("username") ?? "");
    const password = secret(form, "password");
    const passphrase = secret(form, "passphrase");
    const endpoint: Endpoint = { url, ...(username || password ? { credentials: { username, password } } : {}) };
    void run(async () => {
      publishingEndpoint.current = null;
      try {
        const remote = await invoke<Remote>("config_webdav_fetch", { endpoint });
        const remoteHosts = remote.kind === "present" ? await decryptHostBackup(remote.data, passphrase) : [];
        const local = readHostStorage();
        if (local.status === "invalid" || local.status === "unavailable") throw new Error(local.message);
        const pull = previewHostBackup(remoteHosts);
        let push: PublishPlan | null = null;
        let pushMessage = "";
        let remoteConflicts = 0;
        const precondition: Precondition | null = remote.kind === "missing" ? { kind: "missing" }
          : remote.etag ? { kind: "existing", etag: remote.etag } : null;
        try {
          const merge = mergeHostBackup(remoteHosts, local.hosts);
          remoteConflicts = merge.conflicts.length;
          if (!precondition) {
            pushMessage = "此远端文件缺少强 ETag，当前可读取并导入。";
          } else if (merge.additions.length) {
            const data = await encryptHostBackup(merge.hosts, passphrase);
            push = { data, precondition, additions: merge.additions, sourceRaw: local.raw };
            publishingEndpoint.current = endpoint;
          }
        } catch (reason) { pushMessage = message(reason); }
        setPreview({ url, missing: remote.kind === "missing", pull, push, pushMessage, remoteConflicts });
        onPreviewChange(true);
      } catch (reason) { throw new Error(message(reason)); }
    });
  }

  function importLocal() {
    if (!preview?.pull.additions.length) return;
    void run(async () => {
      const result = await restoreHostBackup(preview.pull);
      if (!result.ok) throw new Error(result.message);
      onRestored(result.snapshot);
      if (preview.push?.sourceRaw !== preview.pull.sourceRaw) publishingEndpoint.current = null;
      setPreview({ ...preview, pull: { sourceRaw: result.snapshot.raw, additions: [], conflicts: preview.pull.conflicts },
        push: preview.push?.sourceRaw === preview.pull.sourceRaw ? { ...preview.push, sourceRaw: result.snapshot.raw } : null });
      report(`已从 WebDAV 导入 ${preview.pull.additions.length} 台主机。`);
    });
  }

  function publishRemote() {
    const endpoint = publishingEndpoint.current;
    if (!preview?.push || !endpoint) return;
    const { data, precondition, additions, sourceRaw } = preview.push;
    void run(async () => {
      publishingEndpoint.current = null;
      setPreview({ ...preview, push: null });
      const current = readHostStorage();
      if (current.status === "invalid" || current.status === "unavailable") throw new Error(current.message);
      if (current.raw !== sourceRaw) throw new Error("本机主机资料已变化，请重新读取对比。 ");
      try { await invoke("config_webdav_publish", { endpoint, data, precondition }); }
      catch (reason) { throw new Error(message(reason)); }
      report(`已向 WebDAV 发布 ${additions.length} 台新增主机。`);
    });
  }

  if (preview) return <form id={formId} className="host-form repair-preview" onReset={() => {
    publishingEndpoint.current = null;
    setPreview(null);
    onPreviewChange(false);
    report();
  }}>
    <dl className="full-backup-meta">
      <div><dt>WebDAV</dt><dd title={preview.url}>{preview.url}</dd></div>
    </dl>
    <p className="ssh-hint">{preview.missing ? "此网址尚未保存备份。" : "已解密读取远端主机资料。"}</p>
    <div className="webdav-preview">
      <section className="full-backup-section webdav-card" aria-label="导入本机">
        <h3 className="full-backup-section-title">导入本机</h3>
        <p>导入本机 {preview.pull.additions.length} 台，跳过 {preview.pull.conflicts.length} 台。</p>
        <HostList hosts={preview.pull.additions} />
        <div className="setting-actions">
          <Button disabled={busy || !preview.pull.additions.length} onClick={importLocal}>确认导入本机</Button>
        </div>
      </section>
      <section className="full-backup-section webdav-card" aria-label="发布至 WebDAV">
        <h3 className="full-backup-section-title">发布至 WebDAV</h3>
        <p>发布至 WebDAV {preview.push?.additions.length ?? 0} 台，保留远端已有资料。</p>
        {!!preview.remoteConflicts && <p>{preview.remoteConflicts} 条本机资料与远端冲突。</p>}
        {preview.pushMessage && <Notice tone="info">{preview.pushMessage}</Notice>}
        <HostList hosts={preview.push?.additions ?? []} />
        <div className="setting-actions">
          <Button disabled={busy || !preview.push} onClick={publishRemote}>确认发布至 WebDAV</Button>
        </div>
      </section>
    </div>
  </form>;

  return <form id={formId} className="host-form" autoComplete="off" onSubmit={readPreview}>
    <div className="full-backup-scope">
      <p className="full-backup-section-title">同步加密主机资料</p>
      <p>填写 WebDAV 文件的 HTTPS 网址，读取并比较后再确认导入或发布。</p>
    </div>
    <TextField label="WebDAV 备份文件网址" name="url" type="url" placeholder="https://dav.example.net/suterm-hosts.json"
      autoComplete="off" maxLength={2048} required disabled={busy} />
    <div className="webdav-credentials">
      <TextField label="WebDAV 用户名（可选）" name="username" autoComplete="off" maxLength={128} disabled={busy} />
      <TextField label="WebDAV 口令（可选）" name="password" type="password" autoComplete="off" maxLength={1024} disabled={busy} />
    </div>
    <TextField label="加密备份口令" name="passphrase" type="password" autoComplete="off" minLength={backupPassphraseMinimum}
      placeholder={`至少 ${backupPassphraseMinimum} 个字符`} maxLength={backupPassphraseMaximum} required disabled={busy} />
  </form>;
}
