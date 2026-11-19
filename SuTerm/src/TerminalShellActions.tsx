import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { DropdownMenu, IconButton } from "@mono-ui/core";
import { foregroundShellLabels, foregroundShells, inspectForegroundShell, type ForegroundShell } from "./foreground-shell";
import type { SessionManager, SessionRuntime } from "./session-runtime";
import { isSessionActive } from "./ssh";
import type { ToolJobManager } from "./tool-runtime";

export function TerminalShellActions({ runtime, sessions, tools, disabled, onFocus, notice }: {
  runtime: SessionRuntime | null | undefined;
  sessions: SessionManager;
  tools: ToolJobManager;
  disabled: boolean;
  onFocus: (id: string) => void;
  notice: (message: string) => void;
}) {
  const snapshot = runtime?.getSnapshot();
  const pane = runtime?.getActivePaneId();
  const target = useMemo(() => ({ runtime, attempt: snapshot?.attempt, pane, transport: snapshot?.transportId,
    epoch: snapshot?.epoch, status: snapshot?.status, context: snapshot?.securityContext }),
  [runtime, snapshot?.attempt, pane, snapshot?.transportId, snapshot?.epoch, snapshot?.status, snapshot?.securityContext]);
  const latest = useRef({ target, disabled, onFocus, notice });
  latest.current = { target, disabled, onFocus, notice };
  const [opened, setOpened] = useState<typeof target | null>(null);
  const pending = useRef<{ target: typeof target; shell: ForegroundShell } | null>(null);
  const operation = useRef<AbortController | null>(null);
  const stopObserving = useRef<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    if (disabled || opened && opened !== target) setOpened(null);
  }, [target, opened, disabled]);
  useLayoutEffect(() => () => {
    pending.current = null;
    operation.current?.abort();
    stopObserving.current?.();
    stopObserving.current = null;
  }, [target, disabled]);

  async function apply(bound: typeof target, shell?: ForegroundShell) {
    const terminal = bound.runtime;
    const source = terminal?.getSnapshot();
    if (!terminal || !source || operation.current) return;
    const isOriginalTerminal = () => {
      const current = terminal.getSnapshot();
      return latest.current.target === bound && !latest.current.disabled && sessions.get(source.sessionId) === terminal
        && current.attempt === bound.attempt && current.status === bound.status && current.transportId === bound.transport
        && current.epoch === bound.epoch && current.securityContext === bound.context && terminal.getActivePaneId() === bound.pane;
    };
    const isOnlyTerminal = () => !sessions.getSnapshot().some(other => other.sessionId !== source.sessionId
      && other.source !== "local-powershell" && (isSessionActive(other.status) || other.status === "connecting")
      && (other.transportId === bound.transport && other.epoch === bound.epoch
        || !other.transportId && other.host.id === source.host.id));
    if (!isOriginalTerminal()) return;
    const controller = new AbortController();
    operation.current = controller;
    let unsubscribe = () => {};
    try {
      const idle = terminal.captureForegroundShellPrompt();
      if (!isOnlyTerminal()) throw new Error("同一 SSH 连接有多个终端，无法确认当前前台 Shell。");
      setBusy(true);
      unsubscribe = sessions.subscribe(() => { if (!isOriginalTerminal() || !isOnlyTerminal() || !idle()) controller.abort(); });
      const evidence = await inspectForegroundShell(tools, source, controller.signal);
      const isReady = () => !controller.signal.aborted && isOriginalTerminal() && isOnlyTerminal() && idle(evidence);
      if (!isReady()) throw new Error("终端状态已变化，请回到空闲提示符再试。");
      // Stop observing incoming changes once the operation owns its own guards.
      unsubscribe();
      if (shell) {
        if (!evidence.available.includes(shell) && shell !== evidence.shell) throw new Error(`远端未发现 ${foregroundShellLabels[shell]}。`);
        if (shell === evidence.shell) latest.current.notice(`当前已是 ${foregroundShellLabels[shell]}。`);
        else {
          terminal.switchForegroundShell(evidence, shell, isReady);
          latest.current.notice(`已请求启动 ${foregroundShellLabels[shell]}，退出子 Shell 可返回原 Shell。`);
        }
      } else {
        const status = terminal.getForegroundEnhancementStatus(evidence);
        const label = foregroundShellLabels[evidence.shell];
        if (status === "ready") latest.current.notice(`当前 ${label} 已开启终端增强。`);
        else if (status === "waiting") latest.current.notice(`正在等待 ${label} 响应。`);
        else {
          await terminal.enableShell(evidence.shell, { foreground: evidence }, isReady);
          if (isOriginalTerminal()) {
            latest.current.notice(`正在等待 ${label} 响应。`);
            const binding = terminal.getShellBinding();
            stopObserving.current?.();
            const observe = () => {
              const response = terminal.getForegroundEnhancementStatus(evidence);
              if (isOriginalTerminal() && terminal.getShellBinding() === binding && response === "waiting") return;
              stopObserving.current?.();
              stopObserving.current = null;
              if (!isOriginalTerminal() || terminal.getShellBinding() !== binding) return;
              if (response === "ready") latest.current.notice(`${label} 终端增强已开启。`);
              else if (response === "timed-out") latest.current.notice(`未收到 ${label} 响应，请回到空闲提示符再试。`);
            };
            stopObserving.current = sessions.subscribe(observe);
            observe();
          }
        }
      }
      if (isOriginalTerminal()) latest.current.onFocus(source.sessionId);
    } catch (error) {
      if (isOriginalTerminal()) latest.current.notice(controller.signal.aborted ? "终端状态已变化，请回到空闲提示符再试。"
        : error instanceof Error ? error.message : String(error));
    } finally {
      unsubscribe();
      if (operation.current === controller) {
        operation.current = null;
        setBusy(false);
      }
    }
  }

  const unavailable = disabled || busy || snapshot?.source === "local-powershell";
  return <>
    <IconButton icon="sliders" size="sm" variant="ghost" label="终端增强" title="在空闲提示符处开启终端增强"
      disabled={unavailable} onClick={() => void apply(target)} />
    <DropdownMenu open={!unavailable && opened === target} onOpenChange={open => {
      if (open) pending.current = null;
      setOpened(open && !unavailable ? target : null);
    }} trigger={<IconButton icon="layers" size="sm" variant="ghost" label="切换 Shell" title="在空闲提示符处切换当前 SSH 会话的 Shell"
      disabled={unavailable} onFocus={() => {
        const selection = pending.current;
        pending.current = null;
        if (selection) queueMicrotask(() => void apply(selection.target, selection.shell));
      }} />} items={foregroundShells.map(shell => ({ id: shell, label: foregroundShellLabels[shell], onSelect: () => {
      if (!unavailable && opened === target && latest.current.target === target && !latest.current.disabled) pending.current = { target, shell };
    } }))} />
  </>;
}
