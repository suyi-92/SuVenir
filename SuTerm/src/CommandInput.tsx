import { useRef, useState, useSyncExternalStore } from "react";
import { Button, Dialog, Notice, TextArea } from "@mono-ui/core";
import { commandApplies, type CommandRepositoryStore } from "./command-storage";
import type { CommandHistoryStore } from "./command-history";
import type { Host } from "./hosts";

export const editablePasteLimit = 12_000;

export function stripClipboardFence(text: string): string | null {
  const match = /^ {0,3}(`{3,}|~{3,})[^\r\n]*\r?\n([\s\S]*?)\r?\n {0,3}\1[ \t]*(?:\r?\n)?$/u.exec(text);
  return match?.[2] ?? null;
}

const commonCommands = ["cd ", "git status", "git log --oneline", "git diff", "docker ps", "docker compose ps"];
const sshCommands = ["ls -la", "pwd", "df -h", "free -h", "systemctl status ", "journalctl -u "];
const powerShellCommands = ["Get-ChildItem", "Get-Location", "Get-Process", "Get-Service"];

export function CommandInput({ target, locallyHosted, host, repository, history, enabled, onClose, onFill }: {
  target: string;
  locallyHosted: boolean;
  host?: Host;
  repository: CommandRepositoryStore;
  history: CommandHistoryStore;
  enabled: boolean;
  onClose(): void;
  onFill(text: string): void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const surface = useRef<HTMLDivElement>(null);
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const historical = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const prefix = text.trimStart().toLowerCase();
  const candidates = new Set<string>();
  function suggest(value: string) {
    if (candidates.size < 8 && value.length <= 240 && !/[\r\n\u0000-\u001f\u007f]/u.test(value)
      && value !== text && value.toLowerCase().startsWith(prefix)) candidates.add(value);
  }
  if (enabled && prefix && !/[\r\n]/u.test(text)) {
    if (host) {
      for (const item of saved.commands) {
        if (!item.parameters.length && commandApplies(item, { hostId: host.id, group: host.group })) suggest(item.template);
      }
      for (const item of historical.records) {
        if (item.connectionId === host.id && !item.redacted && item.textAvailable !== false) suggest(item.command);
        if (candidates.size >= 8) break;
      }
    }
    for (const value of [...commonCommands, ...(locallyHosted ? powerShellCommands : sshCommands)]) suggest(value);
  }

  function fill() {
    if (!enabled || !text.trim()) return;
    try { onFill(text); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }

  return <Dialog title="编辑命令" description={target} open onOpenChange={open => { if (!open) onClose(); }}
    footer={<><Button variant="secondary" onClick={onClose}>取消</Button>
      <Button onClick={fill} disabled={!enabled || !text.trim()}>填入终端</Button></>}>
    <div ref={surface} className="terminal-command-editor">
      <TextArea label="命令内容" rows={5} maxLength={editablePasteLimit}
        autoFocus spellCheck={false} value={text} onChange={event => { setText(event.target.value); setError(""); }} />
      {candidates.size > 0 && <div className="terminal-command-suggestions" role="group" aria-label="命令建议">
        {[...candidates].map(value => <Button key={value} size="sm" variant="ghost" onClick={() => {
          setText(value);
          setError("");
          requestAnimationFrame(() => {
            const input = surface.current?.querySelector("textarea");
            input?.focus();
            input?.setSelectionRange(value.length, value.length);
          });
        }}>{value}</Button>)}
      </div>}
      {(!enabled || error) && <Notice tone="warning">
        <span role="status">{enabled ? error : "原连接当前不可用，草稿仍可复制。"}</span>
      </Notice>}
    </div>
  </Dialog>;
}
