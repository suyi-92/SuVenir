import { useEffect, useState, useSyncExternalStore } from "react";
import { Button, Checkbox, Notice, SelectField, Tabs, TextArea, TextField } from "@sukit/primitives";
import type { SessionRuntime, SessionSnapshot } from "./session-runtime";
import { TerminalWorkflow, type TriggerRule } from "./terminal-workflow";
import { terminalEncodings, type TerminalEncoding } from "./terminal-protocols";
import { NativeSecretField } from "./NativeSecretField";
import { prepareCommand, type CommandRepositoryStore } from "./command-storage";
const noTransfer = () => () => undefined;
const emptyTransfer = () => null;
export type WorkflowPage = "broadcast" | "encoding" | "triggers" | "commands" | "transfer";
const newRule = (): TriggerRule => ({ id: crypto.randomUUID(), name: "", pattern: "", regex: false, hostId: "", enabled: false,
  action: "notice", value: "", arguments: [], cooldown: 5000, maxHits: 10 });

/** Runs in the owner and returns expanded shared components for native views. */
export function useTerminalWorkflowView({ workflow, sessions, runtime, repository, page, onPage, onHostEncoding, onTransferCommand, open = true }: {
  workflow: TerminalWorkflow; sessions: readonly SessionSnapshot[]; runtime?: SessionRuntime; repository: CommandRepositoryStore;
  page: WorkflowPage; onPage(value: WorkflowPage): void; onHostEncoding(hostId: string): void;
  onTransferCommand(runtime: SessionRuntime, command: string): void; open?: boolean;
}) {
  const state = useSyncExternalStore(workflow.subscribe, workflow.getSnapshot);
  const commands = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const transfer = runtime?.transfer;
  const progress = useSyncExternalStore(transfer?.subscribe ?? noTransfer, transfer?.getSnapshot ?? emptyTransfer);
  const [draft, setDraft] = useState<TriggerRule>(newRule);
  const [editing, setEditing] = useState(false);
  const [argumentsText, setArgumentsText] = useState("[]");
  const [testText, setTestText] = useState("");
  const [result, setResult] = useState("");
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const update = (change: Partial<TriggerRule>) => setDraft(value => ({ ...value, ...change }));
  const run = async (operation: () => unknown | Promise<unknown>) => { setError(""); try { await operation(); } catch (reason) { setError(String(reason)); } };
  const snapshot = runtime?.getSnapshot();
  const broadcastChoices = sessions.flatMap<{ session: SessionSnapshot; paneId?: string; label: string }>(session => session.tmux?.panes.length
    ? session.tmux.panes.map(pane => ({ session, paneId: pane.id, label: `${session.host.name} · tmux ${pane.id} · ${pane.title}` }))
    : [{ session, paneId: undefined, label: `${session.host.name} · 终端 ${session.sessionId.slice(0, 8)} · ${session.status}` }]);
  const selectedCommand = commands.commands.find(command => command.id === draft.value);
  let commandPreview = "", commandError = "";
  if (draft.action === "command" && selectedCommand) {
    try { commandPreview = prepareCommand(selectedCommand, { ...draft.parameterValues, ...secrets }, snapshot?.shellKind ?? "bash").redactedText; }
    catch (reason) { commandError = String(reason); }
  }
  useEffect(() => { setSecrets({}); }, [runtime?.sessionId, snapshot?.attempt, snapshot?.status, snapshot?.tmux?.activePaneId, draft.id, draft.value, JSON.stringify(selectedCommand)]);
  if (!open) return null;
  const ready = snapshot?.status === "connected";
  const broadcast = <section aria-label="广播输入">
      <TextField label="广播组名称" value={state.groupName} maxLength={80} onChange={event => workflow.setGroupName(event.target.value)} />
      <div>{broadcastChoices.map(({ session, paneId, label }) => <Checkbox key={`${session.sessionId}-${paneId ?? "main"}`} label={label}
        checked={state.targets.some(target => target.sessionId === session.sessionId && target.attempt === session.attempt && target.paneId === paneId)}
        disabled={session.status !== "connected"} onCheckedChange={checked => { void run(() => workflow.selectTarget(session.sessionId, checked === true, paneId)); }} />)}</div>
      <Checkbox label="启用所选终端的键盘与粘贴广播" checked={state.broadcast} onCheckedChange={value => { void run(() => workflow.setBroadcast(value === true)); }} />
      <p>断线、重连或文件传输会移除该目标，重新加入需再次选择。</p>
    </section>;
  const encoding = <section aria-label="终端编码">
      <SelectField label="双向编码" value={snapshot?.encoding ?? "utf-8"} disabled={!runtime}
        options={terminalEncodings.map(value => ({ value, label: value }))} onValueChange={value => runtime?.setEncoding(value as TerminalEncoding)} />
      <p>更改立即应用到这个终端。</p>
      <Button variant="secondary" disabled={!snapshot} onClick={() => { if (snapshot) onHostEncoding(snapshot.host.id); }}>设置此主机的默认编码</Button>
    </section>;
  const commandOutput = <section aria-label="命令输出">
      {!snapshot?.shellIntegration?.ready && <p>启用 Shell 集成后显示命令导航与输出折叠。</p>}
      {snapshot?.commandBlocks.slice(-100).reverse().map(block => <div key={block.id}>
        <code>{block.command}</code><span> · {block.exitCode === undefined ? "运行中" : `退出 ${block.exitCode}`}</span>
        <Button size="sm" variant="secondary" onClick={() => runtime?.navigateCommandBlock(block.id)}>定位</Button>
        <Button size="sm" variant="secondary" disabled={block.exitCode === undefined || block.rows < 1} onClick={() => runtime?.toggleCommandBlock(block.id)}>{block.folded ? "展开输出" : "折叠输出"}</Button>
      </div>)}
    </section>;
  const fileTransfer = <section aria-label="终端文件协议">
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        <Button disabled={!ready || !transfer || transfer.isTransferring()} onClick={() => runtime && onTransferCommand(runtime, "trz\r")}>trzsz 上传文件</Button>
        <Button disabled={!ready || !transfer || transfer.isTransferring()} onClick={() => runtime && onTransferCommand(runtime, "trz -d\r")}>trzsz 上传目录</Button>
        <Button disabled={!ready || !transfer || transfer.isTransferring()} onClick={() => runtime && onTransferCommand(runtime, "rz\r")}>ZMODEM 上传</Button>
        <Button variant="secondary" disabled={!transfer?.isTransferring()} onClick={() => { void transfer?.cancel(); }}>取消传输</Button>
      </div>
      <SelectField label="下载重名处理" value={transfer?.getConflictPolicy() ?? "rename"} disabled={!transfer || transfer.isTransferring()}
        options={[{ value: "rename", label: "自动另存" }, { value: "fail", label: "停止并核实" }]}
        onValueChange={value => transfer?.setConflictPolicy(value as "rename" | "fail")} />
      <p>远端运行 tsz 或 sz 下载。每次传输通过系统选择器授权本地文件或目录。</p>
      {progress && <p role="status">{progress.message} {progress.fileName} · {progress.bytes} / {progress.size} 字节</p>}
      {progress?.evidence.map((item, index) => <p key={`${index}-${item.name}`}>{item.name} · {item.status} · {item.bytes} 字节{item.residual ? ` · 待核实 ${item.residual}` : ""}</p>)}
    </section>;
  const triggers = <section aria-label="输出触发器">
      {state.storageError && <Notice tone="danger">{state.storageError}</Notice>}
      <Checkbox label="启用本次运行的已保存触发规则" checked={state.triggersEnabled} onCheckedChange={value => workflow.setTriggersEnabled(value === true)} />
      <div>{state.rules.map(rule => <div key={rule.id}><strong>{rule.name}</strong> · {rule.enabled ? "已启用" : "停用"} · 命中 {state.hits[rule.id] ?? 0}
        <Button size="sm" variant="secondary" onClick={() => { setEditing(true); setResult(""); setDraft({ ...rule }); setSecrets({}); setArgumentsText(JSON.stringify(rule.arguments)); }}>编辑规则</Button>
        <Button size="sm" variant="secondary" onClick={() => { void run(() => workflow.removeRule(rule.id)); }}>移除规则</Button>
      </div>)}</div>
      <Button variant="secondary" onClick={() => { setEditing(true); setResult(""); setDraft(newRule()); setSecrets({}); setArgumentsText("[]"); }}>新建规则</Button>
      {editing && <div className="terminal-rule-editor">
      <TextField label="规则名称" value={draft.name} onChange={event => update({ name: event.target.value })} />
      <TextField label="匹配文本或正则" value={draft.pattern} maxLength={256} onChange={event => update({ pattern: event.target.value })} />
      <Checkbox label="使用正则表达式" checked={draft.regex} onCheckedChange={regex => update({ regex: regex === true })} />
      <SelectField label="主机范围" value={draft.hostId} options={[{ value: "", label: "全部连接" }, ...Array.from(new Map(sessions.map(session => [session.host.id, { value: session.host.id, label: session.host.name }])).values())]}
        onValueChange={hostId => update({ hostId })} />
      <SelectField label="命中动作" value={draft.action} options={[{ value: "notice", label: "提示与标记" }, { value: "send", label: "发送文本" }, { value: "command", label: "执行快捷命令" }, { value: "program", label: "本地程序" }]}
        onValueChange={action => update({ action: action as TriggerRule["action"] })} />
      {draft.action === "command" ? <SelectField label="快捷命令" value={draft.value} options={commands.commands.map(command => ({ value: command.id, label: command.name }))} onValueChange={value => { update({ value, parameterValues: {} }); setSecrets({}); }} />
        : <TextArea label={draft.action === "program" ? "本地程序绝对路径" : "动作内容"} rows={3} value={draft.value} onChange={event => update({ value: event.target.value })} />}
      {draft.action === "command" && selectedCommand && <>
        {selectedCommand.parameters.map(parameter => parameter.kind === "secret" ? <NativeSecretField key={parameter.name}
          name={`${runtime?.sessionId}-${draft.id}-${draft.value}-${snapshot?.attempt}-${snapshot?.tmux?.activePaneId}-${parameter.name}`} label={`${parameter.label} · 仅当前终端尝试临时授权`}
          onValueChange={value => setSecrets(current => ({ ...current, [parameter.name]: value }))} />
          : parameter.kind === "choice" ? <SelectField key={parameter.name} label={parameter.label}
            value={draft.parameterValues?.[parameter.name] ?? parameter.defaultValue ?? ""}
            options={[{ value: "", label: "请选择" }, ...(parameter.choices ?? []).map(value => ({ value, label: value }))]}
            onValueChange={value => update({ parameterValues: { ...draft.parameterValues, [parameter.name]: value } })} />
            : <TextField key={parameter.name} label={parameter.label} value={draft.parameterValues?.[parameter.name] ?? parameter.defaultValue ?? ""}
              onChange={event => update({ parameterValues: { ...draft.parameterValues, [parameter.name]: event.target.value } })} />)}
        {commandError ? <Notice tone="warning">{commandError}</Notice> : <pre aria-label="触发命令脱敏预览">{commandPreview}</pre>}
      </>}
      {draft.action === "program" && <TextArea label="程序参数JSON数组" rows={3} value={argumentsText} onChange={event => setArgumentsText(event.target.value)} />}
      <TextField label="冷却毫秒" type="number" min={1000} max={86400000} value={String(draft.cooldown)} onChange={event => update({ cooldown: Number(event.target.value) })} />
      <TextField label="每连接尝试最大动作次数" type="number" min={1} max={100} value={String(draft.maxHits)} onChange={event => update({ maxHits: Number(event.target.value) })} />
      <Checkbox label="允许本规则在触发开关打开时执行" checked={draft.enabled} onCheckedChange={enabled => update({ enabled: enabled === true })} />
      <Button onClick={() => { void run(async () => { if (draft.action === "command" && commandError) throw new Error(commandError);
        const values = Object.fromEntries(Object.entries(draft.parameterValues ?? {}).filter(([name]) => selectedCommand?.parameters.some(parameter => parameter.name === name && parameter.kind !== "secret")));
        await workflow.saveRule({ ...draft, parameterValues: values, arguments: JSON.parse(argumentsText) });
        if (runtime && snapshot) workflow.setRuleSecrets(draft.id, runtime.sessionId, snapshot.attempt, secrets, JSON.stringify(selectedCommand), runtime.getActivePaneId());
        setResult("规则已保存"); setEditing(false); setSecrets({}); }); }}>保存规则</Button>
      <Button variant="secondary" onClick={() => { setEditing(false); setSecrets({}); setResult(""); }}>取消编辑</Button>
      <TextArea label="匹配测试文本" value={testText} rows={3} onChange={event => setTestText(event.target.value)} />
      <Button variant="secondary" onClick={() => { void run(async () => setResult(await workflow.test(draft, testText))); }}>仅测试匹配</Button>
      </div>}
      {result && <p role="status">{result}</p>}
      <details><summary>动作记录 · {state.notices.length} 条</summary><p>运行中的本地动作 {state.running}</p>
      <Button variant="secondary" onClick={() => workflow.clearNotices()}>清空提示</Button>
      {state.notices.slice(-30).reverse().map((notice, index) => <p key={index}>{notice}</p>)}
      </details>
    </section>;
  return <div className="terminal-tool-pages">
    {error && <Notice tone="danger">{error}</Notice>}
    {snapshot?.terminalIssue && <Notice tone="warning">{snapshot.terminalIssue}</Notice>}
    {(page === "broadcast" || page === "triggers" || state.broadcast || state.triggersEnabled || state.running > 0) &&
      <Button size="sm" variant="danger" onClick={() => workflow.emergencyStop()}>紧急停止广播与触发动作</Button>}
    <Tabs label="终端工具" value={page} onValueChange={value => { if (value) onPage(value as WorkflowPage); }} items={[
      { value: "broadcast", label: "广播输入", content: broadcast },
      { value: "encoding", label: "当前编码", content: encoding },
      { value: "triggers", label: "触发规则", content: triggers },
      { value: "commands", label: "命令输出", content: commandOutput },
      { value: "transfer", label: "文件传输", content: fileTransfer },
    ]} />
  </div>;
}
