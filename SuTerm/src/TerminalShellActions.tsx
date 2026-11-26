import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { IconButton } from "@sukit/primitives";
import { foregroundShellLabels, inspectForegroundShell } from "./foreground-shell";
import type { SessionManager, SessionRuntime } from "./session-runtime";
import type { ShellBinding } from "./shell-integration";
import { isSessionActive } from "./ssh";
import type { ToolJobManager } from "./tool-runtime";
import { SuTermTooltip as Tooltip } from "./SuTermTooltip";
import { UnavailableTerminalAction } from "./TerminalToolbarTooltip";

type EnhancementAction = { kind: "enable" } | { kind: "disable"; binding: ShellBinding };

export function TerminalEnhancementButton({ runtime, sessions, tools, disabled, workbenchInert, onFocus, notice }: {
  runtime: SessionRuntime | null | undefined;
  sessions: SessionManager;
  tools: ToolJobManager;
  disabled: boolean;
  workbenchInert: boolean;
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
  const operation = useRef<AbortController | null>(null);
  const stopObserving = useRef<(() => void) | null>(null);
  const [checking, setChecking] = useState(false);
  useLayoutEffect(() => () => {
    operation.current?.abort();
    stopObserving.current?.();
    stopObserving.current = null;
  }, [target, disabled]);

  async function apply(action: EnhancementAction) {
    const bound = target;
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
      && other.source !== "local-powershell" && !other.localShell && (isSessionActive(other.status) || other.status === "connecting")
      && (other.transportId === bound.transport && other.epoch === bound.epoch
        || !other.transportId && other.host.id === source.host.id));
    const isSameEnhancement = () => action.kind === "enable" ? !terminal.getSnapshot().shellHookInstalled
      : terminal.getForegroundEnhancementBinding() === action.binding;
    if (!isOriginalTerminal()) return;
    if (!isSameEnhancement()) {
      latest.current.notice("终端增强状态已变化，请重试。");
      return;
    }
    const controller = new AbortController();
    operation.current = controller;
    let unsubscribe = () => {};
    try {
      const idle = terminal.captureForegroundShellPrompt();
      if (!isOnlyTerminal()) throw new Error("同一 SSH 连接有多个终端，无法确认当前前台 Shell。");
      setChecking(true);
      unsubscribe = sessions.subscribe(() => { if (!isOriginalTerminal() || !isOnlyTerminal() || !isSameEnhancement() || !idle()) controller.abort(); });
      const evidence = await inspectForegroundShell(tools, source, controller.signal);
      const isReady = () => !controller.signal.aborted && isOriginalTerminal() && isOnlyTerminal() && isSameEnhancement() && idle(evidence);
      if (action.kind === "disable" && !terminal.getForegroundEnhancementStatus(evidence))
        throw new Error("当前前台 Shell 与原增强不匹配。请返回原 Shell 后重试。");
      if (!isReady()) throw new Error("终端状态已变化，请回到空闲提示符再试。");
      // Stop observing incoming changes once the operation owns its own guards.
      unsubscribe();
      if (action.kind === "disable") {
        terminal.disableForegroundEnhancement(evidence, action.binding, isReady);
        latest.current.notice(`已发送 ${foregroundShellLabels[evidence.shell]} 增强停用请求。`);
      } else {
        const label = foregroundShellLabels[evidence.shell];
        await terminal.enableShell(evidence.shell, { foreground: evidence }, isReady);
        if (isOriginalTerminal()) {
          latest.current.notice(`正在等待 ${label} 响应。`);
          const binding = terminal.getShellBinding();
          stopObserving.current?.();
          let notifiedTimeout = false;
          const observe = () => {
            const original = isOriginalTerminal() && terminal.getShellBinding() === binding;
            const response = terminal.getForegroundEnhancementStatus(evidence);
            if (original && response !== "ready") {
              if (response === "timed-out" && !notifiedTimeout) {
                notifiedTimeout = true;
                latest.current.notice(`未收到 ${label} 响应，请回到空闲提示符再试。`);
              }
              return;
            }
            stopObserving.current?.();
            stopObserving.current = null;
            if (original) latest.current.notice(`${label} 终端增强已开启。`);
          };
          stopObserving.current = sessions.subscribe(observe);
          observe();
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
        setChecking(false);
      }
    }
  }

  const requested = snapshot?.shellHookInstalled === true;
  const acknowledged = requested && snapshot.shellIntegration?.ready === true;
  const pressed = acknowledged || (requested ? "mixed" : false);
  const waiting = requested && !acknowledged && !snapshot.shellIntegration?.timedOut;
  const unavailable = disabled && !workbenchInert ? "请先完成当前认证或确认"
    : snapshot?.source === "local-powershell" ? "SSH 终端增强仅适用于 SSH 会话"
    : snapshot?.localShell ? "本机终端启动的 SSH 可在应用设置中手动启停增强"
    : snapshot?.status !== "connected" ? "请先连接 SSH 终端"
    : snapshot.managedSession || !snapshot.transportId || !snapshot.epoch || !snapshot.channelId || !snapshot.securityContext
      ? "此 SSH 会话可在应用设置中手动启停增强" : undefined;
  const status = checking ? "核对中" : acknowledged ? "已开启" : waiting ? "等待 Shell 回应" : requested ? "Shell 未响应" : "未开启";
  const help = checking ? status : `${status}，${!requested ? "在空闲提示符处点击开启"
    : runtime?.getForegroundEnhancementBinding() ? "在空闲提示符处点击停用" : "请在应用设置中停用"}`;

  function toggleEnhancement() {
    if (disabled || unavailable || checking) return;
    if (!requested) { void apply({ kind: "enable" }); return; }
    const binding = runtime?.getForegroundEnhancementBinding();
    if (binding) void apply({ kind: "disable", binding });
    else notice("当前增强没有可核对的前台 Shell 归属，请在应用设置中停用。");
  }

  const enhancementIcon = <Sparkles size={15} strokeWidth={1.75} />;
  if (unavailable) return <UnavailableTerminalAction icon={enhancementIcon} label="终端增强" pressed={pressed}
    reason={requested ? `${status}，${unavailable}` : unavailable} />;
  return <Tooltip content={`终端增强 · ${help}`} side="bottom">
    <IconButton icon={enhancementIcon} label="终端增强" size="sm" variant="secondary" aria-description={help}
      aria-pressed={pressed} aria-disabled={checking || undefined} onClick={toggleEnhancement} />
  </Tooltip>;
}
