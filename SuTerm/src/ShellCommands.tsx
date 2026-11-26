import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from "react";
import { Badge, Button, Checkbox, IconButton, Notice, SearchField, SelectField, TextArea, TextField } from "@sukit/primitives";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { SquareTerminal } from "lucide-react";
import { NativeDownload } from "./native-view-protocol";
import { NativeSecretField } from "./NativeSecretField";
import { ShellCommandCard, ShellCommandEditorDialog, ShellCommandFillButton, ShellCommandLibrary, ShellCommandList } from "./ShellCommandLibrary";
import { commandApplies, exportCommands, importCommands, isSavedCommand, newSavedCommand, prepareCommand, prepareQuickCommand, reorderVisibleCommands, searchCommands, sortCommands,
  type CommandDropPosition, type CommandParameter, type CommandRepositoryStore, type CommandSortOrder, type PreparedCommand, type SavedCommand } from "./command-storage";
import { searchCommandHistory, type CommandHistoryStore } from "./command-history";
import { shellKinds, shellKindLabels, type ShellIntegrationSnapshot, type ShellKind } from "./shell-integration";
import { UnavailableTerminalAction } from "./TerminalToolbarTooltip";
import { SuTermTooltip, SuTermTooltipMenu } from "./SuTermTooltip";
import "./shell-commands.css";

export const commandSortOptions: ReadonlyArray<[CommandSortOrder, string]> = [
  ["manual", "手动排序"],
  ["name-asc", "名称（升序）"],
  ["name-desc", "名称（降序）"],
  ["added-newest", "加入时间（最新优先）"],
  ["added-oldest", "加入时间（最早优先）"],
  ["group", "分组"],
];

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

export function QuickCommandsMenu({ repository, target, disabled, workbenchInert, onSelect, onReturnFocus }: {
  repository: CommandRepositoryStore;
  target: QuickCommandTarget | null;
  disabled: boolean;
  workbenchInert: boolean;
  onSelect(command: SavedCommand, target: QuickCommandTarget): boolean;
  onReturnFocus(target: QuickCommandTarget): void;
}) {
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const sortOrder = useSyncExternalStore(repository.subscribe, repository.getSortOrder);
  const [opening, setOpening] = useState<{ target: QuickCommandTarget | null } | null>(null);
  const labelPrefix = useId();
  const returnTarget = useRef<QuickCommandTarget | null>(null);
  const returningFocus = useRef(false);
  const enterItem = useRef<HTMLDivElement | null>(null);
  const blocked = disabled || workbenchInert;
  const openedTarget = opening?.target ?? null;
  const menuOpen = opening !== null && !blocked && openedTarget?.sessionId === target?.sessionId
    && openedTarget?.attempt === target?.attempt && openedTarget?.paneId === target?.paneId
    && openedTarget?.hostId === target?.hostId && openedTarget?.group === target?.group;
  useEffect(() => { returnTarget.current = null; }, [blocked, target?.sessionId, target?.attempt, target?.paneId, target?.hostId, target?.group]);
  useEffect(() => {
    if (!menuOpen) { setOpening(null); return; }
    function clearEnter() { enterItem.current = null; }
    window.addEventListener("blur", clearEnter);
    return () => { window.removeEventListener("blur", clearEnter); clearEnter(); };
  }, [menuOpen]);
  const commands = menuOpen && openedTarget && saved.status === "ready"
    ? sortCommands(saved.commands.filter(command => command.pinned && commandApplies(command, openedTarget)), sortOrder)
    : [];
  const sections: Array<{ key: string; group: string; commands: SavedCommand[] }> = [];
  // A group can reappear later in name or date order. Keep every command in its sorted position.
  for (const command of commands) {
    const group = command.group.trim();
    const section = sections.at(-1);
    if (section?.group === group) section.commands.push(command);
    else sections.push({ key: command.id, group, commands: [command] });
  }
  const emptyLabel = !target ? "请选择已连接的 SSH 分屏"
    : saved.status !== "ready" ? "命令仓库不可用" : "没有适用的置顶指令";
  function armMenuEnter(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || event.target !== event.currentTarget) return;
    // Wait for release before returning focus to xterm, where Enter runs the command.
    event.preventDefault();
    if (!event.repeat && !event.nativeEvent.isComposing && event.keyCode !== 229
      && event.currentTarget.ownerDocument.activeElement === event.currentTarget) enterItem.current = event.currentTarget;
  }
  function releaseMenuEnter(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter") return;
    const item = enterItem.current;
    enterItem.current = null;
    if (item !== event.currentTarget || event.target !== item || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    item.click();
  }
  if (disabled && !workbenchInert) return <UnavailableTerminalAction icon={<SquareTerminal size={15} strokeWidth={1.75} />} label="快捷指令" reason="请先完成当前认证或确认" />;
  return <Menu.Root modal={false} open={menuOpen} onOpenChange={next => {
    if (next && blocked) return;
    if (next) returnTarget.current = null;
    setOpening(next ? { target } : null);
  }}>
    <SuTermTooltip disabled={menuOpen} content={target ? "快捷指令 · 填入置顶指令" : "快捷指令 · 连接 SSH 后可用"}>
      <Menu.Trigger asChild data-ui-popup-trigger="" onFocus={event => {
        if (returningFocus.current) event.preventDefault();
        const destination = returnTarget.current;
        returnTarget.current = null;
        if (destination) queueMicrotask(() => onReturnFocus(destination));
      }}>
        <IconButton size="sm" variant="secondary" icon={<SquareTerminal size={15} strokeWidth={1.75} />} label="快捷指令" />
      </Menu.Trigger>
    </SuTermTooltip>
    <Menu.Portal>
      <Menu.Content className="sk-menu-content sk-scroll" data-sk-menu-content="" data-sk-primitive="dropdown-menu"
        align="end" sideOffset={6} collisionPadding={12} loop onBlur={() => { enterItem.current = null; }} onCloseAutoFocus={event => {
          // Preserve a command preview's own opening focus.
          if (document.activeElement?.closest(':is([role="dialog"], [role="alertdialog"])[data-state="open"]')) {
            event.preventDefault();
            return;
          }
          returningFocus.current = true;
          queueMicrotask(() => { returningFocus.current = false; });
        }}>
        {sections.map((section, index) => {
          const labelId = `${labelPrefix}-${index}`;
          return <Menu.Group key={section.key} aria-labelledby={labelId} className="quick-command-group">
            <Menu.Label id={labelId} className="quick-command-group-label">{section.group || "未分组"}</Menu.Label>
            {section.commands.map(command => <Menu.Item key={command.id} className="sk-menu-item"
              onKeyDown={armMenuEnter} onKeyUp={releaseMenuEnter} onSelect={() => {
                if (menuOpen && openedTarget && onSelect(command, openedTarget)) returnTarget.current = openedTarget;
              }}><span>{command.name}</span></Menu.Item>)}
          </Menu.Group>;
        })}
        {!sections.length && <Menu.Item className="sk-menu-item" disabled><span>{emptyLabel}</span></Menu.Item>}
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>;
}

export interface ShellCommandsProps {
  target: ShellCommandTarget | null;
  repository: CommandRepositoryStore;
  history: CommandHistoryStore;
  integration?: ShellIntegrationSnapshot;
  shellHookInstalled?: boolean;
  onOpenEnhancements?: () => void;
  broadcastTargets?: CommandBroadcastTarget[];
  broadcastLabel?: string;
  libraryVisible?: boolean;
  quickFill?: { command: SavedCommand; intent: string };
  onSend(command: PreparedCommand & { execute: boolean; sourceCommand?: SavedCommand; parameterValues?: Record<string, string>; broadcastTargets?: CommandBroadcastTarget[] }): Promise<void>;
}
const parseScope = (value: string) => [...new Set(value.split(/[\n,]/u).map(part => part.trim()).filter(Boolean))];

/** Execute this hook in the owner. The result contains registered display nodes. */
export function useShellCommandsView({ target, repository, history, integration, shellHookInstalled, onOpenEnhancements, broadcastTargets = [], broadcastLabel = "广播组", libraryVisible = true, quickFill, onSend }: ShellCommandsProps) {
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const sortOrder = useSyncExternalStore(repository.subscribe, repository.getSortOrder);
  const historical = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const [tab, setTab] = useState<"commands" | "history">("commands");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<SavedCommand | null>(null);
  const [editorOrigin, setEditorOrigin] = useState<"library" | "sidebar">("library");
  const editorTriggerRef = useRef<HTMLElement | null>(null);
  const newCommandBtnRef = useRef<HTMLButtonElement>(null);
  const editorOpen = libraryVisible && tab === "commands" && !quickFill && draft !== null && editorOrigin === "library";
  const [editingExisting, setEditingExisting] = useState(false);
  const [editorScope, setEditorScope] = useState({ hostIds: "", hostGroups: "" });
  const [sourceRaw, setSourceRaw] = useState<string | null>(null);
  const [parameterDraft, setParameterDraft] = useState<{ scope: string; values: Record<string, string> }>({ scope: "", values: {} });
  const [secretSerial, setSecretSerial] = useState(0);
  const hadActiveSurfaceOrSecretRef = useRef(false);
  const [selectedShell, setShell] = useState<ShellKind>(target?.shell ?? "bash");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [importRaw, setImportRaw] = useState("");
  const [importMode, setImportMode] = useState<"reject" | "replace" | "copy">("reject");
  const [showImport, setShowImport] = useState(false);
  const [clearHistory, setClearHistory] = useState(false);
  const [toBroadcast, setToBroadcast] = useState(false);
  const shell = quickFill ? target?.shell ?? "bash" : selectedShell;
  const activeCommandId = quickFill?.command.id ?? selectedId;
  const surfaceActive = Boolean(libraryVisible || quickFill || draft);
  const parameterScope = surfaceActive ? JSON.stringify([quickFill?.intent, target?.hostId, target?.channelId, target?.attempt, shell, activeCommandId]) : "";
  const values = parameterDraft.scope === parameterScope ? parameterDraft.values : {};
  function setParameter(name: string, value: string) {
    hadActiveSurfaceOrSecretRef.current = true;
    setParameterDraft(current => ({ scope: parameterScope, values: { ...(current.scope === parameterScope ? current.values : {}), [name]: value } }));
  }
  useEffect(() => {
    if (surfaceActive) {
      hadActiveSurfaceOrSecretRef.current = true;
      return;
    }
    if (!hadActiveSurfaceOrSecretRef.current) return;
    hadActiveSurfaceOrSecretRef.current = false;
    setParameterDraft(current => current.scope === "" && Object.keys(current.values).length === 0 ? current : { scope: "", values: {} });
    setSecretSerial(value => value + 1);
    setClearHistory(current => current ? false : current);
  }, [surfaceActive]);
  useEffect(() => {
    const nextShell = target?.shell ?? "bash";
    setParameterDraft(current => current.scope === "" && Object.keys(current.values).length === 0 ? current : { scope: "", values: {} });
    if (surfaceActive || selectedId || hadActiveSurfaceOrSecretRef.current) {
      hadActiveSurfaceOrSecretRef.current = surfaceActive;
      setSecretSerial(value => value + 1);
    }
    setClearHistory(current => current ? false : current);
    setShell(current => current === nextShell ? current : nextShell);
  }, [target?.hostId, target?.channelId, target?.attempt, target?.shell, selectedId]);
  useEffect(() => {
    setMessage(current => current === "" ? current : "");
    setParameterDraft(current => current.scope === "" && Object.keys(current.values).length === 0 ? current : { scope: "", values: {} });
  }, [quickFill?.intent]);
  const current = surfaceActive ? saved.commands.find(command => command.id === activeCommandId) : undefined;
  const selected = quickFill && (saved.status !== "ready" || current !== quickFill.command) ? undefined : current;
  const visibleCommands = useMemo(() => surfaceActive && tab === "commands" ? searchCommands(saved.commands, query, group, sortOrder) : [],
    [surfaceActive, saved.commands, tab, query, group, sortOrder]);
  // A drop may only apply to the repository and visual order where the gesture began.
  const reorderScope = useMemo(() => surfaceActive ? crypto.randomUUID() : "", [surfaceActive, visibleCommands]);
  const historyReady = Boolean(shellHookInstalled && integration?.ready);
  const showHistory = tab === "history" && !!target && (historyReady || historical.status !== "ready"
    || historical.records.some(record => record.connectionId === target.connectionId));
  const matchingHistory = showHistory ? searchCommandHistory(historical.records, target.connectionId, query) : [];
  const applicable = !target || !selected || commandApplies(selected, target);
  const prepare = quickFill ? prepareQuickCommand : prepareCommand;
  let preview = "", preparationError = "";
  try { if (selected) preview = prepare(selected, values, shell).redactedText; }
  catch (error) { preparationError = error instanceof Error ? error.message : String(error); }
  const broadcastKey = JSON.stringify(broadcastTargets.map(item => [item.sessionId, item.attempt, item.paneId, item.generation, item.shell]));
  let broadcastPreviews: Array<{ label: string; text: string }> = [];
  const broadcast = !quickFill && toBroadcast;
  if (broadcast && selected) {
    try {
      if (!broadcastTargets.length) throw new Error("请先打开“广播输入”并选择广播目标。");
      broadcastPreviews = broadcastTargets.map(item => {
        if (!commandApplies(selected, item)) throw new Error(`${item.label} 在此命令适用范围之外。`);
        return { label: item.label, text: prepareCommand(selected, values, item.shell).redactedText };
      });
    } catch (reason) { preparationError = String(reason); }
  }
  const sendIdentity = JSON.stringify([quickFill?.intent, selected, shell, preview,
    broadcast ? broadcastKey : [target?.hostId, target?.channelId, target?.attempt, integration?.binding.generation], broadcastPreviews]);
  const canSend = !!target?.connected && !!selected && applicable && !preparationError && !busy;
  async function run(action: () => Promise<unknown>, duringEdit = false) {
    // A native background click may already be queued when the modal opens.
    if (busy || editorOpen && !duringEdit) return;
    setBusy(true); setMessage("");
    try { const result = await action(); if (typeof result === "string") setMessage(result); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  async function commit(commands: SavedCommand[], raw: string | null) {
    const result = await repository.save(commands, raw);
    if (!result.ok) throw new Error(result.message);
  }
  function reorder(sourceId: string, targetId: string, position: CommandDropPosition) {
    if (busy || editorOpen || !libraryVisible || saved.status !== "ready") return;
    const ids = new Set(visibleCommands.map(command => command.id));
    const next = reorderVisibleCommands(saved.commands, sortOrder, ids, sourceId, targetId, position);
    if (!next) return;
    return run(async () => {
      await commit(next, saved.raw);
      repository.setSortOrder("manual");
    });
  }
  function restoreLibraryFocus() {
    const targetEl = editorTriggerRef.current ?? newCommandBtnRef.current;
    editorTriggerRef.current = null;
    if (!targetEl) return;
    requestAnimationFrame(() => {
      if (targetEl.isConnected && !targetEl.matches(':disabled, [aria-disabled="true"]')) {
        targetEl.focus({ preventScroll: true });
      } else {
        newCommandBtnRef.current?.focus({ preventScroll: true });
      }
    });
  }
  function edit(command?: SavedCommand, origin: "library" | "sidebar" = "library", raw = saved.raw, defaultGroup?: string, triggerEl?: HTMLElement | null) {
    if (draft) { setMessage("当前编辑稿已保留，请先保存或取消。 "); return; }
    if (origin === "library") {
      editorTriggerRef.current = triggerEl ?? (typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null);
    }
    setEditingExisting(!!command);
    setEditorOrigin(origin);
    setEditorScope({ hostIds: command?.hostIds.join(", ") ?? "", hostGroups: command?.hostGroups.join(", ") ?? "" });
    setSourceRaw(raw);
    setDraft(command ? structuredClone(command) : { ...newSavedCommand(), group: defaultGroup ?? "" });
    setMessage("");
  }
  function cancelEdit() {
    if (busy) return;
    const wasLibrary = editorOrigin === "library";
    setDraft(null);
    setMessage("");
    if (wasLibrary) restoreLibraryFocus();
  }
  function openSidebarEditor(command?: SavedCommand, defaultGroup?: string): string | undefined {
    if (busy) return "请等待当前命令操作完成。";
    if (draft) {
      setEditorOrigin("sidebar");
      setMessage("当前编辑稿已保留，请先保存或取消。");
      return;
    }
    const latest = repository.getSnapshot();
    if (latest.status !== "ready") return latest.message || "命令仓库不可用。";
    if (command && !latest.commands.includes(command)) return "此指令已变化，请重新选择。";
    edit(command, "sidebar", latest.raw, defaultGroup);
  }
  function saveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    void run(async () => {
      const candidate = {
        ...draft, name: draft.name.trim(),
        hostIds: editorScope.hostIds === draft.hostIds.join(", ") ? draft.hostIds : parseScope(editorScope.hostIds),
        hostGroups: editorScope.hostGroups === draft.hostGroups.join(", ") ? draft.hostGroups : parseScope(editorScope.hostGroups),
      };
      if (!isSavedCommand(candidate)) throw new Error("请核对名称、参数名称、选项及适用范围，secret 参数不能有默认值。 ");
      const commands = editingExisting
        ? saved.commands.map(command => command.id === candidate.id ? candidate : command)
        : [...saved.commands, candidate];
      await commit(commands, sourceRaw);
      const wasLibrary = editorOrigin === "library";
      setDraft(null);
      setSelectedId(candidate.id);
      if (wasLibrary) restoreLibraryFocus();
    }, true);
  }
  function addParameter() {
    if (!draft) return;
    const parameter: CommandParameter = {
      name: `arg${draft.parameters.length + 1}`, label: "参数", kind: "text", required: true,
    };
    setDraft({ ...draft, parameters: [...draft.parameters, parameter] });
  }
  async function send(execute: boolean) {
    if (!target?.connected || !selected || !commandApplies(selected, target)) throw new Error("当前终端已断开或不在此命令适用范围内。");
    const prepared = prepare(selected, values, shell);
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
    {!quickFill && <SelectField label="目标 Shell" value={shell} onValueChange={value => { setShell(value as ShellKind); setParameterDraft({scope: "", values: {}}); setSecretSerial(serial => serial + 1); }} options={shellKinds.map(value => ({ value, label: shellKindLabels[value] }))} />}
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
      <ShellCommandFillButton key={`fill-${sendIdentity}`} disabled={!canSend} onClick={() => void run(() => send(false))} />
      {!quickFill && <Button key={`execute-${sendIdentity}`} variant="primary" disabled={!canSend} onClick={() => void run(() => send(true))}>执行命令</Button>}
    </div>
    {selected.parameters.some(parameter => parameter.kind === "secret") && <p>Secret 仅临时驻留，应用命令历史使用占位符。远端回显、录制输出与 Shell 自身历史可能包含原值。</p>}
  </section>;
  const editorTitle = editingExisting ? "编辑命令" : "新建命令";
  const editorFooter = <>
    <Button type="button" variant="secondary" disabled={busy} onClick={cancelEdit}>取消编辑</Button>
    <Button type="submit" variant="primary" form="shell-command-editor" disabled={busy}>保存命令</Button>
  </>;
  const editorContent = draft && <form id="shell-command-editor" aria-label="命令编辑" aria-disabled={busy} onSubmit={saveDraft}>
    <fieldset className="shell-command-editor" disabled={busy}>
      {message && <Notice tone="danger">{message}</Notice>}
      {sourceRaw !== saved.raw && <Notice tone="warning">仓库已在其他窗口改变，当前草稿已保留。保存将报告冲突，请保留草稿并核对最新仓库。</Notice>}
      <div className="shell-command-editor-fields">
        <TextField label="命令名称" placeholder="例如：查看磁盘空间" value={draft.name} maxLength={256} onChange={event => setDraft({ ...draft, name: event.target.value })} />
        <TextField label="分组" placeholder="例如：常用" value={draft.group} maxLength={256} onChange={event => setDraft({ ...draft, group: event.target.value })} />
      </div>
      <TextArea label="多行命令模板" placeholder="例如：df -h {{mount}}" value={draft.template} rows={6} maxLength={65_536} spellCheck={false} onChange={event => setDraft({ ...draft, template: event.target.value })} />
      <TextField label="说明（可选）" placeholder="补充用途或注意事项" value={draft.description} maxLength={4_096} onChange={event => setDraft({ ...draft, description: event.target.value })} />
      <Checkbox label="置顶" checked={draft.pinned} onCheckedChange={value => setDraft({ ...draft, pinned: value === true })} />
      <details className="shell-command-editor-options">
        <summary>参数与适用范围</summary>
        <div className="shell-command-editor-advanced">
          <TextField label="适用主机 ID" placeholder="逗号分隔" value={editorScope.hostIds}
            onChange={event => setEditorScope(current => ({ ...current, hostIds: event.target.value }))} />
          <TextField label="适用主机分组" placeholder="逗号分隔" value={editorScope.hostGroups}
            onChange={event => setEditorScope(current => ({ ...current, hostGroups: event.target.value }))} />
          <p>主机范围留空时适用全部主机。参数使用 {"{{name}}"}，放在引号外作为完整参数。</p>
          {draft.parameters.map((parameter, index) => <fieldset key={index} className="shell-command-parameter">
            <legend>参数 {index + 1}</legend>
            <TextField label="参数名" value={parameter.name} maxLength={64} onChange={event => updateParameter(index, { name: event.target.value })} />
            <TextField label="显示名称" value={parameter.label} maxLength={256} onChange={event => updateParameter(index, { label: event.target.value })} />
            <SelectField label="参数类型" value={parameter.kind}
              onValueChange={value => updateParameter(index, { kind: value as CommandParameter["kind"], choices: value === "choice" ? ["选项"] : undefined, defaultValue: undefined })}
              options={[{ value: "text", label: "文本" }, { value: "choice", label: "选项" }, { value: "secret", label: "Secret" }]} />
            {parameter.kind === "choice" && <TextArea label="选项，每行一项" value={parameter.choices?.join("\n") ?? ""} rows={3}
              onChange={event => updateParameter(index, { choices: event.target.value.split("\n") })} />}
            {parameter.kind !== "secret" && <TextField label="默认值" value={parameter.defaultValue ?? ""}
              onChange={event => updateParameter(index, { defaultValue: event.target.value || undefined })} />}
            <div className="shell-command-parameter-footer">
              <Checkbox label="必填" checked={parameter.required} onCheckedChange={value => updateParameter(index, { required: value === true })} />
              <Button type="button" size="sm" variant="ghost" data-danger="true" onClick={() => setDraft({ ...draft, parameters: draft.parameters.filter((_, position) => position !== index) })}>移除此参数</Button>
            </div>
          </fieldset>)}
          <div className="shell-command-toolbar">
            <Button type="button" size="sm" variant="secondary" disabled={draft.parameters.length >= 64} onClick={addParameter}>添加参数</Button>
          </div>
        </div>
      </details>
    </fieldset>
  </form>;
  const sidebarEditor = draft && editorOrigin === "sidebar"
    ? { id: draft.id, title: editorTitle, content: editorContent, footer: editorFooter, busy, close: cancelEdit }
    : null;
  if (!surfaceActive) {
    return { content: null, sidebarEditor, openSidebarEditor };
  }
  const content = quickFill ? <div className="shell-commands" data-shell-commands>
    {message && <Notice tone="warning">{message}</Notice>}
    {!target?.connected && <Notice tone="warning">原 SSH 分屏已变化，请关闭后重新选择指令。</Notice>}
    {sendPreview ?? <Notice tone="warning">{saved.status !== "ready" ? "命令仓库不可用。"
      : current ? "此指令已变化，请关闭后重新选择。" : "此指令已从仓库移除。"}</Notice>}
  </div> : !sidebarEditor && <ShellCommandLibrary onClick={tab === "commands" && selectedId && !editorOpen ? () => { setSelectedId(""); setToBroadcast(false); } : undefined}>
    <div className="shell-command-header">
      <div className="shell-command-toolbar shell-command-tabs" role="tablist" aria-label="命令工具">
        {(["commands", "history"] as const).map(value => <Button key={value} size="sm" variant={tab === value ? "secondary" : "ghost"}
          role="tab" aria-selected={tab === value} onClick={() => { if (!editorOpen) { setTab(value); setQuery(""); } }}>{value === "commands" ? "常用指令" : "执行历史"}</Button>)}
      </div>
      {tab === "commands" && <div className="shell-command-search">
        <SearchField label="搜索命令" hideLabel placeholder="搜索命令" value={query}
          onValueChange={value => { if (!editorOpen) setQuery(value); }} />
      </div>}
    </div>
    {message && !draft && <Notice tone="warning">{message}</Notice>}
    {tab === "commands" && <>
      {saved.message && <Notice tone="warning">{saved.message}{saved.raw !== null && <NativeDownload text={saved.raw} fileName="suterm-commands-original.json" label="导出仓库原文" />}</Notice>}
      <div className="shell-command-library-bar">
        <div className="shell-command-group-filter">
          <SelectField size="sm" label="命令分组" hideLabel value={group} onValueChange={value => { if (!editorOpen) setGroup(value); }}
            options={[{ value: "", label: "全部分组" }, ...[...new Set(saved.commands.map(command => command.group).filter(Boolean))].map(value => ({ value, label: value }))]} />
        </div>
        <div className="shell-command-toolbar" role="group" aria-label="命令仓库操作">
          <SuTermTooltipMenu tooltip="命令排序" trigger={<IconButton size="sm" variant="ghost" icon="arrow-down" label="命令排序" />}
            items={commandSortOptions.map(([order, label]) => ({
              id: order, label, icon: sortOrder === order ? "check" : undefined, onSelect: () => { if (!editorOpen) repository.setSortOrder(order); },
            }))} />
          <SuTermTooltip content="新建命令"><IconButton ref={newCommandBtnRef} size="sm" variant="ghost" icon="plus" label="新建命令"
            disabled={busy || saved.status !== "ready"} onClick={event => edit(undefined, "library", saved.raw, undefined, event.currentTarget)} /></SuTermTooltip>
          <SuTermTooltip content="重新读取"><IconButton size="sm" variant="ghost" icon="refresh" label="重新读取"
            disabled={busy} onClick={() => { if (!editorOpen) repository.reload(); }} /></SuTermTooltip>
          <SuTermTooltip content="导入命令"><IconButton size="sm" variant="ghost" icon="folder" label="导入命令"
            disabled={busy} aria-expanded={showImport} onClick={() => { if (!editorOpen) setShowImport(value => !value); }} /></SuTermTooltip>
          <NativeDownload text={exportCommands(saved.commands)} fileName="suterm-commands.json" label="导出命令" iconOnly />
        </div>
      </div>
      {showImport && <section aria-label="导入命令">
        <TextArea label="粘贴版本化命令 JSON" value={importRaw} maxLength={8 * 1024 * 1024} rows={6} onChange={event => setImportRaw(event.target.value)} />
        <SelectField label="相同 ID 的处理" value={importMode} disabled={saved.status !== "ready"} onValueChange={value => setImportMode(value as typeof importMode)} options={[{ value: "reject", label: "发现冲突时停止" }, { value: "replace", label: "替换同 ID 命令" }, { value: "copy", label: "另存副本" }]} />
        <Button disabled={busy || saved.status === "unavailable" || !importRaw} onClick={() => void run(async () => {
          if (saved.status === "invalid" && saved.raw !== null) { const result = await repository.repair(importRaw, saved.raw); if (!result.ok) throw new Error(result.message); setMessage(result.message); }
          else await commit(importCommands(saved.commands, importRaw, importMode), saved.raw);
          setImportRaw(""); setShowImport(false);
        })}>{saved.status === "invalid" ? "备份原文并恢复仓库" : "合并并保存导入"}</Button>
      </section>}
      <ShellCommandEditorDialog open={editorOpen} title={editorTitle} footer={editorFooter}
        onOpenChange={open => { if (!open && editorOpen) cancelEdit(); }}>
        {editorContent}
      </ShellCommandEditorDialog>
      <div className="shell-command-workspace" data-shell-command-background>
        <ShellCommandList data-reorder-scope={reorderScope} data-reorder-disabled={busy || editorOpen || saved.status !== "ready"} onReorder={reorder}>
          {visibleCommands.length === 0 && <p className="shell-command-empty" role="status">没有匹配的命令。</p>}
          {visibleCommands.map(command => <ShellCommandCard key={command.id} data-selected={selectedId === command.id}
            data-command-id={command.id} data-command-name={command.name} data-command-pinned={command.pinned}
            onClick={() => { if (!editorOpen) setSelectedId(command.id); }}>
            <div className="shell-command-toolbar shell-command-item-heading"><Button size="sm" variant="ghost" treatment="text" data-shell-command-select aria-pressed={selectedId === command.id}><span className="shell-command-title">{command.name}</span></Button>{command.pinned && <Badge>置顶</Badge>}{command.group && <span>{command.group}</span>}{target && !commandApplies(command, target) && <Badge>范围外</Badge>}</div>
            {command.description && <p>{command.description}</p>}<pre className="shell-command-summary">{command.template}</pre>
            <div className="shell-command-toolbar shell-command-card-actions"><Button size="sm" variant="ghost" disabled={busy || saved.status !== "ready"} onClick={() => edit(command)}>编辑</Button>
              <Button size="sm" variant="ghost" disabled={busy || saved.status !== "ready"} onClick={() => void run(() => commit(saved.commands.map(item => item.id === command.id ? { ...item, pinned: !item.pinned } : item), saved.raw))}>{command.pinned ? "取消置顶" : "置顶"}</Button>
              <Button size="sm" variant="ghost" data-danger="true" disabled={busy || saved.status !== "ready"} onClick={() => void run(async () => { await commit(saved.commands.filter(item => item.id !== command.id), saved.raw); if (selectedId === command.id) setSelectedId(""); })}>删除</Button></div>
          </ShellCommandCard>)}
        </ShellCommandList>
        {sendPreview ?? (visibleCommands.length > 0 && <p className="shell-command-empty">选择命令以查看参数和预览。</p>)}
      </div>
    </>}
    {tab === "history" && <>
      {!target && <Notice tone="warning">请选择终端连接后查看对应执行历史。</Notice>}
      {historical.message && <Notice tone="warning">{historical.message}{historical.raw !== null && historical.status === "invalid" && <NativeDownload text={historical.raw} fileName="suterm-command-history-original.json" label="导出历史原文" />}</Notice>}
      {target && !historyReady && <Notice tone="info"><div className="shell-command-toolbar">
        {!target.connected ? "终端未连接，暂时无法记录新命令。"
          : !onOpenEnhancements ? "命令历史适用于开启终端增强的 SSH 终端。"
          : !shellHookInstalled ? "开启终端增强后可记录当前 SSH 终端执行的命令。"
          : !integration || integration.timedOut ? "终端增强未收到 Shell 响应。" : "终端增强正在等待 Shell 响应。"}
        {onOpenEnhancements && <Button size="sm" variant="secondary" onClick={onOpenEnhancements}>开启终端增强</Button>}
      </div></Notice>}
      {target && showHistory && <><Checkbox label="为当前连接持久保存历史" checked={historical.persistentConnections.includes(target.connectionId)} disabled={busy || historical.status !== "ready"} onCheckedChange={value => void run(async () => { if (!await history.setPersistent(target.connectionId, value === true)) throw new Error(history.getSnapshot().message); })} />
        <TextField label="搜索当前连接历史" value={query} onChange={event => setQuery(event.target.value)} />
        <div className="shell-command-toolbar"><Button variant="secondary" disabled={busy} onClick={() => history.reload()}>重新读取历史</Button><Button variant="ghost" disabled={busy} onClick={() => setClearHistory(true)}>清空此连接历史</Button></div>
        {clearHistory && <Notice tone="warning">清空当前连接的应用历史。<Button disabled={busy} onClick={() => void run(async () => { if (!await history.remove(target.connectionId)) throw new Error(history.getSnapshot().message); setClearHistory(false); })}>确认清空</Button><Button variant="secondary" onClick={() => setClearHistory(false)}>取消</Button></Notice>}
        <div className="shell-command-list">{matchingHistory.slice(0, 200).map(record => <section className="shell-command-item" key={record.id}><pre>{record.command}</pre><p>{new Date(record.startedAt).toLocaleString()} · {record.cwd} · {record.finishedAt === null ? "尚未取得退出结果" : `退出码 ${record.exitCode ?? "未知"}`}{record.redacted ? " · 已脱敏" : ""}</p>
          <div className="shell-command-toolbar"><Button size="sm" disabled={busy || !target.connected || record.redacted || record.textAvailable === false} onClick={() => void run(() => onSend({ text: record.command, redactedText: record.command, secretValues: [], execute: false }))}>填入终端</Button><Button size="sm" variant="ghost" data-danger="true" disabled={busy} onClick={() => void run(async () => { if (!await history.remove(target.connectionId, record.id)) throw new Error(history.getSnapshot().message); })}>删除此条</Button></div></section>)}</div>
        {matchingHistory.length > 200 && <p>已显示最近 200 条，请使用搜索缩小结果。</p>}
      </>}
    </>}
  </ShellCommandLibrary>;
  return { content, sidebarEditor, openSidebarEditor };
}

export function ShellCommands(props: ShellCommandsProps) { return useShellCommandsView(props).content; }
