import type { Host } from "./hosts";
import type { ToolJobManager, ToolSnapshot } from "./tool-runtime";
import { forwardRoute, isForwardRule, type ForwardRule, type ForwardSpec } from "./port-forward-rules.ts";
export { forwardRoute, isForwardRule, validForwardTarget, type ForwardRule } from "./port-forward-rules.ts";

export interface ForwardAttempt {
  rule: ForwardRule; host: Host; jobId: string; job: ToolSnapshot | null; error: string;
  retryAt?: number; retryCount?: number;
  reconnectEnabled?: boolean;
}
interface Intent { rule: ForwardRule; host: Host; key: string | null; failures: number; due: number | null; configRevision?: string; securityContext?: string }
export interface ForwardConfiguration {
  rules: readonly ForwardRule[]; hosts: readonly Host[]; commonKeyPath: string | null;
  hostMessage: (id: string) => string; enabled: boolean;
  configRevision?: string;
}
export function forwardActive(attempt?: ForwardAttempt): boolean {
  return !!attempt && (attempt.job ? attempt.job.status !== "finished" : !attempt.error);
}
function hostIdentity(host: Host): string {
  return JSON.stringify([host.id, host.address, host.port, host.user, host.auth, host.keyPath, host.sshAlias, !!host.useLocalProxy]);
}

/** The application owns one manager. Views never own timers or connection intent. */
export class PortForwardManager {
  private attempts = new Map<string, ForwardAttempt>();
  private intents = new Map<string, Intent>();
  private listeners = new Set<() => void>();
  private snapshot: readonly ForwardAttempt[] = [];
  private unsubscribe: () => void;
  private savedIds: Set<string> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private configured = false;
  private disposed = false;
  private configuration: ForwardConfiguration | null = null;
  private tools: Pick<ToolJobManager, "subscribe" | "getSnapshot" | "startForward" | "cancel">;

  constructor(tools: Pick<ToolJobManager, "subscribe" | "getSnapshot" | "startForward" | "cancel">) {
    this.tools = tools;
    this.unsubscribe = tools.subscribe(() => {
      for (const [id, attempt] of this.attempts) {
        const job = tools.getSnapshot().find(job => job.id === attempt.jobId);
        if (!job || job === attempt.job) continue;
        const next = { ...attempt, job };
        this.attempts.set(id, next);
        const intent = this.intents.get(id);
        if (!intent) continue;
        intent.securityContext ??= job.securityContext;
        if (job.status === "running") intent.failures = 0;
        if (job.status === "finished" && attempt.job?.status !== "finished") {
          const configurationChanged=[job.result?.message,job.error].some(message=>message?.includes("[SUTERM_CONFIG_CHANGED]") || message?.includes("[SUTERM_SECURITY_CONTEXT_CHANGED]"));
          if (job.result?.reason === "cancelled" || !intent.rule.autoReconnect || configurationChanged) {
            this.intents.delete(id);
            if(configurationChanged)this.attempts.set(id,{...next,retryAt:undefined,error:"SSH 配置已改变，自动重连已停止。请重新检测并核实目标后手动启动。"});
          }
          else this.retry(id, intent, next);
        }
      }
      this.publish();
      this.schedule();
    });
  }
  getSnapshot = (): readonly ForwardAttempt[] => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };

  configure(configuration: ForwardConfiguration): void {
    const first = !this.configured && configuration.enabled;
    this.configured ||= configuration.enabled;
    this.configuration = configuration;
    this.savedIds = new Set(configuration.rules.map(rule => rule.id));
    for (const [id, intent] of this.intents) {
      const rule = configuration.rules.find(rule => rule.id === id);
      const host = rule && configuration.hosts.find(host => host.id === rule.hostId);
      const key = host?.auth === "common" ? configuration.commonKeyPath : null;
      if (!configuration.enabled || !rule || !host || configuration.hostMessage(host.id)
        || JSON.stringify(rule) !== JSON.stringify(intent.rule) || hostIdentity(host) !== hostIdentity(intent.host) || key !== intent.key || ((host.auth ?? "default") === "default" ? host.targetRevision ?? configuration.configRevision : undefined) !== intent.configRevision) {
        this.intents.delete(id);
        const attempt=this.attempts.get(id);
        if(attempt)this.attempts.set(id,{...attempt,retryAt:undefined});
      }
    }
    if (first && configuration.enabled) {
      for (const rule of configuration.rules.filter(rule => rule.autoStart)) {
        const host = configuration.hosts.find(host => host.id === rule.hostId);
        if (!host || configuration.hostMessage(rule.hostId) || !isForwardRule(rule)) continue;
        const key = host.auth === "common" ? configuration.commonKeyPath : null;
        if (host.auth === "common" && !key) continue;
        this.intents.set(rule.id, { rule: { ...rule }, host: { ...host }, key, failures: 0, due: Date.now(), configRevision: (host.auth ?? "default") === "default" ? host.targetRevision ?? configuration.configRevision : undefined });
      }
    }
    this.publish();
    this.schedule();
  }

  start(rule: ForwardRule, host: Host, commonKeyPath: string | null): void {
    if (this.disposed) throw new Error("转发管理器已关闭。");
    if (forwardActive(this.attempts.get(rule.id))) throw new Error("请先停止当前转发并等待清理完成。");
    if (!isForwardRule(rule)) throw new Error("转发规则无效，请检查端口与目标地址。");
    this.intents.set(rule.id, { rule: { ...rule }, host: { ...host }, key: commonKeyPath, failures: 0, due: null, configRevision: (host.auth ?? "default") === "default" ? host.targetRevision ?? this.configuration?.configRevision : undefined });
    this.launch(rule.id);
  }
  stop(ruleId: string): void {
    this.intents.delete(ruleId);
    const attempt = this.attempts.get(ruleId);
    if (attempt) this.attempts.set(ruleId, { ...attempt, retryAt: undefined });
    if (forwardActive(attempt)) this.tools.cancel(attempt!.jobId);
    this.publish();
    this.schedule();
  }
  stopAll(): void {
    this.intents.clear();
    for (const id of this.attempts.keys()) this.stop(id);
    this.schedule();
  }
  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.stopAll(); this.unsubscribe(); this.listeners.clear();
  }
  syncRules(rules: readonly ForwardRule[]): void {
    this.savedIds = new Set(rules.map(rule => rule.id));
    if (this.configuration) this.configure({ ...this.configuration, rules });
    else this.publish();
  }
  private launch(id: string): void {
    const intent = this.intents.get(id);
    if (!intent || this.disposed || forwardActive(this.attempts.get(id))) return;
    intent.due = null;
    const { rule, host, key } = intent;
    const jobId = crypto.randomUUID();
    const attempt: ForwardAttempt = { rule: { ...rule }, host: { ...host }, jobId, job: null, error: "", retryCount: intent.failures };
    this.attempts.set(id, attempt);
    const { kind, localPort, target, targetPort } = rule;
    try {
      const label=rule.kind === "local" ? `${rule.name} · 127.0.0.1:${rule.localPort}` : `${rule.name} · ${forwardRoute(rule)}`;
      this.tools.startForward(host, key, { id: jobId, label, forward: { kind, localPort, target, targetPort } as ForwardSpec,
        expectedConfigRevision: (host.auth ?? "default") === "default" ? intent.configRevision : undefined, expectedSecurityContext: intent.securityContext });
    } catch (error) {
      const failed = { ...attempt, error: String(error) };
      this.attempts.set(id, failed);
      if (rule.autoReconnect && !failed.error.includes("[SUTERM_CONFIG_CHANGED]") && !failed.error.includes("[SUTERM_SECURITY_CONTEXT_CHANGED]")) this.retry(id, intent, failed);
      else this.intents.delete(id);
    }
    this.publish();
    this.schedule();
  }
  private retry(id: string, intent: Intent, attempt: ForwardAttempt): void {
    intent.failures++;
    intent.due = Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(intent.failures - 1, 6));
    this.attempts.set(id, { ...attempt, retryAt: intent.due, retryCount: intent.failures });
  }
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disposed) return;
    const waiting = [...this.intents.entries()].filter(([, intent]) => intent.due !== null);
    if (!waiting.length) return;
    const starting = [...this.attempts.values()].filter(attempt => forwardActive(attempt) && attempt.job?.status !== "running").length;
    if (starting >= 2) return;
    const due = Math.min(...waiting.map(([, intent]) => intent.due!));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      let available = 2 - [...this.attempts.values()].filter(attempt => forwardActive(attempt) && attempt.job?.status !== "running").length;
      for (const [id, intent] of this.intents) {
        if (available <= 0) break;
        if (intent.due !== null && intent.due <= Date.now() && !forwardActive(this.attempts.get(id))) { available--; this.launch(id); }
      }
      this.schedule();
    }, Math.max(0, due - Date.now()));
  }
  private publish(): void {
    for (const [id, attempt] of this.attempts) {
      if (this.savedIds && !this.savedIds.has(id) && !forwardActive(attempt) && !this.intents.has(id)) this.attempts.delete(id);
    }
    this.snapshot = [...this.attempts.values()].map(attempt=>({...attempt,reconnectEnabled:this.intents.get(attempt.rule.id)?.rule.autoReconnect===true}));
    for (const listener of this.listeners) listener();
  }
}
