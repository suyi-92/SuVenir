import { Component, Fragment, createElement, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ElementType, type ReactNode } from "react";
import { Button, Checkbox, Notice, TextField, ThemeProvider, ToastProvider, TooltipProvider, useTheme, type ThemeMode, type ThemePreset } from "@sukit/primitives";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Eye, EyeOff } from "lucide-react";
import { WindowTheme } from "./WindowTheme";
import { encodeNativeEventArgs, nativeElementType, type NativeWireValue, type NativeWireElement, type NativeWireHandler } from "./native-view-protocol";
import { decodeNativeWindowPayload, type NativeWindowPayloadEncoding } from "./native-window-payload";
import "./native-window.css";
import "./ConnectionPanel.css";
import "./settings-center.css";
import "./terminal-recording.css";
import "./sftp-files.css";
import "./sftp-editor.css";
import "./linux-host-monitor.css";
import "./linux-service-tools.css";
import "./port-forwarding.css";
import "./tool-connection-check.css";
import "./shell-commands.css";
import "./extension-catalog.css";
import "./scrollbars.css";
// main.tsx loads primitive styles and app.css before this lazy client.
import "./ssh-routing.css";

export interface NativeWindowSession { ownerEpoch: number; clientEpoch: number; windowId: string }
export interface NativeWindowView {
  kind: string; lease: string; opening?: string; title: string; description?: NativeWireValue; tree: NativeWireValue;
  footer?: NativeWireValue; modal: boolean; blocked: boolean; busy?: boolean; blockedByHostSupport?: boolean;
  theme?: ThemeMode; themePreset?: ThemePreset; error?: string;
}
type Frame = { type: "view"; revision: number; view: NativeWindowView }
  | { type: "data"; revision: number; part: number; total: number; data: string; encoding?: NativeWindowPayloadEncoding }
  | { type: "commit"; revision: number; encoding?: NativeWindowPayloadEncoding }
  | { type: "fault"; message: string };
interface Packet { session: NativeWindowSession; sequence: number; frame: Frame }
interface Preparation { session: NativeWindowSession; lease: string }
interface DisplayedView {
  session: NativeWindowSession;
  lease: string;
  revision: number;
  epoch: number;
}
const connectingMessage = "正在连接主窗口…";
interface ClientSnapshot { view: NativeWindowView | null; revision: number; ready: boolean; updating: boolean; error: string; bridgeError: string; generation: number }
type SendEvent = (handlerId: string, values: readonly unknown[], options?: { urgent?: boolean; lease?: string }) => Promise<unknown>;
export interface NativeWindowTransport {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<() => void>;
}
const sameSession = (a: NativeWindowSession | null, b: NativeWindowSession | null | undefined) => !!a && !!b && a.windowId === b.windowId && a.ownerEpoch === b.ownerEpoch && a.clientEpoch === b.clientEpoch;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function clearLocalAuthentication(lease: string | undefined) {
  if (typeof window !== "undefined" && typeof lease === "string") window.dispatchEvent(new CustomEvent("native-auth-clear", { detail: { lease } }));
}
async function flushLocalEditors(): Promise<void> {
  if (typeof window === "undefined") return;
  const pending: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent("native-editor-flush", { detail: { waitUntil: (work: Promise<unknown>) => pending.push(work) } }));
  await Promise.all(pending);
}
function freezeLocalEditors(frozen: boolean, token: string): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("native-editor-freeze", { detail: { token, frozen } }));
}

interface ClosingFocus { target: HTMLElement; surface: Element }
function releaseClosingFocus(view: NativeWindowView | null, lease: string | undefined): ClosingFocus | null {
  if (!view || !["sftp", "forward", "sftp-editor", "sftp-maintenance"].includes(view.kind) || view.busy || view.lease !== lease
    || typeof document === "undefined" || typeof HTMLElement === "undefined") return null;
  const target = document.activeElement;
  if (!(target instanceof HTMLElement)) return null;
  const surface = target.closest?.(`.native-window-surface.native-window-${view.kind}`);
  if (surface?.getAttribute("data-native-lease") !== lease) return null;
  // Release the retained editor before native hide/show can restore it by
  // scrolling. A rejected close can restore it within this same live surface.
  target.blur();
  return { target, surface };
}
function restoreClosingFocus(focus: ClosingFocus, lease: string | undefined) {
  const { target, surface } = focus;
  if (!document.hasFocus() || !target.isConnected || !surface.isConnected || !surface.contains(target)
    || surface.getAttribute("data-native-lease") !== lease
    || document.activeElement !== null && document.activeElement !== document.body) return;
  target.focus({ preventScroll: true });
}

/** A display-only client. It owns no business manager, persistence or polling. */
export class NativeWindowBridge {
  private readonly transport: NativeWindowTransport;
  constructor(transport: NativeWindowTransport = { invoke, listen: (event, handler) => getCurrentWebviewWindow().listen(event, handler) }) { this.transport = transport; }
  private state: ClientSnapshot = { view: null, revision: 0, ready: false, updating: false, error: connectingMessage, bridgeError: "", generation: 0 };
  private session: NativeWindowSession | null = null;
  private lastSession: NativeWindowSession | null = null;
  private desiredLease: string | null = null;
  private requiredDisplay: { lease: string; revision: number } | null = null;
  private sequence = 0;
  private requestId = 0;
  private listeners = new Set<() => void>();
  private cleanup: (() => void)[] = [];
  private attaching: Promise<void> | null = null;
  private receiving: Promise<void> = Promise.resolve();
  private sending: Promise<unknown> = Promise.resolve();
  private sendingGeneration = 0;
  private disposed = false;
  private displayed: DisplayedView | null = null;
  private displayEpoch = 0;
  private viewEpoch = 0;
  private reloading: Promise<void> | null = null;
  private chunk: { revision: number; total: number; next: number; parts: string[]; size: number; encoding?: NativeWindowPayloadEncoding } | null = null;
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<ClientSnapshot>) { if (this.disposed) return; this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
  private clearAuthentication(lease = this.state.view?.lease) { if (this.state.view?.kind === "auth") clearLocalAuthentication(lease); }
  private invalidateDisplay() {
    this.displayEpoch++;
    this.displayed = null;
  }
  private hasDisplayed(session: NativeWindowSession, lease: string | undefined, revision: number) {
    const displayed = this.displayed;
    return displayed !== null
      && sameSession(this.session, session)
      && sameSession(displayed.session, session)
      && displayed.epoch === this.displayEpoch
      && displayed.lease === lease
      && this.state.view?.lease === lease
      && (this.desiredLease === null || this.desiredLease === lease)
      && displayed.revision >= revision
      && (this.requiredDisplay === null || this.requiredDisplay.lease === lease && displayed.revision >= this.requiredDisplay.revision);
  }
  private failed(error: unknown) { this.clearAuthentication(); this.invalidateDisplay(); this.session = null; this.desiredLease = null; this.requiredDisplay = null; this.chunk = null; this.update({ ready: false, updating: false, error: String(error) }); }

  async connect() {
    this.cleanup.push(await this.transport.listen<Packet>("native-window-snapshot", event => {
      this.receiving = this.receiving.then(() => this.receive(event.payload)).catch(error => { if (event.payload && sameSession(this.session, event.payload.session)) this.failed(error); });
    }));
    this.cleanup.push(await this.transport.listen<Preparation>("native-window-preparing", event => {
      // Freeze an old source as soon as preparation arrives, including while a
      // previous commit is asynchronously inflating on the receive queue.
      const preparing = this.prepare(event.payload).catch(error => { if (event.payload && sameSession(this.session, event.payload.session)) this.failed(error); });
      this.receiving = this.receiving.then(() => preparing);
    }));
    this.cleanup.push(await this.transport.listen("native-window-ready", () => {
      if (this.state.view?.kind === "sftp-editor") { this.failed("主窗口已重新连接，请保留当前编辑稿并显式重新连接窗口核实。未同步输入不会自动重放。"); return; }
      void this.reconnect();
    }));
    this.cleanup.push(await this.transport.listen("native-window-revoked", () => this.failed("主窗口或当前窗口已重新连接，请重新取得最新内容。已开始的操作不会自动重放。")));
    this.cleanup.push(await this.transport.listen<{ lease: string }>("native-window-close-intent", event => {
      if (typeof event.payload?.lease === "string") void this.close(event.payload.lease).catch(() => undefined);
    }));
    this.cleanup.push(await this.transport.listen<{ nonce: string; lease: string; session: NativeWindowSession }>("native-window-flush", event => {
      const request = event.payload;
      if (!sameSession(this.session, request.session) || request.lease !== this.state.view?.lease || typeof request.nonce !== "string" || !request.nonce) return;
      freezeLocalEditors(true, request.nonce);
      void flushLocalEditors().then(() => this.sending).then(() => {
        const error = this.state.error || this.state.bridgeError;
        return this.transport.invoke("native_window_flush_ack", { expected: request.session, nonce: request.nonce, lease: request.lease, error: error || null });
      }, error => this.transport.invoke("native_window_flush_ack", { expected: request.session, nonce: request.nonce, lease: request.lease, error: String(error) })).catch(() => undefined);
    }));
    this.cleanup.push(await this.transport.listen<{ nonce: string; session: NativeWindowSession; lease: string }>("native-window-resume-inputs", event => {
      // A rejected patch can invalidate the business session while its own
      // freeze still needs releasing. This only removes the named token.
      if (sameSession(this.session ?? this.lastSession, event.payload?.session) && event.payload.lease === this.state.view?.lease && typeof event.payload.nonce === "string" && event.payload.nonce) freezeLocalEditors(false, event.payload.nonce);
    }));
    this.cleanup.push(await this.transport.listen<{ session: NativeWindowSession; lease: string }>("native-window-reload-intent", event => {
      if (sameSession(this.session,event.payload.session) && event.payload.lease === this.state.view?.lease) void this.reload().catch(() => undefined);
    }));
    this.cleanup.push(await this.transport.listen<{ lease: string }>("native-window-auth-clear", event => {
      if (typeof event.payload?.lease === "string") clearLocalAuthentication(event.payload.lease);
    }));
    await this.reconnect();
  }

  reconnect = (): Promise<void> => {
    if (this.disposed || this.attaching) return this.attaching ?? Promise.resolve();
    this.clearAuthentication();
    this.invalidateDisplay();
    this.session = null; this.desiredLease = null; this.requiredDisplay = null; this.sequence = 0; this.chunk = null;
    this.update({ ready: false, updating: false, revision: 0, error: connectingMessage, bridgeError: "", generation: this.state.generation + 1 });
    this.attaching = this.transport.invoke<NativeWindowSession>("native_window_attach").then(session => {
      if (!object(session) || typeof session.windowId !== "string" || !Number.isSafeInteger(session.ownerEpoch) || !Number.isSafeInteger(session.clientEpoch)) throw new Error("窗口服务返回了无效会话。");
      this.session = session;
      this.lastSession = session;
    }).catch(error => this.failed(error)).finally(() => { this.attaching = null; });
    return this.attaching;
  };

  private async prepare(preparation: Preparation) {
    const attaching = this.attaching;
    if (attaching) await attaching;
    if (this.disposed || !object(preparation) || !object(preparation.session)) return;
    const target = preparation.session;
    if (typeof target.windowId !== "string" || !target.windowId || !Number.isSafeInteger(target.ownerEpoch) || target.ownerEpoch < 1
      || !Number.isSafeInteger(target.clientEpoch) || target.clientEpoch < 0) return;
    if (!this.session) {
      if (attaching || typeof preparation.lease !== "string" || !preparation.lease) return;
      const previous = this.lastSession;
      if (previous && (target.windowId !== previous.windowId || target.ownerEpoch < previous.ownerEpoch
        || target.ownerEpoch === previous.ownerEpoch && target.clientEpoch < previous.clientEpoch)) return;
      // A failed editor still owns local text that its owner may never have received.
      if (this.state.view?.kind === "sftp-editor" && (this.state.view.lease === preparation.lease || previous && target.ownerEpoch !== previous.ownerEpoch)) return;
      // Reopen only reattaches the view. Previously accepted or queued actions stay in their old session.
      await this.reconnect();
      return;
    }
    if (!sameSession(this.session, target)) return;
    if (typeof preparation.lease !== "string" || !preparation.lease) throw new Error("窗口目标标识无效。");
    if (this.desiredLease === preparation.lease) return;
    this.desiredLease = preparation.lease;
    if (this.requiredDisplay?.lease !== preparation.lease) this.requiredDisplay = null;
    if (this.state.view?.lease === preparation.lease) return;
    this.clearAuthentication();
    this.invalidateDisplay();
    // Keep an old assembly intact so all its strict packet sequences can drain.
    this.update({ ready: false, updating: true });
  }

  private async receive(packet: Packet) {
    // Attach notifies main before its command response reaches this WebView.
    // Keep those first packets in this serial queue until their session exists.
    if (this.attaching) await this.attaching;
    if (this.disposed || !packet || !sameSession(this.session, packet.session) || packet.sequence <= this.sequence) return;
    if (packet.sequence !== this.sequence + 1) throw new Error("窗口更新不完整，请重新连接视图。已开始的操作不会自动重放。");
    this.sequence = packet.sequence;
    const frame = packet.frame;
    if (!frame || typeof frame.type !== "string") throw new Error("窗口更新格式无效。");
    if (frame.type === "fault") throw new Error(frame.message);
    if (frame.type === "data") {
      if (!Number.isSafeInteger(frame.revision) || !Number.isSafeInteger(frame.part) || !Number.isSafeInteger(frame.total) || frame.total < 1 || frame.total > 131_072 || typeof frame.data !== "string") throw new Error("窗口更新分块无效。");
      if (frame.encoding !== undefined && frame.encoding !== "gzip-base64") throw new Error("窗口更新编码无效。");
      if (frame.part === 0) {
        // A repeated snapshot needs a fresh complete commit and DOM acknowledgement.
        if (frame.revision === this.state.revision) this.invalidateDisplay();
        this.chunk = { revision: frame.revision, total: frame.total, next: 0, parts: [], size: 0, encoding: frame.encoding };
        this.update({ updating: true });
      }
      const chunk = this.chunk;
      if (!chunk || chunk.revision !== frame.revision || chunk.total !== frame.total || chunk.next !== frame.part) throw new Error("窗口更新分块缺失，请重新连接。");
      if (chunk.encoding !== frame.encoding) throw new Error("窗口更新分块编码不一致，请重新连接。");
      chunk.parts.push(frame.data); chunk.next++; chunk.size += frame.data.length;
      if (chunk.size > 128 * 1024 * 1024) throw new Error("窗口内容超过安全传输上限，请缩小显示范围。");
      return;
    }
    let view: NativeWindowView;
    if (frame.type === "commit") {
      const chunk = this.chunk;
      if (!chunk || chunk.revision !== frame.revision || chunk.next !== chunk.total) throw new Error("窗口更新未完整提交，请重新连接。");
      if (chunk.encoding !== frame.encoding) throw new Error("窗口更新提交编码不一致，请重新连接。");
      this.chunk = null;
      const serialized = await decodeNativeWindowPayload(chunk.parts.join(""), chunk.encoding);
      if (this.disposed || !sameSession(this.session, packet.session)) return;
      const assembled = JSON.parse(serialized);
      view = assembled.type === "view" ? assembled.view : assembled;
    } else if (frame.type === "view") view = frame.view;
    else throw new Error("窗口更新类型无效。");
    if (!object(view) || typeof view.title !== "string" || typeof view.kind !== "string" || typeof view.lease !== "string" || view.opening !== undefined && (typeof view.opening !== "string" || !view.opening) || !Number.isSafeInteger(frame.revision)) throw new Error("窗口内容格式无效。");
    if (this.desiredLease !== null && view.lease !== this.desiredLease) return;
    if (frame.revision < this.state.revision) return;
    if (view.lease !== this.state.view?.lease || frame.revision === this.state.revision) this.invalidateDisplay();
    this.viewEpoch = this.displayEpoch;
    // Do not acknowledge this lease before React actually replaces the old
    // prompt. Windows close must keep referring to what the user has seen.
    const sameDisplayedLease = this.state.ready && this.state.view?.lease === view.lease;
    this.update({ view, revision: frame.revision, ready: sameDisplayedLease, updating: true, error: "" });
  }

  ackDisplayed = async (lease: string, revision: number = this.state.revision) => {
    const expected = this.session;
    const view = this.state.view;
    const epoch = this.viewEpoch;
    if (!expected || !view || view.lease !== lease || this.state.revision !== revision
      || epoch !== this.displayEpoch || this.chunk && this.chunk.revision <= revision
      || this.desiredLease !== null && lease !== this.desiredLease) return;
    try {
      await this.transport.invoke("native_window_client_ready", { expected, lease, revision });
      if (!sameSession(this.session, expected) || epoch !== this.displayEpoch || this.state.view?.lease !== lease
        || this.desiredLease !== null && lease !== this.desiredLease) return;
      // Later revisions may already be arriving. This ACK proves only the DOM
      // revision passed by the actual React commit, never that newer content.
      if (this.displayed === null || this.displayed.revision < revision) {
        this.displayed = { session: expected, lease, revision, epoch };
      }
      // A lower real DOM ACK grants owner publication credit, but cannot clear
      // a newer authoritative revision required before accepting more input.
      const authorized = this.requiredDisplay === null
        || this.requiredDisplay.lease === lease && this.displayed.revision >= this.requiredDisplay.revision;
      if (authorized) this.requiredDisplay = null;
      this.update({ ready: authorized, updating: this.chunk !== null || !this.hasDisplayed(expected, lease, this.state.revision) });
    } catch (error) {
      if (sameSession(this.session, expected) && epoch === this.displayEpoch && this.state.view?.lease === lease) this.failed(error);
    }
  };

  private async waitRevision(revision: number, session: NativeWindowSession) {
    if (this.hasDisplayed(session, this.state.view?.lease, revision)) return;
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const unsubscribe = this.subscribe(() => {
        if (!sameSession(this.session, session)) { clearTimeout(timer); unsubscribe(); reject(new Error("窗口来源已变化，已接受操作请核实结果。")); }
        else if (this.hasDisplayed(session, this.state.view?.lease, revision)) { clearTimeout(timer); unsubscribe(); resolve(); }
      });
      timer = setTimeout(() => { unsubscribe(); reject(new Error("窗口操作已受理，但最新内容尚未到达；请重新连接视图核实，勿重复提交。")); }, 10_000);
    });
  }

  private async waitStable(session: NativeWindowSession, lease: string | undefined) {
    const revision = this.state.revision;
    if (!lease || !sameSession(this.session, session) || this.state.view?.lease !== lease || this.desiredLease !== null && lease !== this.desiredLease) {
      throw new Error("窗口来源已变化，请核对最新内容后重新操作。原请求不会自动重放。");
    }
    if (this.hasDisplayed(session, lease, revision)) return revision;
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const unsubscribe = this.subscribe(() => {
        if (!sameSession(this.session, session) || this.state.view?.lease !== lease || this.desiredLease !== null && lease !== this.desiredLease) { clearTimeout(timer); unsubscribe(); reject(new Error("窗口来源已变化，请核对最新内容后重新操作。原请求不会自动重放。")); }
        else if (this.hasDisplayed(session, lease, revision)) { clearTimeout(timer); unsubscribe(); resolve(); }
      });
      timer = setTimeout(() => { unsubscribe(); reject(new Error("窗口更新尚未完整到达，请重新连接视图。待提交操作不会自动重放。")); }, 10_000);
    });
    return revision;
  }

  private enqueue(operation: "event" | "close", args: Record<string, unknown>, urgent = false, displayedLease?: string): Promise<unknown> {
    const lease = displayedLease ?? this.state.view?.lease;
    // These immediate settings can still close after a failed view, but only
    // against its last authenticated session and the currently shown lease.
    // The broker and owner recheck both identities; no business event uses it.
    const failedViewClose = operation === "close" && ["shared-recovery", "terminal-workflow"].includes(this.state.view?.kind ?? "") && lease === this.state.view?.lease;
    const queuedSession = this.session ?? (failedViewClose ? this.lastSession : null);
    const sendingGeneration = this.sendingGeneration;
    let notAccepted = false;
    let releasedFocus: ClosingFocus | null = null;
    const execute = async () => {
      const expected = queuedSession;
      const currentSession = this.session ?? (failedViewClose && lease === this.state.view?.lease ? this.lastSession : null);
      if (!expected || !sameSession(currentSession, expected)) throw new Error("窗口来源已变化，请核对最新内容后重新操作。原请求不会自动重放。");
      if (!failedViewClose && sendingGeneration !== this.sendingGeneration) { notAccepted = true; throw new Error("后续排队输入或保存已取消，请核对最新内容后重新操作。"); }
      if (this.desiredLease !== null && lease !== this.desiredLease) throw new Error("窗口来源已变化，请核对最新内容后重新操作。原请求不会自动重放。");
      const requiredRevision = operation === "event" ? await this.waitStable(expected, lease) : 0;
      if (!failedViewClose && sendingGeneration !== this.sendingGeneration) { notAccepted = true; throw new Error("后续排队输入或保存已取消，请核对最新内容后重新操作。"); }
      if (operation === "event" && (!this.state.ready || !this.hasDisplayed(expected, lease, requiredRevision))) throw new Error("窗口来源已变化，请核对最新内容后重新操作。原请求不会自动重放。");
      const requestId = ++this.requestId;
      if (operation === "close" && this.state.ready) releasedFocus = releaseClosingFocus(this.state.view, lease);
      const reply = await this.transport.invoke<{ ok: boolean; value?: unknown; error?: unknown; preparing?: Preparation }>("native_window_request", {
        expected, requestId, command: { operation, args: { ...args, lease, revision: operation === "event" ? this.displayed!.revision : this.state.revision } },
      });
      if (!reply?.ok) {
        const refusal = object(reply?.error) && object(reply.error.notAccepted) ? reply.error.notAccepted : null;
        if (reply?.ok === false && operation === "event" && refusal?.code === "staleCapability" && typeof refusal.message === "string" && refusal.message.length > 0 && refusal.message.length <= 1024 && typeof refusal.lease === "string" && refusal.lease.length > 0 && refusal.lease === lease && Number.isSafeInteger(refusal.revision) && Number(refusal.revision) > 0) {
          notAccepted = true;
          if (sameSession(this.session, expected) && (this.desiredLease ?? this.state.view?.lease) === lease) {
            this.sendingGeneration++;
            const awaitingDisplay = !this.hasDisplayed(expected, lease, Number(refusal.revision));
            if (awaitingDisplay) this.requiredDisplay = { lease: refusal.lease, revision: Math.max(Number(refusal.revision), this.requiredDisplay?.lease === lease ? this.requiredDisplay.revision : 0) };
            this.update({ bridgeError: refusal.message, ...(awaitingDisplay ? { ready: false, updating: true } : {}) });
          }
          throw new Error(refusal.message);
        }
        const preparation = reply?.preparing;
        if (reply?.ok === false && typeof reply.error === "string" && object(preparation) && sameSession(expected, preparation.session) && typeof preparation.lease === "string" && preparation.lease && preparation.lease !== lease) {
          // This action was never accepted. Its authoritative target can arrive
          // before the separate notice, but must not replace a newer target.
          this.receiving = this.receiving.then(async () => {
            const target = this.desiredLease ?? this.state.view?.lease;
            if (sameSession(this.session, expected) && (target === lease || target === preparation.lease)) await this.prepare(preparation);
          }).catch(error => { if (sameSession(this.session, expected)) this.failed(error); });
          await this.receiving;
        }
        throw new Error(typeof reply?.error === "string" ? reply.error : "窗口操作未完成。");
      }
      if (sameSession(this.session, expected) && object(reply.value) && Number.isSafeInteger(reply.value.revision)) await this.waitRevision(Number(reply.value.revision), expected);
      return reply.value;
    };
    const scheduled = urgent ? Promise.resolve().then(execute) : this.sending.catch(() => undefined).then(execute);
    if (!urgent) this.sending = scheduled;
    return scheduled.catch(error => {
      // Queued edits cannot be silently lost and followed by a save of an older
      // draft. A failed event freezes this view until explicitly reattached.
      if (!notAccepted && queuedSession && sameSession(this.session, queuedSession) && lease === this.state.view?.lease && (this.desiredLease === null || lease === this.desiredLease)) {
        if (releasedFocus && this.state.ready) restoreClosingFocus(releasedFocus, lease);
        if (operation === "event") this.failed(error);
        else this.update({ bridgeError: String(error) });
      }
      throw error;
    });
  }

  event: SendEvent = (handlerId, values, options) => {
    let encoded: NativeWireValue[];
    try { encoded = encodeNativeEventArgs(values); }
    catch (error) { this.failed(error); return Promise.reject(error); }
    return this.enqueue("event", { handlerId, values: encoded }, options?.urgent, options?.lease);
  };
  close = async (lease?: string) => {
    this.clearAuthentication(lease);
    const token = crypto.randomUUID();
    freezeLocalEditors(true, token);
    try {
      await flushLocalEditors();
      return await this.enqueue("close", {}, !["sftp", "forward", "sftp-editor", "sftp-maintenance", "shared-recovery", "terminal-workflow"].includes(this.state.view?.kind ?? ""), lease);
    } finally { freezeLocalEditors(false, token); }
  };
  reload = (): Promise<void> => {
    if (this.reloading) return this.reloading;
    const expected = this.session, lease = this.state.view?.lease;
    if (!expected || !lease || this.state.view?.kind !== "sftp-editor") return Promise.reject(new Error("编辑窗口尚未完成连接，请稍后刷新。"));
    const token = crypto.randomUUID();
    freezeLocalEditors(true, token);
    this.reloading = (async () => {
      await flushLocalEditors();
      await this.sending;
      if (!sameSession(this.session,expected) || this.state.view?.lease !== lease || !this.state.ready || this.state.error) throw new Error("编辑输入尚未同步，请保留当前内容并重新核实窗口。");
      await this.transport.invoke("native_window_prepare_reload", { expected, lease });
      location.reload();
    })().catch(error => { freezeLocalEditors(false, token); this.update({ bridgeError: String(error) }); throw error; }).finally(() => { this.reloading = null; });
    return this.reloading;
  };
  clearError = () => this.update({ bridgeError: "" });
  dispose() { this.clearAuthentication(); this.invalidateDisplay(); this.disposed = true; for (const cleanup of this.cleanup) cleanup(); this.listeners.clear(); this.session = null; this.lastSession = null; this.desiredLease = null; this.requiredDisplay = null; this.chunk = null; }
}

function isWireElement(value: unknown): value is NativeWireElement { return object(value) && value.$native === "element"; }
function isWireHandler(value: unknown): value is NativeWireHandler { return object(value) && value.$native === "handler" && typeof value.id === "string" && typeof value.event === "string"; }
interface RenderContext { send: SendEvent; revision: number; lease: string; kind: string; interactive: boolean; entered: boolean; requireExplicitOpen: boolean }
const menuTypes = new Set(["DropdownMenu", "SuTermTooltipMenu"]);
const transientTypes = new Set(["SelectField", "Tooltip", "SuTermTooltip", ...menuTypes]);
function wireText(value: NativeWireValue | undefined): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(wireText).join("");
  return isWireElement(value) ? wireText(value.props.children) : "";
}
function decodedProps(node: NativeWireElement, context: RenderContext, path: string) {
  const props = decode(node.props, context, path) as Record<string, unknown>;
  delete props.autoFocus;
  if (["Button","ActionButton","IconButton","ShellCommandFillButton","TextField","SearchField","TextArea","Checkbox","button","input","textarea","select","a","summary"].includes(node.type)) {
    let label = wireText(node.props.children) || String(props.label ?? props["aria-label"] ?? "");
    if (context.kind === "details" && ["重新连接","断开连接"].includes(label)) label = "connection-toggle";
    props["data-native-focus-key"] = JSON.stringify([path,node.type,props.id,props.name,props.form,props.action,label]);
  }
  return props;
}
function makeElement(node: NativeWireElement, context: RenderContext, path: string, props: Record<string, unknown>) {
  const type = nativeElementType(node.type) as ElementType;
  const sourceLocal = transientTypes.has(node.type) || ["NativeClipboardCopy","NativeDownload","SettingsCenter"].includes(node.type);
  const key = `${sourceLocal ? `${context.lease}:` : ""}${node.key ?? path}${transientTypes.has(node.type) ? `:interactive:${context.interactive}` : ""}`;
  if (["Combobox", "SelectField", "Toggle", "Tooltip", "SuTermTooltip", "SftpDirectoryTable", "SftpTextEditor"].includes(node.type)) props.disabled = props.disabled === true || !context.interactive;
  if (menuTypes.has(node.type) && !context.interactive) props.open = false;
  if (node.type === "ShellCommandEditorDialog" && (!context.interactive || !context.entered)) props.open = false;
  return type === Fragment ? createElement(Fragment, {key}, props.children as ReactNode) : createElement(type, {...props,key});
}

function decode(value: NativeWireValue | undefined, context: RenderContext, path: string): unknown {
  if (value == null || typeof value !== "object") return value ?? null;
  if (Array.isArray(value)) return value.map((entry, index) => decode(entry, context, `${path}/${isWireElement(entry) && entry.key != null ? entry.key : index}`));
  if (isWireElement(value)) {
    const key = `${context.lease}:${value.key ?? path}`;
    if (value.type === "NativeAuthentication") return createElement(AuthenticationView,{node:value,context,path,key:`${key}:${String(value.props.promptId)}`});
    const props = decodedProps(value,context,path);
    const controlled = (Object.hasOwn(props,"value") || Object.hasOwn(props,"checked")) && ["onChange","onValueChange","onCheckedChange"].some(name=>typeof props[name] === "function");
    if (controlled) return createElement(ControlledElement,{node:value,context,path,props,key});
    if (menuTypes.has(value.type) && typeof props.open === "boolean") return createElement(ControlledTransient,{node:value,context,path,props,key});
    return makeElement(value,context,path,props);
  }
  if (isWireHandler(value)) return (...args: unknown[]) => {
    for (const arg of args) if (object(arg) && typeof arg.preventDefault === "function" && (value.event === "onSubmit" || value.event === "onClick")) (arg.preventDefault as () => void)();
    const result = context.send(value.id, args, { urgent: value.event === "onCancel", lease: context.lease });
    void result.catch(() => undefined);
    return result.then(reply => object(reply) && Object.hasOwn(reply, "result") ? reply.result : reply);
  };
  if ("$native" in value) throw new Error("窗口内容标记无效。");
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decode(entry, context, `${path}/${key}`)]));
}

function isNewHostKeyConfirmation(promptText: string): boolean {
  // OpenSSH prefixes remote keyboard-interactive prompts with the account and host.
  const lines = promptText.trimEnd().split(/\r?\n/u);
  const authenticity = /^The authenticity of host '[^\r\n]+' can't be established\.?$/u;
  const fingerprint = /^[A-Z0-9][A-Z0-9-]* key fingerprint is:? (?:SHA(?:1|256|384|512):[A-Za-z0-9+/]+|MD5:(?:[0-9a-f]{2}:){15}[0-9a-f]{2})\.?$/u;
  return lines.length >= 3 && authenticity.test(lines[0]) && fingerprint.test(lines[1])
    && lines.at(-1) === "Are you sure you want to continue connecting (yes/no/[fingerprint])?";
}

function AuthenticationView({ node, context, path }: { node: NativeWireElement; context: RenderContext; path: string }) {
  const props = decode(node.props, context, path) as Record<string, unknown>;
  const shared = props.scope === "shared";
  const promptText = String(props.promptText ?? "");
  const hostKeyConfirmation = shared && isNewHostKeyConfirmation(promptText);
  const canRemember = shared && !hostKeyConfirmation && Object.hasOwn(node.props, "onRememberAndRespond");
  const [response, setResponse] = useState(hostKeyConfirmation ? "yes" : "");
  const [remember, setRemember] = useState(false);
  const [visible, setVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const ownerError = typeof props.error === "string" ? props.error : "";
  const pending = submitting || props.submitting === true;
  const clearEpoch = useRef(0);
  useEffect(() => {
    const clear = (event: Event) => {
      if ((event as CustomEvent<{ lease?: unknown }>).detail?.lease !== context.lease) return;
      clearEpoch.current++; setResponse(""); setRemember(false); setVisible(false); setError("");
    };
    window.addEventListener("native-auth-clear", clear);
    return () => window.removeEventListener("native-auth-clear", clear);
  }, [context.lease]);
  async function submit(event: { preventDefault(): void }) {
    event.preventDefault();
    if (pending) return;
    if (new TextEncoder().encode(response).length > 1023 || /[\0\r\n]/u.test(response)) { setError("响应最多 1023 个 UTF-8 字节，不能包含换行或空字符。"); return; }
    setSubmitting(true); setError("");
    const submittedEpoch = clearEpoch.current;
    const respond = canRemember && remember ? props.onRememberAndRespond : props.onRespond;
    const secret = response; setResponse(""); setRemember(false);
    if (shared) setVisible(false);
    try { await (respond as (value: string) => Promise<unknown>)(secret); }
    catch (cause) { if (clearEpoch.current === submittedEpoch) setError(String(cause)); }
    finally { if (clearEpoch.current === submittedEpoch) setSubmitting(false); }
  }
  const revealLabel = visible ? "隐藏输入" : "显示输入";
  const toggleVisibility = () => setVisible(current => !current);
  return <div className={shared ? "native-authentication native-authentication--shared" : "native-authentication"}>
    <pre className="tool-authentication-prompt" tabIndex={shared ? 0 : undefined} role={shared ? "region" : undefined}
      aria-label={shared ? "OpenSSH 提示" : undefined}>{promptText}</pre>
    <form id="native-tool-authentication" onSubmit={event => void submit(event)}>
      <TextField label="认证响应" type={hostKeyConfirmation || visible ? "text" : "password"} value={response} autoComplete="off" disabled={pending} onChange={event => setResponse(event.target.value)}
        trailing={shared && !hostKeyConfirmation && <Button type="button" size="sm" variant="ghost" data-icon-only="" disabled={pending} aria-label={revealLabel} title={revealLabel} aria-pressed={visible} onClick={toggleVisibility}>
          {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
        </Button>} />
      {canRemember && <Checkbox label="记住密码" description="保存在 Windows 凭据管理器" checked={remember} disabled={pending}
        onCheckedChange={value => setRemember(value === true)} />}
      {!shared && <Button type="button" size="sm" variant="ghost" aria-pressed={visible} onClick={toggleVisibility}>{revealLabel}</Button>}
      {(error || ownerError) && <Notice tone="danger">
        {error || ownerError}
        {shared && error && ownerError && error !== ownerError && <div>{ownerError}</div>}
      </Notice>}
      <div className="native-authentication-actions">
        <Button variant="secondary" type="button" onClick={() => {
          setResponse(""); setRemember(false);
          if (shared) setVisible(false);
          void (props.onCancel as () => Promise<unknown>)().catch(() => undefined);
        }}>{shared ? "取消共享认证" : "取消此工具作业"}</Button>
        <Button variant={shared ? "primary" : "secondary"} type="submit" disabled={pending}>提交响应</Button>
      </div>
    </form>
  </div>;
}

/** Controlled fields retain the newest local keystroke until all ordered edits
 * have reached main and their acknowledged view revision has arrived. */
function ControlledElement({ node, context, path, props: incoming }: { node: NativeWireElement; context: RenderContext; path: string; props: Record<string, unknown> }) {
  const props = {...incoming};
  const [optimistic, setOptimistic] = useState<{ property: "value" | "checked"; value: unknown } | null>(null);
  const pending = useRef(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const controlName = typeof props.onChange === "function" ? "onChange" : typeof props.onValueChange === "function" ? "onValueChange" : typeof props.onCheckedChange === "function" ? "onCheckedChange" : null;
  const property = controlName === "onCheckedChange" || typeof props.checked === "boolean" ? "checked" : "value";
  if (controlName && (Object.hasOwn(props, "value") || Object.hasOwn(props, "checked"))) {
    const handler = props[controlName] as (...values: unknown[]) => Promise<unknown>;
    props[controlName] = (...args: unknown[]) => {
      const event = args[0];
      const next = controlName === "onChange" && object(event) && object(event.target) ? event.target[property] : args[0];
      pending.current++; setOptimistic({ property, value: next });
      void handler(...args).catch(() => undefined).finally(() => {
        pending.current--;
        if (pending.current === 0 && mounted.current) setOptimistic(null);
      });
    };
    if (optimistic) props[optimistic.property] = optimistic.value;
  }
  return makeElement(node,context,path,props);
}

function ControlledTransient({node,context,path,props:incoming}:{node:NativeWireElement;context:RenderContext;path:string;props:Record<string,unknown>}) {
  const props={...incoming},suppressed=useRef(context.requireExplicitOpen && props.open === true);
  const [,render]=useState(0);
  if(props.open === false)suppressed.current=false;
  if(!context.interactive && props.open === true)suppressed.current=true;
  if(suppressed.current)props.open=false;
  const change=incoming.onOpenChange;
  props.onOpenChange=(open:boolean)=>{
    if(!context.interactive)return;
    if(open){suppressed.current=false;render(value=>value+1);}
    if(typeof change === "function")return (change as (value:boolean)=>unknown)(open);
  };
  return makeElement(node,context,path,props);
}

export function NativeWindowSurface({ view, revision, send, onClose, onDisplayed, disabled = false }: { view: NativeWindowView; revision: number; send: SendEvent; onClose(lease: string): void; onDisplayed?(lease: string, revision: number): void; disabled?: boolean }) {
  const root = useRef<HTMLElement>(null);
  const composing = useRef<EventTarget | null>(null);
  const located = useRef<Element | null>(null);
  const locationToken = useRef<string | null>(null);
  const rememberedFocus = useRef<HTMLElement | null>(null);
  const rememberedFocusKey = useRef<string | null>(null);
  const opening = view.opening ?? view.lease;
  const [entered, setEntered] = useState<string | null>(null);
  const rememberedOpening = useRef<string | null>(null);
  const awaitingEntry = entered !== opening;
  const focusPending = useRef(true);
  const focusCurrent = useRef<() => void>(() => undefined);
  const initialLease = useRef(view.lease);
  const context = { send, revision, lease: view.lease, kind:view.kind, interactive:!disabled&&!view.blocked,
    entered: !awaitingEntry, requireExplicitOpen:initialLease.current!==view.lease };
  const titleInCaption = view.kind === "host" || view.kind === "host-support" || view.kind === "sftp-properties" || view.kind === "terminal-settings" || view.kind === "ssh-settings" || view.kind === "settings";
  useLayoutEffect(() => { onDisplayed?.(view.lease, revision); }, [view, revision, onDisplayed]);
  focusCurrent.current = () => {
    const surface = root.current;
    if (!surface) return;
    const requested = document.documentElement.dataset.nativeOpening;
    if (requested && requested !== opening) { surface.inert = true; return; }
    if (requested) delete document.documentElement.dataset.nativeOpening;
    surface.inert = false;
    if (!focusPending.current || disabled || view.blocked || !document.hasFocus()) return;
    if (awaitingEntry) {
      rememberedFocus.current = null;
      rememberedFocusKey.current = null;
      rememberedOpening.current = opening;
      surface.focus({ preventScroll: true });
      if (document.activeElement !== surface) return;
      focusPending.current = false;
      setEntered(opening);
      return;
    }
    const usable = (candidate: Element | null): candidate is HTMLElement => candidate instanceof HTMLElement
      && surface.contains(candidate) && candidate.isConnected && candidate.getClientRects().length > 0
      && !candidate.matches(':disabled, [aria-disabled="true"]') && !candidate.closest('[inert], [hidden], [aria-hidden="true"]')
      && getComputedStyle(candidate).visibility !== "hidden";
    focusPending.current = false;
    if (view.kind === "shell-commands" && document.activeElement?.closest('[role="dialog"][data-state="open"]')) return;
    if (usable(document.activeElement)) return;
    const key = rememberedOpening.current === opening ? rememberedFocusKey.current : null;
    const equivalent = key && [...surface.querySelectorAll('[data-native-focus-key]')].find(node => node.getAttribute('data-native-focus-key') === key && usable(node));
    const target = (usable(rememberedFocus.current) ? rememberedFocus.current : null) || equivalent || surface;
    if (target instanceof HTMLElement && document.activeElement !== target) target.focus({ preventScroll: true });
  };
  // The source lease can change during a live connection or a directory refresh.
  // Only a new opening invalidates this window's chosen control and selection.
  useLayoutEffect(() => { focusPending.current = true; focusCurrent.current(); }, [disabled, view.blocked, view.lease, opening]);
  useEffect(() => {
    const restore = () => focusCurrent.current();
    window.addEventListener("focus", restore);
    return () => window.removeEventListener("focus", restore);
  }, []);
  useEffect(() => {
    const target = root.current?.querySelector('[data-native-located="true"], [data-located="true"]') ?? null;
    const token = target?.getAttribute("data-native-location-token") ?? null;
    if (target && (target !== located.current || token !== locationToken.current)) target.scrollIntoView({ block: "nearest" });
    located.current = target;
    locationToken.current = token;
  }, [revision]);
  return <main ref={root} role="dialog" aria-label={view.title} className={`native-window-surface native-window-${view.kind}`} tabIndex={-1}
    data-native-opening={opening} data-native-lease={view.lease} data-native-revision={revision}
    onFocusCapture={event => { if (!awaitingEntry && event.target instanceof HTMLElement && event.target !== root.current) { rememberedFocus.current = event.target; rememberedFocusKey.current=event.target.getAttribute('data-native-focus-key');rememberedOpening.current = opening; } }}
    onCompositionStartCapture={event => { composing.current = event.target; }} onCompositionEndCapture={() => { composing.current = null; }} onBlurCapture={event => { if (composing.current === event.target) composing.current = null; }}
    onKeyDown={event => {
      if (event.key === "Tab" && !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && root.current?.contains(event.target as Node)) {
        const surface = root.current;
        const stops = [...surface.querySelectorAll<HTMLElement>('button,input:not([type="hidden"]),textarea,select,a[href],summary,[tabindex],[contenteditable="true"]')]
          .filter(node => node.tabIndex >= 0 && !node.matches(':disabled, [aria-disabled="true"]') && !node.closest('[hidden],[inert],[aria-hidden="true"]') && node.getClientRects().length && getComputedStyle(node).visibility === "visible")
          .sort((a,b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
        const edge = event.shiftKey ? stops[0] : stops.at(-1);
        if (event.target === surface || view.modal && event.target === edge) {
          event.preventDefault();
          (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
        }
        return;
      }
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || composing.current === event.target || document.querySelector('.sk-select-content[data-state="open"], [data-sk-menu-content][data-state="open"], [data-sk-popover-content][data-state="open"], .sk-combobox-list[data-state="open"], .sk-tooltip[data-state="instant-open"], .sk-tooltip[data-state="delayed-open"]')) return;
      if (view.kind === "shell-commands" && !root.current?.contains(event.target as Node)) return;
      event.preventDefault(); if (!view.busy) onClose(view.lease);
    }}>
    {(!titleInCaption || view.description) && <header className="native-window-header"><div>
      {!titleInCaption && <h1>{view.title}</h1>}
      {view.description && <div className="native-window-description">{decode(view.description, context, "description") as ReactNode}</div>}
    </div></header>}
    {view.error && <Notice tone="danger">{view.error}</Notice>}
    {view.blocked && !view.blockedByHostSupport && <Notice tone="info">请先处理当前确认或认证。此窗口内容保留，已开始的任务继续由主窗口管理。</Notice>}
    <div className="native-window-body sk-scroll" inert={disabled || view.blocked || awaitingEntry} aria-disabled={disabled || view.blocked || undefined}>{decode(view.tree, context, "tree") as ReactNode}</div>
    {view.footer && <footer className="native-window-footer" inert={disabled || view.blocked || awaitingEntry}>{decode(view.footer, context, "footer") as ReactNode}</footer>}
  </main>;
}

class NativeRenderBoundary extends Component<{ children: ReactNode; retry(): void }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(error: unknown) { return { error: String(error) }; }
  render() { return this.state.error ? <div className="native-window-failure"><Notice tone="danger">窗口内容显示失败：{this.state.error}</Notice><Button onClick={this.props.retry}>重新连接窗口</Button></div> : this.props.children; }
}

function NativeClientView() {
  const [bridge] = useState(() => new NativeWindowBridge());
  const state = useSyncExternalStore(bridge.subscribe, bridge.getSnapshot);
  const [showConnecting, setShowConnecting] = useState(false);
  const { setMode, setPreset } = useTheme();
  useEffect(() => { void bridge.connect(); return () => bridge.dispose(); }, [bridge]);
  useEffect(() => {
    if (state.error !== connectingMessage || state.view) {
      setShowConnecting(false);
      return;
    }
    const timer = window.setTimeout(() => setShowConnecting(true), 360);
    return () => window.clearTimeout(timer);
  }, [state.error, state.view]);
  useEffect(() => {
    const reload = (event: KeyboardEvent) => {
      if (bridge.getSnapshot().view?.kind !== "sftp-editor" || event.key !== "F5" && !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r")) return;
      event.preventDefault();
      void bridge.reload().catch(() => undefined);
    };
    window.addEventListener("keydown",reload,true);
    return () => window.removeEventListener("keydown",reload,true);
  }, [bridge]);
  useLayoutEffect(() => { if (state.view?.theme) setMode(state.view.theme); }, [state.view?.theme, setMode]);
  useLayoutEffect(() => { if (state.view?.themePreset) setPreset(state.view.themePreset); }, [state.view?.themePreset, setPreset]);
  const close = (lease: string) => { void bridge.close(lease).catch(() => undefined); };
  const visibleError = state.error === connectingMessage && !state.view && !showConnecting ? "" : (state.error || state.bridgeError);
  return <div className="native-window-client">
    {visibleError && <div className="native-window-status"><Notice tone={state.ready ? "danger" : "info"}><span role={state.ready ? "alert" : "status"}>{visibleError}</span>{state.ready && !state.error ? <Button size="sm" onClick={bridge.clearError}>关闭提示</Button> : state.error !== connectingMessage && <Button size="sm" onClick={() => void bridge.reconnect()}>重新连接窗口</Button>}</Notice></div>}
    {state.view && <NativeRenderBoundary key={state.generation} retry={() => void bridge.reconnect()}><NativeWindowSurface view={state.view} revision={state.revision} send={bridge.event} onClose={close} onDisplayed={bridge.ackDisplayed} disabled={!state.ready} /></NativeRenderBoundary>}
  </div>;
}

export function NativeWindowClient() { return <ThemeProvider defaultPreset="paper" defaultMode="dark" storageKey="suterm-theme-v2" legacyModeStorageKey="mono-theme"><TooltipProvider delayDuration={0}><ToastProvider duration={3200}><WindowTheme /><NativeClientView /></ToastProvider></TooltipProvider></ThemeProvider>; }
