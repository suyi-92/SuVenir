import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Button, Checkbox, Notice, TextField } from "@mono-ui/core";
import { NativeSecretField } from "./NativeSecretField";
import { assistantErrorText, refreshAssistantProfile, saveAssistantProfile, testAssistantProfile, useAssistantProfile } from "./assistant-profile";

interface ProfileDraft { endpoint: string; model: string; revision: string | null }

/** The settings window receives field and status props. The key stays out of the view tree. */
export function useAssistantSettings(open: boolean) {
  const { profile, loading, error: readError } = useAssistantProfile(open);
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [replaceKey, setReplaceKey] = useState(false);
  const [removeKey, setRemoveKey] = useState(false);
  const [keyField, setKeyField] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const pending = useRef(false);
  const key = useRef("");
  const generation = useRef(0);
  const saved = { endpoint: profile?.endpoint ?? "", model: profile?.model ?? "", revision: profile?.revision ?? null };
  const fields = draft ?? saved;
  const changed = fields.endpoint.trim() !== saved.endpoint || fields.model.trim() !== saved.model || replaceKey || removeKey;
  const blocked = busy !== null || loading || Boolean(readError);

  function clearKey() {
    key.current = "";
    setReplaceKey(false);
    setKeyField(current => current + 1);
  }

  useEffect(() => {
    if (open) { void refreshAssistantProfile(); return; }
    generation.current++;
    setDraft(null);
    clearKey();
    setRemoveKey(false);
    setStatus("");
    setError("");
  }, [open]);

  function reloadSettings() {
    setDraft(null);
    clearKey();
    setRemoveKey(false);
    setStatus("");
    setError("");
    void refreshAssistantProfile();
  }

  function edit(values: Partial<Pick<ProfileDraft, "endpoint" | "model">>) {
    setDraft(current => ({ ...(current ?? saved), ...values }));
    setStatus("");
    setError("");
  }

  async function run(action: "save" | "test") {
    if (pending.current || blocked) return;
    if (action === "test" && (!profile || changed)) return;
    const current = generation.current;
    pending.current = true;
    setBusy(action);
    setError("");
    setStatus("");
    try {
      if (action === "save") {
        const input = key.current.trim();
        await saveAssistantProfile({ endpoint: fields.endpoint.trim(), model: fields.model.trim(), expectedRevision: fields.revision,
          keyAction: input ? "replace" : removeKey ? "remove" : "keep", ...(input && { apiKey: input }) });
        if (current !== generation.current) return;
        setDraft(null);
        clearKey();
        setRemoveKey(false);
        setStatus("助手设置已保存。");
      } else if (profile) {
        await testAssistantProfile(profile.revision);
        if (current === generation.current) setStatus("连接成功，模型已返回回复。");
      }
    } catch (reason) {
      if (current === generation.current) setError(assistantErrorText(reason));
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  if (!isTauri()) return <Notice tone="info">请在 SuTerm 桌面应用中配置 AI 服务。</Notice>;
  return <form className="host-form" data-setting-item="assistant-profile" onSubmit={event => { event.preventDefault(); void run("save"); }}>
    <fieldset className="host-form-fields" disabled={blocked}>
      <TextField label="AI 服务地址" name="assistant-endpoint" type="url" required maxLength={2048}
        placeholder="https://api.example.net/v1" value={fields.endpoint} onChange={event => edit({ endpoint: event.target.value })} />
      <p className="ssh-hint">填写 HTTPS 基础地址或完整的 Chat Completions 地址。</p>
      <TextField label="模型名称" name="assistant-model" required maxLength={128}
        value={fields.model} onChange={event => edit({ model: event.target.value })} />
      <NativeSecretField label="API 密钥（可选）" name={`assistant-key-${keyField}`} disabled={blocked}
        onValueChange={value => {
          key.current = value;
          setReplaceKey(Boolean(value.trim()));
          if (value) setRemoveKey(false);
          setStatus("");
          setError("");
        }} />
      {profile?.hasKey && <>
        <p className="ssh-hint">已在 Windows 凭据管理器保存密钥。更换服务地址时，请输入新密钥或移除已有密钥。</p>
        <Checkbox label="移除已保存的密钥" checked={removeKey} onCheckedChange={value => {
          if (value === true) clearKey();
          setRemoveKey(value === true);
          setStatus("");
          setError("");
        }} />
      </>}
      <div className="setting-actions">
        <Button type="submit" loading={busy === "save"} disabled={!changed}>保存 AI 设置</Button>
        <Button type="button" variant="secondary" loading={busy === "test"} disabled={!profile || changed}
          onClick={() => void run("test")}>测试连接</Button>
      </div>
    </fieldset>
    {loading && <p role="status" className="ssh-hint">正在读取助手设置…</p>}
    {(readError || error) && <Notice tone="danger" announce>{readError || error}</Notice>}
    {(readError || error.startsWith("助手配置已变更")) && <Button type="button" variant="secondary" onClick={reloadSettings}>重新读取</Button>}
    {status && <p role="status" className="ssh-hint">{status}</p>}
  </form>;
}
