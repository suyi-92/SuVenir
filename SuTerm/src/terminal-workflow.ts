import { invoke, isTauri } from "@tauri-apps/api/core";
import type { SessionManager, SessionRuntime, TerminalInputEvent } from "./session-runtime";
import type { PreparedCommand } from "./command-storage";

export interface TriggerRule {
  id: string;
  name: string;
  pattern: string;
  regex: boolean;
  hostId: string;
  enabled: boolean;
  action: "notice" | "send" | "command" | "program";
  value: string;
  arguments: string[];
  parameterValues?: Record<string, string>;
  cooldown: number;
  maxHits: number;
}
export interface BroadcastTarget { sessionId: string; attempt: number; paneId?: string }
export interface WorkflowSnapshot {
  groupName: string;
  broadcast: boolean;
  targets: BroadcastTarget[];
  triggersEnabled: boolean;
  rules: TriggerRule[];
  notices: string[];
  hits: Record<string, number>;
  running: number;
  storageError: string;
}
const rulesKey = "suterm.terminal-triggers.v1";

export function validateTriggerRule(rule: TriggerRule): void {
  if (!rule || ![rule.id, rule.name, rule.pattern, rule.hostId, rule.value].every(value => typeof value === "string")
    || !rule.id || !rule.name || !rule.pattern || rule.pattern.length > 256 || rule.value.length > 16384
    || rule.id.length > 256 || rule.name.length > 256 || rule.hostId.length > 4096
    || rule.parameterValues !== undefined && (!rule.parameterValues || typeof rule.parameterValues !== "object" || Array.isArray(rule.parameterValues)
      || Object.keys(rule.parameterValues).length > 64 || Object.entries(rule.parameterValues).some(([key, value]) => !/^[A-Za-z][A-Za-z0-9_]*$/u.test(key) || typeof value !== "string" || value.length > 16384 || value.includes("\0")))
    || typeof rule.enabled !== "boolean" || typeof rule.regex !== "boolean"
    || !["notice", "send", "command", "program"].includes(rule.action)
    || !Array.isArray(rule.arguments) || rule.arguments.length > 64 || rule.arguments.some(arg => typeof arg !== "string" || arg.length > 4096 || arg.includes("\0"))
    || !Number.isSafeInteger(rule.cooldown) || rule.cooldown < 1000 || rule.cooldown > 86400000
    || !Number.isSafeInteger(rule.maxHits) || rule.maxHits < 1 || rule.maxHits > 100) throw new Error("触发规则超出格式或预算。");
  if (rule.regex) new RegExp(rule.pattern, "gu");
  if (rule.action === "program" && !/^(?:[A-Za-z]:[\\/]|\\\\)/u.test(rule.value)) throw new Error("请填写本地程序绝对路径。");
}

/** A streaming VT stripper retains only newly received printable text. */
export class TriggerTextStream {
  private mode: "text" | "escape" | "escape-intermediate" | "csi" | "string" | "end" = "text";
  private bellTerminates = false;
  feed(text: string): string {
    const len = text.length;
    if (len === 0) return "";
    let chunks: string[] | null = null;
    let firstChunk: string | null = null;
    const pushSlice = (slice: string) => {
      if (!slice) return;
      if (firstChunk === null) firstChunk = slice;
      else if (chunks === null) chunks = [firstChunk, slice];
      else chunks.push(slice);
    };
    let i = 0;
    while (i < len) {
      if (this.mode === "text") {
        const runStart = i;
        while (i < len) {
          const c = text.charCodeAt(i);
          if (c === 0x0a || c === 0x0d || c === 0x09 || (c >= 0x20 && (c < 0x7f || c > 0x9f))) {
            i++;
          } else {
            break;
          }
        }
        if (i > runStart) {
          if (runStart === 0 && i === len) return text;
          pushSlice(text.slice(runStart, i));
          if (i === len) break;
        }
        const code = text.charCodeAt(i++);
        if (code === 0x1b) this.mode = "escape";
        else if (code === 0x9b) this.mode = "csi";
        else if (code === 0x90 || code === 0x98 || code === 0x9d || code === 0x9e || code === 0x9f) {
          this.mode = "string";
          this.bellTerminates = code === 0x9d;
        }
        // C0 controls other than \t\r\n (including 0x18/0x1a) and 0x7f..0x9f stay in "text" without emitting.
        continue;
      }

      const code = text.charCodeAt(i++);
      if (code === 0x18 || code === 0x1a || code === 0x9c) {
        this.mode = "text";
        continue;
      }
      if (code >= 0xd800 && code <= 0xdbff && i < len) {
        const low = text.charCodeAt(i);
        if (low >= 0xdc00 && low <= 0xdfff) i++;
      }
      if (this.mode === "escape") {
        this.bellTerminates = code === 0x5d;
        this.mode = code === 0x5b ? "csi"
          : (code === 0x5d || code === 0x50 || code === 0x5f || code === 0x5e || code === 0x58) ? "string"
          : (code >= 0x20 && code <= 0x2f) ? "escape-intermediate"
          : "text";
      } else if (this.mode === "escape-intermediate") {
        if (code === 0x1b) this.mode = "escape";
        else if (code >= 0x30 && code <= 0x7e) this.mode = "text";
      } else if (this.mode === "csi") {
        if (code >= 0x40 && code <= 0x7e) this.mode = "text";
      } else if (this.mode === "string") {
        if (code === 0x07 && this.bellTerminates) this.mode = "text";
        else if (code === 0x1b) this.mode = "end";
      } else {
        this.mode = code === 0x5c ? "text" : "string";
      }
    }
    if (chunks !== null) return (chunks as string[]).join("");
    return firstChunk ?? "";
  }
}

interface StreamState {
  paneId?: string;
  runtime: SessionRuntime;
  attempt: number;
  strip: TriggerTextStream;
  tail: string;
  offset: number;
  work: Promise<void>;
  queued: number;
  lastEnd: Map<string, number>;
  lastAction: Map<string, number>;
  hits: Map<string, number>;
  detach: Array<() => void>;
}
interface WorkerReply { matches: Array<{ ruleId: string; end: number }>; errors: Array<{ ruleId: string; message: string }> }

export class TerminalWorkflow {
  private snapshot: WorkflowSnapshot;
  private listeners = new Set<() => void>();
  private streams = new Map<string, StreamState>();
  private activePrograms = new Set<string>();
  private readonly actionEpoch: Promise<number>;
  private disposed = false;
  private generation = 0;
  private detachManager: () => void;
  private commandResolver?: (rule: TriggerRule, runtime: SessionRuntime, secrets: Record<string, string>, definition?: string, paneId?: string) => PreparedCommand;
  private ruleSecrets = new Map<string, { sessionId: string; attempt: number; values: Record<string, string>; definition: string; paneId?: string }>();
  private readonly manager: SessionManager;
  constructor(manager: SessionManager) {
    this.manager = manager;
    this.actionEpoch = isTauri() ? invoke<number>("terminal_action_epoch") : Promise.resolve(0);
    void this.actionEpoch.catch(error => this.notice(`本地动作服务尚未就绪。${String(error)}`));
    let rules: TriggerRule[] = [], storageError = "";
    try {
      const raw = localStorage.getItem(rulesKey);
      if (raw !== null) {
        if (raw.length > 1024 * 1024) throw new Error("触发规则存档超过1MiB");
        const document = JSON.parse(raw);
        if (document.version !== 1 || !Array.isArray(document.rules) || document.rules.length > 100) throw new Error("触发规则存档格式无效");
        document.rules.forEach(validateTriggerRule); rules = document.rules;
      }
    } catch (error) { storageError = `触发规则存档无法读取，原文已保留。${String(error)}`; }
    this.snapshot = { groupName: "广播组", broadcast: false, targets: [], triggersEnabled: false, rules, notices: [], hits: {}, running: 0, storageError };
    this.detachManager = manager.subscribe(this.synchronize);
    this.synchronize();
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(values: Partial<WorkflowSnapshot>) { this.snapshot = { ...this.snapshot, ...values }; for (const listener of this.listeners) listener(); }
  private notice(text: string) { this.update({ notices: [...this.snapshot.notices, text.slice(0, 1024)].slice(-100) }); }
  clearNotices() { this.update({ notices: [] }); }
  setCommandResolver(resolve: (rule: TriggerRule, runtime: SessionRuntime, secrets: Record<string, string>, definition?: string, paneId?: string) => PreparedCommand) { this.commandResolver = resolve; }
  setRuleSecrets(ruleId: string, sessionId: string, attempt: number, values: Record<string, string>, definition = "", paneId?: string) {
    const runtime = this.manager.get(sessionId);
    if (!runtime || runtime.getSnapshot().attempt !== attempt || runtime.getSnapshot().status !== "connected" || paneId && !runtime.hasPane(paneId)) throw new Error("临时参数所属终端已变化，请重新输入。");
    this.ruleSecrets.set(ruleId, { sessionId, attempt, values: { ...values }, definition, paneId });
  }
  setGroupName(groupName: string) { this.update({ groupName: groupName.slice(0, 80) }); }
  setBroadcast(broadcast: boolean) {
    if (broadcast && this.snapshot.targets.length < 2) throw new Error("请为广播组选择至少两个已连接终端。");
    this.update({ broadcast });
  }
  selectTarget(sessionId: string, selected: boolean, paneId?: string) {
    const runtime = this.manager.get(sessionId);
    if (!runtime || runtime.getSnapshot().status !== "connected") throw new Error("广播目标需要已连接终端。");
    const targets = this.snapshot.targets.filter(target => target.sessionId !== sessionId || target.paneId !== paneId);
    if (paneId && !runtime.hasPane(paneId)) throw new Error("tmux 面板已经结束。");
    if (selected) targets.push({ sessionId, attempt: runtime.getSnapshot().attempt, ...(paneId ? { paneId } : {}) });
    this.update({ targets, broadcast: this.snapshot.broadcast && targets.length > 1 });
  }
  private resetMatchBaseline() {
    this.generation++;
    for (const stream of this.streams.values()) for (const rule of this.snapshot.rules) stream.lastEnd.set(rule.id, stream.offset);
  }
  setTriggersEnabled(triggersEnabled: boolean) {
    if (triggersEnabled && !this.snapshot.triggersEnabled) {
      for (const stream of this.streams.values()) {
        stream.strip = new TriggerTextStream();
        stream.tail = "";
        stream.offset = 0;
        stream.lastEnd.clear();
      }
    }
    this.resetMatchBaseline();
    this.update({ triggersEnabled });
  }
  async saveRule(rule: TriggerRule): Promise<void> {
    validateTriggerRule(rule);
    this.ruleSecrets.delete(rule.id);
    if (this.snapshot.storageError) throw new Error(this.snapshot.storageError);
    const rules = this.snapshot.rules.filter(item => item.id !== rule.id).concat({ ...rule });
    if (rules.length > 100) throw new Error("最多100条触发规则。");
    await this.persist(rules);
  }
  async removeRule(id: string) { this.ruleSecrets.delete(id); await this.persist(this.snapshot.rules.filter(rule => rule.id !== id)); }
  reload() {
    let rules: TriggerRule[] = [], storageError = "";
    try {
      const raw = localStorage.getItem(rulesKey);
      if (raw !== null) {
        if (raw.length > 1024 * 1024) throw new Error("触发规则存档超过1MiB");
        const document = JSON.parse(raw);
        if (document.version !== 1 || !Array.isArray(document.rules) || document.rules.length > 100) throw new Error("触发规则存档格式无效");
        document.rules.forEach(validateTriggerRule);
        rules = document.rules;
      }
    } catch (error) { storageError = `触发规则存档无法读取，原文已保留。${String(error)}`; }
    this.ruleSecrets.clear();
    this.update({ rules, storageError });
    this.resetMatchBaseline();
  }
  private async persist(rules: TriggerRule[]) {
    if (!navigator.locks) throw new Error("当前环境无法取得触发规则保存锁。");
    await navigator.locks.request(rulesKey, () => {
      const before = localStorage.getItem(rulesKey);
      if (before !== null) {
        const document = JSON.parse(before);
        if (document.version !== 1 || !Array.isArray(document.rules)) throw new Error("规则存档已变化，请重新读取。");
        if (JSON.stringify(document.rules) !== JSON.stringify(this.snapshot.rules)) throw new Error("其它窗口已修改触发规则，请重启当前工作台载入。");
      }
      localStorage.setItem(rulesKey, JSON.stringify({ version: 1, rules }));
      this.update({ rules }); this.resetMatchBaseline();
    });
  }
  async test(rule: TriggerRule, text: string): Promise<string> {
    validateTriggerRule(rule);
    const result = await this.match(text.slice(-8192), [rule]);
    if (result.errors.length) throw new Error(result.errors[0].message);
    return `匹配 ${result.matches.length} 次`;
  }
  emergencyStop() {
    this.generation++; this.ruleSecrets.clear();
    this.update({ broadcast: false, triggersEnabled: false });
    for (const id of this.activePrograms) void this.actionEpoch.then(expectedEpoch => invoke("terminal_action_cancel", { id, expectedEpoch })).catch(error => this.notice(String(error)));
  }
  private synchronize = () => {
    if (this.disposed) return;
    const snapshots = this.manager.getSnapshot();
    for (const [id, stream] of this.streams) {
      const snapshot = snapshots.find(item => item.sessionId === stream.runtime.sessionId);
      if (!snapshot || snapshot.attempt !== stream.attempt || snapshot.status === "error" || snapshot.status === "disconnected" || stream.paneId && !stream.runtime.hasPane(stream.paneId)) {
        stream.detach.forEach(remove => remove()); this.streams.delete(id);
        for (const [ruleId, secret] of this.ruleSecrets) if (secret.sessionId === stream.runtime.sessionId && secret.attempt === stream.attempt && (!stream.paneId || secret.paneId === stream.paneId)) this.ruleSecrets.delete(ruleId);
      }
    }
    for (const snapshot of snapshots) {
      if (this.streams.has(snapshot.sessionId) || snapshot.status !== "connected") continue;
      const runtime = this.manager.get(snapshot.sessionId)!;
      const stream: StreamState = { runtime, attempt: snapshot.attempt, strip: new TriggerTextStream(), tail: "", offset: 0,
        work: Promise.resolve(), queued: 0, lastEnd: new Map(), lastAction: new Map(), hits: new Map(), detach: [] };
      stream.detach.push(runtime.onInput(event => this.broadcast(stream, event)), runtime.onOutput(event => { if (event.attempt === stream.attempt) this.output(this.paneStream(stream, event.paneId), event.text); }));
      this.streams.set(snapshot.sessionId, stream);
    }
    const targets = this.snapshot.targets.filter(target => {
      const snapshot = snapshots.find(item => item.sessionId === target.sessionId);
      return snapshot?.attempt === target.attempt && snapshot.status === "connected" && (!target.paneId || this.manager.get(target.sessionId)?.hasPane(target.paneId)) && !(target.paneId ? this.manager.get(target.sessionId)?.tmux?.getPaneTransfer(target.paneId) : this.manager.get(target.sessionId)?.transfer)?.isTransferring();
    });
    if (targets.length !== this.snapshot.targets.length) this.update({ targets, broadcast: this.snapshot.broadcast && targets.length > 1 });
  };
  private broadcast(stream: StreamState, event: TerminalInputEvent) {
    if (event.localCommandOnly || !this.snapshot.broadcast || !["input", "paste"].includes(event.origin) || typeof event.data !== "string"
      || !this.snapshot.targets.some(target => target.sessionId === stream.runtime.sessionId && target.attempt === event.attempt && target.paneId === event.paneId)) return;
    const failed = new Set<BroadcastTarget>();
    for (const target of [...this.snapshot.targets]) {
      if (target.sessionId === stream.runtime.sessionId && target.paneId === event.paneId) continue;
      if (!this.manager.get(target.sessionId)?.sendInput(event.data, "broadcast", target.attempt, target.paneId)) {
        failed.add(target);
        this.notice(`广播目标输入队列已满或连接失效，已移出广播组 ${target.sessionId}${target.paneId ?? ""}`);
      }
    }
    if (failed.size) {
      const targets = this.snapshot.targets.filter(target => !failed.has(target));
      this.update({ targets, broadcast: targets.length > 1 });
    }
  }
  private paneStream(parent: StreamState, paneId?: string): StreamState {
    if (!paneId) return parent;
    const key = `${parent.runtime.sessionId}\0${paneId}`;
    let stream = this.streams.get(key);
    if (!stream) {
      stream = { runtime: parent.runtime, attempt: parent.attempt, paneId, strip: new TriggerTextStream(), tail: "", offset: 0,
        work: Promise.resolve(), queued: 0, lastEnd: new Map(), lastAction: new Map(), hits: new Map(), detach: [] };
      this.streams.set(key, stream);
    }
    return stream;
  }
  private output(stream: StreamState, output: string) {
    if (!this.snapshot.triggersEnabled) return;
    const text = stream.strip.feed(output);
    if (!text) return;
    const combined = stream.tail + text;
    const base = stream.offset - stream.tail.length;
    stream.offset += text.length;
    stream.tail = combined.slice(-8192);
    const rules = this.snapshot.rules.filter(rule => rule.enabled && (!rule.hostId || rule.hostId === stream.runtime.getSnapshot().host.id));
    if (!rules.length) return;
    if (stream.queued >= 32) { this.emergencyStop(); this.notice("触发器处理队列达到预算，已紧急停止自动动作。"); return; }
    // A large output frame is processed in bounded overlapping windows.
    const windows: Array<{ text: string; base: number }> = [];
    for (let start = 0; start < combined.length; start += 4096) windows.push({ text: combined.slice(start, start + 8192), base: base + start });
    if (windows.length > 256) { this.emergencyStop(); this.notice("单次触发文本超过处理预算，已停止自动动作。"); return; }
    const generation = this.generation;
    stream.queued++;
    stream.work = stream.work.then(async () => {
      for (const window of windows) {
        if (!this.current(stream, generation)) return;
        const result = await this.match(window.text, rules);
        if (!this.current(stream, generation)) return;
        if (result.errors.length) throw new Error(result.errors.map(error => `规则 ${error.ruleId} · ${error.message}`).join("；"));
        for (const match of result.matches) {
          const rule = rules.find(item => item.id === match.ruleId)!;
          const end = window.base + match.end;
          if (end <= (stream.lastEnd.get(rule.id) ?? 0)) continue;
          stream.lastEnd.set(rule.id, end);
          if (!this.current(stream, generation)) return;
          const count = stream.hits.get(rule.id) ?? 0;
          if (count >= rule.maxHits || Date.now() - (stream.lastAction.get(rule.id) ?? 0) < rule.cooldown) continue;
          stream.lastAction.set(rule.id, Date.now()); stream.hits.set(rule.id, count + 1);
          this.update({ hits: { ...this.snapshot.hits, [rule.id]: (this.snapshot.hits[rule.id] ?? 0) + 1 } });
          await this.act(rule, stream, generation);
        }
      }
    }).catch(error => { if (this.current(stream, generation)) { this.emergencyStop(); this.notice(`触发处理已停止。${String(error)}`); } }).finally(() => { stream.queued--; });
  }
  private current(stream: StreamState, generation: number) {
    return !this.disposed && this.snapshot.triggersEnabled && generation === this.generation
      && this.manager.get(stream.runtime.sessionId) === stream.runtime && stream.runtime.getSnapshot().attempt === stream.attempt
      && stream.runtime.getSnapshot().status === "connected" && (!stream.paneId || stream.runtime.hasPane(stream.paneId))
      && !(stream.paneId ? stream.runtime.tmux?.getPaneTransfer(stream.paneId) : stream.runtime.transfer)?.isTransferring();
  }
  private async act(rule: TriggerRule, stream: StreamState, generation: number) {
    if (!this.current(stream, generation)) return;
    if (rule.action === "notice") this.notice(`${stream.runtime.getSnapshot().host.name} · ${rule.name} · ${rule.value}`);
    else if (rule.action === "send") stream.runtime.sendInput(rule.value, "trigger", stream.attempt, stream.paneId);
    else if (rule.action === "command") {
      if (!this.commandResolver) throw new Error("命令仓库尚未就绪。");
      const transient = this.ruleSecrets.get(rule.id);
      const secrets = transient?.sessionId === stream.runtime.sessionId && transient.attempt === stream.attempt && transient.paneId === stream.paneId ? transient.values : {};
      stream.runtime.sendPrepared(this.commandResolver(rule, stream.runtime, secrets, transient?.definition, stream.paneId), true, stream.paneId);
    } else {
      if (this.activePrograms.size >= 4) throw new Error("本地程序动作队列达到4项预算。");
      const id = crypto.randomUUID(); this.activePrograms.add(id); this.update({ running: this.activePrograms.size });
      try {
        const expectedEpoch = await this.actionEpoch;
        if (!this.current(stream, generation)) return;
        const result = await invoke<{ code: number | null; cancelled: boolean; truncated: boolean }>("terminal_action_run", { id, expectedEpoch, program: rule.value, arguments: rule.arguments });
        this.notice(`${rule.name} · 本地程序退出 ${result.code ?? "未知"}${result.cancelled ? " · 已取消或超时" : ""}${result.truncated ? " · 输出达到预算" : ""}`);
      } finally { this.activePrograms.delete(id); this.update({ running: this.activePrograms.size }); }
    }
  }
  private match(text: string, rules: TriggerRule[]): Promise<WorkerReply> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("./terminal-trigger.worker.ts", import.meta.url), { type: "module" });
      const timer = setTimeout(() => { worker.terminate(); reject(new Error("正则匹配超过500毫秒，工作线程已终止。")); }, 500);
      const finish = () => { clearTimeout(timer); worker.terminate(); };
      worker.onmessage = event => { finish(); resolve(event.data); };
      worker.onerror = event => { finish(); reject(new Error(event.message)); };
      worker.postMessage({ id: 1, text, rules: rules.map(({ id, pattern, regex }) => ({ id, pattern, regex })) });
    });
  }
  dispose() { this.emergencyStop(); this.disposed = true; this.detachManager(); for (const stream of this.streams.values()) stream.detach.forEach(remove => remove()); this.streams.clear(); this.listeners.clear(); }
}
