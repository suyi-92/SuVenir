import { useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { Button, Dialog, IconButton, Notice, TextArea } from "@sukit/primitives";
import { commandApplies, prepareCommand, type CommandRepositoryStore } from "./command-storage";
import type { CommandHistoryStore } from "./command-history";
import type { Host } from "./hosts";
import type { LocalSshShell } from "./session-source";
import type { ShellKind } from "./shell-integration";

export const editablePasteLimit = 12_000;

export function stripClipboardFence(text: string): string | null {
  const match = /^ {0,3}(`{3,}|~{3,})[^\r\n]*\r?\n([\s\S]*?)\r?\n {0,3}\1[ \t]*(?:\r?\n)?$/u.exec(text);
  return match?.[2] ?? null;
}

const commonCommands = ["cd ", "git status", "git log --oneline", "git diff", "docker ps", "docker compose ps"];
const bashCommands = ["ls -la", "pwd", "df -h"];
const sshCommands = [...bashCommands, "free -h", "systemctl status ", "journalctl -u "];
const powerShellCommands = ["Get-ChildItem", "Get-Location", "Get-Process", "Get-Service"];
const cmdCommands = ["dir", "where ", "tasklist", "ipconfig"];

export function CommandInput({ target, localShell, host, shell, repository, history, disabledReason, docked, onClose, onFill }: {
  target: string;
  localShell?: LocalSshShell;
  host?: Host;
  shell?: ShellKind;
  repository: CommandRepositoryStore;
  history: CommandHistoryStore;
  disabledReason?: string;
  docked?: boolean;
  onClose(): void;
  onFill(text: string): void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [suggestion, setSuggestion] = useState(-1);
  const surface = useRef<HTMLDivElement>(null);
  const fillOnEnterRelease = useRef(false);
  const enabled = !disabledReason;
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const historical = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const prefix = text.trimStart().toLowerCase();
  const templateShell = localShell === "cmd" ? undefined : shell ?? (localShell === "gitBash" ? "bash" : localShell ? "powershell" : "bash");
  const shellCommands = localShell === "cmd" ? cmdCommands : localShell === "gitBash" ? bashCommands
    : localShell || shell === "powershell" ? powerShellCommands : sshCommands;
  const candidates = new Set<string>();
  function suggest(value: string) {
    if (candidates.size < 8 && value.length <= 240 && !/[\r\n\u0000-\u001f\u007f]/u.test(value)
      && value !== text && value.toLowerCase().startsWith(prefix)) candidates.add(value);
  }
  if (enabled && prefix && !/[\r\n]/u.test(text)) {
    if (host) {
      for (const item of saved.commands) {
        if (candidates.size >= 8) break;
        if (!commandApplies(item, { hostId: host.id, group: host.group })) continue;
        if (!item.parameters.length) suggest(item.template);
        else if (templateShell && item.parameters.length === 1 && item.parameters[0].kind === "choice" && item.template.length <= 240) {
          const beforeParameter = item.template.split("{{", 1)[0].toLowerCase();
          if (!beforeParameter || !prefix.startsWith(beforeParameter) && !beforeParameter.startsWith(prefix)) continue;
          const parameter = item.parameters[0];
          for (const choice of parameter.choices ?? []) {
            if (candidates.size >= 8) break;
            try { suggest(prepareCommand(item, { [parameter.name]: choice }, templateShell).text); }
            catch { break; }
          }
        }
      }
      for (const item of historical.records) {
        if (item.connectionId === host.id && !item.redacted && item.textAvailable !== false) suggest(item.command);
        if (candidates.size >= 8) break;
      }
    }
    for (const value of [...commonCommands, ...shellCommands]) suggest(value);
  }

  function fill() {
    if (!enabled || !text.trim()) return;
    try { onFill(text); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }

  function releaseEnter(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Enter" || !fillOnEnterRelease.current) return;
    fillOnEnterRelease.current = false;
    event.preventDefault();
    if (!event.nativeEvent.isComposing && event.keyCode !== 229) fill();
  }

  const options = [...candidates];
  function choose(value: string) {
    setText(value);
    setSuggestion(-1);
    setError("");
    requestAnimationFrame(() => {
      const input = surface.current?.querySelector("textarea");
      input?.focus();
      input?.setSelectionRange(value.length, value.length);
    });
  }
  const submit = <Button size={docked ? "sm" : undefined} onClick={fill} disabled={!enabled || !text.trim()}
    onBlur={() => { fillOnEnterRelease.current = false; }}
    onKeyDown={event => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (!event.repeat && !event.nativeEvent.isComposing && event.keyCode !== 229) fillOnEnterRelease.current = true;
    }}
    onKeyUp={releaseEnter}>填入终端</Button>;
  const editor = <div ref={surface} className="terminal-command-editor">
      <TextArea label="命令内容" rows={docked ? 2 : 5} maxLength={editablePasteLimit} autoFocus spellCheck={false} value={text}
        onChange={event => { setText(event.target.value); setSuggestion(-1); setError(""); }}
        onBlur={() => { fillOnEnterRelease.current = false; }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && docked) { event.preventDefault(); onClose(); }
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey || fillOnEnterRelease.current)) {
            event.preventDefault();
            if (!event.repeat) fillOnEnterRelease.current = true;
          }
          if (options.length && event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setSuggestion(index => index < 0 ? event.key === "ArrowDown" ? 0 : options.length - 1
              : (index + options.length + (event.key === "ArrowDown" ? 1 : -1)) % options.length);
          }
          if (event.key === "Tab" && !event.shiftKey && options[suggestion]) { event.preventDefault(); choose(options[suggestion]); }
        }}
        onKeyUp={releaseEnter} />
      {options.length > 0 && <div className="terminal-command-suggestions" role="group" aria-label="命令建议">
        {options.map((value, index) => <Button key={value} size="sm" variant={index === suggestion ? "secondary" : "ghost"}
          onClick={() => choose(value)}>{value}</Button>)}
      </div>}
      {(!enabled || error) && <Notice tone="warning">
        {disabledReason || error}
      </Notice>}
    </div>;
  if (docked) return <section className="terminal-command-dock" aria-label="底部命令栏">
    <header><strong>{target}</strong><div>{submit}
      <IconButton icon="close" label="关闭命令栏" size="sm" variant="ghost" onClick={onClose} /></div></header>
    {editor}
  </section>;
  return <Dialog title="编辑命令" description={target} open modal={false} dismissOnOutsidePointer={false} draggable onOpenChange={open => { if (!open) onClose(); }}
    footer={<><Button variant="secondary" onClick={onClose}>取消</Button>{submit}</>}>
    {editor}
  </Dialog>;
}
