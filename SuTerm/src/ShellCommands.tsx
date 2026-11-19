import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Badge, Button, Checkbox, DropdownMenu, Notice, SelectField, TextArea, TextField } from "@mono-ui/core";
import { NativeDownload } from "./native-view-protocol";
import { NativeSecretField } from "./NativeSecretField";
import { commandApplies, exportCommands, importCommands, isSavedCommand, newSavedCommand, prepareCommand, searchCommands,
  type CommandParameter, type CommandRepositoryStore, type PreparedCommand, type SavedCommand } from "./command-storage";
import { searchCommandHistory, type CommandHistoryStore } from "./command-history";
import { shellKinds, type ShellCapability, type ShellIntegrationSnapshot, type ShellKind } from "./shell-integration";
import "./shell-commands.css";

export interface ShellCommandTarget {
  hostId: string;
  group: string;
  connectionId: string;
  channelId: string;
  attempt: string;
  connected: boolean;
  shell: ShellKind;
}
export interface CommandBroadcastTarget { sessionId: string; attempt: number; paneId?: string; generation?: string; label: string; shell: ShellKind; hostId: string; group: string }
export interface QuickCommandTarget {
  sessionId: string;
  attempt: number;
  paneId?: string;
  hostId: string;
  group: string;
}

export function QuickCommandsMenu({ repository, target, disabled, onSelect, onReturnFocus, onManage }: {
  repository: CommandRepositoryStore;
  target: QuickCommandTarget | null;
  disabled: boolean;
  onSelect(command: SavedCommand, target: QuickCommandTarget): boolean;
  onReturnFocus(target: QuickCommandTarget): void;
  onManage(): void;
}) {
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const openedTarget = useRef<QuickCommandTarget | null>(null);
  const returnTarget = useRef<QuickCommandTarget | null>(null);
  useEffect(() => { returnTarget.current = null; }, [disabled, target?.sessionId, target?.attempt, target?.paneId]);
  const commands = target && saved.status === "ready"
    ? saved.commands.filter(command => command.pinned && commandApplies(command, target))
    : [];
  const manage = { id: "manage", label: "管理命令", onSelect: onManage };
  const emptyLabel = !target ? "请选择已连接的 SSH 分屏"
    : saved.status !== "ready" ? "命令仓库不可用" : "没有适用的置顶指令";
  return <DropdownMenu
    trigger={<Button size="sm" variant="ghost" icon="code" disabled={disabled} onFocus={() => {
      const destination = returnTarget.current;
      returnTarget.current = null;
      if (destination) queueMicrotask(() => onReturnFocus(destination));
    }}>常用指令</Button>}
    onOpenChange={open => { if (open) { openedTarget.current = target; returnTarget.current = null; } }}
    items={commands.length ? [
      ...commands.map(command => ({ id: `command:${command.id}`, label: command.name, onSelect: () => {
        const destination = openedTarget.current;
        if (destination && onSelect(command, destination)) returnTarget.current = destination;
      } })),
      { id: "divider", type: "separator" },
      manage,
    ] : [{ id: "empty", label: emptyLabel, disabled: true, onSelect: () => {} }, manage]}
  />;
}

export interface ShellCommandsProps {
  target: ShellCommandTarget | null;
  repository: CommandRepositoryStore;
  history: CommandHistoryStore;
  integration?: ShellIntegrationSnapshot;
  capabilities?: readonly ShellCapability[];
  onIntegration(action: "detect" | "enable" | "disable" | "install" | "uninstall", shell: ShellKind, options?: { fullCommandCapture?: boolean }): Promise<string | void>;
  broadcastTargets?: CommandBroadcastTarget[];
  broadcastLabel?: string;
  quickFill?: { commandId: string; intent: string };
  onSend(command: PreparedCommand & { execute: boolean; sourceCommand?: SavedCommand; parameterValues?: Record<string, string>; broadcastTargets?: CommandBroadcastTarget[] }): Promise<void>;
}
const shellNames: Record<ShellKind, string> = { bash: "Bash", zsh: "Zsh", fish: "Fish", nushell: "Nushell", powershell: "PowerShell" };
const parseScope = (value: string) => [...new Set(value.split(/[\n,]/u).map(part => part.trim()).filter(Boolean))];

/** Execute this hook in the owner. The result contains registered display nodes. */
export function useShellCommandsView({ target, repository, history, integration, capabilities = [], broadcastTargets = [], broadcastLabel = "广播组", quickFill, onIntegration, onSend }: ShellCommandsProps): ReactNode {
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const historical = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const [tab, setTab] = useState<"commands" | "history" | "integration">("commands");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<SavedCommand | null>(null);
  const [sourceRaw, setSourceRaw] = useState<string | null>(null);
  const [parameterDraft, setParameterDraft] = useState<{ scope: string; values: Record<string, string> }>({ scope: "", values: {} });
  const [secretSerial, setSecretSerial] = useState(0);
  const [selectedShell, setShell] = useState<ShellKind>(target?.shell ?? "bash");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [importRaw, setImportRaw] = useState("");
  const [importMode, setImportMode] = useState<"reject" | "replace" | "copy">("reject");
  const [showImport, setShowImport] = useState(false);
  const [clearHistory, setClearHistory] = useState(false);
  const [toBroadcast, setToBroadcast] = useState(false);
  const [fullCommandCapture, setFullCommandCapture] = useState(false);
  const shell = quickFill ? target?.shell ?? "bash" : selectedShell;
  const activeCommandId = quickFill?.commandId ?? selectedId;
  const parameterScope = JSON.stringify([quickFill?.intent, target?.channelId, target?.attempt, shell, activeCommandId]);
  const values = parameterDraft.scope === parameterScope ? parameterDraft.values : {};
  function setParameter(name: string, value: string) {
    setParameterDraft(current => ({ scope: parameterScope, values: { ...(current.scope === parameterScope ? current.values : {}), [name]: value } }));
  }
  useEffect(() => { setParameterDraft({scope: "", values: {}}); setSecretSerial(value => value + 1); setClearHistory(false); setShell(target?.shell ?? "bash"); }, [target?.channelId, target?.attempt, target?.shell, selectedId]);
  useEffect(() => { setMessage(""); setParameterDraft({scope: "", values: {}}); }, [quickFill?.intent]);
  const selected = saved.commands.find(command => command.id === activeCommandId);
  const visibleCommands = tab === "commands" ? searchCommands(saved.commands, query, group) : [];
  const applicable = !target || !selected || commandApplies(selected, target);
  let preview = "", preparationError = "";
  try { if (selected) preview = prepareCommand(selected, values, shell).redactedText; }
  catch (error) { preparationError = error instanceof Error ? error.message : String(error); }
  const broadcastKey = JSON.stringify(broadcastTargets.map(item => [item.sessionId, item.attempt, item.paneId, item.generation, item.shell]));
  let broadcastPreviews: Array<{ label: string; text: string }> = [];
  const broadcast = !quickFill && toBroadcast;
  if (broadcast && selected) {
    try {
      if (!broadcastTargets.length) throw new Error("请先在终端增强中选择广播目标。");
      broadcastPreviews = broadcastTargets.map(item => {
        if (!commandApplies(selected, item)) throw new Error(`${item.label} 在此命令适用范围之外。`);
        return { label: item.label, text: prepareCommand(selected, values, item.shell).redactedText };
      });
    } catch (reason) { preparationError = String(reason); }
  }
  const sendIdentity = JSON.stringify([selected, shell, preview,
    broadcast ? broadcastKey : [target?.channelId, target?.attempt, integration?.binding.generation], broadcastPreviews]);
  const canSend = !!target?.connected && !!selected && applicable && !preparationError && !busy;
  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setMessage("");
    try { const result = await action(); if (typeof result === "string") setMessage(result); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  async function commit(commands: SavedCommand[], raw: string | null) {
    const result = await repository.save(commands, raw);
    if (!result.ok) throw new Error(result.message);
  }
  function edit(command?: SavedCommand) {
    if (draft) { setMessage("当前编辑稿已保留，请先保存或取消。 "); return; }
    setSourceRaw(saved.raw); setDraft(command ? structuredClone(command) : newSavedCommand()); setMessage("");
  }
  async function send(execute: boolean) {
    if (!target?.connected || !selected || !commandApplies(selected, target)) throw new Error("当前终端已断开或不在此命令适用范围内。");
    const prepared = prepareCommand(selected, values, shell);
    await onSend({ ...prepared, execute, sourceCommand: selected, parameterValues: { ...values }, ...(broadcast ? { broadcastTargets: [...broadcastTargets] } : {}) });
    setParameterDraft({scope: "", values: {}}); setSecretSerial(value => value + 1);
    setMessage(execute ? "已发送执行请求，执行结果由 Shell 事件报告。" : "已填入当前终端。 ");
  }
  function updateParameter(index: number, change: Partial<CommandParameter>) {
    if (draft) setDraft({ ...draft, parameters: draft.parameters.map((parameter, position) => position === index ? { ...parameter, ...change } : parameter) });
  }
  const sendPreview = selected && <section className="shell-command-send" aria-label="参数与命令预览">
    <h3>{selected.name}</h3>
    {selected.description && <p>{selected.description}</p>}
    {!quickFill && <SelectField label="目标 Shell" value={shell} onValueChange={value => { setShell(value as ShellKind); setParameterDraft({scope: "", values: {}}); setSecretSerial(serial => serial + 1); }} options={shellKinds.map(value => ({ value, label: shellNames[value] }))} />}
    {selected.parameters.map(parameter => parameter.kind === "choice" ? <SelectField key={parameter.name} label={parameter.label} value={values[parameter.name] ?? parameter.defaultValue ?? ""} onValueChange={value => setParameter(parameter.name, value)}
      options={[{ value: "", label: "请选择", disabled: true }, ...parameter.choices!.map(value => ({ value, label: value }))]} />
      : parameter.kind === "secret" ? <NativeSecretField key={parameter.name} label={parameter.label} name={`${parameterScope}-${secretSerial}-${parameter.name}`} disabled={busy} onValueChange={value => setParameter(parameter.name, value)} />
        : <TextField key={parameter.name} label={parameter.label} value={values[parameter.name] ?? parameter.defaultValue ?? ""} maxLength={16_384} onChange={event => setParameter(parameter.name, event.target.value)} />)}
    {!quickFill && <Checkbox label={`发送至 ${broadcastLabel}（${broadcastTargets.length} 个目标）`} checked={toBroadcast} disabled={!broadcastTargets.length}
      onCheckedChange={value => setToBroadcast(value === true)} />}
    {broadcastPreviews.map(item => <div key={item.label}><strong>{item.label}</strong><pre>{item.text}</pre></div>)}
    {preparationError ? <Notice tone="warning">{preparationError}</Notice> : <pre aria-label="脱敏命令预览">{preview}</pre>}
    {!applicable && <Notice tone="warning">当前主机在此命令的适用范围之外。</Notice>}
    <div className="shell-command-toolbar">
      <Button key={`fill-${sendIdentity}`} disabled={!canSend} onClick={() => void run(() => send(false))}>填入终端</Button>
      {!quickFill && <Button key={`execute-${sendIdentity}`} variant="secondary" disabled={!canSend} onClick={() => void run(() => send(true))}>执行命令</Button>}
    </div>
    {selected.parameters.some(parameter => parameter.kind === "secret") && <p>Secret 仅临时驻留，应用命令历史使用占位符。远端回显、录制输出与 Shell 自身历史可能包含原值。</p>}
  </section>;
  if (quickFill) return <div className="shell-commands" data-shell-commands>
    {message && <Notice tone="warning">{message}</Notice>}
    {!target?.connected && <Notice tone="warning">原 SSH 分屏已变化，请关闭后重新选择指令。</Notice>}
    {sendPreview ?? <Notice tone="warning">此指令已从仓库移除。</Notice>}
  </div>;
  return <div className="shell-commands" data-shell-commands>
    <div className="shell-command-toolbar" role="tablist" aria-label="命令工具">
      {(["commands", "history", "integration"] as const).map(value => <Button key={value} size="sm" variant={tab === value ? "secondary" : "ghost"}
        role="tab" aria-selected={tab === value} onClick={() => { setTab(value); setQuery(""); }}>{value === "commands" ? "命令仓库" : value === "history" ? "执行历史" : "Shell 集成"}</Button>)}
    </div>
    {message && <Notice tone="warning">{message}</Notice>}
    {tab === "commands" && <>
      {saved.message && <Notice tone="warning">{saved.message}{saved.raw !== null && <NativeDownload text={saved.raw} fileName="suterm-commands-original.json" label="导出仓库原文" />}</Notice>}
      <div className="shell-command-library-bar">
        <div className="shell-command-filters">
          <TextField label="搜索命令" value={query} onChange={event => setQuery(event.target.value)} />
          <SelectField label="命令分组" value={group} onValueChange={setGroup} options={[{ value: "", label: "全部分组" }, ...[...new Set(saved.commands.map(command => command.group).filter(Boolean))].map(value => ({ value, label: value }))]} />
        </div>
        <div className="shell-command-toolbar" role="group" aria-label="命令仓库操作">
          <Button size="sm" disabled={busy || saved.status !== "ready"} onClick={() => edit()}>新建命令</Button>
          <Button size="sm" variant="secondary" disabled={busy || !!draft} onClick={() => repository.reload()}>重新读取</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setShowImport(value => !value)}>导入</Button>
          <NativeDownload text={exportCommands(saved.commands)} fileName="suterm-commands.json" label="导出命令" />
        </div>
      </div>
      {showImport && <section aria-label="导入命令">
        <TextArea label="粘贴版本化命令 JSON" value={importRaw} maxLength={8 * 1024 * 1024} rows={6} onChange={event => setImportRaw(event.target.value)} />
        <SelectField label="相同 ID 的处理" value={importMode} disabled={saved.status !== "ready"} onValueChange={value => setImportMode(value as typeof importMode)} options={[{ value: "reject", label: "发现冲突时停止" }, { value: "replace", label: "替换同 ID 命令" }, { value: "copy", label: "另存副本" }]} />
        <Button disabled={busy || saved.status === "unavailable" || !importRaw || !!draft} onClick={() => void run(async () => {
          if (saved.status === "invalid" && saved.raw !== null) { const result = await repository.repair(importRaw, saved.raw); if (!result.ok) throw new Error(result.message); setMessage(result.message); }
          else await commit(importCommands(saved.commands, importRaw, importMode), saved.raw);
          setImportRaw(""); setShowImport(false);
        })}>{saved.status === "invalid" ? "备份原文并恢复仓库" : "合并并保存导入"}</Button>
      </section>}
      {draft && <form aria-label="命令编辑" className="shell-command-editor" onSubmit={event => { event.preventDefault(); void run(async () => {
        const candidate = { ...draft, name: draft.name.trim() };
        if (!isSavedCommand(candidate)) throw new Error("请核对名称、参数名称、选项及适用范围，secret 参数不能有默认值。 ");
        await commit([...saved.commands.filter(command => command.id !== candidate.id), candidate], sourceRaw);
        setDraft(null); setSelectedId(candidate.id);
      }); }}>
        {sourceRaw !== saved.raw && <Notice tone="warning">仓库已在其他窗口改变，当前草稿已保留。保存将报告冲突，请保留草稿并核对最新仓库。</Notice>}
        <TextField label="命令名称" value={draft.name} maxLength={256} onChange={event => setDraft({ ...draft, name: event.target.value })} />
        <TextField label="分组" value={draft.group} maxLength={256} onChange={event => setDraft({ ...draft, group: event.target.value })} />
        <TextField label="说明" value={draft.description} maxLength={4_096} onChange={event => setDraft({ ...draft, description: event.target.value })} />
        <TextArea label="多行命令模板" value={draft.template} rows={6} maxLength={65_536} spellCheck={false} onChange={event => setDraft({ ...draft, template: event.target.value })} />
        <p>参数使用 {"{{name}}"}，放在引号外作为完整参数，发送时按目标 Shell 转义。</p>
        <TextField label="适用主机 ID，逗号分隔，留空覆盖全部" value={draft.hostIds.join(",")} onChange={event => setDraft({ ...draft, hostIds: parseScope(event.target.value) })} />
        <TextField label="适用主机分组，逗号分隔" value={draft.hostGroups.join(",")} onChange={event => setDraft({ ...draft, hostGroups: parseScope(event.target.value) })} />
        <Checkbox label="置顶" checked={draft.pinned} onCheckedChange={value => setDraft({ ...draft, pinned: value === true })} />
        {draft.parameters.map((parameter, index) => <fieldset key={index} className="shell-command-parameter"><legend>{`参数 ${index + 1}`}</legend>
          <TextField label="参数名" value={parameter.name} maxLength={64} onChange={event => updateParameter(index, { name: event.target.value })} />
          <TextField label="显示名称" value={parameter.label} maxLength={256} onChange={event => updateParameter(index, { label: event.target.value })} />
          <SelectField label="参数类型" value={parameter.kind} onValueChange={value => updateParameter(index, { kind: value as CommandParameter["kind"], choices: value === "choice" ? ["选项"] : undefined, defaultValue: undefined })} options={[{ value: "text", label: "文本" }, { value: "choice", label: "选项" }, { value: "secret", label: "Secret" }]} />
          {parameter.kind === "choice" && <TextArea label="选项，每行一项" value={parameter.choices?.join("\n") ?? ""} rows={3} onChange={event => updateParameter(index, { choices: event.target.value.split("\n") })} />}
          {parameter.kind !== "secret" && <TextField label="默认值" value={parameter.defaultValue ?? ""} onChange={event => updateParameter(index, { defaultValue: event.target.value || undefined })} />}
          <Checkbox label="必填" checked={parameter.required} onCheckedChange={value => updateParameter(index, { required: value === true })} />
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft({ ...draft, parameters: draft.parameters.filter((_, position) => position !== index) })}>移除此参数</Button>
        </fieldset>)}
        <div className="shell-command-toolbar"><Button type="button" size="sm" variant="secondary" disabled={draft.parameters.length >= 64} onClick={() => setDraft({ ...draft, parameters: [...draft.parameters, { name: `arg${draft.parameters.length + 1}`, label: "参数", kind: "text", required: true }] })}>添加参数</Button>
          <Button type="submit" disabled={busy}>保存命令</Button><Button type="button" variant="secondary" disabled={busy} onClick={() => setDraft(null)}>取消编辑</Button></div>
      </form>}
      <div className="shell-command-workspace">
        <div className="shell-command-list" aria-label="已保存命令">
          {visibleCommands.length === 0 && <p className="shell-command-empty" role="status">没有匹配的命令。</p>}
          {visibleCommands.map(command => <section key={command.id} className="shell-command-item" data-selected={selectedId === command.id}>
            <div className="shell-command-toolbar shell-command-item-heading"><Button size="sm" variant={selectedId === command.id ? "secondary" : "ghost"} aria-pressed={selectedId === command.id} onClick={() => setSelectedId(command.id)}><span className="shell-command-title">{command.name}</span></Button>{command.pinned && <Badge>置顶</Badge>}{command.group && <span>{command.group}</span>}{target && !commandApplies(command, target) && <Badge>范围外</Badge>}</div>
            {command.description && <p>{command.description}</p>}<pre className="shell-command-summary">{command.template}</pre>
            <div className="shell-command-toolbar"><Button size="sm" variant="ghost" disabled={busy || saved.status !== "ready"} onClick={() => edit(command)}>编辑</Button>
              <Button size="sm" variant="ghost" disabled={busy || !!draft || saved.status !== "ready"} onClick={() => void run(() => commit(saved.commands.map(item => item.id === command.id ? { ...item, pinned: !item.pinned } : item), saved.raw))}>{command.pinned ? "取消置顶" : "置顶"}</Button>
              <Button size="sm" variant="ghost" disabled={busy || !!draft || saved.status !== "ready"} onClick={() => void run(async () => { await commit(saved.commands.filter(item => item.id !== command.id), saved.raw); if (selectedId === command.id) setSelectedId(""); })}>删除</Button></div>
          </section>)}
        </div>
        {sendPreview ?? (visibleCommands.length > 0 && <p className="shell-command-empty">选择命令以查看参数和预览。</p>)}
      </div>
    </>}
    {tab === "history" && <>
      {!target && <Notice tone="warning">请选择终端连接后查看对应执行历史。</Notice>}
      {historical.message && <Notice tone="warning">{historical.message}{historical.raw !== null && historical.status === "invalid" && <NativeDownload text={historical.raw} fileName="suterm-command-history-original.json" label="导出历史原文" />}</Notice>}
      {target && <><Checkbox label="为当前连接持久保存历史" checked={historical.persistentConnections.includes(target.connectionId)} disabled={busy || historical.status !== "ready"} onCheckedChange={value => void run(async () => { if (!await history.setPersistent(target.connectionId, value === true)) throw new Error(history.getSnapshot().message); })} />
        <p>默认仅保存本次运行。持久历史每连接最多 10,000 条，全局 20 MiB，保留 30 天，容量优先清理。</p>
        {!integration?.ready && <Notice tone="warning">当前会话尚无 Shell 执行事件。开启集成后可记录真实已执行命令。</Notice>}
        <TextField label="搜索当前连接历史" value={query} onChange={event => setQuery(event.target.value)} />
        <div className="shell-command-toolbar"><Button variant="secondary" disabled={busy} onClick={() => history.reload()}>重新读取历史</Button><Button variant="ghost" disabled={busy} onClick={() => setClearHistory(true)}>清空此连接历史</Button></div>
        {clearHistory && <Notice tone="warning">清空当前连接的应用历史。<Button disabled={busy} onClick={() => void run(async () => { if (!await history.remove(target.connectionId)) throw new Error(history.getSnapshot().message); setClearHistory(false); })}>确认清空</Button><Button variant="secondary" onClick={() => setClearHistory(false)}>取消</Button></Notice>}
        <div className="shell-command-list">{searchCommandHistory(historical.records, target.connectionId, query).slice(0, 200).map(record => <section className="shell-command-item" key={record.id}><pre>{record.command}</pre><p>{new Date(record.startedAt).toLocaleString()} · {record.cwd} · {record.finishedAt === null ? "尚未取得退出结果" : `退出码 ${record.exitCode ?? "未知"}`}{record.redacted ? " · 已脱敏" : ""}</p>
          <div className="shell-command-toolbar"><Button size="sm" disabled={busy || !target.connected || record.redacted || record.textAvailable === false} onClick={() => void run(() => onSend({ text: record.command, redactedText: record.command, secretValues: [], execute: false }))}>填入终端</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => { if (!await history.remove(target.connectionId, record.id)) throw new Error(history.getSnapshot().message); })}>删除此条</Button></div></section>)}</div>
        {searchCommandHistory(historical.records, target.connectionId, query).length > 200 && <p>已显示最近 200 条，请使用搜索缩小结果。</p>}
      </>}
    </>}
    {tab === "integration" && <>
      <SelectField label="当前会话 Shell" value={shell} onValueChange={value => setShell(value as ShellKind)} options={shellKinds.map(value => ({ value, label: shellNames[value] }))} />
      <p role="status">{integration?.ready ? `集成已就绪 · ${integration.shell} · ${integration.cwd}` : "当前会话尚未报告 Shell 集成就绪"}</p>
      {shell === "bash" && <Checkbox label="完整采集 Bash 命令，当前会话临时启用 Shell 历史并暂停历史过滤" checked={fullCommandCapture} onCheckedChange={value => setFullCommandCapture(value === true)} />}
      <div className="shell-command-toolbar">{(["detect", "enable", "disable", "install", "uninstall"] as const).map(action => <Button key={action} variant={action === "enable" ? "primary" : "secondary"} disabled={busy || !target?.connected} onClick={() => void run(() => onIntegration(action, shell, { fullCommandCapture: shell === "bash" && fullCommandCapture }))}>{({ detect: "检测能力", enable: "开启当前会话", disable: "停用当前会话", install: "用户级安装 / 升级", uninstall: "用户级卸载" })[action]}</Button>)}</div>
      {capabilities.map(capability => <p key={capability.shell}>{shellNames[capability.shell]} · {capability.available ? capability.version : capability.reason}</p>)}
      <p>当前会话显式开启。用户级安装会备份远端原配置，以版本标记保护升级和卸载。Unix 安装需要 Python 3，配置路径限定在当前账户主目录。</p>
      <p>Bash 默认保留原历史策略，受过滤命令显示文本不可用。勾选完整采集后会临时启用 Shell 历史、暂停 HISTCONTROL / HISTIGNORE 过滤，停用后恢复原设置。原 prompt hooks 继续运行。</p>
      <p>cwd 和命令事件仅关联原主机、channel 与连接尝试。目录跟随通过 SFTP 的显式开关启用。</p>
    </>}
  </div>;
}

export function ShellCommands(props: ShellCommandsProps) { return useShellCommandsView(props); }
