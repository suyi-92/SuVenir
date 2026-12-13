import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Badge, Button, Collapsible, Dialog, Notice, RadioGroup, Tabs, TextField } from "@sukit/primitives";
import {
  backupFileLimit, backupPassphraseMaximum, backupPassphraseMinimum, decryptHostBackup,
  encryptHostBackup, previewHostBackup, restoreHostBackup, type HostBackupPreview,
} from "./config-backup";
import {
  applyAppRestore, collectAppBackup, collectAppExternalRefs, createFullBackupPayload,
  decryptFullBackup, encryptFullBackup, fullBackupFileLimit, fullBackupPassphraseMaximum,
  fullBackupPassphraseMinimum, previewAppRestore, snapshotAppStorage,
  type AppRestorePreview, type AppRestoreResult, type FullBackupPayload, type RestoreMode,
  type SshBackupBundle, type SshRestorePreview, type SshRestoreReport,
} from "./full-backup";
import { readHostStorage, type HostStorageSnapshot } from "./host-storage";
import { importForeignHosts } from "./host-import";
import type { Host } from "./hosts";
import { downloadText } from "./native-view-protocol";
import type { RecordingSettings } from "./terminal-recording-model";
import { WebDavHostSync } from "./WebDavHostSync";

export type BackupTabPage = "export" | "import" | "full-export" | "full-import" | "migrate" | "webdav";

interface Props {
  open: boolean;
  initialPage?: BackupTabPage;
  activationKey?: string | number;
  onOpenChange(open: boolean): void;
  onRestored(snapshot: HostStorageSnapshot): void;
  beforeFullRestore?: () => Promise<void>;
  getRecordingSettings?: () => Promise<RecordingSettings | undefined>;
  onFullRestored?: (result: AppRestoreResult, sshReport: SshRestoreReport | null) => Promise<void> | void;
}

type Prepared = { fileName: string; hosts: Host[]; preview: HostBackupPreview; invalidProfiles?: number };
type FullPrepared = {
  fileName: string;
  payload: FullBackupPayload;
  mode: RestoreMode;
  appPreview: AppRestorePreview;
  sshPreview: SshRestorePreview | null;
};

const emptySshBundle: SshBackupBundle = {
  sourceHomePath: "",
  customConfigPath: false,
  customKnownHostsPath: false,
  configFiles: [],
  knownHostsFiles: [],
  externalReferences: [],
  warnings: [],
};

const fileActionLabel: Record<string, { label: string; tone: "neutral" | "accent" | "positive" | "warning" }> = {
  create: { label: "新建", tone: "positive" },
  overwrite: { label: "覆盖", tone: "warning" },
  merge: { label: "合并", tone: "accent" },
  unchanged: { label: "无变化", tone: "neutral" },
  skip: { label: "跳过冲突", tone: "warning" },
};

const externalRefKindLabel: Record<string, string> = {
  "identity-file": "SSH 私钥",
  "proxy-program": "代理程序",
  "trigger-program": "触发程序",
  "external-include": "外部 Include",
  "system-config": "系统配置",
};

function consumePassword(form: HTMLFormElement, name: string): string {
  const input = form.elements.namedItem(name);
  if (!(input instanceof HTMLInputElement)) return "";
  const password = input.value;
  input.value = "";
  return password;
}

function selectedBackup(form: HTMLFormElement, limit = backupFileLimit): File {
  const field = form.elements.namedItem("backupFile");
  const file = field instanceof HTMLInputElement ? field.files?.[0] : undefined;
  if (!file) throw new Error("请先选择文件。");
  if (file.size > limit) throw new Error(`文件超过 ${Math.round(limit / (1024 * 1024))} MiB 上限。`);
  return file;
}

function formatBackupTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("zh-CN");
}

export function ConfigBackup({
  open,
  initialPage = "export",
  activationKey,
  onOpenChange,
  onRestored,
  beforeFullRestore,
  getRecordingSettings,
  onFullRestored,
}: Props) {
  const [page, setPage] = useState<BackupTabPage>(initialPage);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string; details?: string[] } | null>(null);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [fullPrepared, setFullPrepared] = useState<FullPrepared | null>(null);

  useEffect(() => {
    if (!open) return;
    setPage(initialPage);
    setFeedback(null);
    setPrepared(null);
    setFullPrepared(null);
  }, [open, initialPage, activationKey]);

  function changeOpen(next: boolean) {
    if (inFlight.current) return;
    if (!next) {
      setPage(initialPage);
      setFeedback(null);
      setPrepared(null);
      setFullPrepared(null);
    }
    onOpenChange(next);
  }

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try { await action(); }
    catch (reason) { setFeedback({ ok: false, message: reason instanceof Error ? reason.message : String(reason || "备份操作未完成。") }); }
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
      const file = selectedBackup(form, backupFileLimit);
      const hosts = await decryptHostBackup(await file.text(), passphrase);
      setPrepared({ fileName: file.name, hosts, preview: previewHostBackup(hosts) });
    });
  }

  function previewMigration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    void run(async () => {
      const file = selectedBackup(form, backupFileLimit);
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

  function exportFullBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const passphrase = consumePassword(event.currentTarget, "passphrase");
    const repeat = consumePassword(event.currentTarget, "repeat");
    void run(async () => {
      if (passphrase !== repeat) throw new Error("两次输入的备份口令不一致。");
      await beforeFullRestore?.();
      const desktop = isTauri();
      const recordingSettings = desktop ? await getRecordingSettings?.() : undefined;
      const { app } = collectAppBackup({ recordingSettings });
      const ssh = desktop ? await invoke<SshBackupBundle>("full_backup_collect_ssh") : undefined;
      const payload = createFullBackupPayload(app, ssh);
      const encrypted = await encryptFullBackup(payload, passphrase);
      const day = new Date().toISOString().slice(0, 10);
      const suggestedName = `suterm-full-${day}.suterm-full-backup`;

      let savedLocation = "";
      if (desktop) {
        const chosen = await invoke<string | null>("full_backup_save_file", { content: encrypted, suggestedName });
        if (chosen === null) {
          setFeedback({ ok: true, message: "已取消保存全量备份。" });
          return;
        }
        savedLocation = chosen;
      } else {
        downloadText(encrypted, suggestedName);
      }

      const details = [
        `应用设置：${app.hosts.length} 台主机、${app.commands.length} 条指令、${app.portForwards.length} 条转发、${app.terminalTriggers.length} 条触发规则、${Object.keys(app.hostEncodings).length} 项编码、${app.sftpBookmarks.reduce((sum, g) => sum + g.bookmarks.length, 0)} 个书签`,
        ssh
          ? `OpenSSH：${ssh.configFiles.length} 个配置文件、${ssh.knownHostsFiles.length} 个 known_hosts 文件（不含私钥与密码）`
          : "浏览器模式仅导出应用配置，桌面端可同时打包 .ssh/config 与 known_hosts。",
        ...(savedLocation ? [`保存位置：${savedLocation}`] : []),
        ...(ssh?.warnings ?? []),
      ];
      setFeedback({ ok: true, message: "全量加密备份已生成。在新电脑恢复时需要本次口令。", details });
    });
  }

  async function buildFullPrepared(fileName: string, payload: FullBackupPayload, mode: RestoreMode): Promise<FullPrepared> {
    await beforeFullRestore?.();
    const desktop = isTauri();
    let sshPreview: SshRestorePreview | null = null;
    if (desktop) {
      const extraRefs = collectAppExternalRefs(payload.app);
      sshPreview = await invoke<SshRestorePreview>("full_backup_preview_ssh", {
        bundle: payload.ssh ?? emptySshBundle,
        mode,
        extraRefs,
      });
    }
    const appPreview = previewAppRestore(payload, mode, {
      targetHomePath: sshPreview?.targetHomePath,
    });
    return { fileName, payload, mode, appPreview, sshPreview };
  }

  function previewFullBackup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const passphrase = consumePassword(form, "passphrase");
    void run(async () => {
      const file = selectedBackup(form, fullBackupFileLimit);
      const payload = await decryptFullBackup(await file.text(), passphrase);
      const next = await buildFullPrepared(file.name, payload, "replace");
      setFullPrepared(next);
    });
  }

  function switchFullRestoreMode(nextMode: string) {
    if (!fullPrepared || (nextMode !== "replace" && nextMode !== "merge") || nextMode === fullPrepared.mode) return;
    void run(async () => {
      const next = await buildFullPrepared(fullPrepared.fileName, fullPrepared.payload, nextMode);
      setFullPrepared(next);
    });
  }

  function refreshFullPreview() {
    if (!fullPrepared) return;
    void run(async () => {
      const next = await buildFullPrepared(fullPrepared.fileName, fullPrepared.payload, fullPrepared.mode);
      setFullPrepared(next);
    });
  }

  function applyFullRestore() {
    if (!fullPrepared) return;
    const snapshot = fullPrepared;
    void run(async () => {
      await beforeFullRestore?.();
      let sshReport: SshRestoreReport | null = null;
      if (isTauri() && snapshot.sshPreview) {
        const appRollbackSnapshot = snapshotAppStorage();
        sshReport = await invoke<SshRestoreReport>("full_backup_apply_ssh", {
          bundle: snapshot.payload.ssh ?? emptySshBundle,
          mode: snapshot.mode,
          expectedTargetDigest: snapshot.sshPreview.expectedTargetDigest,
          appRollbackSnapshot,
        });
      }
      const appResult = await applyAppRestore(snapshot.payload, snapshot.mode, {
        targetHomePath: snapshot.sshPreview?.targetHomePath,
        expectedBaselines: snapshot.appPreview.baselines,
      });
      if (onFullRestored) {
        await onFullRestored(appResult, sshReport);
      } else {
        onRestored(appResult.hostStorage);
      }
      const modeLabel = snapshot.mode === "replace" ? "整机还原" : "安全合并";
      const details = [
        `应用配置：主机 ${appResult.summary.hostsAdded} 台${appResult.summary.hostsSkipped ? `（跳过 ${appResult.summary.hostsSkipped} 台）` : ""}、指令 ${appResult.summary.commandsAdded} 条、转发 ${appResult.summary.forwardsAdded} 条、触发规则 ${appResult.summary.triggersAdded} 条、编码 ${appResult.summary.encodingsApplied} 项、书签 ${appResult.summary.bookmarksAdded} 个`,
        ...(sshReport ? [`OpenSSH：写入 ${sshReport.filesWritten} 个文件、新增 Host ${sshReport.addedHosts} 个${sshReport.skippedHosts ? `（跳过 ${sshReport.skippedHosts} 个）` : ""}、合并 known_hosts ${sshReport.addedKnownHosts} 条`] : []),
        ...((appResult.summary.remappedKeyPaths + (sshReport?.remappedPathCount ?? 0)) > 0
          ? [`已自动重映射 ${appResult.summary.remappedKeyPaths + (sshReport?.remappedPathCount ?? 0)} 处跨用户目录路径`]
          : []),
        ...(sshReport?.rollbackDir ? [`恢复前回滚快照：${sshReport.rollbackDir}`] : []),
      ];
      setFullPrepared(null);
      setFeedback({ ok: true, message: `${modeLabel}已完成，所有设置已生效。`, details });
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

  const missingExternals = fullPrepared?.sshPreview?.externalChecks.filter(item => item.checkable && !item.exists) ?? [];
  const totalRemapped = fullPrepared
    ? fullPrepared.appPreview.remappedKeyPaths + (fullPrepared.sshPreview?.remappedPathCount ?? 0)
    : 0;

  const fullPreviewView = fullPrepared && <div className="host-form repair-preview full-backup-preview">
    <div className="full-backup-meta">
      <span><strong>文件</strong> {fullPrepared.fileName}</span>
      <span><strong>导出时间</strong> {formatBackupTime(fullPrepared.payload.createdAt)}</span>
      <span><strong>版本</strong> SuTerm {fullPrepared.payload.appVersion}</span>
    </div>

    <div className="full-backup-section">
      <p className="full-backup-section-title">恢复模式</p>
      <RadioGroup
        aria-label="选择全量备份恢复模式"
        value={fullPrepared.mode}
        onValueChange={switchFullRestoreMode}
        options={[
          {
            value: "replace",
            label: "整机还原（覆盖模式，推荐用于新电脑）",
            description: "完整复现全部设置、保留主机 ID 与转发/指令/书签关联，并还原 .ssh/config 与 known_hosts。覆盖前自动备份目标机原配置。",
            disabled: busy,
          },
          {
            value: "merge",
            label: "安全合并（增量模式，推荐用于已有环境）",
            description: "保留本机已有主机、规则、全局偏好与 .ssh/config 已有别名，仅增量添加新增项并去重合并 known_hosts。",
            disabled: busy,
          },
        ]}
      />
    </div>

    <div className="full-backup-section">
      <p className="full-backup-section-title">应用配置预览</p>
      <ul className="full-backup-list">
        <li>
          主机资料：
          {fullPrepared.mode === "replace"
            ? `恢复 ${fullPrepared.appPreview.hosts.added.length} 台${fullPrepared.appPreview.hosts.replacedExisting ? `（将替换当前 ${fullPrepared.appPreview.hosts.replacedExisting} 台）` : ""}`
            : `新增 ${fullPrepared.appPreview.hosts.added.length} 台，跳过 ${fullPrepared.appPreview.hosts.skipped.length} 台冲突`}
        </li>
        <li>
          常用指令：{fullPrepared.mode === "replace" ? "恢复" : "新增"} {fullPrepared.appPreview.commands.added} 条
          {fullPrepared.appPreview.commands.skipped > 0 ? `，跳过 ${fullPrepared.appPreview.commands.skipped} 条` : ""}
        </li>
        <li>
          端口转发：{fullPrepared.mode === "replace" ? "恢复" : "新增"} {fullPrepared.appPreview.portForwards.added} 条
          {fullPrepared.appPreview.portForwards.skipped > 0 ? `，跳过 ${fullPrepared.appPreview.portForwards.skipped} 条` : ""}
          {fullPrepared.appPreview.portForwards.autoStartCount > 0 ? `（含 ${fullPrepared.appPreview.portForwards.autoStartCount} 条自动启动规则）` : ""}
        </li>
        <li>
          输出触发规则：{fullPrepared.mode === "replace" ? "恢复" : "新增"} {fullPrepared.appPreview.terminalTriggers.added} 条
          {fullPrepared.appPreview.terminalTriggers.skipped > 0 ? `，跳过 ${fullPrepared.appPreview.terminalTriggers.skipped} 条` : ""}
        </li>
        <li>
          主机默认编码与 SFTP 书签：编码 {fullPrepared.appPreview.hostEncodings.applied} 项、书签 {fullPrepared.appPreview.sftpBookmarks.addedBookmarks} 个
        </li>
        <li>
          界面主题、终端外观、侧栏/排序偏好与录制策略：
          {fullPrepared.appPreview.preferencesWillOverwrite ? "按备份完整复现" : "保留当前电脑已有偏好，仅补全未设置项"}
        </li>
      </ul>
      {totalRemapped > 0 && (
        <Notice tone="info">检测到跨用户目录迁移，已自动重映射 {totalRemapped} 处旧用户主目录路径到当前电脑。</Notice>
      )}
    </div>

    {fullPrepared.payload.ssh && (
      <div className="full-backup-section">
        <p className="full-backup-section-title">OpenSSH 配置与 known_hosts</p>
        {fullPrepared.sshPreview ? (
          fullPrepared.sshPreview.files.length > 0 ? (
            <ul className="full-backup-list">
              {fullPrepared.sshPreview.files.map(file => {
                const badge = fileActionLabel[file.action] ?? { label: file.action, tone: "neutral" as const };
                return (
                  <li key={`${file.kind}:${file.relativePath}`} className="full-backup-file-row">
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                    <span className="full-backup-file-path">{file.relativePath}</span>
                    <span className="full-backup-file-detail">
                      {file.kind === "config"
                        ? [
                          file.addedHosts.length ? `+${file.addedHosts.length} 别名` : "",
                          file.skippedHosts.length ? `跳过 ${file.skippedHosts.length} 个已有别名` : "",
                          file.skippedWildcards ? `保留目标机 ${file.skippedWildcards} 个通配/Match 规则` : "",
                          file.remappedPaths ? `重映射 ${file.remappedPaths} 处路径` : "",
                        ].filter(Boolean).join(" · ") || "内容一致"
                        : [
                          file.addedKnownHosts ? `+${file.addedKnownHosts} 条指纹` : "",
                          file.skippedKnownHosts ? `已存在 ${file.skippedKnownHosts} 条` : "",
                        ].filter(Boolean).join(" · ") || "内容一致"}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="ssh-hint">此备份中不包含 OpenSSH 配置文件。</p>
          )
        ) : (
          <Notice tone="info">
            此备份含 {fullPrepared.payload.ssh.configFiles.length} 个 OpenSSH 配置文件与 {fullPrepared.payload.ssh.knownHostsFiles.length} 个 known_hosts 文件。浏览器预览仅恢复应用配置；请在 SuTerm Windows 桌面端恢复以同步写入 .ssh 目录。
          </Notice>
        )}
        {fullPrepared.sshPreview?.warnings.map((warning, index) => (
          <Notice key={index} tone="warning">{warning}</Notice>
        ))}
      </div>
    )}

    {missingExternals.length > 0 && (
      <Notice tone="warning" title={`新电脑尚缺少 ${missingExternals.length} 项外部文件或程序（备份不含私钥与密码）`}>
        <ul className="full-backup-list">
          {missingExternals.slice(0, 12).map((item, idx) => (
            <li key={`${item.kind}:${item.remappedPath}:${idx}`}>
              [{externalRefKindLabel[item.kind] ?? item.kind}] {item.remappedPath}（来源：{item.source}）
            </li>
          ))}
          {missingExternals.length > 12 && <li>其余 {missingExternals.length - 12} 项请在恢复后核对。</li>}
        </ul>
      </Notice>
    )}

    {fullPrepared.sshPreview && fullPrepared.sshPreview.externalChecks.length > 0 && missingExternals.length === 0 && (
      <Collapsible title={`外部引用核对（${fullPrepared.sshPreview.externalChecks.length} 项均已就绪或为动态路径）`}>
        <ul className="full-backup-list">
          {fullPrepared.sshPreview.externalChecks.map((item, idx) => (
            <li key={`${item.kind}:${item.remappedPath}:${idx}`}>
              [{externalRefKindLabel[item.kind] ?? item.kind}] {item.remappedPath}（{item.checkable ? "已找到" : "动态路径"}）
            </li>
          ))}
        </ul>
      </Collapsible>
    )}

    {fullPrepared.mode === "replace" && (
      <Notice tone="info">执行整机还原前，桌面端会自动把当前电脑的 SuTerm 配置与原 SSH 文件备份到 AppData 的 full-backup-rollback 目录。</Notice>
    )}

    <div className="setting-actions">
      <Button variant="secondary" disabled={busy} onClick={() => { setFeedback(null); setFullPrepared(null); }}>返回</Button>
      <Button variant="secondary" disabled={busy} onClick={refreshFullPreview}>重新核对</Button>
      <Button variant="primary" loading={busy} onClick={applyFullRestore}>
        {fullPrepared.mode === "replace" ? "确认执行整机还原" : "确认执行安全合并"}
      </Button>
    </div>
  </div>;

  const isFullTab = page === "full-export" || page === "full-import";

  return <Dialog
    open={open}
    activationKey={activationKey}
    modal={false}
    draggable
    size={isFullTab ? "wide" : undefined}
    onOpenChange={changeOpen}
    title="连接备份与迁移"
    dismissOnOutsidePointer={false}
    footer={<Button variant="secondary" disabled={busy} onClick={() => changeOpen(false)}>关闭</Button>}
  >
    {open && <div className="config-backup-tabs">
      <Tabs label="连接备份与迁移操作" value={page} onValueChange={next => {
        if (!next || inFlight.current) return;
        setPage(next as BackupTabPage);
        setFeedback(null);
        setPrepared(null);
        setFullPrepared(null);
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
        { value: "full-export", label: "全量备份", disabled: busy && page !== "full-export", content:
          <form className="host-form" autoComplete="off" onSubmit={exportFullBackup}>
            <div className="full-backup-scope">
              <p className="full-backup-section-title">新电脑完整复现范围（单个加密文件 .suterm-full-backup）</p>
              <ul className="full-backup-list">
                <li><strong>全部应用配置</strong>：主机资料（保留原 ID 与关联）、常用指令及排序、端口转发、输出触发规则、单主机编码、SFTP 书签、界面主题、终端外观、录制策略、侧栏与排序偏好、最近主机与持久历史开关。</li>
                <li><strong>OpenSSH 配置与指纹</strong>：当前用户的 <code>.ssh/config</code>（含个人 <code>Include</code> 子文件）及 <code>known_hosts</code> / <code>known_hosts2</code>。</li>
                <li><strong>安全边界</strong>：不打包 SSH 私钥文件与 Windows 已保存密码；到新电脑导入时会自动核对缺失的私钥路径与外部程序。</li>
              </ul>
            </div>
            <TextField label="全量备份口令" name="passphrase" type="password" autoComplete="off" required
              minLength={fullBackupPassphraseMinimum} maxLength={fullBackupPassphraseMaximum} disabled={busy} />
            <TextField label="确认全量备份口令" name="repeat" type="password" autoComplete="off" required
              minLength={fullBackupPassphraseMinimum} maxLength={fullBackupPassphraseMaximum} disabled={busy} />
            <div className="setting-actions">
              <Button type="submit" variant="primary" loading={busy}>加密并导出全量备份</Button>
            </div>
          </form>,
        },
        { value: "full-import", label: "全量恢复", disabled: busy && page !== "full-import", content: fullPreviewView ??
          <form className="host-form" autoComplete="off" onSubmit={previewFullBackup}>
            <p className="ssh-hint">选择 .suterm-full-backup 全量加密文件，解密后可自由切换「整机还原」或「安全合并」并核对差异，确认后才会写入。</p>
            <TextField label="全量备份文件" name="backupFile" type="file" accept=".suterm-full-backup,.json,application/json" required disabled={busy} />
            <TextField label="全量备份口令" name="passphrase" type="password" autoComplete="off" required
              maxLength={fullBackupPassphraseMaximum} disabled={busy} />
            <div className="setting-actions">
              <Button type="submit" variant="primary" loading={busy}>解密并预览全量备份</Button>
            </div>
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
      {feedback && (
        <Notice tone={feedback.ok ? "positive" : "danger"} announce>
          <div>{feedback.message}</div>
          {feedback.details && feedback.details.length > 0 && (
            <ul className="full-backup-list">
              {feedback.details.map((line, index) => <li key={index}>{line}</li>)}
            </ul>
          )}
        </Notice>
      )}
    </div>}
  </Dialog>;
}
