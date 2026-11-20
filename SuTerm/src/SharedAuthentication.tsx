import { useEffect, useState } from "react";
import { Button, Notice } from "@mono-ui/core";
import { NativeAuthentication } from "./native-view-protocol";
import { NativeDialog } from "./native-windows";
import { isDesktop, sharedAuthState, sharedAuthRespond, sharedAuthCancel, sharedAuthCancelConsumer, type SharedAuthPrompt } from "./ssh";

export function useSharedAuthentication(): readonly SharedAuthPrompt[] {
  const [prompts, setPrompts] = useState<SharedAuthPrompt[]>([]);
  useEffect(() => {
    if (!isDesktop()) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await sharedAuthState();
        if (!Array.isArray(next)) throw new Error("共享认证状态格式无效。");
        if (active) setPrompts(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
      } catch { /* The transport also reports startup failures to its consumers. */ }
      finally { if (active) timer = setTimeout(() => { void poll(); }, 250); }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  return prompts;
}

export function SharedAuthentication({ prompt }: { prompt?: SharedAuthPrompt }) {
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const identity = prompt ? `${prompt.transportId}:${prompt.epoch}:${prompt.promptId}` : "";
  useEffect(() => { setError(""); setSubmitting(false); }, [identity]);
  if (!prompt) return null;
  const cancel = async () => {
    try { await sharedAuthCancel(prompt.transportId); }
    catch (reason) { setError(String(reason)); }
  };
  return <NativeDialog nativeKind="auth" nativeSource={identity} nativeAuthOwner="shared"
    open dismissOnOutsidePointer={false} title="共享 SSH 认证" description={prompt.target}
    onOpenChange={open => { if (!open) void cancel(); }}>
    <p>正在等待本次认证</p><ul>{prompt.waitingConsumers.map(consumer => <li key={consumer}>{prompt.consumerLabels?.[consumer] ?? consumer} <Button size="sm" variant="secondary" onClick={async () => { try { await sharedAuthCancelConsumer(prompt.transportId, consumer); } catch (reason) { setError(String(reason)); } }}>取消此请求</Button></li>)}</ul>
    {error && <Notice tone="danger">{error}</Notice>}
    <NativeAuthentication promptId={identity} promptText={prompt.text} submitting={submitting} error={error}
      onCancel={cancel} onRespond={async response => {
        if (submitting) throw new Error("认证响应正在提交。");
        if (new TextEncoder().encode(response).length > 1023 || /[\0\r\n]/u.test(response)) throw new Error("认证响应超出允许范围。");
        setSubmitting(true); setError("");
        try { await sharedAuthRespond(prompt.transportId, prompt.promptId, response); }
        catch (reason) { setError(String(reason)); throw reason; }
        finally { setSubmitting(false); }
      }} />
  </NativeDialog>;
}
