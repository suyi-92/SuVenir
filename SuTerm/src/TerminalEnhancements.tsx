import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Badge, Button, IconButton, Notice, Popover, SelectField } from "@mono-ui/core";
import type { SessionManager, SessionRuntime } from "./session-runtime";
import { terminalEndpoint } from "./session-source";
import { createShellExecutor } from "./shell-execution";
import { parseShellCapabilities, powerShellCapabilityProbe, shellCapabilityProbe, shellKindLabels, shellKinds,
  type ShellCapability, type ShellKind } from "./shell-integration";
import { applyShellInstallation } from "./shell-installation";
import { loadShellIntegrationScript } from "./shell-scripts";
import type { ToolJobManager } from "./tool-runtime";

export interface TerminalEnhancementTarget {
  runtime: SessionRuntime;
  attempt: number;
  waiting: boolean;
  paneId?: string;
  splitNumber?: number;
  hostName: string;
  endpoint: ReturnType<typeof terminalEndpoint>;
  configRevision?: string;
  securityContext?: string;
  intent: string;
  lifetime: AbortController;
}

type InstallationAction = "install" | "uninstall";
interface InstallationConfirmation {
  target: TerminalEnhancementTarget;
  endpoint: string;
  shell: ShellKind;
  action: InstallationAction;
  intent: string;
}

const shellOptions = shellKinds.map(value => ({ value, label: shellKindLabels[value] }));
const installationActions = { install: "安装 / 升级", uninstall: "卸载" } as const;
const emptyState = { advanced: false };
interface EnhancementState {
  target?: TerminalEnhancementTarget;
  advanced: boolean;
  shell?: ShellKind;
  installationShell?: ShellKind;
  confirmation?: InstallationConfirmation;
  capabilities?: readonly ShellCapability[];
  busy?: "session" | "probe" | "installation";
  error?: string;
  result?: string;
}
interface EnhancementOperation {
  target: TerminalEnhancementTarget;
  busy: NonNullable<EnhancementState["busy"]>;
  cancelled?: boolean;
  writing?: boolean;
}

export function isTerminalEnhancementAttemptCurrent(target: TerminalEnhancementTarget, sessions: SessionManager): boolean {
  const snapshot = target.runtime.getSnapshot();
  return !target.lifetime.signal.aborted && sessions.get(snapshot.sessionId) === target.runtime && snapshot.attempt === target.attempt;
}

export function isTerminalEnhancementConnectionCurrent(target: TerminalEnhancementTarget, sessions: SessionManager): boolean {
  const snapshot = target.runtime.getSnapshot();
  return !target.waiting && isTerminalEnhancementAttemptCurrent(target, sessions)
    && snapshot.status === "connected" && snapshot.securityContext === target.securityContext;
}

export function isTerminalEnhancementTargetCurrent(target: TerminalEnhancementTarget, sessions: SessionManager): boolean {
  return isTerminalEnhancementConnectionCurrent(target, sessions) && target.runtime.getActivePaneId() === target.paneId
    && (!target.paneId || target.runtime.hasPane(target.paneId));
}

export function resolveTerminalEnhancementTarget(target: TerminalEnhancementTarget, sessions: SessionManager): TerminalEnhancementTarget | null {
  if (!target.waiting) return isTerminalEnhancementTargetCurrent(target, sessions) ? target : null;
  const snapshot = target.runtime.getSnapshot();
  if (!isTerminalEnhancementAttemptCurrent(target, sessions) || snapshot.managedSession?.controlMode
    || target.runtime.getActivePaneId() !== target.paneId) return null;
  if (snapshot.status === "connected") return { ...target, waiting: false,
    endpoint: terminalEndpoint(snapshot.host, snapshot.effectiveConfig), securityContext: snapshot.securityContext };
  return snapshot.status === "connecting" || snapshot.status === "running" ? target : null;
}

export function TerminalEnhancementPopover({ runtime, captureTarget, sessions, tools, disabled }: {
  runtime: SessionRuntime | null | undefined;
  captureTarget: () => TerminalEnhancementTarget | null;
  sessions: SessionManager;
  tools: ToolJobManager;
  disabled: boolean;
}) {
  type Scope = { runtime: typeof runtime; target: TerminalEnhancementTarget | null };
  const [scope, setScope] = useState<Scope | null>(null);
  const liveScope = useRef<Scope | null>(null);
  function show(next: Scope | null) {
    liveScope.current = next;
    setScope(next);
  }
  const close = useCallback(() => {
    liveScope.current?.target?.lifetime.abort();
    liveScope.current = null;
    setScope(null);
  }, []);
  useLayoutEffect(() => () => liveScope.current?.target?.lifetime.abort(), []);
  useLayoutEffect(() => {
    if (!scope) return;
    const refresh = () => {
      if (liveScope.current !== scope) return;
      if (disabled || scope.runtime !== runtime) { close(); return; }
      if (!scope.target) return;
      const next = resolveTerminalEnhancementTarget(scope.target, sessions);
      if (!next) close();
      else if (next !== scope.target) show({ runtime, target: next });
    };
    refresh();
    return sessions.subscribe(refresh);
  }, [scope, runtime, disabled, sessions, close]);
  const open = !!scope && !disabled && scope.runtime === runtime;
  const { view } = useTerminalEnhancementsView(scope?.target ?? null, open, sessions, tools, true);
  return <Popover title="终端增强" open={open} onOpenChange={next => {
    if (!next) close();
    else if (!disabled && !liveScope.current) show({ runtime, target: captureTarget() });
  }} trigger={<IconButton icon="sliders" size="sm" variant="ghost" label="终端增强" title="终端增强" disabled={disabled} />}>
    {view}
  </Popover>;
}

/** Keeps per-surface operations and confirmation state for the captured terminal. */
export function useTerminalEnhancementsView(target: TerminalEnhancementTarget | null, sourceActive: boolean, sessions: SessionManager, tools: ToolJobManager, compact = false) {
  const [storedState, setState] = useState<EnhancementState>(emptyState);
  const working = useRef<EnhancementOperation | null>(null);
  const confirm = useRef<InstallationConfirmation | undefined>(undefined);
  useEffect(() => {
    setState(previous => previous.target && previous.target !== target ? emptyState : previous);
    if (confirm.current?.target !== target) confirm.current = undefined;
  }, [target]);
  const state: EnhancementState = target && storedState.target === target ? storedState : emptyState;
  const current = !!target && sourceActive && isTerminalEnhancementTargetCurrent(target, sessions);
  const snapshot = target?.runtime.getSnapshot();
  const waiting = !!target?.waiting && sourceActive && isTerminalEnhancementAttemptCurrent(target, sessions)
    && (snapshot?.status === "connecting" || snapshot?.status === "running" || snapshot?.status === "connected");
  const endpoint = target?.endpoint;
  const exactEndpoint = endpoint?.user && endpoint.port ? endpoint.label : undefined;
  const requested = current && snapshot?.shellHookInstalled === true;
  const ready = requested && snapshot?.shellIntegration?.ready === true;
  const timedOut = requested && (!snapshot?.shellIntegration || snapshot.shellIntegration.timedOut);
  const knownShell = snapshot?.knownShellKind;
  const selectedShell = knownShell ?? state.shell;
  const installationShell = state.installationShell ?? selectedShell;

  function update(change: Partial<EnhancementState>) {
    if (target) setState(previous => ({ ...(previous.target === target ? previous : emptyState), ...change, target }));
  }

  async function run(busy: NonNullable<EnhancementState["busy"]>, action: (operation: EnhancementOperation) => Promise<void>) {
    if (!target || !current || !isTerminalEnhancementTargetCurrent(target, sessions) || working.current?.target === target) return;
    const operation: EnhancementOperation = { target, busy };
    working.current = operation;
    update({ busy, error: undefined, result: undefined });
    try { await action(operation); }
    catch (error) {
      if (operation.cancelled) return;
      if (isTerminalEnhancementTargetCurrent(target, sessions) || operation.writing && isTerminalEnhancementConnectionCurrent(target, sessions)) {
        update({ error: error instanceof Error ? error.message : String(error) });
      } else if (busy === "installation") {
        update({ error: operation.writing ? "原 SSH 连接已失效，无法确认远端修改结果。请核对远端启动文件与备份。"
          : "原 SSH 终端已失效，修改请求未提交。" });
      }
    } finally {
      if (working.current === operation) {
        working.current = null;
        if (busy === "installation" || isTerminalEnhancementTargetCurrent(target, sessions)) update({ busy: undefined });
      }
    }
  }

  function executor(bound: TerminalEnhancementTarget, expectedEndpoint?: string, operation?: EnhancementOperation) {
    const settings = bound.runtime.getSnapshot();
    const isCurrent = () => {
      const active = bound.runtime.getSnapshot();
      const sameTerminal = operation?.writing ? isTerminalEnhancementConnectionCurrent(bound, sessions) : isTerminalEnhancementTargetCurrent(bound, sessions);
      return sameTerminal && (expectedEndpoint === undefined || terminalEndpoint(active.host, active.effectiveConfig).label === expectedEndpoint);
    };
    return createShellExecutor({ tools, host: settings.host, commonKeyPath: settings.commonKeyPath,
      expectedConfigRevision: bound.configRevision,
      expectedSecurityContext: bound.securityContext, isCurrent,
      subscribe(listener) {
        const unsubscribe = sessions.subscribe(listener);
        bound.lifetime.signal.addEventListener("abort", listener);
        return () => { unsubscribe(); bound.lifetime.signal.removeEventListener("abort", listener); };
      },
      powerShellExecutable: state.capabilities?.some(capability => capability.shell === "powershell" && /^(?:PowerShell\s+)?5\./i.test(capability.version))
        ? "powershell" : "pwsh" });
  }

  function toggleSession(bound: TerminalEnhancementTarget) {
    void run("session", async operation => {
      if (Boolean(bound.runtime.getSnapshot().shellHookInstalled) !== requested) return;
      if (requested) bound.runtime.disableShell();
      else if (selectedShell) await bound.runtime.enableShell(selectedShell, {},
        () => !operation.cancelled && isTerminalEnhancementTargetCurrent(bound, sessions));
    });
  }

  function cancelSessionActivation() {
    const operation = working.current;
    if (!operation || operation.target !== target || operation.busy !== "session") return;
    operation.cancelled = true;
    working.current = null;
    update({ busy: undefined });
  }

  function probe(bound: TerminalEnhancementTarget) {
    void run("probe", async () => {
      update({ capabilities: undefined });
      const execute = executor(bound);
      const posix = await execute(shellCapabilityProbe, "posix");
      const result = posix.exitCode === 0 ? posix : await execute(powerShellCapabilityProbe, "powershell");
      if (result.exitCode !== 0) throw new Error("无法读取远端可用的 Shell。");
      if (isTerminalEnhancementTargetCurrent(bound, sessions)) update({ capabilities: parseShellCapabilities(result.stdout) });
    });
  }

  function prepareInstallation(action: InstallationAction) {
    if (!target || !exactEndpoint || !installationShell || working.current?.target === target || !isTerminalEnhancementTargetCurrent(target, sessions)) return;
    const confirmation = { target, endpoint: exactEndpoint, shell: installationShell, action, intent: crypto.randomUUID() };
    confirm.current = confirmation;
    update({ confirmation, result: undefined, error: undefined });
  }

  function cancelInstallation() {
    confirm.current = undefined;
    update({ confirmation: undefined });
  }

  function apply(confirmation: InstallationConfirmation) {
    if (confirm.current !== confirmation || confirmation.target !== target) return;
    void run("installation", async operation => {
      cancelInstallation();
      const script = await loadShellIntegrationScript(confirmation.shell);
      const execute = executor(confirmation.target, confirmation.endpoint, operation);
      let reading = true;
      const result = await applyShellInstallation(confirmation.shell, confirmation.action, script, (command, mode) => {
        if (!reading) {
          if (!isTerminalEnhancementTargetCurrent(confirmation.target, sessions)) throw new Error("原 SSH 终端已失效，修改请求未提交。");
          operation.writing = true;
        }
        reading = false;
        return execute(command, mode);
      });
      update({ result: `${shellKindLabels[confirmation.shell]} ${installationActions[confirmation.action]}已完成。${result.backup ? `备份位置 ${result.backup}` : ""}` });
    });
  }

  const availableShells = state.capabilities?.filter(capability => capability.available).map(capability => shellKindLabels[capability.shell]);
  const loading = state.busy === "session" && !requested;
  const view = <div className={compact ? "terminal-enhancement terminal-enhancement-compact" : "terminal-enhancement"}
    key={target?.intent ?? "unavailable"} data-setting-item={compact ? undefined : "terminal-enhancement"}>
    {target && <div className="terminal-enhancement-target">
      <strong>{target.hostName || "SSH 终端"}{target.splitNumber ? ` · 分屏 ${target.splitNumber}` : ""}{target.paneId && ` · tmux 面板 ${target.paneId}`}</strong>
      <span>{endpoint?.label}</span>
    </div>}
    {waiting ? <div className="terminal-enhancement-status" role="status"><span>状态</span><Badge tone="accent">正在连接</Badge></div>
      : !target || !current ? <Notice tone="info">{target ? "原 SSH 终端已变化。请重新打开应用设置。" : "连接 SSH 终端后可使用终端增强。"}</Notice> : <>
      <div className="terminal-enhancement-status" role="status"><span>状态</span>
        <Badge tone={ready ? "positive" : requested || loading ? "accent" : "neutral"}>{ready ? "已就绪" : timedOut ? "未收到 Shell 响应" : requested ? "等待 Shell 响应" : loading ? "正在加载" : "未开启"}</Badge>
      </div>
      {!compact && <p>记录已执行的命令，可让 SFTP 文件侧栏跟随终端目录。受支持的 Bash 还可用鼠标移动输入光标，去掉粘贴反色。</p>}
      <div className="terminal-enhancement-actions">
        {!requested && !knownShell && <div className="settings-control"><SelectField hideLabel label="当前会话 Shell" disabled={!!state.busy}
          value={state.shell ?? ""} options={[{ value: "", label: "请选择当前 Shell", disabled: true }, ...shellOptions]}
          onValueChange={value => update({ shell: shellKinds.find(shell => shell === value) })} /></div>}
        <Button size={compact ? "sm" : undefined} disabled={!(compact && loading) && (!!state.busy || !!state.confirmation || (!requested && !selectedShell))}
          onClick={compact && loading ? cancelSessionActivation : () => toggleSession(target)}>
          {requested ? "停用当前会话" : compact && loading ? "取消开启" : "开启当前会话"}
        </Button>
      </div>
      {!requested && <p className="ssh-hint">{knownShell ? `请在空闲的 ${shellKindLabels[knownShell]} 提示符处开启。` : "请选择终端正在使用的 Shell，并在空闲提示符处开启。"}</p>}
      {timedOut && <p className="ssh-hint">可停用后回到空闲的 Shell 提示符，再尝试开启。</p>}
      {!compact && <div className="terminal-enhancement-advanced">
        <Button size="sm" variant="ghost" aria-expanded={state.advanced} aria-controls="terminal-enhancement-advanced" disabled={state.busy === "installation"}
          onClick={() => { cancelInstallation(); update({ advanced: !state.advanced }); }}>高级</Button>
        {state.advanced && <div id="terminal-enhancement-advanced" className="terminal-enhancement-details">
          <div className="terminal-enhancement-actions">
            <Button size="sm" variant="secondary" disabled={!!state.busy || !!state.confirmation} loading={state.busy === "probe"}
              onClick={() => probe(target)}>查看远端可用的 Shell</Button>
            {availableShells && <span role="status">{availableShells.length ? availableShells.join("、") : "未发现受支持的 Shell"}</span>}
          </div>
          <div className="terminal-enhancement-installation">
            <strong>远端用户级配置</strong>
            <p>{exactEndpoint ? `修改 ${exactEndpoint} 的 Shell 启动文件。` : "尚未取得 SSH 主机与账户，无法修改远端启动文件。"}</p>
            <div className="terminal-enhancement-actions">
              <div className="settings-control"><SelectField hideLabel label="要配置的远端 Shell" value={installationShell ?? ""}
                options={[{ value: "", label: "选择要配置的 Shell", disabled: true }, ...shellOptions]}
                disabled={!!state.busy || !!state.confirmation} onValueChange={value => update({ installationShell: shellKinds.find(shell => shell === value) })} /></div>
              {(["install", "uninstall"] as const).map(action => <Button key={action} size="sm" variant="secondary"
                disabled={!exactEndpoint || !installationShell || !!state.busy || !!state.confirmation}
                onClick={() => prepareInstallation(action)}>{installationActions[action]}</Button>)}
            </div>
            {state.confirmation && <div role="group" aria-label="确认修改远端启动文件" key={state.confirmation.intent}>
              <Notice tone="warning">{`将在 ${state.confirmation.endpoint} ${installationActions[state.confirmation.action]} ${shellKindLabels[state.confirmation.shell]} 集成。`}</Notice>
              <div className="terminal-enhancement-actions">
                <Button size="sm" variant="secondary" onClick={cancelInstallation}>取消</Button>
                <Button size="sm" onClick={() => { if (state.confirmation) apply(state.confirmation); }}>{`确认${installationActions[state.confirmation.action]}`}</Button>
              </div>
            </div>}
          </div>
        </div>}
      </div>}
    </>}
    {state.busy === "installation" && <p role="status">正在处理远端启动文件…</p>}
    {state.error && <Notice tone="warning">{state.error}</Notice>}
    {state.result && <Notice tone="positive">{state.result}</Notice>}
  </div>;
  return { view, installationBusy: state.busy === "installation", installationPending: () => working.current?.busy === "installation",
    installationWriting: () => working.current?.writing === true };
}
