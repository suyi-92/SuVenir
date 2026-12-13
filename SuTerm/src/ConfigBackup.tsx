import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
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

const backupTabs = [
  { value: "full-export", label: "全量备份", submit: "加密并导出全量备份" },
  { value: "full-import", label: "全量恢复", submit: "解密并预览全量备份" },
  { value: "export", label: "仅主机导出", submit: "加密并下载" },
  { value: "import", label: "仅主机恢复", submit: "解密并预览" },
  { value: "migrate", label: "迁移连接", submit: "读取并预览" },
  { value: "webdav", label: "WebDAV 同步", submit: "读取并比较" },
] as const;

export type BackupTabPage = typeof backupTabs[number]["value"];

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

const fileActionLabel: Record<string, { label: string; tone: "neutral" | "accent" | "positive" | "warning"; detail: string }> = {
  create: { label: "新建", tone: "positive", detail: "写入新文件" },
  overwrite: { label: "覆盖", tone: "warning", detail: "替换原文件" },
  merge: { label: "合并", tone: "accent", detail: "合并文件内容" },
  unchanged: { label: "无变化", tone: "neutral", detail: "内容一致" },
  skip: { label: "跳过冲突", tone: "warning", detail: "保留本机文件" },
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

function AppRestoreSummary({ preview }: { preview: AppRestorePreview }) {
  const { hosts, commands, portForwards, terminalTriggers, hostEncodings, sftpBookmarks } = preview;
  const replace = preview.mode === "replace";
  const stats = [
    { label: "主机资料", count: hosts.added.length, unit: "台", skipped: hosts.skipped.length,
      detail: hosts.replacedExisting ? `将替换本机 ${hosts.replacedExisting} 台` : "" },
    { label: "常用指令", count: commands.added, unit: "条", skipped: commands.skipped },
    { label: "端口转发", count: portForwards.added, unit: "条", skipped: portForwards.skipped,
      detail: portForwards.autoStartCount ? `含 ${portForwards.autoStartCount} 条自动启动规则` : "" },
    { label: "输出触发规则", count: terminalTriggers.added, unit: "条", skipped: terminalTriggers.skipped },
    { label: "主机默认编码", count: hostEncodings.applied, unit: "项", skipped: hostEncodings.skipped },
    { label: "SFTP 书签", count: sftpBookmarks.addedBookmarks, unit: "个", skipped: sftpBookmarks.skippedBookmarks },
  ];
  return <>
    <dl className="full-backup-stats">
      {stats.map(({ label, count, unit, skipped, detail }) => (
        <div key={label} data-empty={count === 0 || undefined}>
          <dt>{label}</dt>
          <dd>{replace ? "恢复" : "新增"} <strong>{count}</strong> {unit}</dd>
          {skipped > 0 && <dd>跳过 {skipped} {unit}</dd>}
          {detail && <dd>{detail}</dd>}
        </div>
      ))}
    </dl>
    <p className="full-backup-preferences">
      全局偏好（主题、终端外观、侧栏、排序和录制策略）
      <strong>{preview.preferencesWillOverwrite ? "按备份完整覆盖" : "保留本机偏好，仅补全未设置项"}</strong>
    </p>
  </>;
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
  const formId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [webDavPreviewing, setWebDavPreviewing] = useState(false);
  const previewing = Boolean(prepared || fullPrepared || webDavPreviewing);

  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [page, previewing]);

  function showPage(next: BackupTabPage) {
    setPage(next);
    setFeedback(null);
    setPrepared(null);
    setFullPrepared(null);
    setWebDavPreviewing(false);
  }

  useEffect(() => {
    if (open) showPage(initialPage);
  }, [open, initialPage, activationKey]);

  function changeOpen(next: boolean) {
    if (inFlight.current) return;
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
    <dl className="full-backup-meta">
      <div><dt>文件</dt><dd title={prepared.fileName}>{prepared.fileName}</dd></div>
    </dl>
    <p className="full-backup-section-title">可新增 {prepared.preview.additions.length} 台，跳过 {prepared.preview.conflicts.length} 台。</p>
    {!!prepared.invalidProfiles && <Notice tone="warning">{prepared.invalidProfiles} 条资料缺少有效的 SSH 主机、账户或端口，或采用了其他协议。</Notice>}
    {prepared.preview.additions.some(host => host.sshAlias || host.configTarget) &&
      <Notice tone="info">使用 SSH 别名的主机仍需本机 .ssh/config 提供对应连接配置。</Notice>}
    {(prepared.preview.additions.length > 0 || prepared.preview.conflicts.length > 0) && <ul className="backup-host-list">
      {prepared.preview.additions.map(host => <li key={host.id}>{host.name} · {host.user}@{host.address} · {host.port}</li>)}
      {prepared.preview.conflicts.map(({ host, reason }) => <li key={host.id}>
        跳过 {host.name} · {host.user}@{host.address} · {host.port} · {reason === "id" ? "主机 ID 已使用" : "已有相同连接配置"}
      </li>)}
    </ul>}
  </div>;

  const externalChecks = fullPrepared?.sshPreview?.externalChecks ?? [];
  const missingExternals = externalChecks.filter(item => item.checkable && !item.exists);
  const otherExternals = externalChecks.filter(item => !item.checkable || item.exists);
  const totalRemapped = fullPrepared
    ? fullPrepared.appPreview.remappedKeyPaths + (fullPrepared.sshPreview?.remappedPathCount ?? 0)
    : 0;

  const fullPreviewView = fullPrepared && <div className="host-form repair-preview">
    <dl className="full-backup-meta">
      <div><dt>文件</dt><dd title={fullPrepared.fileName}>{fullPrepared.fileName}</dd></div>
      <div><dt>导出时间</dt><dd>{formatBackupTime(fullPrepared.payload.createdAt)}</dd></div>
      <div><dt>版本</dt><dd>SuTerm {fullPrepared.payload.appVersion}</dd></div>
    </dl>

    <div className="full-backup-section">
      <p className="full-backup-section-title">恢复模式</p>
      <RadioGroup
        className="full-backup-modes"
        orientation="horizontal"
        aria-label="选择全量备份恢复模式"
        value={fullPrepared.mode}
        onValueChange={switchFullRestoreMode}
        options={[
          {
            value: "replace",
            label: "整机还原 · 适合新电脑",
            description: "覆盖配置，保留备份中的主机 ID 和关联。桌面端写入前会备份原文件。",
            disabled: busy,
          },
          {
            value: "merge",
            label: "安全合并 · 适合已有环境",
            description: "保留本机主机、规则、偏好和 SSH 别名，只添加新资料并合并不重复的指纹。",
            disabled: busy,
          },
        ]}
      />
    </div>

    <section className="full-backup-section" aria-label="应用配置预览">
      <h3 className="full-backup-section-title">应用配置预览</h3>
      <AppRestoreSummary preview={fullPrepared.appPreview} />
      {totalRemapped > 0 && (
        <Notice tone="info">检测到跨用户目录迁移，已自动重映射 {totalRemapped} 处旧用户主目录路径到当前电脑。</Notice>
      )}
    </section>

    {fullPrepared.payload.ssh && (
      <div className="full-backup-section">
        <p className="full-backup-section-title">OpenSSH 配置与 known_hosts</p>
        {fullPrepared.sshPreview ? (
          fullPrepared.sshPreview.files.length > 0 ? (
            <ul className="full-backup-file-list" aria-label="OpenSSH 文件">
              {fullPrepared.sshPreview.files.map(file => {
                const badge = fileActionLabel[file.action] ?? { label: file.action, tone: "neutral", detail: file.action };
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
                        ].filter(Boolean).join(" · ") || badge.detail
                        : [
                          file.addedKnownHosts ? `+${file.addedKnownHosts} 条指纹` : "",
                          file.skippedKnownHosts ? `已存在 ${file.skippedKnownHosts} 条` : "",
                        ].filter(Boolean).join(" · ") || badge.detail}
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
              [{externalRefKindLabel[item.kind] ?? item.kind}] <code>{item.remappedPath}</code>（来源：{item.source}）
            </li>
          ))}
          {missingExternals.length > 12 && <li>其余 {missingExternals.length - 12} 项请在恢复后核对。</li>}
        </ul>
      </Notice>
    )}

    {otherExternals.length > 0 && (
      <div className="full-backup-section">
        <Collapsible title="外部引用核对" meta={`${otherExternals.length} 项已就绪或为动态路径`}>
          <ul className="full-backup-list">
            {otherExternals.map((item, idx) => (
              <li key={`${item.kind}:${item.remappedPath}:${idx}`}>
                [{externalRefKindLabel[item.kind] ?? item.kind}] <code>{item.remappedPath}</code>（{item.checkable ? "已找到" : "动态路径"}）
              </li>
            ))}
          </ul>
        </Collapsible>
      </div>
    )}

    {fullPrepared.mode === "replace" && (
      <Notice tone="info">执行整机还原前，桌面端会自动把当前电脑的 SuTerm 配置与原 SSH 文件备份到 AppData 的 full-backup-rollback 目录。</Notice>
    )}
  </div>;

  const content: Record<BackupTabPage, ReactNode> = {
    "full-export": (
      <form id={formId} className="host-form" autoComplete="off" onSubmit={exportFullBackup}>
        <div className="full-backup-scope">
          <p className="full-backup-section-title">全量加密备份 <code>.suterm-full-backup</code></p>
          <ul className="full-backup-list">
            <li><strong>全部应用配置</strong>　主机资料与关联、常用指令、端口转发、触发规则、编码、SFTP 书签、主题、终端外观、录制策略、侧栏和排序偏好、最近主机及历史开关。</li>
            <li><strong>OpenSSH 文件</strong>　桌面端同时备份 <code>.ssh/config</code>、个人 <code>Include</code> 文件、<code>known_hosts</code> 和 <code>known_hosts2</code>。</li>
            <li><strong>不含私钥和密码</strong>　恢复时会核对私钥路径和外部程序。</li>
          </ul>
        </div>
        <TextField label="全量备份口令" name="passphrase" type="password" autoComplete="off" required
          placeholder={`至少 ${fullBackupPassphraseMinimum} 个字符，恢复时需要此口令`}
          minLength={fullBackupPassphraseMinimum} maxLength={fullBackupPassphraseMaximum} disabled={busy} />
        <TextField label="确认全量备份口令" name="repeat" type="password" autoComplete="off" required
          minLength={fullBackupPassphraseMinimum} maxLength={fullBackupPassphraseMaximum} disabled={busy} />
      </form>
    ),
    "full-import": fullPreviewView ?? (
      <form id={formId} className="host-form" autoComplete="off" onSubmit={previewFullBackup}>
        <div className="full-backup-scope">
          <p className="full-backup-section-title">恢复应用配置与 OpenSSH 文件</p>
          <p>选择 <code>.suterm-full-backup</code> 文件，解密后可切换整机还原和安全合并，核对差异后再确认写入。</p>
          {!isTauri() && <p>浏览器仅恢复应用配置。还原 OpenSSH 文件请使用桌面端。</p>}
        </div>
        <TextField label="全量备份文件" name="backupFile" type="file" accept=".suterm-full-backup,.json,application/json" required disabled={busy} />
        <TextField label="全量备份口令" name="passphrase" type="password" autoComplete="off" required
          maxLength={fullBackupPassphraseMaximum} disabled={busy} />
      </form>
    ),
    export: (
      <form id={formId} className="host-form" autoComplete="off" onSubmit={exportBackup}>
        <div className="full-backup-scope">
          <p className="full-backup-section-title">加密导出主机资料</p>
          <p>包含本机主机资料、登录方式和私钥路径引用。应用偏好、OpenSSH 文件、私钥和密码均不导出。</p>
        </div>
        <TextField label="备份口令" name="passphrase" type="password" autoComplete="off" required
          placeholder={`至少 ${backupPassphraseMinimum} 个字符，恢复时需要此口令`}
          minLength={backupPassphraseMinimum} maxLength={backupPassphraseMaximum} disabled={busy} />
        <TextField label="确认备份口令" name="repeat" type="password" autoComplete="off" required
          minLength={backupPassphraseMinimum} maxLength={backupPassphraseMaximum} disabled={busy} />
      </form>
    ),
    import: preview ?? (
      <form id={formId} className="host-form" autoComplete="off" onSubmit={previewBackup}>
        <div className="full-backup-scope">
          <p className="full-backup-section-title">从加密备份恢复主机资料</p>
          <p>选择主机备份 <code>.json</code> 文件。确认后只新增主机并分配新标识，跳过已有资料，保留本机设置。</p>
        </div>
        <TextField label="加密备份文件" name="backupFile" type="file" accept=".json,application/json" required disabled={busy} />
        <TextField label="备份口令" name="passphrase" type="password" autoComplete="off" required
          maxLength={backupPassphraseMaximum} disabled={busy} />
      </form>
    ),
    migrate: preview ?? (
      <form id={formId} className="host-form" onSubmit={previewMigration}>
        <div className="full-backup-scope">
          <p className="full-backup-section-title">从 PuTTY 或 CSV 迁移连接</p>
          <p>选择 PuTTY 导出的 <code>.reg</code> 文件或 UTF-8 CSV，预览后确认新增主机。</p>
          <p>CSV 必填列为 <code>name</code>、<code>address</code>、<code>user</code>，可选 <code>port</code> 和 <code>group</code>。</p>
        </div>
        <TextField label="连接迁移文件" name="backupFile" type="file" accept=".reg,.csv,text/csv" required disabled={busy} />
      </form>
    ),
    webdav: <WebDavHostSync key={activationKey} formId={formId} busy={busy} run={run} onRestored={onRestored}
      onPreviewChange={setWebDavPreviewing} report={message => setFeedback(message ? { ok: true, message } : null)} />,
  };

  const tab = backupTabs.find(item => item.value === page)!;
  const footer = <div className="config-backup-footer setting-actions" role="group" aria-label="备份与迁移操作">
    {(prepared || fullPrepared) && <div className="setting-actions">
      <Button disabled={busy} onClick={() => showPage(page)}>返回</Button>
      <Button icon="refresh" disabled={busy} onClick={fullPrepared ? refreshFullPreview : refreshPreview}>重新核对</Button>
    </div>}
    {webDavPreviewing && <Button icon="refresh" type="reset" form={formId} disabled={busy}>重新选择或读取</Button>}
    <div className="setting-actions config-backup-confirm">
      <Button disabled={busy} onClick={() => changeOpen(false)}>关闭</Button>
      {fullPrepared ? (
        <Button variant="primary" loading={busy} onClick={applyFullRestore}>
          {fullPrepared.mode === "replace" ? "确认执行整机还原" : "确认执行安全合并"}
        </Button>
      ) : prepared ? (
        <Button variant="primary" loading={busy} disabled={!prepared.preview.additions.length} onClick={restore}>确认新增主机</Button>
      ) : !webDavPreviewing && (page !== "webdav" || isTauri()) && (
        <Button type="submit" form={formId} variant="primary" loading={busy}>{tab.submit}</Button>
      )}
    </div>
  </div>;

  return <Dialog
    open={open}
    activationKey={activationKey}
    modal={false}
    draggable
    className={previewing ? "config-backup-preview" : undefined}
    size="wide"
    onOpenChange={changeOpen}
    title="连接备份与迁移"
    dismissOnOutsidePointer={false}
    footer={footer}
  >
    {open && <Tabs className="config-backup-tabs" value={page} onValueChange={next => {
      if (next && !inFlight.current) showPage(next as BackupTabPage);
    }}>
      <Tabs.List aria-label="连接备份与迁移操作">
        {backupTabs.map(item => <Tabs.Trigger key={item.value} value={item.value} disabled={busy && page !== item.value}>
          {item.label}
        </Tabs.Trigger>)}
      </Tabs.List>
      {feedback && (
        <Notice className="config-backup-feedback" tone={feedback.ok ? "positive" : "danger"} announce>
          <div>{feedback.message}</div>
          {!!feedback.details?.length && (
            <ul className="full-backup-list">
              {feedback.details.map((line, index) => <li key={index}>{line}</li>)}
            </ul>
          )}
        </Notice>
      )}
      {backupTabs.map(item => (
        <Tabs.Content className="config-backup-panel" key={item.value} value={item.value} ref={page === item.value ? panel : undefined}>
          {page === item.value && content[page]}
        </Tabs.Content>
      ))}
    </Tabs>}
  </Dialog>;
}
