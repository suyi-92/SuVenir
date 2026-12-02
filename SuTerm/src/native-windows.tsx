import { createContext, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, Dialog as EmbeddedDialog, Notice, useTheme, type DialogProps, type DialogHandle, type ThemeMode, type ThemePreset } from "@sukit/primitives";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { createPortal, flushSync } from "react-dom";
import { createViewEncoder, decodeNativeEventArgs } from "./native-view-protocol";
import { mainModalKinds, nativeModalState, nativeWindowBlocked, type NativeModalState, type NativeWindowKind } from "./native-window-registry";
import { nativeSftpChunks } from "./native-sftp-transport";
import { encodeNativeWindowPayload } from "./native-window-payload";
import "./native-window.css";

type Session = { ownerEpoch: number; clientEpoch: number; windowId: string };
interface PublishedView {
  session: Session;
  lease: string;
  revision: number;
}
interface PendingDisplay extends PublishedView { acknowledged: boolean }
export interface NativeInputFlushHandle { completion: Promise<void>; release(): Promise<void> }
interface Descriptor { kind: NativeWindowKind; mountToken: string; title: string; description?: ReactNode; children?: ReactNode; footer?: ReactNode; open: boolean; busy?: boolean; sourceKey?: string; authOwner?: string; onOpenChange(open: boolean): void; modal?: boolean; size?: string; }
interface SurfaceRecord {
  descriptor: Descriptor;
  encoder: ReturnType<typeof createViewEncoder>;
  handlers: Map<string, (...values: unknown[]) => unknown>;
  view: Record<string, unknown>;
  lease: string;
  opening: string;
  nativeLease?: string;
  revision: number;
  fingerprint: string;
  sourceKey?: string;
  error: string;
  maintenanceError: string;
  shown: boolean;
  publishing: boolean;
  dirty: boolean;
  lastPublished: PublishedView | null;
  lastDisplayed: PublishedView | null;
  pendingDisplay: PendingDisplay | null;
  dispatched: Set<string>;
  returnFocus: HTMLElement | null;
  fallbackFocus: HTMLElement | null;
  entryFocus: Element | null;
  hiding?: Promise<void>;
}
interface MaintenanceAction {
  record: SurfaceRecord;
  lease: string;
  completion: Promise<void>;
}
const emptyModal = nativeModalState([]);
const nextCommit = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function availableReturnTarget(target: Element | null): target is HTMLElement {
  return target instanceof HTMLElement && target.isConnected && target !== document.body && target !== document.documentElement
    && !target.matches(':disabled, [aria-disabled="true"]') && !target.closest('[inert], [hidden], [aria-hidden="true"]')
    && target.getClientRects().length > 0 && getComputedStyle(target).visibility === "visible";
}
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
function flushEmbeddedInputs(): NativeInputFlushHandle {
  const token = crypto.randomUUID();
  const pending: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent("native-editor-freeze", { detail: { token, frozen: true } }));
  window.dispatchEvent(new CustomEvent("native-editor-flush", { detail: { waitUntil: (work: Promise<unknown>) => pending.push(work) } }));
  const completion = Promise.all(pending).then(() => undefined);
  let release: Promise<void> | undefined;
  return {
    completion,
    release: () => release ??= completion.catch(() => undefined).then(() => {
      window.dispatchEvent(new CustomEvent("native-editor-freeze", { detail: { token, frozen: false } }));
    }),
  };
}

/** A single owner for view leases. It contains no SSH or storage implementation. */
export class NativeWindowsOwner {
  readonly records = new Map<NativeWindowKind, SurfaceRecord>();
  private listeners = new Set<() => void>();
  private state: NativeModalState = emptyModal;
  private theme: ThemeMode = "dark";
  private themePreset: ThemePreset = "paper";
  private ownerEpoch = 0;
  private listeningReady = false;
  private starting: Promise<void> | null = null;
  private cleanup: (() => void)[] = [];
  private disposed = false;
  private opening = new Map<NativeWindowKind, {lease: string; promise: Promise<void>}>();
  private nativeOperations = new Map<NativeWindowKind, Promise<void>>();
  private nativeLeases = new Map<NativeWindowKind, string>();
  private flushes = new Map<string, { lease: string; session: Session; resolve(): void; reject(error: Error): void }>();
  private inputDisplayWaiters = new Set<() => void>();
  private maintenanceActions = new Map<NativeWindowKind, MaintenanceAction>();
  // Native clients retain their session and revision after a source unmounts.
  private revisions = new Map<NativeWindowKind, number>();
  async withPicker<T>(kind: NativeWindowKind | undefined, operation: () => Promise<T>): Promise<T> {
    await this.start();
    if (this.disposed) throw new Error("桌面窗口服务已关闭。");
    if (kind && !this.records.get(kind)?.descriptor.open) throw new Error("发起文件选择的窗口已关闭，请重新操作。");
    const lease = crypto.randomUUID();
    const ownerEpoch = this.ownerEpoch;
    await invoke("native_windows_picker_owner", { kind: kind ?? null, main: !kind, lease, ownerEpoch });
    try { return await operation(); }
    finally { if (!this.disposed && this.ownerEpoch === ownerEpoch) await invoke("native_windows_picker_owner", { kind: null, lease, ownerEpoch }); }
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private notify() { this.state = { ...this.state }; for (const listener of this.listeners) listener(); }
  setTheme(theme: ThemeMode) { if (this.theme === theme) return; this.theme = theme; for (const kind of this.records.keys()) this.schedule(kind); }
  setThemePreset(preset: ThemePreset) { if (this.themePreset === preset) return; this.themePreset = preset; for (const kind of this.records.keys()) this.schedule(kind); }
  private scopes() {
    const next = nativeModalState([...this.records.values()].filter(record => record.descriptor.open).map(record => record.descriptor));
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    for (const [kind, record] of this.records) {
      if (kind !== "sftp-editor" && !nativeWindowBlocked(kind, this.state) && nativeWindowBlocked(kind, next)) record.encoder.reset();
    }
    this.state = next; this.notify();
    for (const kind of this.records.keys()) this.schedule(kind);
  }
  async start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = (async () => {
      this.ownerEpoch = await invoke<number>("native_windows_owner_register");
      if (this.disposed) return;
      if (!this.ownerEpoch) throw new Error("桌面窗口服务没有完成初始化。");
      this.cleanup.push(await listen<{ windowId: string; id: number }>("native-window-request", event => { void this.dispatch(event.payload).catch(error => this.failById(event.payload.windowId, error)); }));
      this.cleanup.push(await listen<string>("native-window-client", event => { const kind = this.kindById(event.payload); if (kind) void this.clientChanged(kind); }));
      this.cleanup.push(await listen<PublishedView>("native-window-displayed", event => this.displayed(event.payload)));
      this.cleanup.push(await listen<{ nonce: string; lease: string; session: Session; error?: string }>("native-window-flushed", event => {
        const pending = this.flushes.get(event.payload.nonce);
        const session = event.payload.session;
        if (!pending || pending.lease !== event.payload.lease || !session
          || pending.session.ownerEpoch !== session.ownerEpoch
          || pending.session.clientEpoch !== session.clientEpoch
          || pending.session.windowId !== session.windowId) return;
        this.flushes.delete(event.payload.nonce);
        if (event.payload.error) pending.reject(new Error(event.payload.error));
        else pending.resolve();
      }));
      this.cleanup.push(await listen<{kind: string; lease?: string}>("native-window-close", event => {
        const kind = this.kindById(event.payload.kind); const record = kind && this.records.get(kind);
        if (record && record.lease === event.payload.lease) {
          if (["sftp", "forward", "sftp-editor", "sftp-maintenance", "shared-recovery", "terminal-workflow"].includes(kind!)) void emitTo(`app-${kind}`, "native-window-close-intent", { lease: event.payload.lease });
          else void this.close(kind!);
        } else if (kind) this.schedule(kind);
      }));
      this.listeningReady = true;
      for (const record of this.records.values()) if (record.descriptor.open) void this.show(record.descriptor.kind);
    })().catch(error => { this.starting = null; this.listeningReady = false; this.ownerEpoch = 0; for (const cleanup of this.cleanup.splice(0)) cleanup(); for (const record of this.records.values()) { record.error = errorText(error); } this.notify(); throw error; });
    return this.starting;
  }
  private kindById(id: string) { return [...this.records.keys()].find(kind => id === kind || id === `app-${kind}`); }
  private failById(id: string, error: unknown) { const kind = this.kindById(id); if (kind) this.fail(kind, error); }
  private fail(kind: NativeWindowKind, error: unknown) { const record = this.records.get(kind); if (record && record.error !== errorText(error)) { record.error = errorText(error); this.notify(); } }
  private async clientChanged(kind: NativeWindowKind) {
    const record = this.records.get(kind);
    if (!record) return;
    record.dirty = true;
    const pending = record.pendingDisplay;
    if (pending) {
      let session: Session;
      try {
        session = await invoke<Session>("native_windows_owner_status", { ownerEpoch: this.ownerEpoch, kind });
      } catch (error) {
        if (!this.disposed && this.records.get(kind) === record && record.pendingDisplay === pending) this.fail(kind, error);
        return;
      }
      if (this.records.get(kind) !== record || this.disposed) return;
      if (record.pendingDisplay === pending && (pending.session.ownerEpoch !== session.ownerEpoch
        || pending.session.clientEpoch !== session.clientEpoch || pending.session.windowId !== session.windowId)) {
        record.pendingDisplay = null;
      }
    }
    this.schedule(kind);
  }
  private displayed(notice: PublishedView) {
    if (!notice || !notice.session) return;
    const kind = this.kindById(notice.session.windowId);
    const record = kind && this.records.get(kind);
    const pending = record?.pendingDisplay;
    if (!record || !pending || pending.lease !== notice.lease || pending.revision !== notice.revision
      || pending.session.ownerEpoch !== notice.session.ownerEpoch || pending.session.clientEpoch !== notice.session.clientEpoch
      || pending.session.windowId !== notice.session.windowId) return;
    pending.acknowledged = true;
    record.lastDisplayed = { session: notice.session, lease: notice.lease, revision: notice.revision };
    if (!record.publishing) {
      record.pendingDisplay = null;
      if (record.dirty) this.schedule(kind!);
    }
    this.inputsChanged();
  }
  update(descriptor: Descriptor) {
    let record = this.records.get(descriptor.kind);
    if (!record) {
      record = {
        descriptor,
        encoder: createViewEncoder(),
        handlers: new Map(),
        view: {},
        lease: crypto.randomUUID(),
        opening: crypto.randomUUID(),
        revision: this.revisions.get(descriptor.kind) ?? 0,
        fingerprint: "",
        sourceKey: descriptor.sourceKey,
        error: "",
        maintenanceError: "",
        shown: false,
        publishing: false,
        dirty: false,
        lastPublished: null,
        lastDisplayed: null,
        pendingDisplay: null,
        dispatched: new Set(),
        returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
        fallbackFocus: null, entryFocus: document.activeElement,
      };
      this.records.set(descriptor.kind, record);
    }
    const wasOpen = record.descriptor.open;
    const titleChanged = record.descriptor.title !== descriptor.title;
    const sourceChanged = record.sourceKey !== descriptor.sourceKey || record.descriptor.mountToken !== descriptor.mountToken;
    const ownerChanged = record.descriptor.authOwner !== descriptor.authOwner;
    if (descriptor.open && (!wasOpen || descriptor.mountToken !== record.descriptor.mountToken || descriptor.kind === "auth" && sourceChanged)) {
      record.opening = crypto.randomUUID();
      record.hiding = undefined;
    }
    if (sourceChanged || !wasOpen && descriptor.open) { record.encoder.reset(); record.lease = crypto.randomUUID(); record.sourceKey = descriptor.sourceKey; record.dispatched.clear(); record.pendingDisplay = null; record.maintenanceError = ""; }
    record.descriptor = descriptor;
    this.inputsChanged();
    this.scopes();
    if (!descriptor.open) { record.pendingDisplay = null; if (record.shown) void this.hide(descriptor.kind, record); return; }
    if (!wasOpen) {
      record.entryFocus = document.activeElement;
      record.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      record.fallbackFocus = null;
    }
    if (!record.shown && !record.error && this.ownerEpoch) void this.show(descriptor.kind);
    else if (descriptor.kind === "auth" && (sourceChanged || ownerChanged) && this.ownerEpoch) void this.show(descriptor.kind);
    else if ((titleChanged || sourceChanged || ownerChanged) && this.nativeLeases.has(descriptor.kind)) this.syncMetadata(descriptor.kind, record);
    this.schedule(descriptor.kind);
  }
  remove(kind: NativeWindowKind, mountToken: string) { const record = this.records.get(kind); if (!record || record.descriptor.mountToken !== mountToken) return; if (kind === "auth") this.clearAuthentication(record.lease); record.pendingDisplay = null; record.descriptor = {...record.descriptor,open:false}; record.encoder.reset(); if (record.shown) void this.hide(kind, record); this.records.delete(kind); this.inputsChanged(); this.scopes(); }
  private clearAuthentication(lease: string) { void emitTo("app-auth", "native-window-auth-clear", {lease}).catch(() => undefined); }
  private encode(record: SurfaceRecord) {
    const d = record.descriptor;
    const encoded = record.encoder.encodeView({ tree: d.children, footer: d.footer, description: d.description });
    record.handlers = encoded.handlers;
    const view = { kind: d.kind, lease: record.lease, opening: record.opening, title: d.title, description: encoded.description, tree: encoded.tree, footer: encoded.footer,
      modal: d.modal !== false, blocked: nativeWindowBlocked(d.kind, this.state), busy: !!d.busy || this.maintenanceActions.get(d.kind)?.record === record && this.maintenanceActions.get(d.kind)?.lease === record.lease,
      theme: this.theme, themePreset: this.themePreset, ...(d.kind === "host" && this.state.hostSupportOpen && !this.state.mainModal ? { blockedByHostSupport: true } : {}),
      ...(record.maintenanceError ? { error: record.maintenanceError } : {}) };
    const fingerprint = JSON.stringify(view);
    if (fingerprint !== record.fingerprint) { record.fingerprint = fingerprint; record.revision++; this.revisions.set(d.kind, record.revision); }
    record.view = view;
  }
  private schedule(kind: NativeWindowKind) {
    const record = this.records.get(kind);
    if (!record) return;
    record.dirty = true;
    // Theme and modal updates can schedule a retained record without show().
    // Its first display ACK must already have a listener before any frame sends.
    if (record.publishing || record.pendingDisplay || !this.ownerEpoch || !this.listeningReady || !record.descriptor.open) return;
    record.publishing = true;
    queueMicrotask(() => { void (async () => {
      let publication: PendingDisplay | null = null;
      let publishingLease = record.lease;
      try {
        while (record.dirty && !record.pendingDisplay && record.descriptor.open && !this.disposed) {
          publication = null;
          record.dirty = false;
          await this.nativeSettled(kind);
          if (this.records.get(kind) !== record || !record.descriptor.open || this.disposed) break;
          this.encode(record);
          const publishedLease = record.lease;
          publishingLease = publishedLease;
          let expected = await invoke<Session>("native_windows_owner_status", { ownerEpoch: this.ownerEpoch, kind });
          if (this.records.get(kind) !== record || !record.descriptor.open || this.disposed) break;
          if (record.lease !== publishedLease) {
            record.dirty = true;
            continue;
          }
          const publishedRevision = record.revision;
          const publishedView = record.view;
          const previous = record.lastPublished;
          const alreadyPublished = previous !== null
            && previous.session.ownerEpoch === expected.ownerEpoch
            && previous.session.clientEpoch === expected.clientEpoch
            && previous.session.windowId === expected.windowId
            && previous.lease === publishedLease
            && previous.revision === publishedRevision;
          if (!alreadyPublished) {
            const serialized = JSON.stringify(publishedView);
            if (serialized.length <= 64 * 1024) {
              publication = { session: expected, lease: publishedLease, revision: publishedRevision, acknowledged: false };
              record.pendingDisplay = publication;
              await invoke("native_windows_owner_publish", {
                expected,
                frame: { type: "view", revision: publishedRevision, view: publishedView },
              });
            } else {
              const payload = await encodeNativeWindowPayload(serialized);
              await this.nativeSettled(kind);
              if (this.records.get(kind) !== record || !record.descriptor.open || this.disposed) break;
              if (record.lease !== publishedLease) {
                record.dirty = true;
                continue;
              }
              // Compression can outlive an attach. Re-read the current session
              // so its first publication always starts with this payload's part 0.
              expected = await invoke<Session>("native_windows_owner_status", { ownerEpoch: this.ownerEpoch, kind });
              if (this.records.get(kind) !== record || !record.descriptor.open || this.disposed) break;
              if (record.lease !== publishedLease) {
                record.dirty = true;
                continue;
              }
              // The generic broker accepts 16 MiB frames. A 1 Mi UTF-16 chunk
              // needs at most 6 MiB of JSON data plus the fixed frame metadata.
              const chunks = nativeSftpChunks(payload.data, 1024 * 1024);
              publication = { session: expected, lease: publishedLease, revision: publishedRevision, acknowledged: false };
              record.pendingDisplay = publication;
              for (let part = 0; part < chunks.length; part++) {
                await invoke("native_windows_owner_publish", {
                  expected,
                  frame: {
                    type: "data",
                    revision: publishedRevision,
                    part,
                    total: chunks.length,
                    data: chunks[part],
                    encoding: payload.encoding,
                  },
                });
              }
              await invoke("native_windows_owner_publish", {
                expected,
                frame: { type: "commit", revision: publishedRevision, encoding: payload.encoding },
              });
            }
            // A partial or stale publication must not suppress the next full view.
            if (this.records.get(kind) !== record || record.lease !== publishedLease) continue;
            record.lastPublished = { session: expected, lease: publishedLease, revision: publishedRevision };
            if (record.pendingDisplay === publication && publication?.acknowledged) record.pendingDisplay = null;
          }
          if (record.error) { record.error = ""; this.notify(); }
        }
      } catch (error) {
        const currentPublication = record.pendingDisplay === publication;
        if (currentPublication) record.pendingDisplay = null;
        if (this.records.get(kind) === record && record.lease === publishingLease && (publication === null || currentPublication)) this.fail(kind, error);
      } finally {
        record.publishing = false;
        if (this.records.get(kind) === record && record.dirty && !record.pendingDisplay && record.descriptor.open && !this.disposed) {
          this.schedule(kind);
        }
      }
    })(); });
  }
  private nativeOperation(kind: NativeWindowKind, operation: () => Promise<void>) {
    const next = (this.nativeOperations.get(kind) ?? Promise.resolve()).catch(() => undefined).then(operation);
    this.nativeOperations.set(kind, next); return next;
  }
  private async nativeSettled(kind: NativeWindowKind) {
    for (;;) {
      const opening = this.opening.get(kind)?.promise, operation = this.nativeOperations.get(kind);
      if (opening) await opening;
      if (operation) await operation;
      if (this.opening.get(kind)?.promise === opening && this.nativeOperations.get(kind) === operation) return;
    }
  }
  private ownerKind(kind: NativeWindowKind, descriptor: Descriptor) {
    if (kind === "host-support") return "host";
    if (kind === "ssh-config-preview" && descriptor.sourceKey === "check") return "check";
    if (kind === "auth") {
      if (descriptor.authOwner === "tmux-verification") return this.records.get("shared-recovery")?.descriptor.open ? "shared-recovery" : "main";
      if (descriptor.authOwner === "recovery") return this.records.get("session-recovery")?.descriptor.open ? "session-recovery" : "main";
      return descriptor.authOwner === "check" ? "check" : "main";
    }
    if (kind === "sftp-editor-close") return "sftp-editor";
    if (kind === "sftp-properties" || kind === "sftp-history" || kind === "sftp-editor") return null;
    if (kind.startsWith("sftp-")) return "main";
    return mainModalKinds.includes(kind) ? "main" : null;
  }
  private syncMetadata(kind: NativeWindowKind, record: SurfaceRecord) {
    const lease = record.lease, descriptor = record.descriptor;
    const ownerEpoch = this.ownerEpoch;
    void this.nativeOperation(kind, async () => {
      if (this.disposed || this.records.get(kind) !== record || record.lease !== lease) return;
      await invoke("native_windows_update", {kind,lease,ownerEpoch,title:descriptor.title,ownerKind:this.ownerKind(kind,descriptor)});
      this.nativeLeases.set(kind, lease);
    }).catch(error => { if (this.records.get(kind) === record && record.lease === lease) this.fail(kind,error); });
  }
  show(kind: NativeWindowKind): Promise<void> {
    const record = this.records.get(kind); if (!record?.descriptor.open) return Promise.resolve();
    const lease = record.lease;
    const existing = this.opening.get(kind);
    if (existing) return existing.lease === lease ? existing.promise : existing.promise.then(() => this.show(kind));
    const operation = this.showWindow(kind, record, lease).finally(() => {
      this.opening.delete(kind);
      const current = this.records.get(kind);
      if (current?.descriptor.open && current.lease !== lease) void this.show(kind);
    });
    this.opening.set(kind, {lease,promise:operation}); return operation;
  }
  private async showWindow(kind: NativeWindowKind, record: SurfaceRecord, lease: string): Promise<void> {
    try {
      record.shown = true;
      await this.start();
      const host = kind === "host-support" ? this.records.get("host") : undefined;
      const hostLease = host?.lease;
      if (kind === "host-support") await this.nativeSettled("host");
      if (this.disposed || this.records.get(kind) !== record || record.lease !== lease || !record.descriptor.open) return;
      const d = record.descriptor;
      const ownerEpoch = this.ownerEpoch;
      await this.nativeOperation(kind, async () => {
        if (this.disposed || this.records.get(kind) !== record || record.lease !== lease || !record.descriptor.open) return;
        if (kind === "host-support" && (!host || this.records.get("host") !== host || !host.descriptor.open || hostLease !== host.lease || this.nativeLeases.get("host") !== hostLease)) {
          throw new Error("主机编辑窗口未就绪，请重新打开。");
        }
        await invoke("native_windows_show", { kind, lease, opening: record.opening, ownerEpoch, title: d.title, ownerKind:this.ownerKind(kind,d),
          width: kind === "sftp-properties" || kind === "host-support" || kind === "auth" ? undefined : d.size === "wide" || kind === "sftp" ? 1200 : 760,
          height: kind === "sftp-properties" || kind === "host-support" || kind === "auth" ? undefined : kind === "sftp" ? 820 : 720 });
        this.nativeLeases.set(kind,lease);
      });
      if (this.records.get(kind) !== record || record.lease !== lease || !record.descriptor.open) return;
      record.shown = true; record.error = ""; this.notify(); this.schedule(kind);
    } catch (error) { if (this.records.get(kind) === record && record.lease === lease) { record.shown = false; this.fail(kind, error); } }
  }
  private hide(kind: NativeWindowKind, record: SurfaceRecord, lease = record.lease) {
    return record.hiding ??= this.hideAndReturn(kind, record, lease);
  }
  private async hideAndReturn(kind: NativeWindowKind, record: SurfaceRecord, lease: string) {
    record.shown = false;
    const ownerEpoch = this.ownerEpoch;
    try { await this.nativeOperation(kind, async () => {
      const current = this.records.get(kind);
      if (current && (current !== record || current.lease !== lease)) return;
      const nativeLease = this.nativeLeases.get(kind); if (!nativeLease) return;
      await invoke("native_windows_hide", {kind,lease:nativeLease,ownerEpoch});
      const latest = this.records.get(kind);
      if (latest && (latest !== record || latest.lease !== lease || latest.descriptor.open)) return;
      const owner = this.ownerKind(kind,record.descriptor);
      if (owner && owner !== "main") return; // The native parent restores its own child control on unblock.
      const active = document.activeElement;
      if (active !== record.entryFocus && active !== record.returnFocus && availableReturnTarget(active)) return;
      const target = availableReturnTarget(record.returnFocus) ? record.returnFocus : record.fallbackFocus;
      if (availableReturnTarget(target)) target.focus({preventScroll:true});
    }); }
    catch (error) { if (this.records.get(kind) === record && record.lease === lease) this.fail(kind, error); }
  }
  async close(kind: NativeWindowKind) {
    const record = this.records.get(kind); if (!record?.descriptor.open) return false;
    const lease = record.lease;
    if (record.descriptor.busy || this.maintenanceActions.has(kind)) { this.schedule(kind); return false; }
    if (kind === "auth") this.clearAuthentication(lease);
    record.descriptor.onOpenChange(false);
    await nextCommit();
    if (this.records.get(kind) !== record || record.lease !== lease || record.descriptor.open) return false;
    await this.hide(kind, record, lease);
    if (this.records.get(kind) !== record || record.lease !== lease) return false;
    const auth = this.records.get("auth"); if (auth?.descriptor.open) void this.show("auth");
    return !record.error;
  }
  flushInputs(): NativeInputFlushHandle {
    const tokens = [...this.records.values()].filter(record => record.descriptor.kind === "sftp-editor" && record.descriptor.open && record.lastPublished).map(record => ({ nonce: crypto.randomUUID(), published: record.lastPublished! }));
    const completion = Promise.all(tokens.map(async ({ nonce, published }) => {
      let timer: ReturnType<typeof setTimeout>;
      const completed = new Promise<void>((resolve, reject) => {
        this.flushes.set(nonce, { lease: published.lease, session: published.session, resolve, reject });
        timer = setTimeout(() => { this.flushes.delete(nonce); reject(new Error("窗口输入同步超时，请回到编辑窗口检查草稿后重试。")); }, 15_000);
      });
      try {
        await emitTo("app-sftp-editor", "native-window-flush", { nonce, lease: published.lease, session: published.session });
        await completed;
      } finally { clearTimeout(timer!); this.flushes.delete(nonce); }
    })).then(() => undefined);
    let release: Promise<void> | undefined;
    return {
      completion,
      release: () => release ??= completion.catch(() => undefined)
        .then(() => Promise.all(tokens.map(({ nonce, published }) => this.resumeInputToken(nonce, published))))
        .then(() => undefined),
    };
  }
  private inputsChanged() { for (const listener of this.inputDisplayWaiters) listener(); }
  private resumeInputToken(nonce: string, original: PublishedView): Promise<void> {
    const session = original.session;
    return new Promise((resolve, reject) => {
      let done = false, checking = false;
      const finish = (error?: unknown) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.inputDisplayWaiters.delete(check);
        if (error) reject(error); else resolve();
      };
      const same = (current: Session) => current.ownerEpoch === session.ownerEpoch && current.clientEpoch === session.clientEpoch && current.windowId === session.windowId;
      const check = () => {
        if (done) return;
        if (this.disposed || this.ownerEpoch !== session.ownerEpoch) { finish(); return; }
        if (checking) return;
        const record = this.records.get("sftp-editor");
        const open = record?.descriptor.open === true;
        const displayed = record?.lastDisplayed;
        if (open && (!displayed || displayed.lease !== record.lease)) return;
        if (displayed && !same(displayed.session)) { finish(); return; }
        const lease = displayed?.lease ?? original.lease;
        checking = true;
        void invoke<Session>("native_windows_owner_status", { ownerEpoch: this.ownerEpoch, kind: "sftp-editor" }).then(async current => {
          if (!open) await this.nativeSettled("sftp-editor");
          if (done || this.disposed || this.ownerEpoch !== session.ownerEpoch) return;
          if (!same(current)) { finish(); return; }
          const latest = this.records.get("sftp-editor");
          if (latest !== record || (latest?.descriptor.open === true) !== open || latest?.lastDisplayed !== displayed || open && latest?.lease !== lease) {
            checking = false;
            check();
            return;
          }
          await emitTo("app-sftp-editor", "native-window-resume-inputs", { nonce, session, lease });
          finish();
        }).catch(finish);
      };
      const timer = setTimeout(() => finish(new Error("编辑窗口尚未确认新来源，输入仍保留，请重新连接视图核实。")), 15_000);
      this.inputDisplayWaiters.add(check); check();
    });
  }
  private startMaintenanceAction(kind: NativeWindowKind, record: SurfaceRecord, lease: string, ownerEpoch: number, pickerLease: string | undefined, result: Promise<unknown>): void {
    const action: MaintenanceAction = { record, lease, completion: Promise.resolve() };
    this.maintenanceActions.set(kind, action);
    let operationError = "";
    action.completion = Promise.resolve(result).catch(error => {
      operationError = errorText(error).slice(0, 2048) || "维护操作未完成，请核实计划及逐项结果。";
    }).then(async () => {
      if (pickerLease && !this.disposed && this.ownerEpoch === ownerEpoch) {
        try { await invoke("native_windows_picker_owner", { kind: null, lease: pickerLease, ownerEpoch }); }
        catch (error) { operationError ||= errorText(error).slice(0, 2048); }
      }
      if (this.maintenanceActions.get(kind) !== action) return;
      this.maintenanceActions.delete(kind);
      await nextCommit();
      if (this.disposed || this.ownerEpoch !== ownerEpoch || this.records.get(kind) !== record || record.lease !== lease || !record.descriptor.open) return;
      record.maintenanceError = operationError;
      try { this.encode(record); this.schedule(kind); }
      catch (error) { this.fail(kind, error); }
    });
  }
  private async maintenanceAccepted(kind: NativeWindowKind, record: SurfaceRecord, lease: string, ownerEpoch: number): Promise<Record<string, unknown>> {
    await nextCommit();
    if (this.disposed || this.ownerEpoch !== ownerEpoch || this.records.get(kind) !== record || record.lease !== lease || !record.descriptor.open) return { accepted: true, superseded: true };
    this.encode(record);
    this.schedule(kind);
    const revision = record.revision;
    const deadline = Date.now() + 10_000;
    while (record.lastPublished?.lease !== lease || record.lastPublished.revision < revision) {
      if (this.disposed || this.ownerEpoch !== ownerEpoch || this.records.get(kind) !== record || record.lease !== lease || !record.descriptor.open) return { accepted: true, superseded: true };
      if (Date.now() >= deadline) throw new Error("维护操作已受理，但状态视图尚未送达。请重新打开窗口核实，勿重复执行。");
      await nextCommit();
    }
    return { accepted: true, revision };
  }
  private async dispatch(payload: { windowId: string; id: number }) {
    const claim = await invoke<{ session: Session; command: { operation: string; args: Record<string, unknown> } } | null>("native_windows_owner_claim", { ownerEpoch: this.ownerEpoch, ...payload });
    if (!claim || this.disposed) return;
    let value: unknown = null, error: unknown = null;
    const kind = this.kindById(payload.windowId);
    try {
      const record = kind && this.records.get(kind);
      if (!record || !record.descriptor.open) throw new Error("原窗口已关闭，请重新打开后操作。");
      const args = claim.command.args;
      if (args.lease !== record.lease) throw new Error("本次操作的目标已变化，请重新打开。");
      if (claim.command.operation === "close") {
        await this.close(kind!);
        if (record.descriptor.open) { this.encode(record); this.schedule(kind!); value = { revision: record.revision }; }
      }
      else if (claim.command.operation === "event") {
        const handlerId = typeof args.handlerId === "string" ? args.handlerId : "";
        this.encode(record);
        const handler = record.handlers.get(handlerId);
        if (!handler) {
          error = { notAccepted: { code: "staleCapability", message: "界面已更新，刚才的操作未执行；后续排队输入或保存已取消，请核对最新内容后重新操作。", lease: record.lease, revision: record.revision } };
          this.schedule(kind!);
        } else {
          const documentSynchronization = kind === "sftp-editor" && record.encoder.documentHandlers.has(handlerId);
          const maintenanceCancellation = (kind === "sftp" || kind === "sftp-maintenance") && record.encoder.cancelHandlers.has(handlerId);
          const maintenanceAction = (kind === "sftp" || kind === "sftp-editor" || kind === "sftp-maintenance" || kind === "shell-commands" || kind === "terminal-workflow" || kind === "terminal-recordings") && record.encoder.maintenanceActionHandlers.has(handlerId);
          if (!documentSynchronization && nativeWindowBlocked(kind!, this.state)) throw new Error("请先处理当前确认或认证，再重新操作。");
          if (!documentSynchronization && !maintenanceCancellation && (record.descriptor.busy || this.maintenanceActions.has(kind!))) throw new Error("原操作正在执行，请等待结果，勿重复提交。");
          const eventKey = `${claim.session.clientEpoch}:${String(args.eventId ?? payload.id)}`;
          if (record.dispatched.has(eventKey)) throw new Error("此操作已受理，请查看原操作结果。");
          record.dispatched.add(eventKey);
          while (record.dispatched.size > 256) record.dispatched.delete(record.dispatched.values().next().value!);
          const picker = !maintenanceCancellation && (kind === "sftp" || kind === "terminal-workflow" || kind === "terminal-recordings" || kind === "shell-commands" || kind !== "sftp-editor" && kind!.startsWith("sftp-"));
          const pickerLease = crypto.randomUUID();
          const ownerEpoch = this.ownerEpoch;
          let detached = false;
          if (picker) await invoke("native_windows_picker_owner", { kind, lease: pickerLease, ownerEpoch });
          try {
            let result: unknown;
            flushSync(() => { result = handler(...decodeNativeEventArgs(args.values)); });
            if (maintenanceAction) {
              if (!(result instanceof Promise)) throw new Error("维护操作未返回受管结果，请核实当前计划。");
              record.maintenanceError = "";
              this.startMaintenanceAction(kind!, record, String(args.lease), ownerEpoch, picker ? pickerLease : undefined, result);
              detached = true;
              value = await this.maintenanceAccepted(kind!, record, String(args.lease), ownerEpoch);
            } else {
              const resultValue = await result;
              if (resultValue !== undefined) value = { result: resultValue };
            }
          }
          finally { if (picker && !detached) await invoke("native_windows_picker_owner", { kind: null, lease: pickerLease, ownerEpoch }); }
          if (!detached) {
            await nextCommit();
            if (record.lease !== args.lease) value = { superseded: true };
            else if (record.descriptor.open) { this.encode(record); this.schedule(kind!); value = { ...(value as object ?? {}), revision: record.revision }; }
            else value = { closed: true };
          }
        }
      } else throw new Error("不支持的窗口操作。");
    } catch (cause) { error = errorText(cause); }
    await invoke("native_windows_owner_respond", { expected: claim.session, id: payload.id, value, error });
  }
  dispose() { this.disposed = true; this.listeningReady = false; this.inputsChanged(); this.maintenanceActions.clear(); for (const pending of this.flushes.values()) pending.reject(new Error("主窗口已关闭。")); this.flushes.clear(); for (const record of this.records.values()) record.pendingDisplay = null; for (const cleanup of this.cleanup) cleanup(); this.listeners.clear(); }
}

const NativeWindowsContext = createContext<NativeWindowsOwner | null>(null);
export function NativeWindowsProvider({ children }: { children: ReactNode }) {
  // A browser preview may mock the SSH API. It is still an embedded preview,
  // whereas the actual Tauri host has a native origin or injected IPC bridge.
  const [owner] = useState(() => isTauri() && (location.hostname === "tauri.localhost" || location.protocol === "tauri:" || "ipc" in window) ? new NativeWindowsOwner() : null);
  const { mode, preset } = useTheme();
  useEffect(() => {
    if (!owner) return;
    let live = true;
    const timer = setTimeout(() => { if (live) void owner.start().catch(() => undefined); }, 0);
    const pagehide = (event: PageTransitionEvent) => { if (!event.persisted) owner.dispose(); };
    window.addEventListener("pagehide", pagehide);
    return () => { live = false; clearTimeout(timer); window.removeEventListener("pagehide", pagehide); };
  }, [owner]);
  useLayoutEffect(() => { owner?.setTheme(mode); owner?.setThemePreset(preset); }, [owner, mode, preset]);
  return <NativeWindowsContext.Provider value={owner}>{children}{owner && <NativeModalRecall owner={owner} />}</NativeWindowsContext.Provider>;
}
function NativeModalRecall({owner}: {owner: NativeWindowsOwner}) {
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot);
  const target: NativeWindowKind | null = state.authOwner ? "auth" : state.mainModal ?? state.fileModal;
  if (!target) return null;
  return createPortal(<div className="native-window-recall"><Button onClick={() => void owner.show(target)}>找回{target === "auth" ? "工具认证" : "当前窗口"}</Button></div>, document.body);
}
export function useNativeWindows() {
  const owner = useContext(NativeWindowsContext);
  const state = useSyncExternalStore(owner?.subscribe ?? (() => () => undefined), owner?.getSnapshot ?? (() => emptyModal));
  return { ...state, desktop: !!owner, withPicker: <T,>(kind: NativeWindowKind | undefined, operation: () => Promise<T>): Promise<T> => owner ? owner.withPicker(kind, operation) : operation(), flushInputs: () => owner ? owner.flushInputs() : flushEmbeddedInputs(), isBlocked: (kind: NativeWindowKind) => owner ? nativeWindowBlocked(kind,owner.getSnapshot()) : false, show: (kind: NativeWindowKind) => owner?.show(kind) ?? Promise.resolve(), close: (kind: NativeWindowKind) => owner?.close(kind) ?? Promise.resolve(false) };
}
type NativeDialogProps = DialogProps & { nativeKind: NativeWindowKind; nativeSource?: string; nativeBusy?: boolean; nativeAuthOwner?: string };
export function NativeDialog(properties: NativeDialogProps) {
  const owner = useContext(NativeWindowsContext);
  const {nativeKind, nativeSource, nativeBusy, nativeAuthOwner, ...props} = properties;
  if (!owner) return <EmbeddedDialog {...props} />;
  return <OwnedNativeDialog {...properties} />;
}
function OwnedNativeDialog({ nativeKind, nativeSource, nativeBusy, nativeAuthOwner, activationKey, ...props }: NativeDialogProps) {
  const owner = useContext(NativeWindowsContext);
  const mountToken = useRef(crypto.randomUUID());
  const latest = useRef(props); latest.current = props;
  const active = useRef(false);
  const previousOpen = useRef(false);
  const previousActivationKey = useRef(activationKey);
  useSyncExternalStore(owner?.subscribe ?? (() => () => undefined), owner?.getSnapshot ?? (() => emptyModal));
  useImperativeHandle(props.ref, () => ({ activate(options) {
    if (!owner) return false;
    const scopes = owner.getSnapshot();
    const blocked = nativeWindowBlocked(nativeKind, scopes);
    if (blocked && !(nativeKind === "host" && scopes.hostSupportOpen && !scopes.mainModal)) return false;
    const record = owner.records.get(nativeKind);
    if (record) {
      record.entryFocus = document.activeElement;
      if (options?.returnFocus !== undefined) record.returnFocus = options.returnFocus;
      if (options?.fallbackFocus !== undefined) record.fallbackFocus = options.fallbackFocus;
    }
    if (blocked) return false;
    void owner.show(nativeKind); return true;
  } }), [owner, nativeKind]);
  useLayoutEffect(() => {
    if (!owner) return;
    active.current = true;
    const wasOpen = previousOpen.current;
    const keyChanged = activationKey !== undefined && previousActivationKey.current !== activationKey;
    previousOpen.current = props.open;
    previousActivationKey.current = activationKey;
    owner.update({ kind: nativeKind, mountToken: mountToken.current, title: String(props.title), description: props.description, children: props.children, footer: props.footer,
      open: props.open, modal: props.modal, size: props.size, busy: nativeBusy, sourceKey: nativeSource, authOwner: nativeAuthOwner, onOpenChange: props.onOpenChange });
    if (props.open && wasOpen && keyChanged && !nativeWindowBlocked(nativeKind, owner.getSnapshot())) {
      void owner.show(nativeKind);
    }
  });
  useEffect(() => () => { if (active.current) owner?.remove(nativeKind, mountToken.current); }, [owner, nativeKind]);
  if (!owner) return null;
  const error = owner.records.get(nativeKind)?.error;
  return props.open && error ? createPortal(<div className="native-window-owner-error"><Notice tone="danger" title={`${props.title}独立窗口未就绪`}><span role="alert">{error}</span><Button onClick={() => void owner.show(nativeKind)}>重试打开窗口</Button><Button variant="secondary" onClick={() => void owner.close(nativeKind)}>取消</Button></Notice></div>, document.body) : null;
}
