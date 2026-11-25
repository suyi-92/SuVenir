import { useEffect, useState } from "react";
import { Button, Notice, useToast } from "@sukit/primitives";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { NativeAuthentication } from "./native-view-protocol";
import { NativeDialog, useNativeWindows } from "./native-windows";
import { isDesktop, sharedAuthState, sharedAuthRespond, sharedAuthCancel, sharedAuthCancelConsumer, type SharedAuthPrompt } from "./ssh";

export function useSharedAuthentication(): readonly SharedAuthPrompt[] {
  const [prompts, setPrompts] = useState<SharedAuthPrompt[]>([]);
  const { toast } = useToast();
  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    let cleanup: UnlistenFn | undefined;
    void listen<{ message: string }>("ssh-saved-password-error", ({ payload }) => {
      if (active && typeof payload?.message === "string") toast(payload.message);
    }).then(unlisten => {
      if (active) cleanup = unlisten;
      else unlisten();
    }).catch(() => undefined);
    return () => { active = false; cleanup?.(); };
  }, [toast]);
  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await sharedAuthState();
        if (!Array.isArray(next)) throw new Error("共享认证状态格式无效。");
        if (active) setPrompts(previous =>
          previous.length === 0 && next.length === 0
            ? previous
            : JSON.stringify(previous) === JSON.stringify(next) ? previous : next
        );
      } catch { /* The transport also reports startup failures to its consumers. */ }
      finally { if (active) timer = setTimeout(() => { void poll(); }, 250); }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  return prompts;
}

export function SharedAuthentication({ prompt }: { prompt?: SharedAuthPrompt }) {
  const { desktop } = useNativeWindows();
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const identity = prompt ? `${prompt.transportId}:${prompt.epoch}:${prompt.promptId}` : "";
  useEffect(() => { setError(""); setSubmitting(false); }, [identity]);
  if (!prompt) return null;
  const cancel = async () => {
    try { await sharedAuthCancel(prompt.transportId); }
    catch (reason) { setError(String(reason)); }
  };
  const respond = async (response: string, rememberPassword = false) => {
    if (submitting) throw new Error("认证响应正在提交。");
    if (new TextEncoder().encode(response).length > 1023 || /[\0\r\n]/u.test(response)) throw new Error("认证响应超出允许范围。");
    setSubmitting(true); setError("");
    try { await sharedAuthRespond(prompt.transportId, prompt.promptId, response, rememberPassword); }
    catch (reason) { setError(String(reason)); throw reason; }
    finally { setSubmitting(false); }
  };
  return <NativeDialog nativeKind="auth" nativeSource={identity} nativeAuthOwner="shared"
    open dismissOnOutsidePointer={false} title="共享 SSH 认证" description={prompt.target}
    onOpenChange={open => { if (!open) void cancel(); }}>
    <div className="shared-authentication">
      {prompt.waitingConsumers.length > 0 && <section aria-labelledby="shared-authentication-requests-label">
        <h2 id="shared-authentication-requests-label">等待认证的请求</h2>
        <ul className="shared-authentication-requests sk-scroll">
          {prompt.waitingConsumers.map(consumer => <li key={consumer}>
            <span id={`shared-authentication-request-${consumer}`}>{prompt.consumerLabels?.[consumer] ?? consumer}</span>
            <Button type="button" size="sm" variant="ghost" aria-describedby={`shared-authentication-request-${consumer}`}
              onClick={async () => {
                try { await sharedAuthCancelConsumer(prompt.transportId, consumer); }
                catch (reason) { setError(String(reason)); }
              }}>取消此请求</Button>
          </li>)}
        </ul>
      </section>}
      {!desktop && error && <Notice tone="danger">{error}</Notice>}
      <NativeAuthentication scope="shared" promptId={identity} promptText={prompt.text} submitting={submitting} error={error}
        onCancel={cancel} onRespond={respond}
        onRememberAndRespond={prompt.canRememberPassword ? response => respond(response, true) : undefined} />
    </div>
  </NativeDialog>;
}
