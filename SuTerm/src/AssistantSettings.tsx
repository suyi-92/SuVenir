import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Button, Checkbox, Combobox, Notice, TextField } from "@mono-ui/core";
import { NativeSecretField } from "./NativeSecretField";
import {
  assistantErrorText, queryAssistantModels, refreshAssistantProfile, saveAssistantProfile, testAssistantProfile, useAssistantProfile,
  type AssistantModelQuery,
} from "./assistant-profile";

interface ProfileDraft { endpoint: string; model: string; revision: string | null }
interface ModelRequest { revision: string | null; hasKey: boolean }
type ModelQuery = { request: ModelRequest } & (
  { phase: "loading" } | { phase: "ready"; models: string[] } | { phase: "error"; error: string }
);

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
  const [modelQuery, setModelQuery] = useState<ModelQuery | null>(null);
  const pending = useRef(false);
  const modelRequest = useRef<{ source: ModelRequest; pending: boolean } | null>(null);
  const key = useRef("");
  const generation = useRef(0);
  const saved = { endpoint: profile?.endpoint ?? "", model: profile?.model ?? "", revision: profile?.revision ?? null };
  const hasSavedKey = profile?.hasKey ?? false;
  const fields = draft ?? saved;
  const changed = fields.endpoint.trim() !== saved.endpoint || fields.model.trim() !== saved.model || replaceKey || removeKey;
  const blocked = busy !== null || loading || Boolean(readError);
  const query = modelQuery?.request.revision === saved.revision && modelQuery.request.hasKey === hasSavedKey ? modelQuery : null;
  const models = query?.phase === "ready" ? query.models : [];
  const queryError = query?.phase === "error" ? query.error : "";

  function clearModelQuery() {
    modelRequest.current = null;
    setModelQuery(null);
  }

  function clearKey() {
    key.current = "";
    setReplaceKey(false);
    setKeyField(current => current + 1);
  }

  useEffect(() => {
    if (open) { void refreshAssistantProfile(); return; }
    generation.current++;
    clearModelQuery();
    setDraft(null);
    clearKey();
    setRemoveKey(false);
    setStatus("");
    setError("");
  }, [open]);

  useEffect(() => { clearModelQuery(); }, [saved.revision, hasSavedKey]);

  function reloadSettings() {
    clearModelQuery();
    setDraft(null);
    clearKey();
    setRemoveKey(false);
    setStatus("");
    setError("");
    void refreshAssistantProfile();
  }

  function edit(values: Partial<Pick<ProfileDraft, "endpoint" | "model">>) {
    if (values.endpoint !== undefined && values.endpoint.trim() !== fields.endpoint.trim()) clearModelQuery();
    setDraft(current => ({ ...(current ?? saved), ...values }));
    setStatus("");
    setError("");
  }

  function connectionInput(): AssistantModelQuery {
    const apiKey = key.current.trim();
    return {
      endpoint: fields.endpoint.trim(), expectedRevision: fields.revision,
      keyAction: apiKey ? "replace" : removeKey ? "remove" : "keep", ...(apiKey && { apiKey }),
    };
  }

  async function discoverModels() {
    if (!open || pending.current || blocked || modelRequest.current?.pending || !fields.endpoint.trim()) return;
    const request = { revision: saved.revision, hasKey: hasSavedKey };
    modelRequest.current = { source: request, pending: true };
    setModelQuery({ request, phase: "loading" });
    try {
      const models = await queryAssistantModels(connectionInput());
      if (modelRequest.current?.source === request) setModelQuery({ request, phase: "ready", models });
    } catch (reason) {
      if (modelRequest.current?.source === request) setModelQuery({ request, phase: "error", error: assistantErrorText(reason) });
    } finally {
      if (modelRequest.current?.source === request) modelRequest.current.pending = false;
    }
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
        clearModelQuery();
        await saveAssistantProfile({ ...connectionInput(), model: fields.model.trim() });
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
      <NativeSecretField label="API 密钥（可选）" name={`assistant-key-${keyField}`} disabled={blocked}
        onValueChange={value => {
          if (value.trim() !== key.current.trim()) clearModelQuery();
          key.current = value;
          setReplaceKey(Boolean(value.trim()));
          if (value.trim()) setRemoveKey(false);
          setStatus("");
          setError("");
        }} />
      {hasSavedKey && <>
        <p className="ssh-hint">已在 Windows 凭据管理器保存密钥。更换服务地址时，请输入新密钥或移除已有密钥。</p>
        <Checkbox label="移除已保存的密钥" checked={removeKey} onCheckedChange={value => {
          clearModelQuery();
          if (value === true) clearKey();
          setRemoveKey(value === true);
          setStatus("");
          setError("");
        }} />
      </>}
      <div className="assistant-model-field">
        <TextField label="模型名称" name="assistant-model" required maxLength={128}
          value={fields.model} onChange={event => edit({ model: event.target.value })} />
        <Button type="button" variant="secondary" loading={query?.phase === "loading"} disabled={blocked || !fields.endpoint.trim()}
          onClick={() => void discoverModels()}>查询模型</Button>
      </div>
      {query?.phase === "ready" && (models.length ? <>
        <Combobox label="选择已查询的模型" value={models.includes(fields.model) ? fields.model : null}
          options={models.map(id => ({ value: id, label: id }))} clearable={false} disabled={blocked}
          onValueChange={value => {
            if (value !== null && modelRequest.current?.source === query.request && models.includes(value)) edit({ model: value });
          }} />
        <p role="status" className="ssh-hint">已查询到 {models.length} 个模型。</p>
      </> : <p role="status" className="ssh-hint">服务未返回可用模型，请手动填写模型名称。</p>)}
      {queryError && <Notice tone="danger" announce>{queryError}</Notice>}
      <div className="setting-actions">
        <Button type="submit" loading={busy === "save"} disabled={!changed}>保存 AI 设置</Button>
        <Button type="button" variant="secondary" loading={busy === "test"} disabled={!profile || changed}
          onClick={() => void run("test")}>测试连接</Button>
      </div>
    </fieldset>
    {loading && <p role="status" className="ssh-hint">正在读取助手设置…</p>}
    {(readError || error) && <Notice tone="danger" announce>{readError || error}</Notice>}
    {(readError || error.startsWith("助手配置已变更") || queryError.startsWith("助手配置已变更"))
      && <Button type="button" variant="secondary" onClick={reloadSettings}>重新读取</Button>}
    {status && <p role="status" className="ssh-hint">{status}</p>}
  </form>;
}
