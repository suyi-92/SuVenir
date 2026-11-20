import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { Button, IconButton, Notice } from "@mono-ui/core";
import { ArrowUp, File, Folder } from "lucide-react";
import type { SftpInvoke } from "./SftpFiles";
import { displayRemote } from "./sftp-display";

interface LocalDirectory {
  grantId: string; revision: number; pathLabel: string; atRoot: boolean;
  entries: { name: string; kind: "directory" | "file" | "other" }[];
  limited: boolean; skipped: number;
}
type Grant = { jobId: string; directory: LocalDirectory };
type Picker = <T>(open: () => Promise<T>) => Promise<T>;

export function useSftpLocalWorkspace(jobId: string, invoke: SftpInvoke) {
  const [grant, setGrant] = useState<Grant | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const owner = useRef(jobId);
  const generation = useRef(0);
  const grantRef = useRef<Grant | null>(null);
  owner.current = jobId;
  grantRef.current = grant;

  function release(value: Grant) {
    void invoke("sftp_workspace_release", { jobId: value.jobId, grantId: value.directory.grantId }).catch(() => {});
  }
  useEffect(() => {
    generation.current++;
    setGrant(value => value?.jobId === jobId ? value : null);
    setBusy(false);
    setError("");
    return () => {
      generation.current++;
      const old = grantRef.current;
      if (old?.jobId === jobId) release(old);
    };
  }, [jobId, invoke]);

  const bound = jobId && grant?.jobId === jobId ? grant.directory : null;
  const args = bound && { jobId, grantId: bound.grantId, revision: bound.revision };
  async function run(action: (current: () => boolean) => Promise<void>) {
    const request = generation.current;
    const current = () => owner.current === jobId && generation.current === request;
    setBusy(true);
    setError("");
    try { await action(current); }
    catch (reason) { if (current()) setError(String(reason)); }
    finally { if (current()) setBusy(false); }
  }
  function select(picker: Picker) {
    return run(async current => {
      const directory = await picker(() => invoke<LocalDirectory | null>("sftp_workspace_pick", { jobId }));
      if (!directory) return;
      const value = { jobId, directory };
      if (!current()) release(value);
      else setGrant(value);
    });
  }
  function browse(child?: string, parent = false) {
    if (!args) return;
    return run(async current => {
      const directory = await invoke<LocalDirectory>("sftp_workspace_browse", { ...args, child: child ?? null, parent });
      if (current()) setGrant({ jobId, directory });
    });
  }
  function upload(names: string[], directory: string) {
    if (args) return invoke<void>("sftp_workspace_upload", { ...args, names, directory });
    return Promise.reject(new Error("请先授权本地目录。"));
  }
  function clear() {
    generation.current++;
    if (grantRef.current) release(grantRef.current);
    setGrant(null);
    setBusy(false);
    setError("");
  }
  return { directory: bound, busy, error, select, browse, upload, clear };
}

export function LocalSftpWorkspace({ local, disabled, chooseAllowed, uploadAllowed, uploadPath, uploadNeedsReview, resetUploadPath,
  localHint, choose, upload, onDragFiles, dragOver, dragLeave, drop, dropActive, keyboardTransfer }: {
  local: ReturnType<typeof useSftpLocalWorkspace>;
  disabled: boolean;
  chooseAllowed: boolean;
  uploadAllowed: boolean;
  uploadPath: string;
  uploadNeedsReview?: boolean;
  resetUploadPath?: () => void;
  localHint?: string;
  choose(): void;
  upload(names: string[]): void;
  onDragFiles?(event: DragEvent, names: string[]): void;
  dragOver?(event: DragEvent): void;
  dragLeave?(event: DragEvent): void;
  drop?(event: DragEvent): void;
  dropActive?: boolean;
  keyboardTransfer?: boolean;
}) {
  const directory = local.directory;
  const version = directory ? directory.grantId + ":" + directory.revision : "";
  const [selection, setSelection] = useState<{ version: string; names: string[] }>({ version: "", names: [] });
  const [page, setPage] = useState<{ version: string; count: number }>({ version: "", count: 128 });
  const names = selection.version === version ? selection.names : [];
  const count = page.version === version ? page.count : 128;
  const waiting = disabled || local.busy;
  const canUpload = !waiting && uploadAllowed && names.length > 0;
  const uploadPathId = useId();

  return <section aria-label="本地文件" className="sftp-local-pane" data-drop-active={dropActive || undefined}
    onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}
    onKeyDown={event => {
      if (!keyboardTransfer || event.key !== "Enter" || !event.ctrlKey || !event.shiftKey ||
        event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (canUpload) upload(names);
    }}>
    <div className="sftp-pane-heading">
      <h2>本地文件</h2>
      <Button variant="secondary" size="sm" disabled={waiting || !chooseAllowed} onClick={choose}>{directory ? "更换本地根目录" : "授权本地根目录"}</Button>
    </div>
    {directory && <div className="sftp-local-path">
        <Button variant="ghost" size="sm" aria-label="本地父目录" disabled={waiting || directory.atRoot}
          onClick={() => void local.browse(undefined, true)}><ArrowUp size={15} aria-hidden="true" /></Button>
      <p className="sftp-path" aria-label="当前本地目录" title={directory.pathLabel}>{directory.pathLabel}</p>
      <IconButton size="sm" icon="refresh" label="刷新本地目录" disabled={waiting} onClick={() => void local.browse()} />
    </div>}
    {localHint && localHint !== directory?.pathLabel && <p className="ssh-hint">
      书签中的本地目录为 {localHint}，请用系统选择器重新授权。
    </p>}
    {local.error && <Notice tone="danger">{local.error}</Notice>}
    {directory && <>
      <ul className="sftp-local-entries ui-scroll-area" aria-label="本地目录条目">
        {directory.entries.slice(0, count).map(entry => {
          const label = displayRemote(entry.name);
          const checked = names.includes(entry.name);
          return <li key={entry.name} draggable={onDragFiles && !waiting && entry.kind === "file" || undefined}
            onDragStart={event => {
              if (onDragFiles && entry.kind === "file") onDragFiles(event, checked ? names : [entry.name]);
            }}>
            {entry.kind === "directory" ? <Button variant="ghost" size="sm" fullWidth disabled={waiting}
              aria-label={`打开本地目录 ${label}`} onClick={() => void local.browse(entry.name)}>
              <span><Folder size={14} aria-hidden="true" />{label}</span>
            </Button> : entry.kind === "file" ? <Button variant={checked ? "secondary" : "ghost"} size="sm" fullWidth
              aria-label={`选择本地文件 ${label}`} aria-pressed={checked} disabled={waiting || !checked && names.length >= 64}
              onClick={() => setSelection({ version, names: checked ? names.filter(name => name !== entry.name) : [...names, entry.name] })}>
              <span><File size={14} aria-hidden="true" />{label}</span>
            </Button> : <span className="ssh-hint">{label} · 特殊条目</span>}
          </li>;
        })}
        {!directory.entries.length && <li className="ssh-hint">此目录没有可显示的项目。</li>}
        {count < directory.entries.length && <li><Button variant="ghost" size="sm" onClick={() => setPage({ version, count: count + 128 })}>显示更多本地项目</Button></li>}
      </ul>
      {directory.limited && <p className="ssh-hint">此目录已有 2048 项达到显示上限，请选择更具体的根目录。</p>}
      {!!directory.skipped && <p className="ssh-hint">{directory.skipped} 项无法读取或名称不受支持。</p>}
      <div className="sftp-pane-transfer">
        <p className="sftp-transfer-target" id={uploadPathId}>上传到 <b className="sftp-path" aria-label="上传目标目录" title={uploadPath}>{uploadPath}</b></p>
        {uploadNeedsReview && <p className="ssh-hint" role="status">目录已更新，请重新确认上传目标。</p>}
        <div className="sftp-actions">
          <Button variant="secondary" size="sm" disabled={!canUpload}
            aria-describedby={uploadPathId}
            aria-keyshortcuts={keyboardTransfer ? "Control+Shift+Enter" : undefined}
            onClick={() => upload(names)}>上传所选本地文件{names.length > 0 && ` · ${names.length}`}</Button>
          {resetUploadPath && <Button variant="ghost" size="sm" onClick={resetUploadPath}>使用当前远端目录</Button>}
        </div>
      </div>
    </>}
  </section>;
}
