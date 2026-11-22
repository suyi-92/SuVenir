import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { Badge, Button, Checkbox, Combobox, Notice, SelectField, TextArea, TextField } from "@mono-ui/core";
import { NativeSecretField } from "./NativeSecretField";
import { formatMcpEnvInput, isLoopbackHttpEndpoint, parseMcpArgsInput, parseMcpEnvInput } from "./ai-assistant";
import {
  deleteAssistantMcpServer, probeAssistantMcpServer, refreshAssistantMcpServers, saveAssistantMcpServer, useAssistantMcpServers,
  type AssistantMcpServer, type AssistantMcpServerInput, type AssistantMcpToolInfo, type AssistantMcpTransport,
} from "./assistant-mcp";
import {
  assistantErrorText, deleteAssistantProfile, queryAssistantModels, refreshAssistantProfiles, saveAssistantProfile,
  setDefaultAssistantProfile, testAssistantProfile, useAssistantProfiles,
  type AssistantModelQuery, type AssistantProfile, type AssistantProfileCollection, type AssistantProxyMode,
} from "./assistant-profile";
import {
  clearAssistantHistory, formatHistoryBytes, refreshAssistantHistoryStatus, retryAssistantHistory,
  updateAssistantHistorySettings, useAssistantHistoryStatus,
} from "./assistant-history";
import {
  clearAssistantKnowledge, rebuildAssistantKnowledgeEmbeddings, refreshAssistantKnowledge,
  setAssistantKnowledgeAutoRag, updateAssistantKnowledgeEmbeddingSettings, useAssistantKnowledge,
} from "./assistant-knowledge";
import {
  clearAssistantMemoryItems, deleteAssistantMemoryItem, deleteAssistantSlashTemplate, refreshAssistantMemory,
  saveAssistantMemoryItem, saveAssistantSlashTemplate, setAssistantMemoryEnabled, useAssistantMemory,
  type CustomSlashTemplateItem, type UserMemoryItem,
} from "./assistant-memory";

const retentionOptions = [
  { value: "7", label: "7 天" },
  { value: "30", label: "30 天" },
  { value: "90", label: "90 天" },
  { value: "365", label: "365 天" },
];

const providerPresets = [
  { value: "openrouter", label: "OpenRouter", endpoint: "https://openrouter.ai/api/v1", localLoopback: false },
  { value: "deepseek", label: "DeepSeek", endpoint: "https://api.deepseek.com/v1", localLoopback: false },
  { value: "ollama", label: "Ollama（本地）", endpoint: "http://127.0.0.1:11434/v1", localLoopback: true },
  { value: "lmstudio", label: "LM Studio（本地）", endpoint: "http://127.0.0.1:1234/v1", localLoopback: true },
];
const providerOptions = [
  { value: "custom", label: "自定义地址" },
  ...providerPresets.map(({ value, label }) => ({ value, label })),
];
const proxyOptions = [
  { value: "system", label: "系统代理（默认）" },
  { value: "local", label: "本地 7890 (SOCKS5)" },
  { value: "direct", label: "直连（不使用代理）" },
];
const mcpTransportOptions = [
  { value: "stdio", label: "本地进程 (stdio)" },
  { value: "http", label: "远程流式 HTTP (HTTPS)" },
];

type McpFields = {
  name: string;
  enabled: boolean;
  transport: AssistantMcpTransport;
  command: string;
  argsText: string;
  envText: string;
  endpoint: string;
  proxyMode: AssistantProxyMode;
};

type SlashTemplateFields = {
  id: string | null;
  command: string;
  title: string;
  description: string;
  prompt: string;
};

type ProfileFields = {
  name: string;
  endpoint: string;
  model: string;
  proxyMode: AssistantProxyMode;
};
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
  const mcp = useAssistantMcpServers(open);
  const memory = useAssistantMemory(open);
  const knowledge = useAssistantKnowledge(open);
  const history = useAssistantHistoryStatus(open);
  const [editing, setEditing] = useState<AssistantProfile | null | undefined>();
  const [draft, setDraft] = useState<ProfileFields | null>(null);
  const [replaceKey, setReplaceKey] = useState(false);
  const [removeKey, setRemoveKey] = useState(false);
  const [keyField, setKeyField] = useState(0);
  const [deleting, setDeleting] = useState<DeleteConfirmation | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Mutation | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyStatusText, setHistoryStatusText] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [clearingHistory, setClearingHistory] = useState(false);
  const [clearingKnowledge, setClearingKnowledge] = useState(false);
  const [knowledgeBusy, setKnowledgeBusy] = useState(false);
  const [knowledgeAction, setKnowledgeAction] = useState<"auto" | "embedding_save" | "embedding_rebuild" | "clear" | null>(null);
  const [embeddingDraft, setEmbeddingDraft] = useState<{
    embeddingEnabled: boolean;
    embeddingProfileId: string;
    embeddingModel: string;
  } | null>(null);
  const [knowledgeStatusText, setKnowledgeStatusText] = useState("");
  const [knowledgeError, setKnowledgeError] = useState("");
  const [mcpEditing, setMcpEditing] = useState<AssistantMcpServer | null | undefined>();
  const [mcpDraft, setMcpDraft] = useState<McpFields | null>(null);
  const [mcpReplaceToken, setMcpReplaceToken] = useState(false);
  const [mcpRemoveToken, setMcpRemoveToken] = useState(false);
  const [mcpTokenField, setMcpTokenField] = useState(0);
  const [mcpDeleting, setMcpDeleting] = useState<AssistantMcpServer | null>(null);
  const [mcpBusy, setMcpBusy] = useState<"save" | "delete" | null>(null);
  const [mcpProbing, setMcpProbing] = useState(false);
  const [mcpProbeTools, setMcpProbeTools] = useState<{ tools: AssistantMcpToolInfo[]; persisted: boolean } | null>(null);
  const [mcpStatus, setMcpStatus] = useState("");
  const [mcpError, setMcpError] = useState("");
  const [editingMemory, setEditingMemory] = useState<UserMemoryItem | null>(null);
  const [memoryContent, setMemoryContent] = useState("");
  const [clearingMemory, setClearingMemory] = useState(false);
  const [memoryBusy, setMemoryBusy] = useState<"toggle" | "save" | "item" | "clear" | null>(null);
  const [memoryStatus, setMemoryStatus] = useState("");
  const [memoryError, setMemoryError] = useState("");
  const [slashEditor, setSlashEditor] = useState<SlashTemplateFields | null>(null);
  const [slashBusy, setSlashBusy] = useState<"save" | "delete" | null>(null);
  const [slashStatus, setSlashStatus] = useState("");
  const [slashError, setSlashError] = useState("");
  const mcpToken = useRef("");
  const mcpTokenVersion = useRef(0);
  const mcpGeneration = useRef(0);
  const mcpPending = useRef(false);
  const historyPending = useRef(false);
  const historyGeneration = useRef(0);
  const pendingMutation = useRef(false);
  const key = useRef("");
  const keyVersion = useRef(0);
  const generation = useRef(0);
  const editorGeneration = generation.current;

  const { profiles, defaultId, active } = collection;
  const profile = editing === undefined ? profiles.find(item => item.id === defaultId) ?? profiles[0] ?? null : editing;
  const saved: ProfileFields = profile
    ? { name: profile.name, endpoint: profile.endpoint, model: profile.model, proxyMode: profile.proxyMode ?? "system" }
    : { name: "", endpoint: "", model: "", proxyMode: "system" };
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
    || fields.model.trim() !== saved.model || fields.proxyMode !== saved.proxyMode || replaceKey || removeKey;
  const blocked = busy !== null || loading || Boolean(readError);
  const formBlocked = blocked || stale;
  const canSave = hasEndpoint && hasModel && Boolean(fields.name.trim()) && changed;
  const activeEpoch = active?.profileId === profile?.id ? active?.epoch ?? null : null;
  const confirmation = deleting?.profile.id === profile?.id && deleting?.profile.revision === profile?.revision
    && deleting?.activeEpoch === activeEpoch ? deleting : null;
  const endpoint = fields.endpoint.trim();
  const isLoopbackHttp = isLoopbackHttpEndpoint(endpoint);
  const preset = providerPresets.find(item => endpoint === item.endpoint || endpoint === `${item.endpoint}/chat/completions`
    || (item.value === "deepseek" && endpoint === "https://api.deepseek.com")
    || (item.value === "ollama" && endpoint === "http://127.0.0.1:11434")
    || (item.value === "lmstudio" && endpoint === "http://127.0.0.1:1234"));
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

  function clearMcpToken() {
    mcpToken.current = "";
    setMcpReplaceToken(false);
    setMcpTokenField(++mcpTokenVersion.current);
  }

  function resetMcpEditor(target: AssistantMcpServer | null | undefined) {
    mcpGeneration.current++;
    setMcpEditing(target);
    setMcpDraft(null);
    clearMcpToken();
    setMcpRemoveToken(false);
    setMcpDeleting(null);
    setMcpProbeTools(null);
    setMcpStatus("");
    setMcpError("");
  }

  const mcpTarget = mcpEditing === undefined
    ? undefined
    : mcpEditing === null
      ? null
      : mcp.servers.find(item => item.id === mcpEditing.id) ?? mcpEditing;
  const mcpSavedFields: McpFields = mcpTarget
    ? {
        name: mcpTarget.name,
        enabled: mcpTarget.enabled,
        transport: mcpTarget.transport,
        command: mcpTarget.command,
        argsText: mcpTarget.args.join("\n"),
        envText: formatMcpEnvInput(mcpTarget.env),
        endpoint: mcpTarget.endpoint,
        proxyMode: mcpTarget.proxyMode ?? "system",
      }
    : {
        name: "",
        enabled: true,
        transport: "stdio",
        command: "",
        argsText: "",
        envText: "",
        endpoint: "",
        proxyMode: "system",
      };
  const mcpFields = mcpDraft ?? mcpSavedFields;
  const mcpBlocked = mcpBusy !== null || mcpProbing || mcp.loading || Boolean(mcp.error);
  const mcpTargetValid = mcpFields.transport === "stdio"
    ? Boolean(mcpFields.command.trim())
    : Boolean(mcpFields.endpoint.trim());
  const mcpChanged = mcpTarget === null
    ? Boolean(mcpFields.name.trim()) && mcpTargetValid
    : Boolean(mcpTarget) && (
        mcpFields.name.trim() !== mcpSavedFields.name
        || mcpFields.enabled !== mcpSavedFields.enabled
        || mcpFields.transport !== mcpSavedFields.transport
        || mcpFields.command.trim() !== mcpSavedFields.command
        || mcpFields.argsText.trim() !== mcpSavedFields.argsText.trim()
        || mcpFields.envText.trim() !== mcpSavedFields.envText.trim()
        || mcpFields.endpoint.trim() !== mcpSavedFields.endpoint
        || mcpFields.proxyMode !== mcpSavedFields.proxyMode
        || mcpReplaceToken
        || mcpRemoveToken
      );
  const canSaveMcp = Boolean(mcpFields.name.trim()) && mcpTargetValid && mcpChanged;

  function editMcp(values: Partial<McpFields>) {
    if (!open || mcpPending.current || mcpBlocked) return;
    setMcpProbeTools(null);
    setMcpStatus("");
    setMcpError("");
    setMcpDraft(current => ({
      ...(current ?? mcpSavedFields),
      ...values,
    }));
  }

  function buildMcpInput(): AssistantMcpServerInput {
    const token = mcpToken.current.trim();
    if (mcpFields.transport === "stdio") {
      return {
        id: mcpTarget?.id ?? null,
        name: mcpFields.name.trim() || "未命名 MCP",
        enabled: mcpFields.enabled,
        transport: "stdio",
        command: mcpFields.command.trim(),
        args: parseMcpArgsInput(mcpFields.argsText),
        env: parseMcpEnvInput(mcpFields.envText),
        expectedRevision: mcpTarget?.revision ?? null,
      };
    }
    return {
      id: mcpTarget?.id ?? null,
      name: mcpFields.name.trim() || "未命名 MCP",
      enabled: mcpFields.enabled,
      transport: "http",
      endpoint: mcpFields.endpoint.trim(),
      proxyMode: mcpFields.proxyMode,
      expectedRevision: mcpTarget?.revision ?? null,
      tokenAction: token ? "replace" : mcpRemoveToken ? "remove" : "keep",
      ...(token ? { bearerToken: token } : {}),
    };
  }

  async function saveMcpServer() {
    if (!open || mcpPending.current || mcpBlocked || !canSaveMcp) return;
    const gen = mcpGeneration.current;
    mcpPending.current = true;
    setMcpBusy("save");
    setMcpStatus("");
    setMcpError("");
    try {
      const payload = { ...buildMcpInput(), name: mcpFields.name.trim() };
      const nextServers = await saveAssistantMcpServer(payload);
      if (mcpGeneration.current === gen) {
        const savedServer = mcpTarget
          ? nextServers.find(item => item.id === mcpTarget.id)
          : nextServers.find(item => item.name === payload.name);
        resetMcpEditor(savedServer ?? undefined);
        setMcpStatus("MCP 服务配置已保存。可点击“探测工具”刷新可用工具列表。");
      }
    } catch (reason) {
      if (mcpGeneration.current === gen) setMcpError(assistantErrorText(reason));
    } finally {
      mcpPending.current = false;
      setMcpBusy(null);
    }
  }

  async function probeMcpServer() {
    if (!open || mcpPending.current || mcpBlocked || !mcpTargetValid) return;
    const gen = mcpGeneration.current;
    mcpPending.current = true;
    setMcpProbing(true);
    setMcpProbeTools(null);
    setMcpStatus("");
    setMcpError("");
    try {
      const result = await probeAssistantMcpServer(buildMcpInput());
      if (mcpGeneration.current === gen) {
        setMcpProbeTools({ tools: result.tools, persisted: result.persisted });
        setMcpStatus(
          result.persisted
            ? `连接成功，已发现并缓存 ${result.tools.length} 个 MCP 工具。`
            : `连接成功，已发现 ${result.tools.length} 个 MCP 工具（保存配置后再次探测即可缓存启用）。`,
        );
      }
    } catch (reason) {
      if (mcpGeneration.current === gen) setMcpError(assistantErrorText(reason));
    } finally {
      mcpPending.current = false;
      setMcpProbing(false);
    }
  }

  async function confirmDeleteMcpServer() {
    if (!open || mcpPending.current || !mcpDeleting) return;
    const target = mcpDeleting;
    const gen = mcpGeneration.current;
    mcpPending.current = true;
    setMcpBusy("delete");
    setMcpStatus("");
    setMcpError("");
    try {
      await deleteAssistantMcpServer(target.id, target.revision);
      if (mcpGeneration.current === gen) {
        resetMcpEditor(undefined);
        setMcpStatus(`已删除 MCP 服务“${target.name}”。`);
      }
    } catch (reason) {
      if (mcpGeneration.current === gen) setMcpError(assistantErrorText(reason));
    } finally {
      mcpPending.current = false;
      setMcpBusy(null);
    }
  }

  useEffect(() => {
    if (open) {
      void refreshAssistantProfiles();
      void refreshAssistantMcpServers();
      void refreshAssistantMemory();
      void refreshAssistantKnowledge();
      void refreshAssistantHistoryStatus();
    } else {
      historyGeneration.current++;
      resetEditor(undefined);
      resetMcpEditor(undefined);
      setEditingMemory(null);
      setMemoryContent("");
      setClearingMemory(false);
      setMemoryStatus("");
      setMemoryError("");
      setSlashEditor(null);
      setSlashStatus("");
      setSlashError("");
      setClearingHistory(false);
      setClearingKnowledge(false);
      setEmbeddingDraft(null);
      setKnowledgeStatusText("");
      setKnowledgeError("");
      setHistoryStatusText("");
      setHistoryError("");
    }
  }, [open]);

  const memoryBlocked = memoryBusy !== null || slashBusy !== null || memory.loading || Boolean(memory.error);
  const slashBlocked = slashBusy !== null || memoryBusy !== null || memory.loading || Boolean(memory.error);

  async function toggleMemoryEnabled(nextEnabled: boolean) {
    if (!open || memoryBlocked) return;
    setMemoryBusy("toggle");
    setMemoryStatus("");
    setMemoryError("");
    try {
      await setAssistantMemoryEnabled(nextEnabled);
      setMemoryStatus(nextEnabled ? "已开启长期运维偏好记忆。" : "已关闭长期运维偏好记忆。");
    } catch (reason) {
      setMemoryError(assistantErrorText(reason));
    } finally {
      setMemoryBusy(null);
    }
  }

  async function submitMemoryItem() {
    if (!open || memoryBlocked || !memoryContent.trim()) return;
    setMemoryBusy("save");
    setMemoryStatus("");
    setMemoryError("");
    try {
      const isEditing = Boolean(editingMemory);
      await saveAssistantMemoryItem({
        id: editingMemory?.id ?? null,
        content: memoryContent,
        enabled: editingMemory ? editingMemory.enabled : true,
      });
      setEditingMemory(null);
      setMemoryContent("");
      setClearingMemory(false);
      setMemoryStatus(isEditing ? "运维偏好已更新。" : "已添加长期运维偏好。");
    } catch (reason) {
      setMemoryError(assistantErrorText(reason));
    } finally {
      setMemoryBusy(null);
    }
  }

  async function toggleMemoryItem(item: UserMemoryItem) {
    if (!open || memoryBlocked) return;
    setMemoryBusy("item");
    setMemoryStatus("");
    setMemoryError("");
    try {
      await saveAssistantMemoryItem({
        id: item.id,
        content: item.content,
        enabled: !item.enabled,
      });
      if (editingMemory?.id === item.id) {
        setEditingMemory({ ...item, enabled: !item.enabled });
      }
      setMemoryStatus(!item.enabled ? "已启用该运维偏好。" : "已停用该运维偏好。");
    } catch (reason) {
      setMemoryError(assistantErrorText(reason));
    } finally {
      setMemoryBusy(null);
    }
  }

  async function handleDeleteMemoryItem(item: UserMemoryItem) {
    if (!open || memoryBlocked) return;
    setMemoryBusy("item");
    setMemoryStatus("");
    setMemoryError("");
    try {
      const nextSnapshot = await deleteAssistantMemoryItem(item.id);
      if (editingMemory?.id === item.id) {
        setEditingMemory(null);
        setMemoryContent("");
      }
      if (nextSnapshot.memories.length === 0) {
        setClearingMemory(false);
      }
      setMemoryStatus("已删除该运维偏好。");
    } catch (reason) {
      setMemoryError(assistantErrorText(reason));
    } finally {
      setMemoryBusy(null);
    }
  }

  async function confirmClearMemories() {
    if (!open || memoryBlocked) return;
    setMemoryBusy("clear");
    setMemoryStatus("");
    setMemoryError("");
    try {
      await clearAssistantMemoryItems();
      setClearingMemory(false);
      setEditingMemory(null);
      setMemoryContent("");
      setMemoryStatus("已清空全部长期运维偏好。");
    } catch (reason) {
      setMemoryError(assistantErrorText(reason));
    } finally {
      setMemoryBusy(null);
    }
  }

  function openSlashEditor(target: CustomSlashTemplateItem | null) {
    if (!open || slashBlocked) return;
    setSlashStatus("");
    setSlashError("");
    if (target) {
      setSlashEditor({
        id: target.id,
        command: target.command,
        title: target.title,
        description: target.description,
        prompt: target.prompt,
      });
    } else {
      setSlashEditor({
        id: null,
        command: "",
        title: "",
        description: "",
        prompt: "",
      });
    }
  }

  async function submitSlashTemplate() {
    if (!open || slashBlocked || !slashEditor) return;
    setSlashBusy("save");
    setSlashStatus("");
    setSlashError("");
    try {
      const isEditing = Boolean(slashEditor.id);
      await saveAssistantSlashTemplate({
        id: slashEditor.id,
        command: slashEditor.command,
        title: slashEditor.title,
        description: slashEditor.description,
        prompt: slashEditor.prompt,
      });
      setSlashEditor(null);
      setSlashStatus(isEditing ? "自定义快捷模板已更新。" : "自定义快捷模板已保存。");
    } catch (reason) {
      setSlashError(assistantErrorText(reason));
    } finally {
      setSlashBusy(null);
    }
  }

  async function handleDeleteSlashTemplate(tpl: CustomSlashTemplateItem) {
    if (!open || slashBlocked) return;
    setSlashBusy("delete");
    setSlashStatus("");
    setSlashError("");
    try {
      await deleteAssistantSlashTemplate(tpl.id);
      if (slashEditor?.id === tpl.id) {
        setSlashEditor(null);
      }
      setSlashStatus(`已删除快捷模板 /${tpl.command}。`);
    } catch (reason) {
      setSlashError(assistantErrorText(reason));
    } finally {
      setSlashBusy(null);
    }
  }

  const savedEmbeddingProfileId = knowledge.status.embeddingProfileId
    && profiles.some(item => item.id === knowledge.status.embeddingProfileId)
    ? knowledge.status.embeddingProfileId
    : "";
  const embeddingSaved = {
    embeddingEnabled: knowledge.status.embeddingEnabled,
    embeddingProfileId: savedEmbeddingProfileId,
    embeddingModel: knowledge.status.embeddingModel,
  };
  const embeddingFields = embeddingDraft ?? embeddingSaved;
  const embeddingProfileOptions = [
    { value: "", label: "跟随当前/默认 AI 配置" },
    ...profiles.map(item => ({ value: item.id, label: item.name })),
  ];
  const safeEmbeddingProfileValue = embeddingProfileOptions.some(
    opt => opt.value === embeddingFields.embeddingProfileId,
  )
    ? embeddingFields.embeddingProfileId
    : "";
  const hasUnsavedEmbeddingModel = embeddingDraft !== null
    && embeddingFields.embeddingModel.trim() !== knowledge.status.embeddingModel;
  const knowledgeBlocked = knowledgeBusy
    || knowledge.rebuildingVectors
    || knowledge.loading
    || Boolean(knowledge.error);

  function editEmbeddingFields(patch: Partial<typeof embeddingSaved>) {
    if (!open || knowledgeBlocked) return;
    setKnowledgeStatusText("");
    setKnowledgeError("");
    setEmbeddingDraft(cur => ({
      ...(cur ?? embeddingSaved),
      ...patch,
    }));
  }

  async function saveKnowledgeAutoRag(autoRag: boolean) {
    if (!open || knowledgeBusy) return;
    setKnowledgeBusy(true);
    setKnowledgeAction("auto");
    setKnowledgeStatusText("");
    setKnowledgeError("");
    try {
      await setAssistantKnowledgeAutoRag(autoRag);
      setKnowledgeStatusText("知识库自动检索设置已保存。");
    } catch (reason) {
      setKnowledgeError(assistantErrorText(reason));
    } finally {
      setKnowledgeBusy(false);
      setKnowledgeAction(null);
    }
  }

  async function saveKnowledgeEmbeddingSettings() {
    if (!open || knowledgeBusy) return;
    setKnowledgeBusy(true);
    setKnowledgeAction("embedding_save");
    setKnowledgeStatusText("");
    setKnowledgeError("");
    try {
      await updateAssistantKnowledgeEmbeddingSettings({
        embeddingEnabled: embeddingFields.embeddingEnabled,
        embeddingProfileId: safeEmbeddingProfileValue || null,
        embeddingModel: embeddingFields.embeddingModel.trim(),
      });
      setEmbeddingDraft(null);
      setKnowledgeStatusText("知识库语义向量混合检索设置已保存。");
    } catch (reason) {
      setKnowledgeError(assistantErrorText(reason));
    } finally {
      setKnowledgeBusy(false);
      setKnowledgeAction(null);
    }
  }

  async function handleRebuildKnowledgeEmbeddings() {
    if (!open || knowledgeBusy || knowledge.rebuildingVectors) return;
    setKnowledgeBusy(true);
    setKnowledgeAction("embedding_rebuild");
    setKnowledgeStatusText("");
    setKnowledgeError("");
    try {
      if (embeddingDraft !== null) {
        await updateAssistantKnowledgeEmbeddingSettings({
          embeddingEnabled: embeddingFields.embeddingEnabled,
          embeddingProfileId: safeEmbeddingProfileValue || null,
          embeddingModel: embeddingFields.embeddingModel.trim(),
        });
        setEmbeddingDraft(null);
      }
      const res = await rebuildAssistantKnowledgeEmbeddings(false);
      setKnowledgeStatusText(
        res.embeddedChunks > 0
          ? `已成功补全 ${res.embeddedChunks} 个分块的语义向量索引。`
          : "当前全部分块均已建立语义向量索引。",
      );
    } catch (reason) {
      setKnowledgeError(assistantErrorText(reason));
    } finally {
      setKnowledgeBusy(false);
      setKnowledgeAction(null);
    }
  }

  async function confirmClearKnowledge() {
    if (!open || knowledgeBusy) return;
    setKnowledgeBusy(true);
    setKnowledgeAction("clear");
    setKnowledgeStatusText("");
    setKnowledgeError("");
    try {
      await clearAssistantKnowledge();
      setClearingKnowledge(false);
      setKnowledgeStatusText("已清空全部本地知识库文档与索引。");
    } catch (reason) {
      setKnowledgeError(assistantErrorText(reason));
    } finally {
      setKnowledgeBusy(false);
      setKnowledgeAction(null);
    }
  }

  async function runHistoryAction(operation: () => Promise<unknown>, successText?: string) {
    if (!open || historyPending.current) return;
    const current = historyGeneration.current;
    historyPending.current = true;
    setHistoryBusy(true);
    setHistoryStatusText("");
    setHistoryError("");
    try {
      await operation();
      if (historyGeneration.current === current) {
        if (successText) setHistoryStatusText(successText);
      }
    } catch (reason) {
      if (historyGeneration.current === current) setHistoryError(assistantErrorText(reason));
    } finally {
      historyPending.current = false;
      setHistoryBusy(false);
    }
  }

  function saveHistorySettings(enabled: boolean, retentionDays?: number) {
    void runHistoryAction(() => updateAssistantHistorySettings({ enabled, retentionDays }), "会话历史设置已保存。");
  }

  function confirmClearHistory() {
    void runHistoryAction(async () => {
      await clearAssistantHistory();
      setClearingHistory(false);
    }, "已清除全部 AI 会话历史。");
  }

  function retryHistory() {
    void runHistoryAction(() => retryAssistantHistory());
  }

  function reloadSettings() {
    resetEditor(undefined);
    void refreshAssistantProfiles();
  }

  function editorReady() {
    return open && !pendingMutation.current && !formBlocked && generation.current === editorGeneration;
  }

  function edit(values: Partial<ProfileFields>) {
    if (!editorReady()) return;
    if ((values.endpoint !== undefined && values.endpoint !== fields.endpoint)
      || (values.proxyMode !== undefined && values.proxyMode !== fields.proxyMode)) {
      query.clear();
      test.clear();
    }
    if (values.model !== undefined && values.model !== fields.model) test.clear();
    setEditing(profile);
    setDraft(current => ({
      ...(current ?? { name: saved.name, endpoint: saved.endpoint, model: saved.model, proxyMode: saved.proxyMode }),
      ...values,
    }));
    clearStatus();
  }

  function connectionInput(): AssistantModelQuery {
    const apiKey = key.current.trim();
    return {
      id: profile?.id ?? null,
      endpoint: fields.endpoint.trim(),
      proxyMode: fields.proxyMode,
      expectedRevision: profile?.revision ?? null,
      keyAction: apiKey ? "replace" : removeKey ? "remove" : "keep",
      ...(apiKey && { apiKey }),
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
            edit({
              endpoint: selected?.endpoint ?? "",
              ...(selected && !fields.name.trim() && { name: selected.label }),
              ...(selected?.localLoopback && !profile && { proxyMode: "direct" }),
            });
          }} />
        <TextField label="AI 服务地址" name="assistant-endpoint" type="url" required maxLength={2048}
          placeholder="https://api.example.net/v1" value={fields.endpoint} onChange={event => edit({ endpoint: event.target.value })} />
        <p className="ssh-hint">填写远端 HTTPS 地址，或本机 http://127.0.0.1 / localhost 离线模型地址。</p>
        <SelectField label="网络代理" value={fields.proxyMode} options={proxyOptions}
          onValueChange={value => edit({ proxyMode: value as AssistantProxyMode })} />
        {isLoopbackHttp && <p className="ssh-hint">本机回环 HTTP 将自动直连，不经过外部代理。</p>}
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
    <div className="assistant-mcp-settings" data-setting-item="assistant-mcp">
      <h3>MCP 工具服务</h3>
      <p className="ssh-hint">
        注册受管的外部 MCP 工具服务（本地无窗口 stdio 子进程或 HTTPS Streamable HTTP）。排障助手模式下调用外部工具默认均需人工审批。
      </p>
      <div className="assistant-profile-actions">
        <Button type="button" variant="secondary" size="sm" disabled={mcpBlocked}
          onClick={() => resetMcpEditor(null)}>新增 MCP 服务</Button>
      </div>
      {mcp.servers.length > 0 ? <ul className="assistant-profile-list" role="list" aria-label="已保存的 MCP 服务">
        {mcp.servers.map(server => <li key={server.id}>
          <div className="assistant-profile-summary">
            <div className="assistant-profile-name">
              <strong>{server.name}</strong>
              <Badge tone={server.enabled ? "positive" : "neutral"}>{server.enabled ? "已启用" : "已停用"}</Badge>
              <Badge tone="neutral">{server.transport === "stdio" ? "stdio" : "HTTPS"}</Badge>
            </div>
            <span className="ssh-hint">
              {server.tools.length > 0 ? `已缓存 ${server.tools.length} 个工具` : "尚未缓存工具（请点击编辑并探测工具）"}
            </span>
          </div>
          <Button type="button" variant="secondary" size="sm" disabled={mcpBlocked}
            aria-label={`编辑 MCP ${server.name}`}
            aria-pressed={server.id === mcpTarget?.id}
            onClick={() => resetMcpEditor(server)}>编辑</Button>
        </li>)}
      </ul> : !mcp.loading && !mcp.error && <p className="ssh-hint">还没有配置外部 MCP 服务。</p>}
      {mcpTarget !== undefined && <form key={mcpGeneration.current} id="assistant-mcp-form"
        className="host-form assistant-profile-editor" autoComplete="off"
        onSubmit={event => { event.preventDefault(); void saveMcpServer(); }}>
        <fieldset className="host-form-fields" disabled={mcpBlocked}>
          <legend>{mcpTarget ? `编辑 MCP 服务“${mcpTarget.name}”` : "新建 MCP 服务"}</legend>
          <TextField label="MCP 服务名称" name="assistant-mcp-name" required maxLength={64}
            value={mcpFields.name} onChange={event => editMcp({ name: event.target.value })} />
          <Checkbox label="启用此 MCP 服务" checked={mcpFields.enabled}
            onCheckedChange={value => editMcp({ enabled: value === true })} />
          <SelectField label="传输方式" value={mcpFields.transport} options={mcpTransportOptions}
            onValueChange={value => editMcp({ transport: value as AssistantMcpTransport })} />
          {mcpFields.transport === "stdio" ? <>
            <TextField label="启动命令" name="assistant-mcp-command" required maxLength={512}
              placeholder="例如 npx、uvx、node 或可执行文件完整路径"
              value={mcpFields.command} onChange={event => editMcp({ command: event.target.value })} />
            <TextArea label="命令参数（每行一项）" rows={3} spellCheck={false}
              placeholder={"-y\n@modelcontextprotocol/server-filesystem\nD:\\Logs"}
              value={mcpFields.argsText} onChange={event => editMcp({ argsText: event.target.value })} />
            <TextArea label="环境变量（可选，每行 KEY=VALUE）" rows={2} spellCheck={false}
              placeholder="LOG_LEVEL=ERROR"
              value={mcpFields.envText} onChange={event => editMcp({ envText: event.target.value })} />
            <p className="ssh-hint">本地进程通过无窗口 Job Object 隔离启动，关闭应用或停用时自动回收，请勿在明文环境变量中保存高敏私钥。</p>
          </> : <>
            <TextField label="MCP 服务地址" name="assistant-mcp-endpoint" type="url" required maxLength={2048}
              placeholder="https://mcp.example.net/mcp"
              value={mcpFields.endpoint} onChange={event => editMcp({ endpoint: event.target.value })} />
            <SelectField label="MCP 网络代理" value={mcpFields.proxyMode} options={proxyOptions}
              onValueChange={value => editMcp({ proxyMode: value as AssistantProxyMode })} />
            <NativeSecretField key={mcpTokenField} label="MCP 访问令牌（可选）"
              name={`assistant-mcp-token-${mcpTokenField}`} disabled={mcpBlocked}
              onValueChange={value => {
                if (!open || mcpPending.current || mcpBlocked || mcpTokenField !== mcpTokenVersion.current) return;
                mcpToken.current = value;
                setMcpProbeTools(null);
                setMcpReplaceToken(Boolean(value.trim()));
                if (value.trim()) setMcpRemoveToken(false);
                setMcpStatus("");
                setMcpError("");
              }} />
            {mcpTarget?.hasToken && <>
              <p className="ssh-hint">已在 Windows 凭据管理器保存访问令牌。更换服务地址时请重新输入或移除令牌。</p>
              <Checkbox label="移除已保存的访问令牌" checked={mcpRemoveToken}
                onCheckedChange={value => {
                  if (!open || mcpPending.current || mcpBlocked) return;
                  setMcpProbeTools(null);
                  if (value === true) clearMcpToken();
                  setMcpRemoveToken(value === true);
                  setMcpStatus("");
                  setMcpError("");
                }} />
            </>}
          </>}
          <div className="setting-actions">
            <Button type="submit" loading={mcpBusy === "save"} disabled={!canSaveMcp}>保存 MCP 服务</Button>
            <Button type="button" variant="secondary" loading={mcpProbing} disabled={!mcpTargetValid}
              onClick={() => void probeMcpServer()}>探测工具</Button>
            <Button type="button" variant="ghost" onClick={() => resetMcpEditor(undefined)}>收起编辑</Button>
          </div>
          {(mcpProbeTools?.tools ?? mcpTarget?.tools ?? []).length > 0 && <ul className="assistant-mcp-tools-preview" aria-label="MCP 可用工具">
            {(mcpProbeTools?.tools ?? mcpTarget?.tools ?? []).slice(0, 12).map(tool => <li key={tool.wireName}>
              <code>{tool.name}</code>{tool.description ? ` — ${tool.description}` : ""}
            </li>)}
          </ul>}
        </fieldset>
      </form>}
      {mcpTarget && !mcpDeleting && <div className="assistant-profile-actions">
        <Button type="button" variant="secondary" size="sm" disabled={mcpBlocked}
          onClick={() => setMcpDeleting(mcpTarget)}>删除 MCP 服务</Button>
      </div>}
      {mcpDeleting && <div className="assistant-delete-confirmation">
        <Notice tone="warning">确认删除 MCP 服务“{mcpDeleting.name}”{mcpDeleting.hasToken ? "及其保存的访问令牌" : ""}？</Notice>
        <div className="assistant-profile-actions">
          <Button type="button" variant="secondary" size="sm" disabled={mcpBlocked}
            onClick={() => setMcpDeleting(null)}>取消删除 MCP</Button>
          <Button type="button" variant="danger" size="sm" loading={mcpBusy === "delete"}
            onClick={() => void confirmDeleteMcpServer()}>确认删除 MCP</Button>
        </div>
      </div>}
      {(mcp.error || mcpError) && <Notice tone="danger">{mcp.error || mcpError}</Notice>}
      {mcpStatus && <p role="status" className="ssh-hint">{mcpStatus}</p>}
    </div>
    <div className="assistant-memory-settings" data-setting-item="assistant-memory">
      <h3>长期运维偏好记忆</h3>
      <Checkbox label="启用长期运维偏好记忆" checked={memory.snapshot.memoryEnabled}
        disabled={memoryBlocked}
        onCheckedChange={value => { void toggleMemoryEnabled(value === true); }} />
      <p className="ssh-hint">
        保存非敏感的长期环境与排障偏好（最多 20 条），提问时自动注入当前上下文且不重复写入历史会话库。请勿填入密码、私钥或访问令牌。
      </p>
      <form className="host-form assistant-profile-editor" autoComplete="off"
        onSubmit={event => { event.preventDefault(); void submitMemoryItem(); }}>
        <fieldset className="host-form-fields" disabled={memoryBlocked}>
          <TextField label="运维偏好内容" name="assistant-memory-content" maxLength={240}
            placeholder="例如：目标服务器主要为 Rocky Linux 9，给出排查命令时优先附带回滚步骤"
            value={memoryContent}
            onChange={event => {
              setMemoryContent(event.target.value);
              setMemoryStatus("");
              setMemoryError("");
            }} />
          <div className="setting-actions">
            <Button type="submit" size="sm" variant="secondary" loading={memoryBusy === "save"}
              disabled={memoryBlocked || !memoryContent.trim()}>
              {editingMemory ? "保存修改" : "添加偏好"}
            </Button>
            {editingMemory && <Button type="button" size="sm" variant="ghost" disabled={memoryBlocked}
              onClick={() => { setEditingMemory(null); setMemoryContent(""); setMemoryError(""); }}>取消编辑</Button>}
          </div>
        </fieldset>
      </form>
      {memory.snapshot.memories.length > 0 ? <ul className="assistant-profile-list" role="list" aria-label="已保存的运维偏好">
        {memory.snapshot.memories.map(item => <li key={item.id}>
          <div className="assistant-profile-summary">
            <div className="assistant-profile-name">
              <span>{item.content}</span>
              <Badge tone={item.enabled ? "positive" : "neutral"}>{item.enabled ? "已启用" : "已停用"}</Badge>
            </div>
          </div>
          <div className="assistant-profile-actions">
            <Button type="button" variant="ghost" size="sm" disabled={memoryBlocked}
              onClick={() => void toggleMemoryItem(item)}>{item.enabled ? "停用" : "启用"}</Button>
            <Button type="button" variant="secondary" size="sm" disabled={memoryBlocked}
              aria-pressed={editingMemory?.id === item.id}
              onClick={() => {
                setEditingMemory(item);
                setMemoryContent(item.content);
                setMemoryStatus("");
                setMemoryError("");
              }}>编辑</Button>
            <Button type="button" variant="ghost" size="sm" disabled={memoryBlocked}
              onClick={() => void handleDeleteMemoryItem(item)}>删除</Button>
          </div>
        </li>)}
      </ul> : !memory.loading && !memory.error && <p className="ssh-hint">还没有保存的长期运维偏好。</p>}
      {!(clearingMemory && memory.snapshot.memories.length > 0) ? <div className="assistant-profile-actions">
        <Button type="button" variant="secondary" size="sm"
          disabled={memoryBlocked || memory.snapshot.memories.length === 0}
          onClick={() => { setClearingMemory(true); setMemoryStatus(""); setMemoryError(""); }}>清空全部偏好</Button>
      </div> : <div className="assistant-delete-confirmation">
        <Notice tone="warning">确认永久清空全部 {memory.snapshot.memories.length} 条已保存的长期运维偏好？</Notice>
        <div className="assistant-profile-actions">
          <Button type="button" variant="secondary" size="sm" disabled={memoryBlocked}
            onClick={() => setClearingMemory(false)}>取消清空偏好</Button>
          <Button type="button" variant="danger" size="sm" loading={memoryBusy === "clear"}
            onClick={() => void confirmClearMemories()}>确认清空偏好</Button>
        </div>
      </div>}
      {(memory.error || memoryError) && <Notice tone="danger">{memory.error || memoryError}</Notice>}
      {memoryStatus && <p role="status" className="ssh-hint">{memoryStatus}</p>}
    </div>
    <div className="assistant-slash-settings" data-setting-item="assistant-slash-templates">
      <h3>快捷提示词模板 (/)</h3>
      <p className="ssh-hint">
        在 AI 助手对话框直接输入 <code>/</code> 即可调用内置快捷模板（<code>/diagnose</code>、<code>/explain</code>、<code>/port</code>、<code>/disk</code>、<code>/systemd</code>、<code>/harden</code>）及下方自定义模板。
      </p>
      <div className="assistant-profile-actions">
        <Button type="button" variant="secondary" size="sm" disabled={slashBlocked}
          onClick={() => openSlashEditor(null)}>新增快捷模板</Button>
      </div>
      {memory.snapshot.templates.length > 0 ? <ul className="assistant-profile-list" role="list" aria-label="已保存的自定义快捷模板">
        {memory.snapshot.templates.map(tpl => <li key={tpl.id}>
          <div className="assistant-profile-summary">
            <div className="assistant-profile-name">
              <code>/{tpl.command}</code>
              <strong>{tpl.title}</strong>
            </div>
            {tpl.description && <span className="ssh-hint">{tpl.description}</span>}
          </div>
          <div className="assistant-profile-actions">
            <Button type="button" variant="secondary" size="sm" disabled={slashBlocked}
              aria-pressed={slashEditor?.id === tpl.id}
              onClick={() => openSlashEditor(tpl)}>编辑</Button>
            <Button type="button" variant="ghost" size="sm" disabled={slashBlocked}
              onClick={() => void handleDeleteSlashTemplate(tpl)}>删除</Button>
          </div>
        </li>)}
      </ul> : !memory.loading && !memory.error && <p className="ssh-hint">还没有自定义快捷模板。</p>}
      {slashEditor !== null && <form className="host-form assistant-profile-editor" autoComplete="off"
        onSubmit={event => { event.preventDefault(); void submitSlashTemplate(); }}>
        <fieldset className="host-form-fields" disabled={slashBlocked}>
          <legend>{slashEditor.id ? `编辑快捷模板 /${slashEditor.command}` : "新建快捷模板"}</legend>
          <TextField label="快捷指令标识" name="assistant-slash-command" required maxLength={25}
            placeholder="无需带 /，例如 k8s-pod"
            value={slashEditor.command}
            onChange={event => {
              const command = event.target.value;
              setSlashEditor(cur => cur && { ...cur, command });
              setSlashStatus("");
              setSlashError("");
            }} />
          <TextField label="模板标题" name="assistant-slash-title" required maxLength={40}
            placeholder="例如：K8s Pod 异常排查"
            value={slashEditor.title}
            onChange={event => {
              const title = event.target.value;
              setSlashEditor(cur => cur && { ...cur, title });
              setSlashStatus("");
              setSlashError("");
            }} />
          <TextField label="模板说明（可选）" name="assistant-slash-desc" maxLength={80}
            placeholder="例如：核查 Pod 事件、重启原因与容器日志"
            value={slashEditor.description}
            onChange={event => {
              const description = event.target.value;
              setSlashEditor(cur => cur && { ...cur, description });
              setSlashStatus("");
              setSlashError("");
            }} />
          <TextArea label="提示词内容" rows={3} maxLength={1200} spellCheck={false}
            placeholder="输入选择该指令后填入输入框的提示词模板…"
            value={slashEditor.prompt}
            onChange={event => {
              const prompt = event.target.value;
              setSlashEditor(cur => cur && { ...cur, prompt });
              setSlashStatus("");
              setSlashError("");
            }} />
          <div className="setting-actions">
            <Button type="submit" size="sm" loading={slashBusy === "save"}
              disabled={slashBlocked || !slashEditor.command.trim() || !slashEditor.title.trim() || !slashEditor.prompt.trim()}>
              保存快捷模板
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={slashBlocked}
              onClick={() => { setSlashEditor(null); setSlashError(""); }}>收起编辑</Button>
          </div>
        </fieldset>
      </form>}
      {slashError && <Notice tone="danger">{slashError}</Notice>}
      {slashStatus && <p role="status" className="ssh-hint">{slashStatus}</p>}
    </div>
    <div className="assistant-knowledge-settings" data-setting-item="assistant-knowledge">
      <h3>本地知识库 (RAG)</h3>
      <Checkbox label="提问时自动检索知识库并注入引用" checked={knowledge.status.autoRag}
        disabled={knowledgeBlocked}
        onCheckedChange={value => { void saveKnowledgeAutoRag(value === true); }} />
      <p className="ssh-hint">
        可在 AI 助手侧栏顶部点击「知识库」按钮导入 PDF、Word (.docx)、Excel (.xlsx)、CSV、Markdown 文档或新建运维笔记。
      </p>
      <p className="ssh-hint">
        已收录 {knowledge.status.documentCount} 篇文档（启用 {knowledge.status.enabledCount} 篇 · {knowledge.status.chunkCount} 个检索分块） · {formatHistoryBytes(knowledge.status.databaseBytes)} / {formatHistoryBytes(knowledge.status.budgetBytes)}
      </p>
      <form className="host-form assistant-profile-editor" autoComplete="off"
        onSubmit={event => { event.preventDefault(); void saveKnowledgeEmbeddingSettings(); }}>
        <fieldset className="host-form-fields" disabled={knowledgeBlocked}>
          <legend>语义向量混合检索（可选）</legend>
          <Checkbox label="启用语义向量混合检索 (Embeddings + BM25)"
            checked={embeddingFields.embeddingEnabled}
            onCheckedChange={value => editEmbeddingFields({ embeddingEnabled: value === true })} />
          <SelectField label="向量服务配置" value={safeEmbeddingProfileValue}
            options={embeddingProfileOptions}
            onValueChange={value => editEmbeddingFields({ embeddingProfileId: value })} />
          <TextField label="Embedding 模型名称" name="assistant-embedding-model" maxLength={128}
            placeholder="例如 text-embedding-3-small、BAAI/bge-m3 或 nomic-embed-text"
            value={embeddingFields.embeddingModel}
            onChange={event => editEmbeddingFields({ embeddingModel: event.target.value })} />
          <p className="ssh-hint">
            {hasUnsavedEmbeddingModel
              ? `待保存新 Embedding 模型（保存后可点击“补全向量索引”重新构建全部 ${knowledge.status.chunkCount} 个分块向量）。`
              : `已建立向量分块 ${knowledge.status.embeddedChunkCount} / ${knowledge.status.chunkCount}（复用所选配置的 /embeddings 接口与代理策略；离线或超时时自动无感回退本地 BM25 全文检索）。`}
          </p>
          <div className="setting-actions">
            <Button type="submit" size="sm" variant="secondary"
              loading={knowledgeAction === "embedding_save"}
              disabled={knowledgeBlocked}>保存向量设置</Button>
            <Button type="button" size="sm" variant="secondary"
              loading={knowledgeAction === "embedding_rebuild" || knowledge.rebuildingVectors}
              disabled={knowledgeBlocked || knowledge.rebuildingVectors || !(embeddingFields.embeddingEnabled && Boolean(embeddingFields.embeddingModel.trim()) && knowledge.status.chunkCount > 0)}
              onClick={() => void handleRebuildKnowledgeEmbeddings()}>补全向量索引</Button>
          </div>
        </fieldset>
      </form>
      {!clearingKnowledge ? <div className="assistant-profile-actions">
        <Button type="button" variant="secondary" size="sm"
          disabled={knowledgeBlocked || knowledge.status.documentCount === 0}
          onClick={() => { setClearingKnowledge(true); setKnowledgeStatusText(""); setKnowledgeError(""); }}>清空本地知识库</Button>
      </div> : <div className="assistant-delete-confirmation">
        <Notice tone="warning">确认永久删除全部 {knowledge.status.documentCount} 篇本地知识库文档、全文索引及向量数据？</Notice>
        <div className="assistant-profile-actions">
          <Button type="button" variant="secondary" size="sm" disabled={knowledgeBusy}
            onClick={() => setClearingKnowledge(false)}>取消清空知识库</Button>
          <Button type="button" variant="danger" size="sm" loading={knowledgeAction === "clear"}
            onClick={() => void confirmClearKnowledge()}>确认清空知识库</Button>
        </div>
      </div>}
      {(knowledge.error || knowledgeError) && <Notice tone="danger">{knowledge.error || knowledgeError}</Notice>}
      {knowledgeStatusText && <p role="status" className="ssh-hint">{knowledgeStatusText}</p>}
    </div>
    <div className="assistant-history-settings" data-setting-item="assistant-history">
      <h3>会话历史</h3>
      <Checkbox label="保存 AI 会话历史" checked={history.status.enabled}
        disabled={historyBusy || history.loading || Boolean(history.error)}
        onCheckedChange={value => { void saveHistorySettings(value === true, history.status.retentionDays); }} />
      <p className="ssh-hint">仅保存问答文本与附件标签，不保存终端附件原文、会话信息原文和 API 密钥。</p>
      <div className="assistant-history-retention">
        <SelectField label="历史保留期限" value={String(history.status.retentionDays)} options={retentionOptions}
          disabled={historyBusy || history.loading || Boolean(history.error)}
          onValueChange={value => {
            const days = Number(value);
            if (Number.isInteger(days)) void saveHistorySettings(history.status.enabled, days);
          }} />
      </div>
      <p className="ssh-hint">
        已保存 {history.status.sessionCount} 个会话 · {formatHistoryBytes(history.status.databaseBytes)} / {formatHistoryBytes(history.status.budgetBytes)}
      </p>
      {!clearingHistory ? <div className="assistant-profile-actions">
        <Button type="button" variant="secondary" size="sm"
          disabled={historyBusy || history.loading || Boolean(history.error) || history.status.sessionCount === 0}
          onClick={() => { setClearingHistory(true); setHistoryStatusText(""); setHistoryError(""); }}>清除全部会话历史</Button>
      </div> : <div className="assistant-delete-confirmation">
        <Notice tone="warning">将永久删除全部 {history.status.sessionCount} 个已保存的 AI 会话历史，且无法恢复。</Notice>
        <div className="assistant-profile-actions">
          <Button type="button" variant="secondary" size="sm" disabled={historyBusy}
            onClick={() => setClearingHistory(false)}>取消清除</Button>
          <Button type="button" variant="danger" size="sm" loading={historyBusy}
            onClick={() => void confirmClearHistory()}>确认清除</Button>
        </div>
      </div>}
      {(history.error || historyError) && <>
        <Notice tone="danger">{history.error || historyError}</Notice>
        <div className="assistant-profile-actions">
          <Button type="button" variant="secondary" size="sm" disabled={historyBusy}
            onClick={() => void retryHistory()}>重试读取历史</Button>
        </div>
      </>}
      {historyStatusText && <p role="status" className="ssh-hint">{historyStatusText}</p>}
    </div>
  </div>;
}
