import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Badge, Button, Checkbox, Combobox, Notice, SelectField, TextField } from "@mono-ui/core";
import { NativeSecretField } from "./NativeSecretField";
import {
  assistantErrorText, deleteAssistantProfile, queryAssistantModels, refreshAssistantProfiles, saveAssistantProfile,
  setDefaultAssistantProfile, testAssistantProfile, useAssistantProfiles,
  type AssistantModelQuery, type AssistantProfile, type AssistantProfileCollection,
} from "./assistant-profile";

const providerPresets = [
  { value: "openrouter", label: "OpenRouter", endpoint: "https://openrouter.ai/api/v1" },
  { value: "deepseek", label: "DeepSeek", endpoint: "https://api.deepseek.com/v1" },
];
const providerOptions = [
  { value: "custom", label: "自定义 HTTPS" },
  ...providerPresets.map(({ value, label }) => ({ value, label })),
];

type ProfileFields = Pick<AssistantProfile, "name" | "endpoint" | "model">;
type Mutation = "save" | "default" | "delete";
type Preview<T> = { phase: "loading" } | { phase: "ready"; value: T } | { phase: "error"; error: string };
type DeleteConfirmation = { profile: AssistantProfile; activeEpoch: string | null };

function useDraftPreview<T>(scope: string) {
  const request = useRef<{ scope: string; pending: boolean } | null>(null);
  const [state, setState] = useState<{ scope: string; result: Preview<T> } | null>(null);
  const shown = request.current;

  function clear() {
    request.current = null;
    setState(null);
  }

  async function run(operation: () => Promise<T>) {
    if (request.current?.scope === scope && request.current.pending) return;
    const current = { scope, pending: true };
    request.current = current;
    setState({ scope, result: { phase: "loading" } });
    try {
      const value = await operation();
      if (request.current === current) setState({ scope, result: { phase: "ready", value } });
    } catch (reason) {
      if (request.current === current) setState({ scope, result: { phase: "error", error: assistantErrorText(reason) } });
    } finally {
      current.pending = false;
    }
  }

  return { result: state?.scope === scope ? state.result : null, clear, run, isCurrent: () => shown === request.current };
}

/** The settings window receives field and status props. The key stays out of the view tree. */
export function useAssistantSettings(open: boolean) {
  const { collection, loading, error: readError } = useAssistantProfiles(open);
  const [editing, setEditing] = useState<AssistantProfile | null | undefined>();
  const [draft, setDraft] = useState<ProfileFields | null>(null);
  const [replaceKey, setReplaceKey] = useState(false);
  const [removeKey, setRemoveKey] = useState(false);
  const [keyField, setKeyField] = useState(0);
  const [deleting, setDeleting] = useState<DeleteConfirmation | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Mutation | null>(null);
  const pendingMutation = useRef(false);
  const key = useRef("");
  const keyVersion = useRef(0);
  const generation = useRef(0);
  const editorGeneration = generation.current;

  const { profiles, defaultId, active } = collection;
  const profile = editing === undefined ? profiles.find(item => item.id === defaultId) ?? profiles[0] ?? null : editing;
  const saved = profile ?? { name: "", endpoint: "", model: "" };
  const fields = draft ?? saved;
  const hasSavedKey = profile?.hasKey ?? false;
  const currentProfile = profile && profiles.find(item => item.id === profile.id);
  const stale = profile !== null && currentProfile?.revision !== profile.revision;
  const scope = JSON.stringify([profile?.id, profile?.revision, currentProfile?.revision, hasSavedKey]);
  const query = useDraftPreview<string[]>(scope);
  const test = useDraftPreview<void>(scope);
  const models = query.result?.phase === "ready" ? query.result.value : [];
  const hasEndpoint = Boolean(fields.endpoint.trim());
  const hasModel = Boolean(fields.model.trim());
  const changed = fields.name.trim() !== saved.name || fields.endpoint.trim() !== saved.endpoint
    || fields.model.trim() !== saved.model || replaceKey || removeKey;
  const blocked = busy !== null || loading || Boolean(readError);
  const formBlocked = blocked || stale;
  const canSave = hasEndpoint && hasModel && Boolean(fields.name.trim()) && changed;
  const activeEpoch = active?.profileId === profile?.id ? active?.epoch ?? null : null;
  const confirmation = deleting?.profile.id === profile?.id && deleting?.profile.revision === profile?.revision
    && deleting?.activeEpoch === activeEpoch ? deleting : null;
  const endpoint = fields.endpoint.trim();
  const preset = providerPresets.find(item => endpoint === item.endpoint || endpoint === `${item.endpoint}/chat/completions`
    || (item.value === "deepseek" && endpoint === "https://api.deepseek.com"));
  const needsReload = stale || [error, query.result?.phase === "error" ? query.result.error : "",
    test.result?.phase === "error" ? test.result.error : ""].some(message => message.startsWith("助手配置已变更"));

  function clearKey() {
    key.current = "";
    setReplaceKey(false);
    setKeyField(++keyVersion.current);
  }

  function clearStatus() {
    setStatus("");
    setError("");
  }

  function resetEditor(target: AssistantProfile | null | undefined) {
    generation.current++;
    setEditing(target);
    setDraft(null);
    clearKey();
    setRemoveKey(false);
    setDeleting(null);
    query.clear();
    test.clear();
    clearStatus();
  }

  useEffect(() => {
    if (open) void refreshAssistantProfiles();
    else resetEditor(undefined);
  }, [open]);

  function reloadSettings() {
    resetEditor(undefined);
    void refreshAssistantProfiles();
  }

  function editorReady() {
    return open && !pendingMutation.current && !formBlocked && generation.current === editorGeneration;
  }

  function edit(values: Partial<ProfileFields>) {
    if (!editorReady()) return;
    if (values.endpoint !== undefined && values.endpoint !== fields.endpoint) {
      query.clear();
      test.clear();
    }
    if (values.model !== undefined && values.model !== fields.model) test.clear();
    setEditing(profile);
    setDraft(current => ({ ...(current ?? { name: saved.name, endpoint: saved.endpoint, model: saved.model }), ...values }));
    clearStatus();
  }

  function connectionInput(): AssistantModelQuery {
    const apiKey = key.current.trim();
    return {
      id: profile?.id ?? null, endpoint: fields.endpoint.trim(), expectedRevision: profile?.revision ?? null,
      keyAction: apiKey ? "replace" : removeKey ? "remove" : "keep", ...(apiKey && { apiKey }),
    };
  }

  function discoverModels() {
    if (!editorReady() || !hasEndpoint) return;
    void query.run(() => queryAssistantModels(connectionInput()));
  }

  function probeConnection() {
    if (!editorReady() || !hasEndpoint || !hasModel) return;
    void test.run(() => testAssistantProfile({ ...connectionInput(), model: fields.model.trim() }));
  }

  async function mutate(
    action: Mutation,
    operation: () => Promise<AssistantProfileCollection>,
    onSuccess: (next: AssistantProfileCollection) => void,
  ) {
    if (!editorReady()) return;
    const current = generation.current;
    pendingMutation.current = true;
    setBusy(action);
    clearStatus();
    try {
      const next = await operation();
      if (generation.current === current) onSuccess(next);
    } catch (reason) {
      if (generation.current === current) setError(assistantErrorText(reason));
    } finally {
      pendingMutation.current = false;
      setBusy(null);
    }
  }

  function saveProfile() {
    if (!canSave) return;
    const name = fields.name.trim();
    void mutate("save", () => saveAssistantProfile({ ...connectionInput(), name, model: fields.model.trim() }), next => {
      const savedProfile = profile
        ? next.profiles.find(item => item.id === profile.id)
        : next.profiles.find(item => item.name === name && !profiles.some(previous => previous.id === item.id));
      resetEditor(savedProfile);
      setStatus("助手设置已保存。");
    });
  }

  function setDefault() {
    if (!profile || profile.id === defaultId) return;
    void mutate("default", () => setDefaultAssistantProfile(profile.id, profile.revision), () => setStatus(`已将“${profile.name}”设为启动默认配置。`));
  }

  function deleteProfile() {
    if (!confirmation) return;
    const { id, revision, name } = confirmation.profile;
    void mutate("delete", () => deleteAssistantProfile(id, revision), () => {
      resetEditor(undefined);
      setStatus(`已删除配置“${name}”。`);
    });
  }

  if (!isTauri()) return <Notice tone="info">请在 SuTerm 桌面应用中配置 AI 服务。</Notice>;
  return <div className="assistant-settings" data-setting-item="assistant-profile">
    <div className="assistant-profile-actions">
      <Button type="button" variant="secondary" size="sm" disabled={blocked} onClick={() => resetEditor(null)}>新增配置</Button>
    </div>
    {profiles.length > 0 ? <ul className="assistant-profile-list" role="list" aria-label="已保存的 AI 配置">
      {profiles.map(item => <li key={item.id}>
        <div className="assistant-profile-summary">
          <div className="assistant-profile-name">
            <strong>{item.name}</strong>
            {item.id === defaultId && <Badge tone="neutral">默认</Badge>}
            {item.id === active?.profileId && <Badge tone="positive">当前使用</Badge>}
          </div>
          <span className="ssh-hint">{item.model}</span>
        </div>
        <Button type="button" variant="secondary" size="sm" disabled={blocked} aria-label={`编辑 ${item.name}`}
          aria-pressed={item.id === profile?.id}
          onClick={() => { if (item.id !== profile?.id || item.revision !== profile.revision) resetEditor(item); }}>编辑</Button>
      </li>)}
    </ul> : !loading && !readError && <p className="ssh-hint">还没有保存的 AI 配置。</p>}
    {loading && <p role="status" className="ssh-hint">正在读取助手设置…</p>}

    <form key={editorGeneration} id="assistant-profile-form" className="host-form assistant-profile-editor" autoComplete="off"
      onSubmit={event => { event.preventDefault(); saveProfile(); }}>
      <fieldset className="host-form-fields" disabled={formBlocked}>
        <legend>{profile ? `编辑配置“${profile.name}”` : "新建配置"}</legend>
        <TextField label="配置名称" name="assistant-name" required maxLength={64}
          value={fields.name} onChange={event => edit({ name: event.target.value })} />
        <SelectField label="服务预设" value={preset?.value ?? "custom"} options={providerOptions}
          onValueChange={value => {
            const selected = providerPresets.find(item => item.value === value);
            edit({ endpoint: selected?.endpoint ?? "", ...(selected && !fields.name.trim() && { name: selected.label }) });
          }} />
        <TextField label="AI 服务地址" name="assistant-endpoint" type="url" required maxLength={2048}
          placeholder="https://api.example.net/v1" value={fields.endpoint} onChange={event => edit({ endpoint: event.target.value })} />
        <p className="ssh-hint">填写 HTTPS 基础地址或完整的 Chat Completions 地址。</p>
        <NativeSecretField key={keyField} label="API 密钥（可选）" name={`assistant-key-${keyField}`} disabled={formBlocked}
          onValueChange={value => {
            if (!editorReady() || keyField !== keyVersion.current) return;
            if (value !== key.current) {
              query.clear();
              test.clear();
            }
            key.current = value;
            setEditing(profile);
            setReplaceKey(Boolean(value.trim()));
            if (value.trim()) setRemoveKey(false);
            clearStatus();
          }} />
        {hasSavedKey && <>
          <p className="ssh-hint">已在 Windows 凭据管理器保存密钥。更换服务地址时，请输入新密钥或移除已有密钥。</p>
          <Checkbox label="移除已保存的密钥" checked={removeKey} onCheckedChange={value => {
            if (!editorReady()) return;
            query.clear();
            test.clear();
            setEditing(profile);
            if (value === true) clearKey();
            setRemoveKey(value === true);
            clearStatus();
          }} />
        </>}
        <div className="assistant-model-field">
          <TextField label="模型名称" name="assistant-model" required maxLength={128}
            value={fields.model} onChange={event => edit({ model: event.target.value })} />
          <Button type="button" variant="secondary" loading={query.result?.phase === "loading"} disabled={!hasEndpoint}
            onClick={discoverModels}>查询模型</Button>
        </div>
        {query.result?.phase === "ready" && (models.length ? <>
          <Combobox label="选择已查询的模型" value={models.includes(fields.model) ? fields.model : null}
            options={models.map(id => ({ value: id, label: id }))} clearable={false}
            onValueChange={value => { if (value !== null && query.isCurrent() && models.includes(value)) edit({ model: value }); }} />
          <p role="status" className="ssh-hint">已查询到 {models.length} 个模型。</p>
        </> : <p role="status" className="ssh-hint">服务未返回可用模型，请手动填写模型名称。</p>)}
        {query.result?.phase === "error" && <Notice tone="danger">{query.result.error}</Notice>}
        <div className="setting-actions">
          <Button type="submit" loading={busy === "save"} disabled={!canSave}>保存 AI 设置</Button>
          <Button type="button" variant="secondary" loading={test.result?.phase === "loading"} disabled={!hasEndpoint || !hasModel}
            onClick={probeConnection}>测试连接</Button>
        </div>
        {test.result?.phase === "ready" && <p role="status" className="ssh-hint">连接成功，模型已返回回复。</p>}
        {test.result?.phase === "error" && <Notice tone="danger">{test.result.error}</Notice>}
      </fieldset>
    </form>
    {profile && <div className="assistant-profile-actions">
      <Button type="button" variant="secondary" size="sm" disabled={formBlocked || profile.id === defaultId} loading={busy === "default"}
        onClick={setDefault}>设为默认</Button>
      {!confirmation && <Button type="button" variant="secondary" size="sm" disabled={formBlocked}
        onClick={() => setDeleting({ profile, activeEpoch })}>删除配置</Button>}
    </div>}
    {confirmation && <div className="assistant-delete-confirmation"
      key={`${confirmation.profile.id}:${confirmation.profile.revision}:${confirmation.activeEpoch ?? ""}`}>
      <Notice tone="warning">
        <div>删除配置“{confirmation.profile.name}”{confirmation.profile.hasKey ? "及其保存的密钥" : ""}？</div>
        {confirmation.activeEpoch && <div>这会停止当前回复并清除当前会话、未发送问题和终端附件。删除后请在 AI 助手中重新选择配置。</div>}
        {confirmation.profile.id === defaultId && <div>删除后应用将没有启动默认配置。</div>}
      </Notice>
      <div className="assistant-profile-actions">
        <Button type="button" variant="secondary" size="sm" disabled={blocked} onClick={() => setDeleting(null)}>取消删除</Button>
        <Button type="button" variant="danger" size="sm" disabled={formBlocked} loading={busy === "delete"}
          onClick={deleteProfile}>确认删除</Button>
      </div>
    </div>}
    {(readError || error || stale) && <Notice tone="danger">{readError || error || "助手配置已变更，请重新读取后再试。"}</Notice>}
    {(readError || needsReload) && <div className="assistant-profile-actions">
      <Button type="button" variant="secondary" size="sm" disabled={loading || busy !== null} onClick={reloadSettings}>重新读取</Button>
    </div>}
    {status && <p role="status" className="ssh-hint">{status}</p>}
  </div>;
}
