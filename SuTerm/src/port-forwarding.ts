import type { Host } from "./hosts";
import { ToolJobManager, type ForwardSpec, type ToolSnapshot } from "./tool-runtime";

import { isForwardRule, type ForwardRule } from "./port-forward-rules";
export { isForwardRule, validForwardTarget, type ForwardRule } from "./port-forward-rules";
export interface ForwardAttempt { rule: ForwardRule; host: Host; jobId: string; job: ToolSnapshot | null; error: string }
export function forwardActive(attempt?: ForwardAttempt): boolean { return !!attempt && !attempt.error && attempt.job?.status !== "finished"; }

/** Owned by App, independently of the visibility or contents of the rule store. */
export class PortForwardManager {
  private attempts = new Map<string, ForwardAttempt>();
  private listeners = new Set<() => void>();
  private snapshot: readonly ForwardAttempt[] = [];
  private unsubscribe: () => void;
  private savedIds: Set<string> | null = null;
  constructor(private tools: ToolJobManager) {
    this.unsubscribe = tools.subscribe(() => {
      for (const [id, attempt] of this.attempts) {
        const job = tools.getSnapshot().find(job => job.id === attempt.jobId);
        if (job && job !== attempt.job) this.attempts.set(id, { ...attempt, job });
      }
      this.publish();
    });
  }
  getSnapshot = (): readonly ForwardAttempt[] => this.snapshot;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  start(rule: ForwardRule, host: Host, commonKeyPath: string | null): void {
    if (forwardActive(this.attempts.get(rule.id))) throw new Error("请先停止当前转发并等待清理完成。");
    if (!isForwardRule(rule)) throw new Error("转发规则无效，请检查端口与目标地址。");
    const id = crypto.randomUUID();
    const attempt = { rule: { ...rule }, host: { ...host }, jobId: id, job: null, error: "" };
    this.attempts.set(rule.id, attempt);
    try { this.tools.startForward(host, commonKeyPath, { id, label: `${rule.name} · 127.0.0.1:${rule.localPort}`, forward: { localPort: rule.localPort, target: rule.target, targetPort: rule.targetPort } }); }
    catch (error) { this.attempts.set(rule.id, { ...attempt, error: String(error) }); }
    this.publish();
  }
  stop(ruleId: string): void { const attempt = this.attempts.get(ruleId); if (forwardActive(attempt)) this.tools.cancel(attempt!.jobId); }
  stopAll(): void { for (const id of this.attempts.keys()) this.stop(id); }
  dispose(): void { this.stopAll(); this.unsubscribe(); this.listeners.clear(); }
  syncRules(rules: readonly ForwardRule[]): void { this.savedIds = new Set(rules.map(rule => rule.id)); this.publish(); }
  private publish(): void {
    for (const [id, attempt] of this.attempts) {
      if (this.savedIds && !this.savedIds.has(id) && !forwardActive(attempt)) this.attempts.delete(id);
    }
    this.snapshot = [...this.attempts.values()]; for (const listener of this.listeners) listener();
  }
}
