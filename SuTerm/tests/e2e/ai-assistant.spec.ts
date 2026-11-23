import { expect, test, type Page } from "@playwright/test";
import { activeBackendId, chooseTerminalAction, emitSsh, installSshMock, outputSsh, sshCalls, terminalShortcut } from "./ssh-fixture";

const host = { id: "assistant-fixture", name: "助手测试主机", address: "192.0.2.42", user: "tester",
  port: 22, group: "测试", note: "" };
const otherHost = { ...host, id: "assistant-other", name: "另一测试主机", address: "192.0.2.43" };
const seeded = { id: "fixture-a", name: "服务 A", endpoint: "https://assistant.example.test/v1/chat/completions",
  model: "fixture-model", revision: "fixture-profile", connectionRevision: "fixture-connection-a", hasKey: true };
const another = { ...seeded, id: "fixture-b", name: "服务 B", endpoint: "https://assistant.example.test/another/v1/chat/completions",
  model: "other-model", revision: "fixture-other-profile", connectionRevision: "fixture-connection-b" };
type Profile = typeof seeded & { proxyMode?: "system" | "local" | "direct" };
type SavedProfiles = { profiles: Profile[]; defaultId: string | null };
type Activation = { profileId: string; epoch: string };
type ToolCallPayload = { id: string; name: string; arguments: string };
type ImagePayload = { mimeType: "image/png" | "image/jpeg" | "image/webp"; dataBase64: string };
type Message = { role: "user" | "assistant" | "tool"; content: string | null; images?: ImagePayload[]; toolCalls?: ToolCallPayload[]; toolCallId?: string };
type ChatCall = { requestId: string; profileId: string; revision: string; activationEpoch: string; messages: Message[]; enableTools?: boolean; agentRole?: string };
type StreamMessage =
  | { type: "delta"; text: string }
  | { type: "toolCallDelta"; index: number; id?: string; name: string }
  | { type: "toolCalls"; calls: ToolCallPayload[] }
  | { type: "done"; truncated?: boolean };
type ModelQuery = { id: string | null; endpoint: string; expectedRevision: string | null; keyAction: string; keyProvided: boolean };
type ToolAuditRecord = { id: string; summary: string; tone: "neutral" | "success" | "warning"; command?: string };
type SubagentTaskRecord = {
  taskId: string; title: string;
  role: "host_inspector" | "knowledge_researcher" | "command_architect" | "mcp_specialist";
  hostId?: string; hostName?: string;
  status: "completed" | "failed" | "cancelled";
  attempts: number; toolSteps: string[]; resultSummary: string; error?: string;
};
type SubagentBoardRecord = { planSummary: string; tasks: SubagentTaskRecord[] };
type HistoryTurnRecord = {
  sessionId: string; turnId: string; titleHint?: string; question: string; answer: string;
  outcome: "complete" | "stopped" | "failed"; truncated: boolean; profileId: string; profileRevision: string;
  attachedTerminal: boolean; attachmentKind?: "selection" | "tail" | "local-file" | "sftp-file" | "image" | null;
  attachmentLabel?: string | null; toolAudit?: ToolAuditRecord[]; subagentBoard?: SubagentBoardRecord;
};
type StoredHistoryState = {
  enabled: boolean;
  retentionDays: number;
  sessions: Array<{
    id: string; title: string; profileId: string; createdAt: number; updatedAt: number;
    turns: Array<{
      id: string; question: string; answer: string; outcome: "complete" | "stopped" | "failed"; truncated: boolean;
      profileId: string; profileRevision: string; attachedTerminal: boolean;
      attachmentKind: "selection" | "tail" | "local-file" | "sftp-file" | "image" | null; attachmentLabel: string | null;
      toolAudit?: ToolAuditRecord[]; subagentBoard?: SubagentBoardRecord; createdAt: number;
    }>;
  }>;
};
type AssistantFixture = {
  chats: ChatCall[];
  cancelled: string[];
  nativeCancelled: string[];
  tests: Array<ModelQuery & { model: string }>;
  saves: Array<{ keyAction: string; keyProvided: boolean; expectedRevision: string | null }>;
  modelQueries: ModelQuery[];
  historyWrites: HistoryTurnRecord[];
  mcpProbes: Array<{ name: string; transport: string; tokenProvided: boolean }>;
  mcpCalls: Array<{ callId: string; serverId: string; toolName: string; arguments: Record<string, unknown> }>;
  knowledgeSearches: Array<{ query: string; topK: number; docId?: string }>;
  attachmentExtractions: string[];
  knowledgeImports: Array<{ fileName: string; usedBase64: boolean; usedLegacyBytes: boolean; byteLength: number }>;
  attachmentExtractionPayloads: Array<{ fileName: string; usedBase64: boolean; usedLegacyBytes: boolean; byteLength: number }>;
  finishModelQuery(models: string[]): void;
  finishProbe(): void;
  receive(index: number, message: StreamMessage): void;
  finish(index: number): void;
  fail(index: number, reason: string): void;
};

async function installAssistantMock(page: Page, profile: Profile | null = seeded, extras: Profile[] = []) {
  await installSshMock(page);
  await page.addInitScript(({ initial, hosts }) => {
    const globals = window as typeof window & { __TAURI_INTERNALS__: { invoke(command: string, args?: Record<string, any>): Promise<unknown> };
      __assistantFixture: AssistantFixture };
    const fallback = globals.__TAURI_INTERNALS__.invoke;
    const storageKey = "e2e.assistant-profiles";
    const historyStorageKey = "e2e.assistant-history";
    let saved = (JSON.parse(localStorage.getItem(storageKey) ?? "null") as SavedProfiles | null) ?? initial;
    localStorage.setItem(storageKey, JSON.stringify(saved));
    let historyStore: StoredHistoryState = (JSON.parse(localStorage.getItem(historyStorageKey) ?? "null") as StoredHistoryState | null)
      ?? { enabled: true, retentionDays: 30, sessions: [] };
    localStorage.setItem(historyStorageKey, JSON.stringify(historyStore));
    const mcpStorageKey = "e2e.assistant-mcp";
    let mcpServers: Array<Record<string, any>> = JSON.parse(localStorage.getItem(mcpStorageKey) ?? "[]");
    const persistMcp = (next: Array<Record<string, any>>) => {
      mcpServers = next;
      localStorage.setItem(mcpStorageKey, JSON.stringify(next));
    };
    const knowledgeStorageKey = "e2e.assistant-knowledge";
    type MockKnowledgeDoc = {
      id: string;
      title: string;
      fileName: string;
      fileType: string;
      enabled: boolean;
      content: string;
      chunks: Array<{ sectionTitle: string; content: string; embeddedModels?: string[] }>;
      createdAt: number;
      updatedAt: number;
    };
    let knowledgeStore: {
      autoRag: boolean;
      embeddingEnabled: boolean;
      embeddingProfileId: string | null;
      embeddingModel: string;
      documents: MockKnowledgeDoc[];
    } = {
      autoRag: true,
      embeddingEnabled: false,
      embeddingProfileId: null,
      embeddingModel: "",
      documents: [],
      ...(JSON.parse(localStorage.getItem(knowledgeStorageKey) ?? "null") ?? {}),
    };
    const persistKnowledge = (next: typeof knowledgeStore) => {
      knowledgeStore = next;
      localStorage.setItem(knowledgeStorageKey, JSON.stringify(next));
    };
    const memoryStorageKey = "e2e.assistant-memory";
    type MockMemoryItem = { id: string; content: string; enabled: boolean; updatedAt: number };
    type MockSlashTemplate = { id: string; command: string; title: string; description: string; prompt: string; updatedAt: number };
    let memoryStore: { memoryEnabled: boolean; memories: MockMemoryItem[]; templates: MockSlashTemplate[] } =
      JSON.parse(localStorage.getItem(memoryStorageKey) ?? "null") ?? { memoryEnabled: true, memories: [], templates: [] };
    const persistMemory = (next: typeof memoryStore) => {
      memoryStore = next;
      localStorage.setItem(memoryStorageKey, JSON.stringify(next));
    };
    const secretRejectMessage = "长期记忆与快捷模板仅用于保存非敏感运维偏好或指令提示，请勿填入密钥、令牌或密码。";
    const builtInSlashNames = new Set(["diagnose", "explain", "port", "disk", "systemd", "harden"]);
    const mockIsPlaceholderVal = (val: string) => {
      if (val.length < 4) return true;
      if (!/^[!-~]+$/u.test(val)) return true;
      if (/^[<${%]|^[xX*._?-]+$/u.test(val)) return true;
      return /^(true|false|null|none|empty|unset|redacted|placeholder|your_api_key|your_password|your_token|your_secret|changeme|example)$/iu.test(val);
    };
    const mockContainsSecret = (text: string) => {
      if (!text) return false;
      if (/-----BEGIN |PRIVATE KEY/iu.test(text)) return true;
      if (/(?<![A-Za-z0-9])(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9_-]{8,}|github_pat_[A-Za-z0-9_-]{8,}|glpat-[A-Za-z0-9_-]{8,}|xoxb-[A-Za-z0-9_-]{8,})/iu.test(text)) return true;
      if (/(?<![A-Za-z0-9])AKIA[A-Z0-9]{12,}/u.test(text)) return true;
      for (const m of text.matchAll(/(?<![A-Za-z0-9])bearer[ \t]+([^\s"';,\])]+)/giu)) {
        const ascii = /^[\x21-\x7e]+/u.exec(m[1])?.[0]?.replace(/["',;)\]}]+$/u, "") ?? "";
        if (ascii.length >= 12 && !mockIsPlaceholderVal(ascii)) return true;
      }
      for (const m of text.matchAll(/(?<![A-Za-z0-9])(?:api_key|apikey|password|passwd|secret|access_token)["']?[ \t]{0,2}[=:][ \t]{0,4}(.+)/giu)) {
        let rest = m[1];
        if (rest.startsWith('"') || rest.startsWith("'")) {
          const q = rest[0];
          const inner = rest.slice(1);
          const qEnd = inner.indexOf(q);
          rest = (qEnd >= 0 ? inner.slice(0, qEnd) : inner).replace(/^[ \t]+/u, "");
        }
        if (/^[<${%]/u.test(rest)) continue;
        const asciiPrefix = /^[\x21-\x7e]+/u.exec(rest)?.[0]?.replace(/["',;)\]}].*$/u, "") ?? "";
        if (asciiPrefix.length >= 4 && !mockIsPlaceholderVal(asciiPrefix)) return true;
      }
      return false;
    };
    const detectDocType = (fileName: string) => {
      const lower = fileName.toLowerCase();
      if (lower.endsWith(".pdf")) return "pdf";
      if (lower.endsWith(".docx")) return "docx";
      if (lower.endsWith(".xlsx")) return "xlsx";
      if (lower.endsWith(".csv") || lower.endsWith(".tsv")) return "csv";
      if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
      return "text";
    };
    const splitDocChunks = (raw: string, fallbackSection = "正文") => {
      const normalized = raw.replace(/\r\n?/gu, "\n").trim();
      const lines = normalized.split("\n");
      const sections: Array<{ sectionTitle: string; content: string }> = [];
      let currentTitle = fallbackSection;
      let buf: string[] = [];
      for (const line of lines) {
        const heading = /^#{1,4}\s+(.+)$/u.exec(line.trim());
        if (heading) {
          if (buf.join("\n").trim()) sections.push({ sectionTitle: currentTitle, content: buf.join("\n").trim() });
          currentTitle = heading[1].trim();
          buf = [line];
        } else {
          buf.push(line);
        }
      }
      if (buf.join("\n").trim()) sections.push({ sectionTitle: currentTitle, content: buf.join("\n").trim() });
      return sections.length ? sections : [{ sectionTitle: fallbackSection, content: normalized }];
    };
    const docSummary = (doc: MockKnowledgeDoc) => ({
      id: doc.id,
      title: doc.title,
      fileName: doc.fileName,
      fileType: doc.fileType,
      enabled: doc.enabled,
      charCount: Array.from(doc.content).length,
      chunkCount: doc.chunks.length,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    });
    const knowledgeStatus = () => {
      const docs = knowledgeStore.documents.slice().sort((a, b) => b.updatedAt - a.updatedAt);
      const activeModel = (knowledgeStore.embeddingModel ?? "").trim();
      const embeddedChunkCount = activeModel
        ? docs.reduce((acc, d) => acc + d.chunks.filter(c => c.embeddedModels?.includes(activeModel)).length, 0)
        : 0;
      return {
        autoRag: knowledgeStore.autoRag,
        embeddingEnabled: Boolean(knowledgeStore.embeddingEnabled),
        embeddingProfileId: knowledgeStore.embeddingProfileId ?? null,
        embeddingModel: activeModel,
        embeddedChunkCount,
        documentCount: docs.length,
        enabledCount: docs.filter(d => d.enabled).length,
        chunkCount: docs.reduce((acc, d) => acc + d.chunks.length, 0),
        databaseBytes: JSON.stringify(knowledgeStore).length,
        budgetBytes: 64 * 1024 * 1024,
        documents: docs.map(docSummary),
      };
    };
    const computeMockSemanticVector = (text: string): number[] | null => {
      const raw = [
        /out of memory|killed process|oom_score_adj|内存溢出|内存限额|强杀|被杀|莫名退出/iu.test(text) ? 1 : 0,
        /502|bad gateway|upstream|连接池|反向代理|后端无响应/iu.test(text) ? 1 : 0,
        /tls|ssl|acme|证书|握手/iu.test(text) ? 1 : 0,
        /磁盘|满载|空间不足|归档|inode/iu.test(text) ? 1 : 0,
        0, 0, 0, 0,
      ];
      const norm = Math.hypot(...raw);
      return norm > 1e-6 ? raw.map(v => v / norm) : null;
    };
    const tokenizeRag = (text: string) => {
      const lower = text.toLowerCase();
      const words = lower.match(/[a-z0-9_./:-]{2,}/gu) ?? [];
      const cjkRuns = lower.match(/[\u4e00-\u9fff]+/gu) ?? [];
      const bigrams: string[] = [];
      for (const run of cjkRuns) {
        const chars = Array.from(run);
        if (chars.length === 1) bigrams.push(chars[0]);
        for (let i = 0; i + 1 < chars.length; i++) bigrams.push(chars[i] + chars[i + 1]);
      }
      return Array.from(new Set([...words, ...bigrams]));
    };
    const persistHistory = (next: StoredHistoryState) => {
      historyStore = next;
      localStorage.setItem(historyStorageKey, JSON.stringify(next));
    };
    const historyStatus = () => ({
      enabled: historyStore.enabled,
      retentionDays: historyStore.retentionDays,
      sessionCount: historyStore.sessions.length,
      databaseBytes: JSON.stringify(historyStore).length,
      budgetBytes: 32 * 1024 * 1024,
    });
    let active: Activation | null = saved.defaultId ? { profileId: saved.defaultId, epoch: crypto.randomUUID() } : null;
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    const collection = () => structuredClone({ ...saved, active });
    const persist = (value: SavedProfiles) => { saved = value; localStorage.setItem(storageKey, JSON.stringify(value)); };
    const channels: Array<{ onmessage: (message: StreamMessage) => void; finished: boolean; resolve(): void; reject(reason: string): void }> = [];
    let resolveModels: ((models: string[]) => void) | undefined;
    let resolveProbe: (() => void) | undefined;
    const fixture: AssistantFixture = {
      chats: [], tests: [], cancelled: [], nativeCancelled: [], saves: [], modelQueries: [], historyWrites: [],
      mcpProbes: [], mcpCalls: [], knowledgeSearches: [], attachmentExtractions: [],
      knowledgeImports: [], attachmentExtractionPayloads: [],
      finishModelQuery(models) { resolveModels?.(models); },
      finishProbe() { resolveProbe?.(); },
      receive(index, message) { channels[index]?.onmessage(message); },
      finish(index) { const channel = channels[index]; if (channel) { channel.finished = true; channel.resolve(); } },
      fail(index, reason) { const channel = channels[index]; if (channel) { channel.finished = true; channel.reject(reason); } },
    };
    const getProfile = (id: string | null) => saved.profiles.find(profile => profile.id === id) ?? null;
    const isLoopbackHost = (hostname: string) => {
      const lower = hostname.toLowerCase();
      if (lower === "localhost" || lower === "[::1]" || lower === "::1") return true;
      const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(lower);
      if (!ipv4) return false;
      const octets = ipv4.slice(1).map(Number);
      return octets.every(n => n >= 0 && n <= 255) && octets[0] === 127;
    };
    const decodeBinaryPayload = (payload: { bytesBase64?: unknown; bytes?: unknown }) => {
      const usedBase64 = typeof payload.bytesBase64 === "string";
      const usedLegacyBytes = Array.isArray(payload.bytes);
      if (usedBase64) {
        const binary = atob((payload.bytesBase64 as string).trim());
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
        return { raw: out, usedBase64, usedLegacyBytes };
      }
      if (usedLegacyBytes) {
        return { raw: new Uint8Array(payload.bytes as number[]), usedBase64, usedLegacyBytes };
      }
      throw "所选文件内容为空。";
    };
    const canonical = (rawEndpoint: string) => {
      const invalidMsg = "请输入 HTTPS 基础地址或本机回环 HTTP（127.0.0.1 / [::1] / localhost）网址。";
      const trimmed = rawEndpoint.trim();
      let url: URL;
      try {
        url = new URL(trimmed);
      } catch {
        throw invalidMsg;
      }
      if (url.username || url.password || url.search || url.hash || url.port === "0") {
        throw invalidMsg;
      }
      if (url.protocol === "http:") {
        if (!isLoopbackHost(url.hostname)) throw invalidMsg;
      } else if (url.protocol !== "https:") {
        throw invalidMsg;
      }
      const path = url.pathname.replace(/\/+$/u, "");
      url.pathname = path.endsWith("/chat/completions") ? path : (path || "/v1") + "/chat/completions";
      return url.href;
    };
    function draft(input: Omit<ModelQuery, "keyProvided"> & { apiKey?: string }) {
      const prior = getProfile(input.id);
      if ((prior?.revision ?? null) !== input.expectedRevision || input.id && !prior) throw "助手配置已变更，请重新读取后再试。";
      const endpoint = canonical(input.endpoint);
      if (prior?.hasKey && input.keyAction === "keep" && endpoint !== prior.endpoint) {
        throw "服务地址已变化，请重新输入密钥或选择移除已保存的密钥。";
      }
      const { id, expectedRevision, keyAction } = input;
      return { prior, endpoint, summary: { id, endpoint: input.endpoint, expectedRevision, keyAction, keyProvided: Boolean(input.apiKey) } };
    }
    function stopNative(profileId: string) {
      fixture.chats.forEach((chat, index) => {
        if (chat.profileId !== profileId || channels[index].finished) return;
        channels[index].finished = true;
        fixture.nativeCancelled.push(chat.requestId);
        channels[index].reject("助手请求已停止。");
      });
    }
    globals.__assistantFixture = fixture;
    globals.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (!command.startsWith("assistant_")) return fallback(command, args);
      if (command === "assistant_profiles_get") return collection();
      if (command === "assistant_profile_models") {
        const { endpoint, summary } = draft(args.input);
        fixture.modelQueries.push(summary);
        const url = new URL(endpoint);
        if (url.hostname === "unsupported.example.test") throw "该服务未提供兼容的模型列表，请手动填写模型名称。";
        if (url.hostname === "delayed.example.test") return new Promise<string[]>(resolve => { resolveModels = resolve; });
        if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return ["qwen2.5-coder:7b", "llama3.2:latest"];
        return ["fixture-model", "vendor/reasoning:latest", "vendor/chat:fast"];
      }
      if (command === "assistant_profile_save") {
        const input = args.profile;
        fixture.saves.push({ keyAction: input.keyAction, keyProvided: Boolean(input.apiKey), expectedRevision: input.expectedRevision });
        const { prior, endpoint } = draft(input);
        const nextProxy = input.proxyMode ?? "system";
        const connectionChanged = !prior || endpoint !== prior.endpoint || input.model !== prior.model
          || nextProxy !== (prior.proxyMode ?? "system") || input.keyAction !== "keep";
        const updated: Profile = { id: prior?.id ?? crypto.randomUUID(), name: input.name, endpoint, model: input.model,
          proxyMode: nextProxy, revision: crypto.randomUUID(),
          connectionRevision: !prior || connectionChanged ? crypto.randomUUID() : prior.connectionRevision,
          hasKey: input.keyAction === "replace" || input.keyAction === "keep" && prior?.hasKey === true };
        if (connectionChanged && active?.profileId === updated.id) stopNative(updated.id);
        persist({ ...saved, profiles: prior ? saved.profiles.map(profile => profile.id === prior.id ? updated : profile) : [...saved.profiles, updated] });
        return collection();
      }
      if (command === "assistant_profile_test") {
        const { endpoint, summary } = draft(args.input);
        fixture.tests.push({ ...summary, model: args.input.model });
        const host = new URL(endpoint).hostname;
        if (host === "delayed.example.test") return new Promise<void>(resolve => { resolveProbe = resolve; });
        if (host === "denied.example.test") throw "助手服务拒绝访问，请核对 API 密钥和权限。";
        return undefined;
      }
      if (["assistant_profile_activate", "assistant_profile_set_default", "assistant_profile_delete"].includes(command)) {
        const profile = getProfile(args.profileId);
        if (!profile) throw "助手配置已变更，请重新读取后再试。";
        if (command !== "assistant_profile_activate" && profile.revision !== args.expectedRevision) throw "助手配置已变更，请重新读取后再试。";
        if (command === "assistant_profile_activate" && active?.profileId !== profile.id) {
          if (active) stopNative(active.profileId);
          active = { profileId: profile.id, epoch: crypto.randomUUID() };
        }
        if (command === "assistant_profile_set_default") persist({ ...saved, defaultId: profile.id });
        if (command === "assistant_profile_delete") {
          if (active?.profileId === profile.id) { stopNative(profile.id); active = null; }
          persist({ profiles: saved.profiles.filter(item => item.id !== profile.id), defaultId: saved.defaultId === profile.id ? null : saved.defaultId });
        }
        return collection();
      }
      if (command === "assistant_chat_stream") {
        const profile = getProfile(args.request.profileId);
        if (profile?.connectionRevision !== args.request.revision || active?.profileId !== args.request.profileId || active.epoch !== args.request.activationEpoch) {
          throw "助手配置已变更，请重新读取后再试。";
        }
        fixture.chats.push(structuredClone(args.request));
        return new Promise<void>((resolve, reject) => channels.push({ onmessage: args.onEvent.onmessage, finished: false, resolve, reject }));
      }
      if (command === "assistant_chat_cancel") {
        fixture.cancelled.push(args.requestId);
        const channel = channels[fixture.chats.findIndex(chat => chat.requestId === args.requestId)];
        if (channel) { channel.finished = true; channel.reject("已停止生成。"); }
        return;
      }
      if (command === "assistant_history_status" || command === "assistant_history_retry") return historyStatus();
      if (command === "assistant_history_settings_update") {
        persistHistory({
          ...historyStore,
          enabled: Boolean(args.settings.enabled),
          retentionDays: args.settings.retentionDays ?? historyStore.retentionDays,
        });
        return historyStatus();
      }
      if (command === "assistant_history_list") {
        return historyStore.sessions
          .slice()
          .sort((left, right) => right.updatedAt - left.updatedAt)
          .map(item => ({
            id: item.id, title: item.title, profileId: item.profileId,
            turnCount: item.turns.length, createdAt: item.createdAt, updatedAt: item.updatedAt,
          }));
      }
      if (command === "assistant_history_get") {
        const found = historyStore.sessions.find(item => item.id === args.sessionId);
        if (!found) return null;
        return structuredClone({
          summary: {
            id: found.id, title: found.title, profileId: found.profileId,
            turnCount: found.turns.length, createdAt: found.createdAt, updatedAt: found.updatedAt,
          },
          turns: found.turns,
        });
      }
      if (command === "assistant_history_record_turn") {
        const input = args.input as HistoryTurnRecord;
        fixture.historyWrites.push(structuredClone(input));
        if (!historyStore.enabled) return false;
        const now = Date.now();
        const existing = historyStore.sessions.find(item => item.id === input.sessionId);
        const turnEntry = {
          id: input.turnId, question: input.question, answer: input.answer, outcome: input.outcome,
          truncated: Boolean(input.truncated), profileId: input.profileId, profileRevision: input.profileRevision,
          attachedTerminal: Boolean(input.attachedTerminal),
          attachmentKind: input.attachmentKind ?? null, attachmentLabel: input.attachmentLabel ?? null,
          toolAudit: input.toolAudit ?? [],
          ...(input.subagentBoard?.tasks?.length ? { subagentBoard: structuredClone(input.subagentBoard) } : {}),
          createdAt: now,
        };
        if (existing) {
          existing.profileId = input.profileId;
          existing.updatedAt = now;
          existing.turns.push(turnEntry);
        } else {
          const title = (input.titleHint ?? input.question).replace(/\s+/gu, " ").trim().slice(0, 60) || "新对话";
          historyStore.sessions.push({
            id: input.sessionId, title, profileId: input.profileId, createdAt: now, updatedAt: now, turns: [turnEntry],
          });
        }
        persistHistory(historyStore);
        return true;
      }
      if (command === "assistant_history_rename") {
        const found = historyStore.sessions.find(item => item.id === args.sessionId);
        if (!found) throw "未找到要重命名的历史会话。";
        found.title = String(args.title).trim();
        persistHistory(historyStore);
        return {
          id: found.id, title: found.title, profileId: found.profileId,
          turnCount: found.turns.length, createdAt: found.createdAt, updatedAt: found.updatedAt,
        };
      }
      if (command === "assistant_history_delete") {
        persistHistory({ ...historyStore, sessions: historyStore.sessions.filter(item => item.id !== args.sessionId) });
        return;
      }
      if (command === "assistant_history_clear") {
        persistHistory({ ...historyStore, sessions: [] });
        return;
      }
      if (command === "assistant_mcp_servers_get") {
        return { servers: structuredClone(mcpServers) };
      }
      if (command === "assistant_mcp_server_save") {
        const input = args.server as Record<string, any>;
        const existing = input.id ? mcpServers.find(item => item.id === input.id) : null;
        if (input.id && (!existing || existing.revision !== input.expectedRevision)) {
          throw "MCP 服务配置已变更，请重新读取后再试。";
        }
        const id = existing?.id ?? crypto.randomUUID();
        const connectionChanged = !existing
          || existing.transport !== input.transport
          || (existing.command ?? "") !== (input.command ?? "")
          || JSON.stringify(existing.args ?? []) !== JSON.stringify(input.args ?? [])
          || JSON.stringify(existing.env ?? []) !== JSON.stringify(input.env ?? [])
          || (existing.endpoint ?? "") !== (input.endpoint ?? "")
          || (existing.proxyMode ?? "system") !== (input.proxyMode ?? "system")
          || (input.tokenAction && input.tokenAction !== "keep");
        const updated = {
          id,
          name: String(input.name).trim(),
          enabled: Boolean(input.enabled),
          transport: input.transport,
          command: input.transport === "stdio" ? String(input.command ?? "").trim() : "",
          args: input.transport === "stdio" ? [...(input.args ?? [])] : [],
          env: input.transport === "stdio" ? [...(input.env ?? [])] : [],
          endpoint: input.transport === "http" ? String(input.endpoint ?? "").trim() : "",
          proxyMode: input.transport === "http" ? (input.proxyMode ?? "system") : "system",
          hasToken: input.transport === "http"
            && (input.tokenAction === "replace" || (input.tokenAction !== "remove" && Boolean(existing?.hasToken))),
          revision: crypto.randomUUID(),
          connectionRevision: connectionChanged ? crypto.randomUUID() : existing!.connectionRevision,
          tools: connectionChanged ? [] : [...(existing?.tools ?? [])],
        };
        persistMcp(existing ? mcpServers.map(item => item.id === id ? updated : item) : [...mcpServers, updated]);
        return { servers: structuredClone(mcpServers) };
      }
      if (command === "assistant_mcp_server_delete") {
        persistMcp(mcpServers.filter(item => item.id !== args.serverId));
        return { servers: structuredClone(mcpServers) };
      }
      if (command === "assistant_mcp_server_probe") {
        const input = args.input as Record<string, any>;
        fixture.mcpProbes.push({
          name: String(input.name ?? ""),
          transport: String(input.transport ?? ""),
          tokenProvided: Boolean(input.bearerToken),
        });
        const existing = input.id ? mcpServers.find(item => item.id === input.id) : null;
        const targetId: string = existing?.id ?? crypto.randomUUID();
        const tag = targetId.replace(/-/gu, "").slice(0, 8);
        const tools = [
          {
            name: "prom.query",
            wireName: `mcp__${tag}__prom_query_1a2b3c`,
            description: "查询 Prometheus 即时指标向量",
            inputSchema: { type: "object", properties: { expr: { type: "string" } }, required: ["expr"] },
          },
        ];
        let persisted = false;
        if (existing && existing.revision === input.expectedRevision) {
          persisted = true;
          persistMcp(mcpServers.map(item => item.id === existing.id ? { ...item, tools } : item));
        }
        return {
          serverInfoName: "MockPromMcp",
          protocolVersion: "2025-03-26",
          tools,
          persisted,
          servers: persisted ? structuredClone(mcpServers) : null,
        };
      }
      if (command === "assistant_mcp_call_tool") {
        const req = args.request as { callId: string; serverId: string; toolName: string; arguments: Record<string, unknown> };
        const srv = mcpServers.find(item => item.id === req.serverId);
        if (!srv || !srv.enabled) throw "MCP 服务不可用或已停用。";
        fixture.mcpCalls.push(structuredClone(req));
        return {
          serverId: srv.id,
          serverName: srv.name,
          toolName: req.toolName,
          isError: false,
          output: `expr=${String(req.arguments.expr ?? "")} => healthy(value=1) SECRET_MCP_RAW_OUTPUT`,
          truncated: false,
        };
      }
      if (command === "assistant_mcp_cancel_call") {
        return;
      }
      if (command === "assistant_knowledge_status") {
        return knowledgeStatus();
      }
      if (command === "assistant_knowledge_settings_update") {
        persistKnowledge({ ...knowledgeStore, autoRag: Boolean(args.autoRag) });
        return knowledgeStatus();
      }
      if (command === "assistant_knowledge_embedding_settings_update") {
        const input = args.input as { embeddingEnabled: boolean; embeddingProfileId?: string | null; embeddingModel?: string };
        const enabled = Boolean(input.embeddingEnabled);
        const model = String(input.embeddingModel ?? "").trim();
        if (enabled && (!model || model.length > 128 || /\s/u.test(model))) {
          throw "启用语义向量检索时请填写有效的 Embedding 模型名称（如 text-embedding-3-small 或 nomic-embed-text）。";
        }
        const pid = typeof input.embeddingProfileId === "string" && input.embeddingProfileId.trim()
          ? input.embeddingProfileId.trim()
          : null;
        persistKnowledge({
          ...knowledgeStore,
          embeddingEnabled: enabled,
          embeddingProfileId: pid,
          embeddingModel: model,
        });
        return knowledgeStatus();
      }
      if (command === "assistant_knowledge_rebuild_embeddings") {
        const forceAll = Boolean(args.forceAll);
        const activeModel = (knowledgeStore.embeddingModel ?? "").trim();
        if (!activeModel) {
          throw "请先在知识库设置中填写并保存有效的 Embedding 模型名称。";
        }
        if (activeModel === "offline-fail-embed") {
          throw "无法连接助手服务，请核对网址或在 AI 设置中调整代理（如系统代理 / 本地 7890）。";
        }
        let embeddedChunks = 0;
        let totalChunks = 0;
        const nextDocs = knowledgeStore.documents.map(doc => ({
          ...doc,
          chunks: doc.chunks.map(chunk => {
            totalChunks++;
            const existing = chunk.embeddedModels ?? [];
            if (forceAll || !existing.includes(activeModel)) {
              embeddedChunks++;
              const nextModels = existing.includes(activeModel) ? existing : [...existing, activeModel];
              return { ...chunk, embeddedModels: nextModels };
            }
            return chunk;
          }),
        }));
        persistKnowledge({ ...knowledgeStore, documents: nextDocs });
        return { embeddedChunks, totalChunks, status: knowledgeStatus() };
      }
      if (command === "assistant_knowledge_import_file") {
        const input = args.input as { fileName: string; bytesBase64?: string; bytes?: number[]; title?: string };
        const { raw, usedBase64, usedLegacyBytes } = decodeBinaryPayload(input);
        fixture.knowledgeImports.push({ fileName: input.fileName, usedBase64, usedLegacyBytes, byteLength: raw.byteLength });
        const text = new TextDecoder().decode(raw).trim();
        if (!text) throw "未能从文档中提取到可读文本。";
        const fileType = detectDocType(input.fileName);
        const stem = input.fileName.replace(/\.[^.]+$/u, "");
        const title = (input.title ?? stem).trim() || input.fileName;
        const now = Date.now();
        const activeModel = knowledgeStore.embeddingEnabled ? (knowledgeStore.embeddingModel ?? "").trim() : "";
        const simulateFail = activeModel === "offline-fail-embed";
        const baseChunks = splitDocChunks(text, fileType === "pdf" ? "第 1 页" : "正文");
        const doc: MockKnowledgeDoc = {
          id: crypto.randomUUID(),
          title,
          fileName: input.fileName,
          fileType,
          enabled: true,
          content: text,
          chunks: baseChunks.map(c => ({
            ...c,
            ...(activeModel && !simulateFail ? { embeddedModels: [activeModel] } : {}),
          })),
          createdAt: now,
          updatedAt: now,
        };
        persistKnowledge({ ...knowledgeStore, documents: [...knowledgeStore.documents, doc] });
        return {
          document: docSummary(doc),
          status: knowledgeStatus(),
          ...(simulateFail
            ? { embeddingWarning: "文档已入库并建立全文索引，但生成语义向量未完成（无法连接向量服务），稍后可点击“补全向量”重试。" }
            : {}),
        };
      }
      if (command === "assistant_knowledge_save_note") {
        const input = args.input as { id?: string; title: string; content: string };
        const title = String(input.title ?? "").trim();
        const content = String(input.content ?? "").trim();
        if (!title || !content) throw "笔记标题与正文不能为空。";
        const now = Date.now();
        const existing = input.id ? knowledgeStore.documents.find(d => d.id === input.id) : null;
        const activeModel = knowledgeStore.embeddingEnabled ? (knowledgeStore.embeddingModel ?? "").trim() : "";
        const simulateFail = activeModel === "offline-fail-embed";
        const baseChunks = splitDocChunks(content, "正文");
        const doc: MockKnowledgeDoc = {
          id: existing?.id ?? crypto.randomUUID(),
          title,
          fileName: `${title}.md`,
          fileType: "markdown",
          enabled: existing ? existing.enabled : true,
          content,
          chunks: baseChunks.map(c => ({
            ...c,
            ...(activeModel && !simulateFail ? { embeddedModels: [activeModel] } : {}),
          })),
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        const nextDocs = existing
          ? knowledgeStore.documents.map(d => d.id === doc.id ? doc : d)
          : [...knowledgeStore.documents, doc];
        persistKnowledge({ ...knowledgeStore, documents: nextDocs });
        return {
          document: docSummary(doc),
          status: knowledgeStatus(),
          ...(simulateFail
            ? { embeddingWarning: "文档已入库并建立全文索引，但生成语义向量未完成（无法连接向量服务），稍后可点击“补全向量”重试。" }
            : {}),
        };
      }
      if (command === "assistant_knowledge_get_document") {
        const found = knowledgeStore.documents.find(d => d.id === args.docId);
        if (!found) return null;
        const limit = typeof args.maxChars === "number" ? args.maxChars : 16_000;
        const chars = Array.from(found.content);
        const truncated = chars.length > limit;
        return {
          summary: docSummary(found),
          content: truncated ? chars.slice(0, limit).join("") : found.content,
          truncated,
        };
      }
      if (command === "assistant_knowledge_toggle_document") {
        persistKnowledge({
          ...knowledgeStore,
          documents: knowledgeStore.documents.map(d => d.id === args.docId ? { ...d, enabled: Boolean(args.enabled) } : d),
        });
        return knowledgeStatus();
      }
      if (command === "assistant_knowledge_delete_document") {
        persistKnowledge({
          ...knowledgeStore,
          documents: knowledgeStore.documents.filter(d => d.id !== args.docId),
        });
        return knowledgeStatus();
      }
      if (command === "assistant_knowledge_clear") {
        persistKnowledge({ ...knowledgeStore, documents: [] });
        return knowledgeStatus();
      }
      if (command === "assistant_knowledge_search") {
        const input = args.input as { query: string; topK?: number; docId?: string };
        const topK = input.topK ?? 5;
        fixture.knowledgeSearches.push({ query: input.query, topK, ...(input.docId ? { docId: input.docId } : {}) });
        const tokens = tokenizeRag(input.query);
        const activeModel = knowledgeStore.embeddingEnabled ? (knowledgeStore.embeddingModel ?? "").trim() : "";
        const queryVec = activeModel && activeModel !== "offline-fail-embed"
          ? computeMockSemanticVector(input.query)
          : null;
        if (!tokens.length && !queryVec) return [];

        const bm25Hits: Array<Record<string, any>> = [];
        const vecHits: Array<{ hit: Record<string, any>; cos: number }> = [];
        let seq = 1;
        for (const doc of knowledgeStore.documents) {
          if (!doc.enabled) continue;
          if (input.docId && doc.id !== input.docId) continue;
          doc.chunks.forEach((chunk, chunkIndex) => {
            const chunkId = seq++;
            const fullText = `${doc.title}\n${chunk.sectionTitle}\n${chunk.content}`;
            const hay = fullText.toLowerCase();
            let bm25Score = 0;
            for (const tok of tokens) {
              if (doc.title.toLowerCase().includes(tok)) bm25Score += 4;
              else if (chunk.sectionTitle.toLowerCase().includes(tok)) bm25Score += 2.5;
              else if (hay.includes(tok)) bm25Score += 1;
            }
            const baseHit = {
              chunkId,
              docId: doc.id,
              docTitle: doc.title,
              fileName: doc.fileName,
              fileType: doc.fileType,
              chunkIndex,
              sectionTitle: chunk.sectionTitle,
              snippet: chunk.content.slice(0, 720),
              score: bm25Score,
              matchSource: "bm25",
            };
            if (bm25Score > 0) {
              bm25Hits.push(baseHit);
            }
            if (queryVec && chunk.embeddedModels?.includes(activeModel)) {
              const docVec = computeMockSemanticVector(fullText);
              if (docVec) {
                const cos = queryVec.reduce((sum, q, idx) => sum + q * docVec[idx], 0);
                if (cos >= 0.22) {
                  vecHits.push({ hit: { ...baseHit, matchSource: "vector" }, cos });
                }
              }
            }
          });
        }
        bm25Hits.sort((a, b) => b.score - a.score);
        vecHits.sort((a, b) => b.cos - a.cos);

        if (vecHits.length === 0) {
          return bm25Hits.slice(0, topK);
        }

        const merged = new Map<number, {
          hit: Record<string, any>;
          rawBm25Score: number;
          bm25Rank?: number;
          vecRank?: number;
          cos?: number;
        }>();
        bm25Hits.slice(0, 24).forEach((hit, idx) => {
          merged.set(hit.chunkId, { hit, rawBm25Score: hit.score, bm25Rank: idx });
        });
        vecHits.slice(0, 24).forEach(({ hit, cos }, idx) => {
          const cur = merged.get(hit.chunkId);
          if (cur) {
            cur.vecRank = idx;
            cur.cos = cos;
          } else {
            merged.set(hit.chunkId, { hit, rawBm25Score: 0, vecRank: idx, cos });
          }
        });

        const fused = Array.from(merged.values()).map(entry => {
          const bm25Weight = entry.rawBm25Score >= 4.0 ? 1.15 : 1.0;
          const vecWeight = 0.45 + 0.65 * (entry.cos ?? 0);
          const rrf = (entry.bm25Rank !== undefined ? bm25Weight / (60 + entry.bm25Rank + 1) : 0)
            + (entry.vecRank !== undefined ? vecWeight / (60 + entry.vecRank + 1) : 0);
          const matchSource = entry.bm25Rank !== undefined && entry.vecRank !== undefined
            ? "hybrid"
            : entry.vecRank !== undefined
              ? "vector"
              : "bm25";
          return {
            rrf,
            hit: {
              ...entry.hit,
              score: Math.round(rrf * 1000) / 100,
              matchSource,
            },
          };
        });
        fused.sort((a, b) => b.rrf - a.rrf);
        return fused.slice(0, topK).map(item => item.hit);
      }
      if (command === "assistant_knowledge_extract_attachment") {
        const fileName = String(args.fileName ?? "document.pdf");
        const { raw, usedBase64, usedLegacyBytes } = decodeBinaryPayload(args);
        fixture.attachmentExtractions.push(fileName);
        fixture.attachmentExtractionPayloads.push({ fileName, usedBase64, usedLegacyBytes, byteLength: raw.byteLength });
        const text = new TextDecoder().decode(raw).trim();
        const fileType = detectDocType(fileName);
        const labelMap: Record<string, string> = { pdf: "PDF 文档", docx: "Word 文档", xlsx: "Excel 表格" };
        return {
          label: fileName,
          fileType,
          text: text.slice(0, 8_000),
          sourceNote: `已从 ${labelMap[fileType] ?? "文档"}提取纯文本（1 节 / 页）。`,
        };
      }
      if (command === "assistant_memory_get") {
        return structuredClone(memoryStore);
      }
      if (command === "assistant_memory_set_enabled") {
        persistMemory({ ...memoryStore, memoryEnabled: Boolean(args.enabled) });
        return structuredClone(memoryStore);
      }
      if (command === "assistant_memory_save_item") {
        const input = args.input as { id?: string; content: string; enabled: boolean };
        const content = String(input.content ?? "").replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, " ").trim();
        if (!content) throw "请输入运维偏好内容。";
        if (Array.from(content).length > 240) throw "单条运维偏好不能超过 240 个字符。";
        if (mockContainsSecret(content)) throw secretRejectMessage;
        const targetId = input.id ? String(input.id).trim() : "";
        if (!targetId && memoryStore.memories.length >= 20) {
          throw "长期运维偏好最多保存 20 条，请先删除不再需要的条目。";
        }
        if (memoryStore.memories.some(m => m.id !== targetId && m.content.toLowerCase() === content.toLowerCase())) {
          throw "该运维偏好已存在。";
        }
        const now = Date.now();
        const nextMemories = targetId
          ? memoryStore.memories.map(m => m.id === targetId ? { ...m, content, enabled: Boolean(input.enabled), updatedAt: now } : m)
          : [...memoryStore.memories, { id: crypto.randomUUID(), content, enabled: Boolean(input.enabled), updatedAt: now }];
        persistMemory({ ...memoryStore, memories: nextMemories });
        return structuredClone(memoryStore);
      }
      if (command === "assistant_memory_delete_item") {
        persistMemory({ ...memoryStore, memories: memoryStore.memories.filter(m => m.id !== args.id) });
        return structuredClone(memoryStore);
      }
      if (command === "assistant_memory_clear_items") {
        persistMemory({ ...memoryStore, memories: [] });
        return structuredClone(memoryStore);
      }
      if (command === "assistant_slash_template_save") {
        const input = args.input as { id?: string; command: string; title: string; description?: string; prompt: string };
        const rawCmd = String(input.command ?? "").trim();
        const strippedCmd = rawCmd.startsWith("/") ? rawCmd.slice(1) : rawCmd;
        const normCmd = strippedCmd.toLowerCase();
        if (!/^[a-z][a-z0-9_-]{1,23}$/u.test(normCmd)) {
          throw "快捷指令标识需以英文字母开头，仅含小写字母、数字、连字符或下划线（2–24 位）。";
        }
        if (builtInSlashNames.has(normCmd)) {
          throw "该指令标识已被内置快捷模板占用，请更换名称。";
        }
        const title = String(input.title ?? "").replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, " ").trim();
        if (!title) throw "请输入快捷模板标题。";
        const description = String(input.description ?? "").replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu, " ").trim();
        const prompt = String(input.prompt ?? "").replace(/\r\n?/gu, "\n").trim();
        if (!prompt) throw "请输入快捷模板提示词内容。";
        if (mockContainsSecret(title) || mockContainsSecret(description) || mockContainsSecret(prompt)) {
          throw secretRejectMessage;
        }
        const targetId = input.id ? String(input.id).trim() : "";
        if (memoryStore.templates.some(t => t.id !== targetId && t.command === normCmd)) {
          throw "已存在同名的自定义快捷指令。";
        }
        const now = Date.now();
        const nextTemplates = targetId
          ? memoryStore.templates.map(t => t.id === targetId ? { ...t, command: normCmd, title, description, prompt, updatedAt: now } : t)
          : [...memoryStore.templates, { id: crypto.randomUUID(), command: normCmd, title, description, prompt, updatedAt: now }];
        persistMemory({ ...memoryStore, templates: nextTemplates });
        return structuredClone(memoryStore);
      }
      if (command === "assistant_slash_template_delete") {
        persistMemory({ ...memoryStore, templates: memoryStore.templates.filter(t => t.id !== args.id) });
        return structuredClone(memoryStore);
      }
      throw new Error("Unexpected assistant command");
    };
  }, { initial: { profiles: [...(profile ? [profile] : []), ...extras], defaultId: profile?.id ?? null }, hosts: [host, otherHost] });
}

const getFixture = (page: Page) => page.evaluate(() => {
  const {
    chats, cancelled, nativeCancelled, tests, saves, modelQueries, historyWrites,
    mcpProbes, mcpCalls, knowledgeSearches, attachmentExtractions,
    knowledgeImports, attachmentExtractionPayloads,
  } = (window as any).__assistantFixture as AssistantFixture;
  return {
    chats, cancelled, nativeCancelled, tests, saves, modelQueries, historyWrites,
    mcpProbes, mcpCalls, knowledgeSearches, attachmentExtractions,
    knowledgeImports, attachmentExtractionPayloads,
  };
});
const panel = (page: Page) => page.getByRole("complementary", { name: "AI 助手面板", exact: true });
const toggle = (page: Page) => page.getByRole("button", { name: "AI 助手", exact: true }).first();
const question = (page: Page) => panel(page).getByLabel("要发送的问题", { exact: true });
const send = (page: Page) => panel(page).getByRole("button", { name: "发送给助手", exact: true });
const log = (page: Page) => panel(page).getByRole("log", { name: "助手对话" });
const settings = (page: Page) => page.getByRole("dialog", { name: "应用设置", exact: true });

async function emit(page: Page, index: number, message: StreamMessage) {
  await page.evaluate(({ index, message }) => ((window as any).__assistantFixture as AssistantFixture).receive(index, message), { index, message });
}

async function finish(page: Page, index: number, truncated = false) {
  await emit(page, index, { type: "done", truncated });
  await page.evaluate(index => ((window as any).__assistantFixture as AssistantFixture).finish(index), index);
}

async function failStream(page: Page, index: number, reason: string) {
  await page.evaluate(({ index, reason }) => ((window as any).__assistantFixture as AssistantFixture).fail(index, reason), { index, reason });
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  await settings(page).getByRole("button", { name: "AI 助手", exact: true }).click();
}

async function chooseAssistantProfile(page: Page, name: string, hasActive = true) {
  await panel(page).getByRole("button", { name: hasActive ? "切换 AI 配置" : "选择 AI 配置", exact: true }).click();
  await page.getByRole("menuitem", { name: new RegExp(name, "u") }).click();
}

test("queries models before saving and searches provider IDs for the manually editable field", async ({ page }) => {
  await installAssistantMock(page, null);
  await page.goto("/");
  await openSettings(page);
  const view = settings(page);
  const endpoint = "https://assistant.example.test/gateway/v1/";
  const model = view.getByLabel("模型名称", { exact: true });
  const query = view.getByRole("button", { name: "查询模型", exact: true });
  const picker = view.getByRole("combobox", { name: "选择已查询的模型", exact: true });
  await expect(query).toBeDisabled();
  await view.getByLabel("AI 服务地址", { exact: true }).fill(endpoint);
  await expect(model).toHaveValue("");
  expect((await getFixture(page)).modelQueries).toHaveLength(0);
  await query.click();
  await expect(picker).toBeVisible();
  expect((await getFixture(page)).modelQueries).toEqual([{ id: null, endpoint, expectedRevision: null, keyAction: "keep", keyProvided: false }]);

  await view.getByLabel("API 密钥（可选）", { exact: true }).fill("synthetic-discovery-key");
  await expect(picker).toHaveCount(0);
  await query.click();
  await picker.fill("reasoning");
  const option = page.getByRole("option", { name: "vendor/reasoning:latest", exact: true });
  await expect(option).toBeVisible();
  await expect(page.getByRole("option", { name: "vendor/chat:fast", exact: true })).toHaveCount(0);
  await expect(model).toHaveValue("");
  await option.click();
  await expect(model).toHaveValue("vendor/reasoning:latest");
  await model.fill("manual-model");
  const fixture = await getFixture(page);
  expect(fixture.modelQueries[1]).toEqual({ id: null, endpoint, expectedRevision: null, keyAction: "replace", keyProvided: true });
  expect(fixture.saves).toHaveLength(0);
  expect(fixture.tests).toHaveLength(0);
  expect(fixture.chats).toHaveLength(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("synthetic-discovery-key");
});

test("keeps a manually entered model on discovery failure and drops results after changing the address", async ({ page }) => {
  await installAssistantMock(page, null);
  await page.goto("/");
  await openSettings(page);
  const view = settings(page);
  const endpoint = view.getByLabel("AI 服务地址", { exact: true });
  const model = view.getByLabel("模型名称", { exact: true });
  const query = view.getByRole("button", { name: "查询模型", exact: true });
  await endpoint.fill("https://unsupported.example.test/v1");
  await model.fill("custom-id");
  await query.click();
  await expect(view.getByText(/请手动填写模型名称/u)).toBeVisible();
  await expect(model).toHaveValue("custom-id");

  await endpoint.fill("https://delayed.example.test/v1");
  await query.click();
  await expect.poll(async () => (await getFixture(page)).modelQueries.length).toBe(2);
  await endpoint.fill("https://different.example.test/v1");
  await page.evaluate(() => ((window as any).__assistantFixture as AssistantFixture).finishModelQuery(["stale-id"]));
  await expect(model).toHaveValue("custom-id");
  await expect(view.getByRole("combobox", { name: "选择已查询的模型", exact: true })).toHaveCount(0);
  await query.click();
  await expect(view.getByText("已查询到 3 个模型。", { exact: true })).toBeVisible();
});

test("an offline assistant can configure and test HTTPS and keeps only saved profile metadata", async ({ page }) => {
  await installAssistantMock(page, null);
  await page.goto("/");
  await toggle(page).click();
  await expect(panel(page)).toBeVisible();
  await openSettings(page);
  const view = settings(page);
  const endpoint = view.getByLabel("AI 服务地址", { exact: true });
  const key = view.getByLabel("API 密钥（可选）", { exact: true });
  const save = view.getByRole("button", { name: "保存 AI 设置", exact: true });
  await view.getByLabel("配置名称", { exact: true }).fill("用户的助手");
  await endpoint.fill("https://ASSISTANT.example.test/v1/");
  await view.getByLabel("模型名称", { exact: true }).fill("fixture-model");
  await key.fill("synthetic-ai-credential");
  await view.getByRole("button", { name: "测试连接", exact: true }).click();
  await expect(view.getByText(/连接成功/u)).toBeVisible();
  let fixture = await getFixture(page);
  expect(fixture.tests).toEqual([{ id: null, endpoint: "https://ASSISTANT.example.test/v1/", expectedRevision: null,
    keyAction: "replace", keyProvided: true, model: "fixture-model" }]);
  expect(fixture.saves).toHaveLength(0);
  await save.click();
  await expect(endpoint).toHaveValue(seeded.endpoint);
  await expect(key).toHaveValue("");
  await view.getByRole("button", { name: "设为默认", exact: true }).click();
  fixture = await getFixture(page);
  expect(fixture.chats).toHaveLength(0);
  expect(fixture.saves).toEqual([{ keyAction: "replace", keyProvided: true, expectedRevision: null }]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("synthetic-ai-credential");

  await page.reload();
  await openSettings(page);
  await expect(endpoint).toHaveValue(seeded.endpoint);
  await expect(key).toHaveValue("");
  await view.getByRole("button", { name: "查询模型", exact: true }).click();
  await expect(view.getByText("已查询到 3 个模型。", { exact: true })).toBeVisible();
  expect((await getFixture(page)).modelQueries[0]).toMatchObject({ endpoint: seeded.endpoint, keyAction: "keep", keyProvided: false });
  await endpoint.fill("https://different.example.test/v1/chat/completions");
  await save.click();
  await expect(view.getByText(/服务地址已变化/u)).toBeVisible();
  await view.getByRole("checkbox", { name: "移除已保存的密钥", exact: true }).check();
  await save.click();
  await expect(view.getByText("助手设置已保存。", { exact: true })).toBeVisible();
  fixture = await getFixture(page);
  expect(fixture.saves.map(item => item.keyAction)).toEqual(["keep", "remove"]);
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();
  if (!await panel(page).isVisible()) await toggle(page).click();
  await question(page).fill("无需 SSH 的问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await emit(page, 0, { type: "delta", text: "离线对话已回复" });
  await finish(page, 0);
  await expect(log(page)).toContainText("离线对话已回复");
});

test("streams safe replies, shares only an edited attachment, and previews a command without writing SSH", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  const active = await activeBackendId(page);
  await outputSsh(page, active, "\r\nTERMINAL-FIXTURE-PRIVATE\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("TERMINAL-FIXTURE-PRIVATE");
  await chooseTerminalAction(page, "AI 助手");
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole("region", { name: "当前会话信息", exact: true })).toContainText(`主机：${host.name} · 会话：SSH`);
  await panel(page).getByRole("button", { name: "取消本次会话信息", exact: true }).click();
  await question(page).fill("普通问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  expect((await getFixture(page)).chats[0]).toMatchObject({ profileId: seeded.id, revision: seeded.connectionRevision, messages: [{ role: "user", content: "普通问题" }] });
  expect((await getFixture(page)).chats[0]).not.toHaveProperty("apiKey");
  await emit(page, 0, { type: "delta", text: "<img src=fixture-inert>第一段文字\n" });
  await expect(log(page)).toContainText("第一段文字");
  await expect(panel(page).getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  const fence = String.fromCharCode(96).repeat(3);
  await emit(page, 0, { type: "delta", text: "\n" + fence + "bash\nprintf assistant-fixture\n" + fence });
  await finish(page, 0);
  await expect(log(page)).toContainText("<img src=fixture-inert>");
  await expect(panel(page).locator("img")).toHaveCount(0);
  await panel(page).getByRole("button", { name: "放入命令草稿", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("textbox")).toHaveValue("printf assistant-fixture");
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await page.keyboard.press("Escape");

  const add = panel(page).getByRole("button", { name: "添加终端摘录", exact: true });
  await add.click();
  const preview = panel(page).getByLabel("发送前核对终端附件", { exact: true });
  await expect(preview).toHaveValue(/TERMINAL-FIXTURE-PRIVATE/u);
  await preview.fill("明确同意共享的编辑摘录");
  await question(page).fill("摘录问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  const second = (await getFixture(page)).chats[1].messages;
  expect(second.at(-1)?.content).toContain("明确同意共享的编辑摘录");
  expect(JSON.stringify(second)).not.toContain("TERMINAL-FIXTURE-PRIVATE");
  await emit(page, 1, { type: "delta", text: "仅属于摘要的一次回复" });
  await finish(page, 1);
  await expect(log(page)).toContainText("仅属于摘要的一次回复");

  await question(page).fill("后续问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(3);
  const third = (await getFixture(page)).chats[2].messages;
  expect(third.map(entry => entry.role)).toEqual(["user", "assistant", "user"]);
  expect(JSON.stringify(third)).not.toMatch(/编辑摘录|仅属于摘要的一次回复/u);
  await emit(page, 2, { type: "delta", text: "后续回答" });
  await finish(page, 2);

  await add.click();
  await expect(preview).toHaveValue(/TERMINAL-FIXTURE-PRIVATE/u);
  await page.getByRole("button", { name: "打开 " + otherHost.name + " 终端", exact: true }).first().click();
  await question(page).fill("切换终端后禁止误发");
  await expect(panel(page).getByText(/终端或连接已变化/u)).toBeVisible();
  await expect(send(page)).toBeDisabled();
  expect((await getFixture(page)).chats).toHaveLength(3);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("collapse keeps a draft, Stop cancels native work, and late chunks stay out of a new chat", async ({ page }) => {
  await installAssistantMock(page);
  await page.setViewportSize({ width: 920, height: 620 });
  await page.goto("/");
  const left = page.getByRole("separator", { name: "调整侧栏宽度", exact: true });
  await left.press("End");
  const leftWidth = await left.getAttribute("aria-valuenow");
  await toggle(page).click();
  const workspace = page.locator(".workspace-content");
  await expect.poll(async () => {
    const main = await workspace.boundingBox();
    const right = await panel(page).boundingBox();
    return !!main && !!right && main.width >= 320 && main.x + main.width <= right.x + 1;
  }).toBe(true);
  await question(page).fill("草稿问题");
  await panel(page).getByRole("button", { name: "收起 AI 助手", exact: true }).click();
  await expect(panel(page)).toBeHidden();
  await expect(toggle(page)).toBeFocused();
  await expect(left).toHaveAttribute("aria-valuenow", leftWidth ?? "");
  await toggle(page).click();
  await expect(question(page)).toHaveValue("草稿问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  await emit(page, 0, { type: "delta", text: "停止前的文本" });
  await expect(log(page)).toContainText("停止前的文本");
  await panel(page).getByRole("button", { name: "停止生成", exact: true }).click();
  const initial = await getFixture(page);
  await expect.poll(async () => (await getFixture(page)).cancelled).toEqual([initial.chats[0].requestId]);
  expect((await getFixture(page)).chats).toHaveLength(1);
  await panel(page).getByRole("button", { name: "新对话", exact: true }).click();
  await question(page).fill("新对话问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  expect((await getFixture(page)).chats[1].messages).toEqual([{ role: "user", content: "新对话问题" }]);
  await emit(page, 0, { type: "delta", text: "旧请求的迟到片段" });
  await emit(page, 1, { type: "delta", text: "新对话的回复" });
  await finish(page, 1);
  await expect(log(page)).toContainText("新对话的回复");
  await expect(log(page)).not.toContainText("旧请求的迟到片段");
});

test("clicking Attach Selection captures only the selection, then a split or profile change invalidates its source", async ({ page }) => {
  await installAssistantMock(page);
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const body = await response.text();
    const anchor = "terminal.open(element);";
    expect(body).toContain(anchor);
    await route.fulfill({ response, body: body.replace(anchor, anchor + "\n(globalThis.__assistantTerminals ??= {})[element.dataset.sessionId] = terminal;") });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  const backend = await activeBackendId(page);
  await toggle(page).click();
  await outputSsh(page, backend, "\r\nSELECTED-TEXT UNSELECTED-TEXT\r\n");
  const terminal = page.locator(".terminal-emulator:visible");
  await expect(terminal).toContainText("SELECTED-TEXT UNSELECTED-TEXT");
  await terminal.evaluate(element => {
    const view = (window as any).__assistantTerminals[element.getAttribute("data-session-id")!];
    for (let row = 0; row < view.buffer.active.length; row++) {
      const column = view.buffer.active.getLine(row)?.translateToString(true).indexOf("SELECTED-TEXT UNSELECTED-TEXT") ?? -1;
      if (column < 0) continue;
      view.select(column, row, "SELECTED-TEXT".length);
      return;
    }
    throw new Error("Missing terminal selection fixture");
  });
  await panel(page).getByRole("button", { name: "添加终端选区", exact: true }).click();
  const attachment = panel(page).getByLabel("发送前核对终端附件", { exact: true });
  await expect(attachment).toHaveValue("SELECTED-TEXT");
  await question(page).fill("关联原分屏的问题");
  await terminalShortcut(page, "Control+Shift+E");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  await expect(send(page)).toBeDisabled();
  await expect(panel(page).getByText(/终端或连接已变化/u)).toBeVisible();
  expect((await getFixture(page)).chats).toHaveLength(0);

  await panel(page).getByRole("button", { name: "AI 助手设置", exact: true }).click();
  const options = settings(page);
  await options.getByLabel("模型名称", { exact: true }).fill("changed-model");
  await options.getByRole("button", { name: "保存 AI 设置", exact: true }).click();
  await expect(options.getByText("助手设置已保存。", { exact: true })).toBeVisible();
  await options.getByRole("button", { name: "关闭", exact: true }).last().click();
  await expect(attachment).toHaveCount(0);
  await expect(question(page)).toHaveValue("");
  await question(page).fill("配置更新后的问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const request = (await getFixture(page)).chats[0];
  expect(request.revision).not.toBe(seeded.connectionRevision);
  expect(request.messages).toEqual([{ role: "user", content: `配置更新后的问题\n\n当前终端会话信息\n主机：${host.name} · 会话：SSH` }]);
  expect(JSON.stringify(request.messages)).not.toMatch(/192\.0\.2\.42|tester|SELECTED-TEXT/u);
  await emit(page, 0, { type: "delta", text: "新配置已回复" });
  await finish(page, 0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("preset connection drafts can be probed without writing settings or applying stale results", async ({ page }) => {
  await installAssistantMock(page, seeded, [another]);
  await page.goto("/");
  await openSettings(page);
  const view = settings(page);
  await view.getByRole("button", { name: "新增配置", exact: true }).click();
  const preset = view.getByRole("combobox", { name: "服务预设", exact: true });
  await preset.click();
  await page.getByRole("option", { name: "OpenRouter", exact: true }).click();
  const endpoint = view.getByLabel("AI 服务地址", { exact: true });
  const key = view.getByLabel("API 密钥（可选）", { exact: true });
  const model = view.getByLabel("模型名称", { exact: true });
  const probe = view.getByRole("button", { name: "测试连接", exact: true });
  await expect(endpoint).toHaveValue("https://openrouter.ai/api/v1");
  await expect(key).toHaveValue("");
  await endpoint.fill("https://denied.example.test/v1");
  await model.fill("draft-model");
  await key.fill("synthetic-draft-probe-key");
  await probe.click();
  await expect(view.getByText(/核对 API 密钥和权限/u)).toBeVisible();
  await expect(model).toHaveValue("draft-model");
  await endpoint.fill("https://delayed.example.test/v1");
  await probe.click();
  await expect.poll(async () => (await getFixture(page)).tests.length).toBe(2);
  await model.fill("new-draft-model");
  await page.evaluate(() => ((window as any).__assistantFixture as AssistantFixture).finishProbe());
  await expect(view.getByText(/连接成功/u)).toHaveCount(0);
  await expect(model).toHaveValue("new-draft-model");
  const fixture = await getFixture(page);
  expect(fixture.tests[1]).toMatchObject({ id: null, keyAction: "replace", keyProvided: true, model: "draft-model" });
  expect(fixture.saves).toHaveLength(0);
  expect(fixture.chats).toHaveLength(0);
});

test("sidebar switches named profiles with new activation and isolates both unsent context and late chunks", async ({ page }) => {
  await installAssistantMock(page, seeded, [another]);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  const backend = await activeBackendId(page);
  await outputSsh(page, backend, "\r\nPROFILE-A-TERMINAL\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("PROFILE-A-TERMINAL");
  await toggle(page).click();
  await question(page).fill("服务 A 的问题");
  await panel(page).getByRole("button", { name: "添加终端摘录", exact: true }).click();
  const attachment = panel(page).getByLabel("发送前核对终端附件", { exact: true });
  await chooseAssistantProfile(page, another.name);
  await panel(page).getByRole("button", { name: "取消切换", exact: true }).click();
  await expect(question(page)).toHaveValue("服务 A 的问题");
  await expect(attachment).toHaveValue(/PROFILE-A-TERMINAL/u);
  expect((await getFixture(page)).chats).toHaveLength(0);

  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const first = (await getFixture(page)).chats[0];
  expect(first.profileId).toBe(seeded.id);
  expect(first.messages.at(-1)?.content).toContain("PROFILE-A-TERMINAL");
  await emit(page, 0, { type: "delta", text: "第一套流式回复" });
  await expect(log(page)).toContainText("第一套流式回复");
  await chooseAssistantProfile(page, another.name);
  await expect(question(page)).toHaveValue("");
  await expect(attachment).toHaveCount(0);
  await expect.poll(async () => (await getFixture(page)).nativeCancelled).toEqual([first.requestId]);
  await emit(page, 0, { type: "delta", text: "第一套迟到内容" });
  await question(page).fill("服务 B 的全新问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  const second = (await getFixture(page)).chats[1];
  expect(second).toMatchObject({ profileId: another.id, revision: another.connectionRevision,
    messages: [{ role: "user", content: `服务 B 的全新问题\n\n当前终端会话信息\n主机：${host.name} · 会话：SSH` }] });
  expect(JSON.stringify(second.messages)).not.toMatch(/PROFILE-A-TERMINAL|192\.0\.2\.42|tester/u);
  expect(second.activationEpoch).not.toBe(first.activationEpoch);
  await emit(page, 1, { type: "delta", text: "第二套流式回复" });
  await expect(log(page)).toContainText("第二套流式回复");
  await expect(log(page)).not.toContainText("第一套迟到内容");

  await openSettings(page);
  const view = settings(page);
  await view.getByRole("button", { name: "编辑 服务 A", exact: true }).click();
  await view.getByLabel("模型名称", { exact: true }).fill("edited-inactive-model");
  await view.getByRole("button", { name: "保存 AI 设置", exact: true }).click();
  await expect(view.getByText("助手设置已保存。", { exact: true })).toBeVisible();
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();
  await expect(panel(page).getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  expect((await getFixture(page)).nativeCancelled).toEqual([first.requestId]);
  await finish(page, 1);
  await expect(question(page)).toBeEnabled();
  await question(page).fill("服务 B 尚未发送的草稿");
  await panel(page).getByRole("button", { name: "添加终端摘录", exact: true }).click();
  await chooseAssistantProfile(page, seeded.name);
  await panel(page).getByRole("button", { name: "确认切换", exact: true }).click();
  await expect(panel(page).getByText("edited-inactive-model", { exact: true })).toBeVisible();
  await expect(question(page)).toHaveValue("");
  await expect(attachment).toHaveCount(0);
  expect((await getFixture(page)).chats).toHaveLength(2);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});

test("deleting the current default profile leaves selection explicit and future startup uses the new default", async ({ page }) => {
  await installAssistantMock(page, seeded, [another]);
  await page.goto("/");
  await toggle(page).click();
  await question(page).fill("待删除配置的草稿");
  await openSettings(page);
  const view = settings(page);
  await view.getByRole("button", { name: "编辑 服务 A", exact: true }).click();
  await view.getByRole("button", { name: "删除配置", exact: true }).click();
  await view.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(view.getByRole("button", { name: "编辑 服务 A", exact: true })).toHaveCount(0);
  await view.getByRole("button", { name: "编辑 服务 B", exact: true }).click();
  await view.getByRole("button", { name: "设为默认", exact: true }).click();
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();
  await expect(panel(page).getByRole("button", { name: "选择 AI 配置", exact: true })).toBeVisible();
  await expect(question(page)).toHaveCount(0);
  expect((await getFixture(page)).chats).toHaveLength(0);
  await page.reload();
  await toggle(page).click();
  await expect(panel(page).getByText(another.model, { exact: true })).toBeVisible();
  await expect(question(page)).toHaveValue("");
  expect((await getFixture(page)).chats).toHaveLength(0);
});

test("displays truncation guidance and persists truncated turns across reload without storing raw context", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  const active = await activeBackendId(page);
  await outputSsh(page, active, "\r\nSECRET-LOG-LINE\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("SECRET-LOG-LINE");
  await toggle(page).click();
  const contextChip = panel(page).getByRole("region", { name: "当前会话信息", exact: true });
  await expect(contextChip).toContainText(`主机：${host.name} · 会话：SSH`);
  await panel(page).getByRole("button", { name: "添加终端摘录", exact: true }).click();
  await question(page).fill("分析长输出");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const sent = (await getFixture(page)).chats[0].messages[0].content;
  const beforeAttachment = sent.split("用户确认共享的终端摘录")[0];
  expect(beforeAttachment).toContain(`当前终端会话信息\n主机：${host.name} · 会话：SSH`);
  expect(beforeAttachment).not.toMatch(/192\.0\.2\.42|tester/u);
  expect(sent).toContain("SECRET-LOG-LINE");
  await emit(page, 0, { type: "delta", text: "这是一段被长度截断的回复" });
  await finish(page, 0, true);
  await expect(log(page)).toContainText("回复已达到长度上限");

  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(1);
  const written = (await getFixture(page)).historyWrites[0];
  expect(written).toMatchObject({
    question: "分析长输出",
    answer: "这是一段被长度截断的回复",
    outcome: "complete",
    truncated: true,
    attachedTerminal: true,
    attachmentKind: "tail",
  });
  expect(JSON.stringify(written)).not.toMatch(/SECRET-LOG-LINE|当前终端会话信息|192\.0\.2\.42|tester/u);

  await page.reload();
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "历史会话", exact: true }).click();
  await panel(page).getByRole("button", { name: /^分析长输出/u }).click();
  await expect(log(page)).toContainText("这是一段被长度截断的回复");
  await expect(log(page)).toContainText("回复已达到长度上限");
  await expect(log(page)).toContainText("终端摘录");
});

test("session info chip updates on terminal switch, can be dismissed per turn, and terminal command opens editable attachment", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  const active = await activeBackendId(page);
  await outputSsh(page, active, "\r\nQUICK-ATTACH-TAIL\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("QUICK-ATTACH-TAIL");
  await chooseTerminalAction(page, "发送终端摘录到 AI 助手");
  await expect(panel(page)).toBeVisible();
  const preview = panel(page).getByLabel("发送前核对终端附件", { exact: true });
  await expect(preview).toHaveValue(/QUICK-ATTACH-TAIL/u);
  expect((await getFixture(page)).chats).toHaveLength(0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await panel(page).getByRole("button", { name: "移除终端附件", exact: true }).click();

  const chip = panel(page).getByRole("region", { name: "当前会话信息", exact: true });
  await expect(chip).toContainText(`主机：${host.name} · 会话：SSH`);
  await panel(page).getByRole("button", { name: "取消本次会话信息", exact: true }).click();
  await expect(chip).toHaveCount(0);
  await panel(page).getByRole("button", { name: "恢复", exact: true }).click();
  await expect(chip).toContainText(`主机：${host.name} · 会话：SSH`);

  await page.getByRole("button", { name: "打开 " + otherHost.name + " 终端", exact: true }).first().click();
  await expect(chip).toContainText(`主机：${otherHost.name} · 会话：SSH`);
  await question(page).fill("检查第二台主机");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  expect((await getFixture(page)).chats[0].messages[0].content).toBe(
    `检查第二台主机\n\n当前终端会话信息\n主机：${otherHost.name} · 会话：SSH`,
  );
  await emit(page, 0, { type: "delta", text: "收到第二台主机信息" });
  await finish(page, 0);
});

test("history list supports continuing chats with foreign revision isolation, rename, delete, settings disable, and clear all", async ({ page }) => {
  await installAssistantMock(page, seeded, [another]);
  await page.goto("/");
  await toggle(page).click();
  await question(page).fill("服务 A 的首轮问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  await emit(page, 0, { type: "delta", text: "服务 A 的首轮回答" });
  await finish(page, 0);
  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(1);

  await chooseAssistantProfile(page, another.name);
  await panel(page).getByRole("button", { name: "历史会话", exact: true }).click();
  await panel(page).getByRole("button", { name: /^服务 A 的首轮问题/u }).click();
  await expect(log(page)).toContainText("服务 A 的首轮回答");
  await expect(log(page)).toContainText("其他配置记录（仅显示）");

  await question(page).fill("在历史中用服务 B 续聊");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  expect((await getFixture(page)).chats[1].messages).toEqual([{ role: "user", content: "在历史中用服务 B 续聊" }]);
  await emit(page, 1, { type: "delta", text: "服务 B 续聊回复" });
  await finish(page, 1);

  await panel(page).getByRole("button", { name: "新对话", exact: true }).click();
  await question(page).fill("待单独删除的会话");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(3);
  await emit(page, 2, { type: "delta", text: "待删除回复" });
  await finish(page, 2);

  await panel(page).getByRole("button", { name: "历史会话", exact: true }).click();
  await panel(page).getByRole("button", { name: "重命名 服务 A 的首轮问题", exact: true }).click();
  const renameField = panel(page).getByLabel("重命名会话", { exact: true });
  await renameField.fill("已归档排查记录");
  await panel(page).getByRole("button", { name: "保存标题", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: /^已归档排查记录/u })).toBeVisible();

  await panel(page).getByRole("button", { name: "删除 待单独删除的会话", exact: true }).click();
  await panel(page).getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: /^待单独删除的会话/u })).toHaveCount(0);

  await openSettings(page);
  const view = settings(page);
  await expect(view.getByText(/已保存 1 个会话/u)).toBeVisible();
  await view.getByRole("checkbox", { name: "保存 AI 会话历史", exact: true }).uncheck();
  await expect(view.getByText("会话历史设置已保存。", { exact: true })).toBeVisible();
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();

  await expect(panel(page).getByText(/已关闭保存新会话历史/u)).toBeVisible();
  await panel(page).getByRole("button", { name: "新对话", exact: true }).click();
  await question(page).fill("关闭历史后的临时问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(4);
  await emit(page, 3, { type: "delta", text: "临时回答" });
  await finish(page, 3);

  await panel(page).getByRole("button", { name: "历史会话", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: /^关闭历史后的临时问题/u })).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: /^已归档排查记录/u })).toBeVisible();

  await openSettings(page);
  await view.getByRole("button", { name: "清除全部会话历史", exact: true }).click();
  await view.getByRole("button", { name: "确认清除", exact: true }).click();
  await expect(view.getByText("已清除全部 AI 会话历史。", { exact: true })).toBeVisible();
  await expect(view.getByText(/已保存 0 个会话/u)).toBeVisible();
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();
  await expect(panel(page).getByText("暂无已保存的历史会话。", { exact: true })).toBeVisible();
});

test("connects a matched SSH host via tool calling, supports proxy mode selection, and gates connection when terminal logs are attached", async ({ page }) => {
  await installAssistantMock(page);
  await page.addInitScript(() => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([
      { id: "host-hk", name: "香港轻量", address: "198.51.100.10", user: "ubuntu", port: 22, group: "亚太", note: "hk-private-note" },
      { id: "host-rak-isp", name: "RakSmart-ISP", address: "203.0.113.88", user: "root", port: 2222, group: "Rak", tags: ["ISP"], note: "SECRET-HOST-NOTE" },
    ]));
  });
  await page.goto("/");

  // Verify proxy mode can be updated in Settings without re-entering saved API key, and shows in Connection Details.
  await openSettings(page);
  const view = settings(page);
  await view.getByRole("combobox", { name: "网络代理", exact: true }).click();
  await page.getByRole("option", { name: "本地 7890 (SOCKS5)", exact: true }).click();
  await view.getByRole("button", { name: "保存 AI 设置", exact: true }).click();
  await expect(view.getByText("助手设置已保存。", { exact: true })).toBeVisible();
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();

  await toggle(page).click();
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "AI 连接详情", exact: true })).toContainText("本地 7890 (SOCKS5)");
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();

  // Direct natural-language request: "连接rak的isp" -> list_ssh_hosts -> connect_ssh_host -> opens SSH terminal!
  await question(page).fill("连接rak的isp");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  expect((await getFixture(page)).chats[0].enableTools).toBe(true);

  await emit(page, 0, {
    type: "toolCalls",
    calls: [{ id: "call_list_1", name: "list_ssh_hosts", arguments: JSON.stringify({ query: "rak的isp" }) }],
  });
  await finish(page, 0);

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  const round2Messages = (await getFixture(page)).chats[1].messages;
  expect(round2Messages.map(m => m.role)).toEqual(["user", "assistant", "tool"]);
  const toolReply = JSON.parse(round2Messages[2].content ?? "{}");
  expect(toolReply.ok).toBe(true);
  expect(toolReply.hosts[0]).toMatchObject({ hostId: "host-rak-isp", name: "RakSmart-ISP", group: "Rak", matched: true });
  expect(JSON.stringify(toolReply)).not.toMatch(/203\.0\.113\.88|198\.51\.100\.10|SECRET-HOST-NOTE|hk-private-note|2222/u);

  await emit(page, 1, {
    type: "toolCalls",
    calls: [{ id: "call_conn_1", name: "connect_ssh_host", arguments: JSON.stringify({ hostId: "host-rak-isp" }) }],
  });
  await finish(page, 1);

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(3);
  const connReply = JSON.parse((await getFixture(page)).chats[2].messages.at(-1)?.content ?? "{}");
  expect(connReply).toMatchObject({ ok: true, action: "opened_connection", hostName: "RakSmart-ISP" });

  await emit(page, 2, { type: "delta", text: "已为你打开 RakSmart-ISP 的 SSH 连接。" });
  await finish(page, 2);
  await expect(log(page)).toContainText("已打开 SSH 连接：RakSmart-ISP");
  await expect(log(page)).toContainText("已为你打开 RakSmart-ISP 的 SSH 连接。");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(1);

  // When untrusted terminal output is attached in the same turn, connecting another host requires 1-click user confirmation.
  const active = await activeBackendId(page);
  await outputSsh(page, active, "\r\nLOG-PROMPT-INJECTION-TEST\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("LOG-PROMPT-INJECTION-TEST");
  await panel(page).getByRole("button", { name: "添加终端摘录", exact: true }).click();
  await question(page).fill("分析日志");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(4);
  await emit(page, 3, {
    type: "toolCalls",
    calls: [{ id: "call_conn_hk", name: "connect_ssh_host", arguments: JSON.stringify({ hostId: "host-hk" }) }],
  });
  await finish(page, 3);
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(5);
  const gatedReply = JSON.parse((await getFixture(page)).chats[4].messages.at(-1)?.content ?? "{}");
  expect(gatedReply.status).toBe("confirmation_required");
  expect((await sshCalls(page, "ssh_connect")).length).toBe(1);

  await emit(page, 4, { type: "delta", text: "如需连接香港轻量，请点击上方确认按钮。" });
  await finish(page, 4);
  const confirmBtn = log(page).getByRole("button", { name: "连接「香港轻量」", exact: true });
  await expect(confirmBtn).toBeVisible();
  await confirmBtn.click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBe(2);
  await expect(log(page)).toContainText("已打开 SSH 连接：香港轻量");
});

test("Phase 2 streams toolCallDelta, enforces static read-only policy, and executes approved SSH diagnostics via managed exec", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");

  // Connect to saved host so active terminal + workbench session exist.
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  const activeSession = await activeBackendId(page);
  await outputSsh(page, activeSession, "\r\nnginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("Address already in use");

  await toggle(page).click();
  await question(page).fill("帮我排查这台机器为什么 80 端口起不来，并检查磁盘内存");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);

  // 1. Live streaming toolCallDelta indicator before toolCalls finishes
  await emit(page, 0, { type: "toolCallDelta", index: 0, id: "call_wb_1", name: "get_workbench_status" });
  await expect(log(page)).toContainText("正在准备工具：读取工作台状态…");
  await emit(page, 0, {
    type: "toolCalls",
    calls: [
      { id: "call_wb_1", name: "get_workbench_status", arguments: "{}" },
      { id: "call_bad_1", name: "run_ssh_diagnostic", arguments: JSON.stringify({ command: "rm -rf /var/log/nginx" }) },
    ],
  });
  await finish(page, 0);

  // Layer 1 static policy rejects rm -rf immediately without rendering an approval card
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  await expect(log(page)).toContainText("已拦截非只读命令");
  expect((await sshCalls(page, "tool_start")).length).toBe(0);
  const round2Msgs = (await getFixture(page)).chats[1].messages;
  const wbResult = JSON.parse(round2Msgs.find(m => m.toolCallId === "call_wb_1")?.content ?? "{}");
  expect(wbResult.ok).toBe(true);
  expect(wbResult.openSessions[0]).toMatchObject({ hostId: "assistant-fixture", hostName: "助手测试主机", status: "connected" });
  expect(JSON.stringify(wbResult)).not.toContain("192.0.2.42");
  const blockedResult = JSON.parse(round2Msgs.find(m => m.toolCallId === "call_bad_1")?.content ?? "{}");
  expect(blockedResult.status).toBe("policy_rejected");

  // 2. read_active_terminal_output + run_ssh_diagnostic trigger Human Approval Cards
  await emit(page, 1, { type: "toolCallDelta", index: 0, id: "call_term_1", name: "read_active_terminal_output" });
  await expect(log(page)).toContainText("正在准备工具：读取当前终端输出…");
  await emit(page, 1, {
    type: "toolCalls",
    calls: [
      {
        id: "call_term_1",
        name: "read_active_terminal_output",
        arguments: JSON.stringify({ maxLines: 20, reason: "查看当前终端报错详情" }),
      },
      {
        id: "call_diag_1",
        name: "run_ssh_diagnostic",
        arguments: JSON.stringify({
          hostId: "assistant-fixture",
          command: "ss -tulpn && df -h 2>/dev/null",
          reason: "查看监听端口与磁盘空间",
          timeoutSec: 15,
        }),
      },
    ],
  });
  await finish(page, 1);

  // Approve terminal read first
  const approvalCard = log(page).getByRole("region", { name: "工具执行审批", exact: true });
  await expect(approvalCard).toContainText("待审批 · 读取当前终端输出");
  await expect(approvalCard).toContainText("查看当前终端报错详情");
  await approvalCard.getByRole("button", { name: "批准发送", exact: true }).click();

  // Next, SSH diagnostic approval card appears with exact command + 批准执行 / 放入命令草稿 / 拒绝
  await expect(approvalCard).toContainText("待审批 · 远端只读诊断");
  await expect(approvalCard).toContainText("ss -tulpn && df -h 2>/dev/null");
  await expect(approvalCard.getByRole("button", { name: "放入命令草稿", exact: true })).toBeVisible();
  expect((await sshCalls(page, "tool_start")).length).toBe(0);

  await approvalCard.getByRole("button", { name: "批准执行", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "tool_start")).length).toBe(1);
  // Zero interactive terminal writes!
  expect((await sshCalls(page, "ssh_write")).length).toBe(0);

  const startedTool = (await sshCalls(page, "tool_start"))[0];
  expect(startedTool.args.request).toMatchObject({
    command: "ss -tulpn && df -h 2>/dev/null",
    forward: null,
    timeoutMs: 15000,
  });
  await expect(approvalCard).toContainText("正在执行 · 远端只读诊断");
  await expect(approvalCard.getByRole("button", { name: "取消执行", exact: true })).toBeVisible();

  const diagJobId = startedTool.args.request.jobId as string;
  const diagStdout = Array.from(new TextEncoder().encode("tcp LISTEN 0 511 0.0.0.0:80 users:((\"apache2\",pid=812))\n/dev/vda1 40G 12G 28G 30% /\n"));
  await emitSsh(page, diagJobId, { type: "output", stream: "stdout", data: diagStdout });
  await emitSsh(page, diagJobId, { type: "finished", reason: "completed", exitCode: 0, message: "" });

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(3);
  const round3Msgs = (await getFixture(page)).chats[2].messages;
  const termSent = JSON.parse(round3Msgs.find(m => m.toolCallId === "call_term_1")?.content ?? "{}");
  expect(termSent.ok).toBe(true);
  expect(termSent.output).toContain("Address already in use");
  const diagSent = JSON.parse(round3Msgs.find(m => m.toolCallId === "call_diag_1")?.content ?? "{}");
  expect(diagSent).toMatchObject({ ok: true, status: "completed", exitCode: 0 });
  expect(diagSent.stdout).toContain("apache2");

  // 3. Test user clicking 拒绝 on a follow-up diagnostic call
  await emit(page, 2, {
    type: "toolCalls",
    calls: [{
      id: "call_diag_reject",
      name: "run_ssh_diagnostic",
      arguments: JSON.stringify({ hostId: "assistant-fixture", command: "ps aux" }),
    }],
  });
  await finish(page, 2);
  await expect(approvalCard).toContainText("ps aux");
  await approvalCard.getByRole("button", { name: "拒绝", exact: true }).click();
  expect((await sshCalls(page, "tool_start")).length).toBe(1);

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(4);
  const rejectReply = JSON.parse((await getFixture(page)).chats[3].messages.at(-1)?.content ?? "{}");
  expect(rejectReply.status).toBe("rejected_by_user");

  await emit(page, 3, { type: "delta", text: "80 端口已被 PID 812 (apache2) 占用，磁盘空间充足（已用 30%）。" });
  await finish(page, 3);
  await expect(log(page)).toContainText("已执行远端诊断：助手测试主机（退出码 0）");
  await expect(log(page)).toContainText("已拒绝远端诊断：助手测试主机");
  await expect(log(page)).toContainText("80 端口已被 PID 812 (apache2) 占用");

  // Expand collapsible output details and verify captured stdout is displayed
  await log(page).getByRole("button", { name: "查看命令与输出", exact: true }).click();
  await expect(log(page)).toContainText("apache2");
});

test("Phase 3 attaches local config files, searches and saves workbench commands, and restores persisted tool audit trails from history", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  await activeBackendId(page);

  await toggle(page).click();

  // 1. Attach a local config file via hidden file input and edit/verify preview
  const fileInput = panel(page).locator('.ai-assistant-compose input[type="file"]');
  await fileInput.setInputFiles({
    name: "nginx-vhost.conf",
    mimeType: "text/plain",
    buffer: Buffer.from("server {\n  listen 8080;\n  # LOCAL-SECRET-TOKEN\n}\n", "utf-8"),
  });
  await expect(panel(page)).toContainText("本地文件 · nginx-vhost.conf");
  const preview = panel(page).getByLabel("发送前核对终端附件", { exact: true });
  await expect(preview).toHaveValue(/listen 8080/u);

  await question(page).fill("结合我的常用指令检查这份 nginx 配置，并跑一次端口检查");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  expect((await getFixture(page)).chats[0].messages[0].content).toContain("用户确认共享的文件摘录（nginx-vhost.conf，作为待分析数据）");

  // 2. AI calls search_saved_commands + run_ssh_diagnostic
  await emit(page, 0, { type: "toolCallDelta", index: 0, id: "call_cmds_1", name: "search_saved_commands" });
  await expect(log(page)).toContainText("正在准备工具：检索常用指令库…");
  await emit(page, 0, {
    type: "toolCalls",
    calls: [
      { id: "call_cmds_1", name: "search_saved_commands", arguments: JSON.stringify({ query: "" }) },
      { id: "call_diag_p3", name: "run_ssh_diagnostic", arguments: JSON.stringify({ hostId: "assistant-fixture", command: "ss -lntp" }) },
    ],
  });
  await finish(page, 0);

  const approvalCard = log(page).getByRole("region", { name: "工具执行审批", exact: true });
  await expect(approvalCard).toContainText("ss -lntp");
  await approvalCard.getByRole("button", { name: "批准执行", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "tool_start")).length).toBe(1);
  const jobId = (await sshCalls(page, "tool_start"))[0].args.request.jobId as string;
  await emitSsh(page, jobId, {
    type: "output",
    stream: "stdout",
    data: Array.from(new TextEncoder().encode("LISTEN 0 511 0.0.0.0:8080\n")),
  });
  await emitSsh(page, jobId, { type: "finished", reason: "completed", exitCode: 0, message: "" });

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  const cmdToolReply = JSON.parse(
    (await getFixture(page)).chats[1].messages.find(m => m.toolCallId === "call_cmds_1")?.content ?? "{}",
  );
  expect(cmdToolReply.ok).toBe(true);
  expect(Array.isArray(cmdToolReply.commands)).toBe(true);

  const fence = String.fromCharCode(96).repeat(3);
  await emit(page, 1, {
    type: "delta",
    text: `8080 端口正常监听。如需平滑重载可使用：\n${fence}bash\nnginx -t && systemctl reload nginx\n${fence}`,
  });
  await finish(page, 1);

  // 3. Click "保存为指令" on the Markdown code block -> opens prefilled 新建命令 dialog -> saves to repository!
  await log(page).locator(".ai-assistant-code").getByRole("button", { name: "保存为指令", exact: true }).click();
  const cmdDialog = page.getByRole("dialog", { name: "新建命令", exact: true });
  await expect(cmdDialog).toBeVisible();
  await expect(cmdDialog.getByLabel("分组", { exact: true })).toHaveValue("AI 助手");
  await expect(cmdDialog.getByLabel("多行命令模板", { exact: true })).toHaveValue("nginx -t && systemctl reload nginx");
  await cmdDialog.getByRole("button", { name: "保存命令", exact: true }).click();
  await expect(cmdDialog).toHaveCount(0);

  const storedCommands = await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.commands.v1") ?? "{}"));
  expect(storedCommands.commands.some((c: any) => c.group === "AI 助手" && c.template === "nginx -t && systemctl reload nginx")).toBe(true);

  // 4. Verify historyWrites persisted toolAudit metadata WITHOUT raw file attachment content or raw diagnostic stdout
  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(1);
  const historyWrite = (await getFixture(page)).historyWrites[0];
  expect(historyWrite.attachmentKind).toBe("local-file");
  expect(historyWrite.attachmentLabel).toBe("nginx-vhost.conf");
  expect(JSON.stringify(historyWrite)).not.toContain("LOCAL-SECRET-TOKEN");
  expect(JSON.stringify(historyWrite)).not.toContain("LISTEN 0 511");
  expect(historyWrite.toolAudit).toEqual([
    expect.objectContaining({ id: "call_cmds_1", tone: "neutral" }),
    expect.objectContaining({
      id: "call_diag_p3",
      summary: "已执行远端诊断：助手测试主机（退出码 0）",
      tone: "success",
      command: "ss -lntp",
    }),
  ]);

  // 5. Start a fresh chat, reopen session from History, and verify the tool & approval audit trail renders!
  await panel(page).getByRole("button", { name: "新对话", exact: true }).click();
  await expect(log(page)).not.toContainText("已执行远端诊断");
  await panel(page).getByRole("button", { name: "历史会话", exact: true }).click();
  await panel(page).locator(".ai-assistant-history-open").first().click();

  await expect(log(page)).toContainText("本地文件 · nginx-vhost.conf");
  await expect(log(page)).toContainText("已执行远端诊断：助手测试主机（退出码 0）");
  await log(page).getByRole("button", { name: "查看当时诊断命令", exact: true }).click();
  await expect(log(page)).toContainText("$ ss -lntp");
});

test("MCP server discovery, sidebar mode switching (ask vs agent), and session-scoped MCP tool approval work end-to-end", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");

  // 1. Register & probe an HTTPS Streamable HTTP MCP Server in Settings -> AI 助手
  await openSettings(page);
  const view = settings(page);
  await view.getByRole("button", { name: "新增 MCP 服务", exact: true }).click();
  await view.getByLabel("MCP 服务名称", { exact: true }).fill("Prometheus 监控");
  await view.getByRole("combobox", { name: "传输方式", exact: true }).click();
  await page.getByRole("option", { name: "远程流式 HTTP (HTTPS)", exact: true }).click();
  await view.getByLabel("MCP 服务地址", { exact: true }).fill("https://mcp.prom.example.test/mcp");
  await view.getByLabel("MCP 访问令牌（可选）", { exact: true }).fill("mcp-secret-bearer-token-value");
  await view.getByRole("button", { name: "保存 MCP 服务", exact: true }).click();
  await expect(view.getByText(/MCP 服务配置已保存/u)).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("mcp-secret-bearer-token-value");

  await view.getByRole("button", { name: "探测工具", exact: true }).click();
  await expect(view.getByText("连接成功，已发现并缓存 1 个 MCP 工具。", { exact: true })).toBeVisible();
  await expect(view.getByRole("list", { name: "MCP 可用工具", exact: true })).toContainText("prom.query");
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();

  const wireName = await page.evaluate(() => {
    const servers = JSON.parse(localStorage.getItem("e2e.assistant-mcp") ?? "[]");
    return servers[0]?.tools?.[0]?.wireName as string;
  });
  expect(wireName).toMatch(/^mcp__[0-9a-f]{8}__prom_query/u);

  // 2. Open AI sidebar -> verify default mode is 排障助手 with 1 MCP tool in Connection Details -> switch to 仅问答
  await toggle(page).click();
  const modeButton = panel(page).getByRole("button", { name: "切换助手模式", exact: true });
  await expect(modeButton).toContainText("排障助手");
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "AI 连接详情", exact: true })).toContainText("排障助手（内置 + 1 个 MCP 工具）");
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();

  await modeButton.click();
  await page.getByRole("menuitem", { name: /仅问答/u }).click();
  await expect(modeButton).toContainText("仅问答");

  await question(page).fill("写一条查看磁盘占用前十目录的命令");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  expect((await getFixture(page)).chats[0].enableTools).toBeUndefined();
  await emit(page, 0, { type: "delta", text: "可使用 `du -xh / | sort -rh | head -n 10`。" });
  await finish(page, 0);
  await expect(log(page)).toContainText("du -xh /");

  // 3. Switch back to 排障助手 -> invoke MCP tool -> verify Approval Card -> click 本次会话允许 -> verify second call auto-runs!
  await modeButton.click();
  await page.getByRole("menuitem", { name: /排障助手/u }).click();
  await expect(modeButton).toContainText("排障助手");

  await question(page).fill("检查 Prometheus 节点状态并对比两个表达式");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  expect((await getFixture(page)).chats[1].enableTools).toBe(true);

  await emit(page, 1, { type: "toolCallDelta", index: 0, id: "call_mcp_1", name: wireName });
  await expect(log(page)).toContainText("正在准备 MCP 工具：");
  await emit(page, 1, {
    type: "toolCalls",
    calls: [{ id: "call_mcp_1", name: wireName, arguments: JSON.stringify({ expr: "up == 0" }) }],
  });
  await finish(page, 1);

  const mcpCard = log(page).getByRole("region", { name: "工具执行审批", exact: true });
  await expect(mcpCard).toContainText("待审批 · MCP 扩展工具");
  await expect(mcpCard).toContainText("Prometheus 监控 · prom.query");
  await expect(mcpCard).toContainText('"expr": "up == 0"');
  expect((await getFixture(page)).mcpCalls).toHaveLength(0);

  await mcpCard.getByRole("button", { name: "本次会话允许", exact: true }).click();
  await expect.poll(async () => (await getFixture(page)).mcpCalls.length).toBe(1);
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(3);

  // Second call to the same MCP tool in the same conversation auto-executes without showing another approval prompt!
  await emit(page, 2, {
    type: "toolCalls",
    calls: [{ id: "call_mcp_2", name: wireName, arguments: JSON.stringify({ expr: "node_load1" }) }],
  });
  await finish(page, 2);
  await expect.poll(async () => (await getFixture(page)).mcpCalls.length).toBe(2);
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(4);
  await emit(page, 3, { type: "delta", text: "两项 Prometheus 指标均正常。" });
  await finish(page, 3);
  await expect(log(page)).toContainText("已调用 MCP 工具：Prometheus 监控 · prom.query");

  // Verify history audit records MCP summary without leaking raw MCP output or raw query arguments
  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(2);
  const mcpTurnAudit = (await getFixture(page)).historyWrites[1];
  expect(JSON.stringify(mcpTurnAudit)).not.toContain("SECRET_MCP_RAW_OUTPUT");
  expect(mcpTurnAudit.toolAudit).toEqual([
    expect.objectContaining({ id: "call_mcp_1", summary: "已调用 MCP 工具：Prometheus 监控 · prom.query", tone: "success" }),
    expect.objectContaining({ id: "call_mcp_2", summary: "已调用 MCP 工具：Prometheus 监控 · prom.query", tone: "success" }),
  ]);

  // 4. Starting a 新对话 resets session-scoped MCP trust so approval is required again!
  await panel(page).getByRole("button", { name: "新对话", exact: true }).click();
  await question(page).fill("在新会话再次查询 Prometheus");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(5);
  await emit(page, 4, {
    type: "toolCalls",
    calls: [{ id: "call_mcp_3", name: wireName, arguments: JSON.stringify({ expr: "up" }) }],
  });
  await finish(page, 4);

  const freshCard = log(page).getByRole("region", { name: "工具执行审批", exact: true });
  await expect(freshCard).toContainText("待审批 · MCP 扩展工具");
  expect((await getFixture(page)).mcpCalls).toHaveLength(2);
  await freshCard.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(6);
  await emit(page, 5, { type: "delta", text: "已按你的决定跳过外部查询。" });
  await finish(page, 5);
  await expect(log(page)).toContainText("已拒绝 MCP 工具：Prometheus 监控 · prom.query");
});

test("Stage 4 parses PDF chat attachments, manages knowledge base documents and notes, injects Auto-RAG citations, and supports agent knowledge tools", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await toggle(page).click();

  // 1. Attach a local PDF file in chat -> verify native extraction populates preview & sourceNote, then remove
  await panel(page).locator(".ai-assistant-compose input[type='file']").setInputFiles({
    name: "incident-postmortem.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("第 1 页\n网关 TLS 证书续期失败根因：ACME 验证端口被安全组拦截。"),
  });
  await expect(panel(page).getByText("本地文件 · incident-postmortem.pdf", { exact: true })).toBeVisible();
  await expect(panel(page).getByLabel("发送前核对终端附件", { exact: true })).toContainText("ACME 验证端口被安全组拦截");
  await expect(panel(page).getByText("已从 PDF 文档提取纯文本（1 节 / 页）。", { exact: true })).toBeVisible();
  expect((await getFixture(page)).attachmentExtractions).toEqual(["incident-postmortem.pdf"]);
  await panel(page).getByRole("button", { name: "移除终端附件", exact: true }).click();

  // 2. Open inline Knowledge Base view -> import a .docx SOP + create a Markdown ops note -> test inline search & preview
  await panel(page).getByRole("button", { name: "知识库", exact: true }).click();
  const kbView = panel(page).getByRole("region", { name: "本地知识库", exact: true });
  await expect(kbView).toBeVisible();

  await kbView.getByTestId("knowledge-file-input").setInputFiles({
    name: "gateway-502-sop.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from("# 排查步骤\n当网关返回 502 Bad Gateway 时，优先检查 upstream 8080 端口健康状态与 CONF_DOC_RAW_SECRET_TOKEN。"),
  });
  await expect(kbView.getByText("已成功解析并索引 1 篇文档。", { exact: true })).toBeVisible();
  await expect(kbView.getByRole("list", { name: "知识库文档列表", exact: true })).toContainText("gateway-502-sop");

  await kbView.getByRole("button", { name: "新建笔记", exact: true }).click();
  await kbView.getByLabel("笔记标题", { exact: true }).fill("核心数据库切换手册");
  await kbView.getByLabel("笔记内容（支持 Markdown # 标题分节）", { exact: true }).fill(
    "# 切换前检查\n确认主从复制延迟小于 1 秒且无长事务阻塞。\n\n# 回滚预案\n恢复 VIP 指向原主库。",
  );
  await kbView.getByRole("button", { name: "保存笔记", exact: true }).click();
  await expect(kbView.getByText("知识笔记已保存并更新全文索引。", { exact: true })).toBeVisible();
  await expect(kbView.getByText(/已启用 2\/2 篇/u)).toBeVisible();

  // Inline retrieval test & document preview inside Knowledge Base panel
  await kbView.getByLabel("检索知识库", { exact: true }).fill("复制延迟");
  await kbView.getByRole("button", { name: "检索", exact: true }).click();
  const hitRegion = kbView.getByRole("region", { name: "知识库检索结果", exact: true });
  await expect(hitRegion).toContainText("《核心数据库切换手册》");
  await expect(hitRegion).toContainText("切换前检查");

  await kbView.getByRole("button", { name: "预览 核心数据库切换手册", exact: true }).click();
  const previewRegion = kbView.getByRole("region", { name: "预览 核心数据库切换手册", exact: true });
  await expect(previewRegion).toContainText("# 回滚预案");
  await previewRegion.getByRole("button", { name: "关闭预览", exact: true }).click();

  // 3. Return to chat -> switch to 仅问答 mode -> verify Auto-RAG prompt injection, citation UI, and sanitized history audit
  await panel(page).getByRole("button", { name: "知识库", exact: true }).click();
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "AI 连接详情", exact: true })).toContainText("已启用 2 篇（自动检索开启）");
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();

  const modeButton = panel(page).getByRole("button", { name: "切换助手模式", exact: true });
  await modeButton.click();
  await page.getByRole("menuitem", { name: /仅问答/u }).click();

  await question(page).fill("网关 502 如何排查 8080 端口？");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const ragChat = (await getFixture(page)).chats[0];
  expect(ragChat.enableTools).toBeUndefined();
  expect(ragChat.messages[0].content).toContain("本地知识库检索参考片段");
  expect(ragChat.messages[0].content).toContain("《gateway-502-sop》 · 排查步骤");
  await emit(page, 0, { type: "delta", text: "请参考《gateway-502-sop》· 排查步骤检查 8080 端口健康状态。" });
  await finish(page, 0);

  await expect(log(page)).toContainText("已引用知识库：《gateway-502-sop》（1 处片段）");
  await log(page).getByText("查看引用的知识库片段（1 处）", { exact: true }).click();
  await expect(log(page)).toContainText("[1] 《gateway-502-sop》 · 排查步骤");

  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(1);
  const firstAudit = (await getFixture(page)).historyWrites[0];
  expect(firstAudit.attachedTerminal).toBe(false);
  expect(JSON.stringify(firstAudit)).not.toContain("CONF_DOC_RAW_SECRET_TOKEN");
  expect(firstAudit.toolAudit).toEqual([
    expect.objectContaining({ summary: "已引用知识库：《gateway-502-sop》（1 处片段）", tone: "neutral" }),
  ]);

  // 4. Switch to 排障助手 mode, disable Auto-RAG, and test Agent built-in tools search_knowledge_base + read_knowledge_document
  await modeButton.click();
  await page.getByRole("menuitem", { name: /排障助手/u }).click();
  await openSettings(page);
  const view = settings(page);
  await expect(view.getByText(/已收录 2 篇文档/u)).toBeVisible();
  await view.getByRole("checkbox", { name: "提问时自动检索知识库并注入引用", exact: true }).click();
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();

  const noteDocId = await page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem("e2e.assistant-knowledge") ?? "{}");
    return store.documents.find((d: any) => d.title === "核心数据库切换手册")?.id as string;
  });
  expect(noteDocId).toBeTruthy();

  await question(page).fill("查询数据库切换的复制延迟要求并核对回滚预案");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  // Previous turn question & answer are preserved cleanly without leaking raw RAG text from turn 1
  expect((await getFixture(page)).chats[1].messages).toHaveLength(3);
  expect(JSON.stringify((await getFixture(page)).chats[1].messages)).not.toContain("CONF_DOC_RAW_SECRET_TOKEN");

  await emit(page, 1, {
    type: "toolCalls",
    calls: [{ id: "call_kb_search", name: "search_knowledge_base", arguments: JSON.stringify({ query: "复制延迟", topK: 3 }) }],
  });
  await finish(page, 1);
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(3);
  const searchToolMsg = JSON.parse((await getFixture(page)).chats[2].messages.at(-1)!.content!);
  expect(searchToolMsg.ok).toBe(true);
  expect(searchToolMsg.matchedCount).toBe(1);
  expect(searchToolMsg.hits[0].docId).toBe(noteDocId);

  await emit(page, 2, {
    type: "toolCalls",
    calls: [{ id: "call_kb_read", name: "read_knowledge_document", arguments: JSON.stringify({ docId: noteDocId }) }],
  });
  await finish(page, 2);
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(4);
  const readToolMsg = JSON.parse((await getFixture(page)).chats[3].messages.at(-1)!.content!);
  expect(readToolMsg.ok).toBe(true);
  expect(readToolMsg.content).toContain("恢复 VIP 指向原主库");

  await emit(page, 3, { type: "delta", text: "复制延迟需小于 1 秒，回滚时恢复 VIP 指向原主库。" });
  await finish(page, 3);
  await expect(log(page)).toContainText("已引用知识库：《核心数据库切换手册》（1 处片段）");
  await expect(log(page)).toContainText("已读取知识库文档：《核心数据库切换手册》");

  // 5. Clear Knowledge Base in Settings -> AI 助手
  await openSettings(page);
  await settings(page).getByRole("button", { name: "清空本地知识库", exact: true }).click();
  await settings(page).getByRole("button", { name: "确认清空知识库", exact: true }).click();
  await expect(settings(page).getByText("已清空全部本地知识库文档与索引。", { exact: true })).toBeVisible();
  await expect(settings(page).getByText(/已收录 0 篇文档/u)).toBeVisible();
});

test("Stage 5 multi-agent supervisor dispatches parallel subagents, shares task board state, gates SSH diagnostics, and recovers from subagent failure", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await toggle(page).click();

  // 1. Seed a local SOP note and disable Auto-RAG so knowledge_researcher invokes search_knowledge_base explicitly
  await panel(page).getByRole("button", { name: "知识库", exact: true }).click();
  const kbView = panel(page).getByRole("region", { name: "本地知识库", exact: true });
  await kbView.getByRole("checkbox", { name: "提问时自动检索知识库并注入引用", exact: true }).click();
  await kbView.getByRole("button", { name: "新建笔记", exact: true }).click();
  await kbView.getByLabel("笔记标题", { exact: true }).fill("网关 502 应急手册");
  await kbView.getByLabel("笔记内容（支持 Markdown # 标题分节）", { exact: true }).fill(
    "# 磁盘与连接池排查\n当网关节点磁盘满载导致日志写阻塞时，清理 /var/log/nginx 归档并检查 8080 upstream。",
  );
  await kbView.getByRole("button", { name: "保存笔记", exact: true }).click();
  await expect(kbView.getByText("知识笔记已保存并更新全文索引。", { exact: true })).toBeVisible();
  await panel(page).getByRole("button", { name: "知识库", exact: true }).click();

  // 2. Switch sidebar mode to 多智能体 and verify Connection Details
  const modeButton = panel(page).getByRole("button", { name: "切换助手模式", exact: true });
  await modeButton.click();
  await page.getByRole("menuitem", { name: /多智能体/u }).click();
  await expect(modeButton).toContainText("多智能体");

  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "AI 连接详情", exact: true })).toContainText(
    "多智能体协同（Supervisor + 4 类专职子智能体）",
  );
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();

  // 3. Submit complex troubleshooting request -> Supervisor (chats[0]) dispatches 3 parallel subagents
  await question(page).fill("并发排查助手测试主机磁盘、查阅 502 应急手册并给出修复方案");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  expect((await getFixture(page)).chats[0].agentRole).toBe("supervisor");
  expect((await getFixture(page)).chats[0].enableTools).toBe(true);

  await emit(page, 0, { type: "toolCallDelta", index: 0, id: "call_sup_dispatch", name: "dispatch_subagents" });
  await expect(log(page)).toContainText("正在准备多智能体任务拆分与并行派发…");
  await emit(page, 0, {
    type: "toolCalls",
    calls: [{
      id: "call_sup_dispatch",
      name: "dispatch_subagents",
      arguments: JSON.stringify({
        planSummary: "三路并行：查阅本地 502 手册、巡检测试主机磁盘、拉取外部监控指标",
        tasks: [
          { taskId: "kb-sop", title: "查阅本地 502 手册", role: "knowledge_researcher", objective: "检索 502 与磁盘阻塞 SOP" },
          { taskId: "host-disk", title: "检查主机磁盘使用率", role: "host_inspector", hostId: "assistant-fixture", objective: "执行 df -h 检查根分区" },
          { taskId: "ext-prom", title: "查询外部监控告警", role: "mcp_specialist", objective: "查询外部 Prometheus 5xx 曲线" },
        ],
      }),
    }],
  });
  await finish(page, 0);

  // All 3 subagents start concurrently (chats[1], chats[2], chats[3])!
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(4);
  const initialSubChats = (await getFixture(page)).chats.slice(1, 4);
  expect(initialSubChats.map(c => c.agentRole)).toEqual([
    "knowledge_researcher",
    "host_inspector",
    "mcp_specialist",
  ]);

  const boardRegion = log(page).getByRole("region", { name: "多智能体任务看板", exact: true });
  await expect(boardRegion).toBeVisible();
  await expect(boardRegion).toContainText("并行执行中 · 已完成 0/3");
  await expect(boardRegion).toContainText("目标：助手测试主机");

  // 4a. Subagent 1 (knowledge_researcher, chat index 1) calls search_knowledge_base and finishes
  await emit(page, 1, {
    type: "toolCalls",
    calls: [{ id: "sub_kb_call", name: "search_knowledge_base", arguments: JSON.stringify({ query: "502 磁盘" }) }],
  });
  await finish(page, 1);
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(5);
  const kbFollowupIdx = 4;
  expect((await getFixture(page)).chats[kbFollowupIdx].agentRole).toBe("knowledge_researcher");
  await emit(page, kbFollowupIdx, {
    type: "delta",
    text: "《网关 502 应急手册》指出日志写阻塞需清理 /var/log/nginx 归档并核查 8080。",
  });
  await finish(page, kbFollowupIdx);
  await expect(boardRegion).toContainText("并行执行中 · 已完成 1/3");

  // 4b. Subagent 3 (mcp_specialist, chat index 3) fails mid-stream -> fault isolation keeps Subagent 2 running!
  await failStream(page, 3, "外部监控网关连接超时");
  await expect(boardRegion).toContainText("失败原因：外部监控网关连接超时");

  // 4c. Subagent 2 (host_inspector, chat index 2) requests SSH diagnostic approval -> user approves -> completes
  await emit(page, 2, {
    type: "toolCalls",
    calls: [{
      id: "sub_ssh_call",
      name: "run_ssh_diagnostic",
      arguments: JSON.stringify({ hostId: "assistant-fixture", command: "df -h", reason: "检查根分区与日志目录空间" }),
    }],
  });
  await finish(page, 2);

  const subApproval = log(page).getByRole("region", { name: "工具执行审批", exact: true });
  await expect(subApproval).toContainText("子智能体：主机巡检员 · 检查主机磁盘使用率");
  await expect(subApproval).toContainText("df -h");
  await expect(boardRegion).toContainText("等待审批");

  await subApproval.getByRole("button", { name: "批准执行", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "tool_start")).length).toBe(1);
  const diagJobId = (await sshCalls(page, "tool_start"))[0].args.request.jobId as string;
  const diagOut = Array.from(new TextEncoder().encode("/dev/vda1 50G 47G 3G 94% / SUBAGENT_RAW_SSH_SECRET\n"));
  await emitSsh(page, diagJobId, { type: "output", stream: "stdout", data: diagOut });
  await emitSsh(page, diagJobId, { type: "finished", reason: "completed", exitCode: 0, message: "" });

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(6);
  const hostFollowupIdx = 5;
  expect((await getFixture(page)).chats[hostFollowupIdx].agentRole).toBe("host_inspector");
  await emit(page, hostFollowupIdx, { type: "delta", text: "主机根分区占用已达 94%，仅剩 3G 可用空间。" });
  await finish(page, hostFollowupIdx);

  // 5. Parallel wave settles -> Supervisor receives board state (2 completed, 1 failed) in chats[6]
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(7);
  const supAfterWave = (await getFixture(page)).chats[6];
  expect(supAfterWave.agentRole).toBe("supervisor");
  const waveResult = JSON.parse(supAfterWave.messages.at(-1)!.content!);
  expect(waveResult).toMatchObject({ totalTasks: 3, completedCount: 2, failedCount: 1 });
  expect(waveResult.tasks.find((t: any) => t.taskId === "ext-prom").canRetry).toBe(true);

  // 6. Failure Recovery: Supervisor calls retry_subagent_task switching failed ext-prom to command_architect
  await emit(page, 6, {
    type: "toolCalls",
    calls: [{
      id: "call_sup_retry",
      name: "retry_subagent_task",
      arguments: JSON.stringify({
        taskId: "ext-prom",
        fallbackRole: "command_architect",
        revisedObjective: "外部监控不可达，请基于已完成的主机巡检与 SOP 拟定安全清理与恢复命令方案",
      }),
    }],
  });
  await finish(page, 6);

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(8);
  const retrySubChat = (await getFixture(page)).chats[7];
  expect(retrySubChat.agentRole).toBe("command_architect");
  // Verify Shared Task State: retry subagent receives both completed peers' findings!
  expect(retrySubChat.messages[0].content).toContain("共享任务看板已完成同伴结论");
  expect(retrySubChat.messages[0].content).toContain("清理 /var/log/nginx 归档");
  expect(retrySubChat.messages[0].content).toContain("主机根分区占用已达 94%");

  await emit(page, 7, { type: "delta", text: "建议先清理 7 天前归档日志，再执行 nginx -t 校验配置。" });
  await finish(page, 7);

  await expect(boardRegion).toContainText("已完成 3/3 · 含 1 次恢复");
  await expect(boardRegion).toContainText("重试 #2");

  // 7. Supervisor (chats[8]) streams final synthesized answer
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(9);
  await emit(page, 8, {
    type: "delta",
    text: "综合巡检结论：助手测试主机根分区已达 94%（参考《网关 502 应急手册》· 磁盘与连接池排查），请清理历史归档日志并验证 8080 端口：\n```bash\nfind /var/log/nginx -name '*.gz' -mtime +7 -delete && nginx -t\n```",
  });
  await finish(page, 8);

  await expect(log(page)).toContainText("综合巡检结论：助手测试主机根分区已达 94%");
  await boardRegion.getByText("查看主机巡检员汇报", { exact: true }).click();
  await expect(boardRegion).toContainText("主机根分区占用已达 94%");

  // 8. Verify history audit records sanitized multi-agent & recovery trail without raw SSH stdout or livePreview
  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(1);
  const historyTurn = (await getFixture(page)).historyWrites[0];
  expect(JSON.stringify(historyTurn)).not.toContain("SUBAGENT_RAW_SSH_SECRET");
  expect(JSON.stringify(historyTurn)).not.toContain("livePreview");
  expect(historyTurn.subagentBoard?.tasks).toHaveLength(3);
  expect(historyTurn.toolAudit).toEqual(expect.arrayContaining([
    expect.objectContaining({ summary: "[主机巡检员] 已执行远端诊断：助手测试主机（退出码 0）", command: "df -h", tone: "success" }),
    expect.objectContaining({ summary: "已完成失败恢复重试：《查询外部监控告警》（方案架构师）", tone: "success" }),
  ]));

  // 9. Start a fresh conversation, then reopen from History to verify 1:1 SubagentBoardView replay
  await panel(page).getByRole("button", { name: "新对话", exact: true }).click();
  await expect(log(page).getByRole("region", { name: "多智能体任务看板", exact: true })).toHaveCount(0);

  await panel(page).getByRole("button", { name: "历史会话", exact: true }).click();
  await panel(page).getByRole("button", { name: /^并发排查助手测试主机磁盘/u }).click();

  const replayedBoard = log(page).getByRole("region", { name: "多智能体任务看板", exact: true });
  await expect(replayedBoard).toBeVisible();
  await expect(replayedBoard).toContainText("已完成 3/3 · 含 1 次恢复");
  await expect(replayedBoard).toContainText("重试 #2");
  await replayedBoard.getByText("查看主机巡检员汇报", { exact: true }).click();
  await expect(replayedBoard).toContainText("主机根分区占用已达 94%");
});

test("Stage 5+ Task 2 configures local Ollama HTTP preset without API key and imports rich documents via compact Base64 IPC", async ({ page }) => {
  await installAssistantMock(page, null);
  await page.goto("/");
  await openSettings(page);
  const view = settings(page);

  // 1. Non-loopback HTTP address is strictly rejected even when manually typed
  const endpointField = view.getByLabel("AI 服务地址", { exact: true });
  await endpointField.fill("http://192.168.1.10:11434/v1");
  await view.getByRole("button", { name: "查询模型", exact: true }).click();
  await expect(view.getByText(/本机回环 HTTP/u)).toBeVisible();

  // 2. Choose Ollama（本地）preset -> auto-fills name, loopback endpoint, and defaults draft proxyMode to direct
  await view.getByRole("combobox", { name: "服务预设", exact: true }).click();
  await page.getByRole("option", { name: "Ollama（本地）", exact: true }).click();
  await expect(view.getByLabel("配置名称", { exact: true })).toHaveValue("Ollama（本地）");
  await expect(endpointField).toHaveValue("http://127.0.0.1:11434/v1");
  await expect(view.getByText("本机回环 HTTP 将自动直连，不经过外部代理。", { exact: true })).toBeVisible();
  const proxySelect = view.getByRole("combobox", { name: "网络代理", exact: true });
  await expect(proxySelect).toContainText("直连（不使用代理）");

  // Even if user switches form proxy dropdown to 本地 7890 (SOCKS5), loopback HTTP still shows & enforces direct bypass!
  await proxySelect.click();
  await page.getByRole("option", { name: "本地 7890 (SOCKS5)", exact: true }).click();

  // 3. Query local models and save WITHOUT entering any API key
  await view.getByRole("button", { name: "查询模型", exact: true }).click();
  const modelPicker = view.getByRole("combobox", { name: "选择已查询的模型", exact: true });
  await expect(modelPicker).toBeVisible();
  await modelPicker.click();
  await page.getByRole("option", { name: "qwen2.5-coder:7b", exact: true }).click();
  await expect(view.getByLabel("模型名称", { exact: true })).toHaveValue("qwen2.5-coder:7b");

  await view.getByRole("button", { name: "测试连接", exact: true }).click();
  await expect(view.getByText(/连接成功/u)).toBeVisible();
  await view.getByRole("button", { name: "保存 AI 设置", exact: true }).click();
  await expect(view.getByText("助手设置已保存。", { exact: true })).toBeVisible();
  await view.getByRole("button", { name: "设为默认", exact: true }).click();
  expect((await getFixture(page)).saves).toEqual([{ keyAction: "keep", keyProvided: false, expectedRevision: null }]);
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();

  // 4. Activate local Ollama profile in sidebar and verify Connection Details shows 本机回环直连（跳过代理）
  await toggle(page).click();
  await chooseAssistantProfile(page, "Ollama（本地）", false);
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();
  const detailsDialog = page.getByRole("dialog", { name: "AI 连接详情", exact: true });
  await expect(detailsDialog).toContainText("本机回环直连（跳过代理）");
  await expect(detailsDialog).toContainText("http://127.0.0.1:11434/v1/chat/completions");
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();

  // 5. Verify both chat PDF attachment extraction and Knowledge Base rich document import transmit compact bytesBase64 (NOT number[] bytes!)
  const pdfBuffer = Buffer.from("第 1 页\n离线推理节点 GPU 显存水线：预留 2 GiB 给 KV Cache。", "utf-8");
  await panel(page).locator(".ai-assistant-compose input[type='file']").setInputFiles({
    name: "gpu-kvcache-guide.pdf",
    mimeType: "application/pdf",
    buffer: pdfBuffer,
  });
  await expect(panel(page).getByText("本地文件 · gpu-kvcache-guide.pdf", { exact: true })).toBeVisible();
  await expect(panel(page).getByLabel("发送前核对终端附件", { exact: true })).toContainText("预留 2 GiB 给 KV Cache");

  await panel(page).getByRole("button", { name: "知识库", exact: true }).click();
  const kbView = panel(page).getByRole("region", { name: "本地知识库", exact: true });
  const xlsxBuffer = Buffer.from("# 端口矩阵\nollama-local | 127.0.0.1:11434 | 仅本机回环监听", "utf-8");
  await kbView.getByTestId("knowledge-file-input").setInputFiles({
    name: "local-ai-ports.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: xlsxBuffer,
  });
  await expect(kbView.getByText("已成功解析并索引 1 篇文档。", { exact: true })).toBeVisible();
  await panel(page).getByRole("button", { name: "知识库", exact: true }).click();

  const ipcSnapshot = await getFixture(page);
  expect(ipcSnapshot.attachmentExtractionPayloads).toEqual([
    { fileName: "gpu-kvcache-guide.pdf", usedBase64: true, usedLegacyBytes: false, byteLength: pdfBuffer.byteLength },
  ]);
  expect(ipcSnapshot.knowledgeImports).toEqual([
    { fileName: "local-ai-ports.xlsx", usedBase64: true, usedLegacyBytes: false, byteLength: xlsxBuffer.byteLength },
  ]);

  // 6. Complete a keyless local Ollama chat turn with both attachment and Auto-RAG active
  await question(page).fill("核对本机 Ollama 监听地址与显存预留建议");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const sentContent = (await getFixture(page)).chats[0].messages[0].content ?? "";
  expect(sentContent).toContain("预留 2 GiB 给 KV Cache");
  expect(sentContent).toContain("127.0.0.1:11434");
  await emit(page, 0, { type: "delta", text: "本机 Ollama 仅监听 127.0.0.1:11434 回环接口，并已预留 2 GiB KV Cache。" });
  await finish(page, 0);
  await expect(log(page)).toContainText("本机 Ollama 仅监听 127.0.0.1:11434 回环接口");
});

test("Stage 5+ Task 3 pastes and uploads screenshots with magic-byte checks, sends default or mixed multimodal Vision payloads, and persists metadata-only history", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  const activeSession = await activeBackendId(page);
  await outputSsh(page, activeSession, "\r\nerror: upstream timed out (110: Connection timed out)\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("upstream timed out");
  await toggle(page).click();

  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const webpBase64 = "UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
  const pngBuffer = Buffer.from(pngBase64, "base64");
  const webpBuffer = Buffer.from(webpBase64, "base64");

  const imageInput = panel(page).getByTestId("assistant-image-input");

  // 1. Forged .png with invalid magic bytes is rejected before entering draft strip
  await imageInput.setInputFiles({
    name: "forged-not-png.png",
    mimeType: "image/png",
    buffer: Buffer.from("NOT_A_REAL_PNG_HEADER", "utf-8"),
  });
  await expect(panel(page).getByText("仅支持有效的 PNG、JPEG 或 WebP 图片文件。", { exact: true })).toBeVisible();
  await expect(panel(page).getByRole("region", { name: "待发送图片附件", exact: true })).toHaveCount(0);

  // Mixed clipboard (Excel / WPS / Word cell copy carrying both text/plain and image/png) must NOT intercept native text paste or attach cell bitmap
  const mixedPastePrevented = await question(page).evaluate((textarea, b64) => {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const dt = new DataTransfer();
    dt.setData("text/plain", "kubectl get pods -A");
    dt.items.add(new File([bytes], "cell.png", { type: "image/png" }));
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    textarea.dispatchEvent(pasteEvent);
    return pasteEvent.defaultPrevented;
  }, pngBase64);
  expect(mixedPastePrevented).toBe(false);
  await expect(panel(page).getByRole("region", { name: "待发送图片附件", exact: true })).toHaveCount(0);

  // Extensionless > 4 MB image selected via local file picker detects magic bytes from first 12 bytes and reports accurate 4 MB image limit
  const hugeExtensionlessPng = Buffer.alloc(4 * 1024 * 1024 + 16);
  pngBuffer.copy(hugeExtensionlessPng, 0, 0, 8);
  await panel(page).locator('.ai-assistant-compose input[type="file"]').setInputFiles({
    name: "raw_screenshot_blob",
    mimeType: "application/octet-stream",
    buffer: hugeExtensionlessPng,
  });
  await expect(panel(page).getByText("单张图片超过 4 MB 上限，请压缩或裁剪后再添加。", { exact: true })).toBeVisible();

  // 2. Simulate pasting an unnamed PNG screenshot into the textarea + uploading a WebP screenshot
  await question(page).evaluate((textarea, b64) => {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "", { type: "image/png" }));
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    textarea.dispatchEvent(pasteEvent);
  }, pngBase64);

  const imageStrip = panel(page).getByRole("region", { name: "待发送图片附件", exact: true });
  await expect(imageStrip).toContainText("图片附件 · 已选 1/4 张");
  await expect(imageStrip.getByRole("img", { name: "粘贴图片-1.png", exact: true })).toBeVisible();

  await imageInput.setInputFiles({
    name: "grafana-502.webp",
    mimeType: "image/webp",
    buffer: webpBuffer,
  });
  await expect(imageStrip).toContainText("图片附件 · 已选 2/4 张");
  await expect(imageStrip.getByRole("img", { name: "grafana-502.webp", exact: true })).toBeVisible();

  // Remove the first pasted image and send WITHOUT typing text -> triggers default Vision prompt!
  await imageStrip.getByRole("button", { name: "移除图片 粘贴图片-1.png", exact: true }).click();
  await expect(imageStrip).toContainText("图片附件 · 已选 1/4 张");
  await expect(question(page)).toHaveValue("");
  await expect(send(page)).toBeEnabled();
  await send(page).click();

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const firstVisionMsg = (await getFixture(page)).chats[0].messages[0];
  expect(firstVisionMsg.role).toBe("user");
  expect(firstVisionMsg.content).toContain("请分析所附图片中的界面、报错或监控信息并给出排查建议。");
  expect(firstVisionMsg.images).toEqual([
    { mimeType: "image/webp", dataBase64: webpBase64 },
  ]);

  await emit(page, 0, { type: "delta", text: "截图中 Grafana 面板显示网关 502 突增，请核对后端连接超时。" });
  await finish(page, 0);

  // Preview strip is cleared after completion, while in-memory turn displays thumbnail + source label
  await expect(imageStrip).toHaveCount(0);
  await expect(log(page).getByRole("img", { name: "grafana-502.webp", exact: true })).toBeVisible();
  await expect(log(page)).toContainText("图片附件 · grafana-502.webp");

  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(1);
  const firstHistoryWrite = (await getFixture(page)).historyWrites[0];
  expect(firstHistoryWrite).toMatchObject({
    question: "请分析所附图片中的界面、报错或监控信息并给出排查建议。",
    attachedTerminal: true,
    attachmentKind: "image",
  });
  expect(firstHistoryWrite.attachmentLabel).toContain("grafana-502.webp");
  expect(JSON.stringify(firstHistoryWrite)).not.toContain(webpBase64);

  // 3. Mixed send: attach terminal tail AND verify "添加图片" remains available -> attach PNG + type question
  await panel(page).getByRole("button", { name: "添加终端摘录", exact: true }).click();
  await expect(panel(page).getByLabel("发送前核对终端附件", { exact: true })).toHaveValue(/upstream timed out/u);
  const addImageBtn = panel(page).getByRole("button", { name: "添加图片", exact: true });
  await expect(addImageBtn).toBeVisible();

  await imageInput.setInputFiles({
    name: "top-load.png",
    mimeType: "image/png",
    buffer: pngBuffer,
  });
  await expect(imageStrip).toContainText("图片附件 · 已选 1/4 张");
  await question(page).fill("结合终端报错和这张负载截图给出排查建议");
  await send(page).click();

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  const secondMessages = (await getFixture(page)).chats[1].messages;
  expect(secondMessages).toHaveLength(1);
  expect(secondMessages[0].content).toContain("结合终端报错和这张负载截图给出排查建议");
  expect(secondMessages[0].content).toContain("upstream timed out");
  expect(secondMessages[0].images).toEqual([
    { mimeType: "image/png", dataBase64: pngBase64 },
  ]);
  expect(JSON.stringify(secondMessages)).not.toContain(webpBase64);

  await emit(page, 1, { type: "delta", text: "结合终端 110 超时与负载截图，建议检查上游服务线程池。" });
  await finish(page, 1);

  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(2);
  const mixedHistoryWrite = (await getFixture(page)).historyWrites[1];
  expect(mixedHistoryWrite.attachedTerminal).toBe(true);
  expect(mixedHistoryWrite.attachmentKind).toBe("tail");
  expect(mixedHistoryWrite.attachmentLabel).toContain("含 1 张图片");
  expect(JSON.stringify(mixedHistoryWrite)).not.toContain(pngBase64);

  // 4. Reopen session from History -> metadata labels restore cleanly without persisted Base64 images
  await panel(page).getByRole("button", { name: "新对话", exact: true }).click();
  await expect(log(page).locator("img")).toHaveCount(0);

  await panel(page).getByRole("button", { name: "历史会话", exact: true }).click();
  await panel(page).getByRole("button", { name: /^请分析所附图片中的界面/u }).click();
  await expect(log(page)).toContainText("图片附件 · grafana-502.webp");
  await expect(log(page)).toContainText("含 1 张图片");
  await expect(log(page).locator("img")).toHaveCount(0);
});

test("Stage 5+ Task 4 manages bounded ops preferences and custom slash templates, avoids path false triggers, and isolates memory from stored history", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await openSettings(page);
  const view = settings(page);

  // 1. Secret-like preferences (`sk-...` and `password=Secret123!@#，切勿修改`) are blocked, while benign ops preference saves cleanly
  const memInput = view.getByLabel("运维偏好内容", { exact: true });
  for (const secretInput of [
    "测试调用密钥 sk-1234567890abcdef",
    "数据库连接参数 password=Secret123!@#，切勿修改",
  ]) {
    await memInput.fill(secretInput);
    await view.getByRole("button", { name: "添加偏好", exact: true }).click();
    await expect(
      view.getByText("长期记忆与快捷模板仅用于保存非敏感运维偏好或指令提示，请勿填入密钥、令牌或密码。", { exact: true }),
    ).toBeVisible();
  }
  await expect(view.getByRole("list", { name: "已保存的运维偏好", exact: true })).toHaveCount(0);

  const savedPreference = "目标主机均为 Rocky Linux 9，排查 SSH 时优先核查 PasswordAuthentication 并附带回滚步骤";
  await memInput.fill(savedPreference);
  await view.getByRole("button", { name: "添加偏好", exact: true }).click();
  await expect(view.getByText("已添加长期运维偏好。", { exact: true })).toBeVisible();
  const memList = view.getByRole("list", { name: "已保存的运维偏好", exact: true });
  await expect(memList).toContainText(savedPreference);
  await expect(memList).toContainText("已启用");

  // Built-in command name conflict (`/diagnose`) is rejected, then custom `/k8s-pod` saves cleanly
  await view.getByRole("button", { name: "新增快捷模板", exact: true }).click();
  await view.getByLabel("快捷指令标识", { exact: true }).fill("/diagnose");
  await view.getByLabel("模板标题", { exact: true }).fill("冲突指令");
  await view.getByLabel("提示词内容", { exact: true }).fill("测试冲突提示词");
  await view.getByRole("button", { name: "保存快捷模板", exact: true }).click();
  await expect(view.getByText("该指令标识已被内置快捷模板占用，请更换名称。", { exact: true })).toBeVisible();

  const customPrompt = "请排查当前 K8s 命名空间中 CrashLoopBackOff 的 Pod 事件与最近容器日志：";
  await view.getByLabel("快捷指令标识", { exact: true }).fill("/K8s-Pod");
  await view.getByLabel("模板标题", { exact: true }).fill("K8s Pod 异常排查");
  await view.getByLabel("模板说明（可选）", { exact: true }).fill("核查 Pod 事件、重启原因与日志");
  await view.getByLabel("提示词内容", { exact: true }).fill(customPrompt);
  await view.getByRole("button", { name: "保存快捷模板", exact: true }).click();
  await expect(view.getByText("自定义快捷模板已保存。", { exact: true })).toBeVisible();
  const tplList = view.getByRole("list", { name: "已保存的自定义快捷模板", exact: true });
  await expect(tplList).toContainText("/k8s-pod");
  await expect(tplList).toContainText("K8s Pod 异常排查");

  await view.getByRole("button", { name: "关闭", exact: true }).last().click();

  // 2. Verify sidebar Connection Details displays `已启用 1 条偏好`
  await toggle(page).click();
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();
  const detailsDialog = page.getByRole("dialog", { name: "AI 连接详情", exact: true });
  await expect(detailsDialog).toContainText("长期偏好记忆");
  await expect(detailsDialog).toContainText("已启用 1 条偏好");
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();

  // 3. Typing a Linux path `/etc/nginx.conf` must NOT pop up the slash template listbox
  const slashListbox = panel(page).getByRole("listbox", { name: "快捷提示词模板列表", exact: true });
  await question(page).fill("/etc/nginx.conf");
  await expect(slashListbox).toHaveCount(0);

  // Clear and type `/k8s` -> listbox pops up with scoped ARIA bindings -> press Enter -> fills prompt without sending!
  await question(page).fill("/k8s");
  await expect(slashListbox).toBeVisible();
  await expect(slashListbox.getByRole("option")).toHaveCount(1);
  await expect(slashListbox).toContainText("/k8s-pod");
  await expect(slashListbox).toContainText("自定义");
  const listboxId = await slashListbox.getAttribute("id");
  const activeOptionId = await slashListbox.getByRole("option").first().getAttribute("id");
  expect(listboxId).toMatch(/^ai-slash-listbox-/u);
  expect(activeOptionId).toMatch(/^ai-slash-opt-.*-k8s-pod$/u);
  await expect(question(page)).toHaveAttribute("aria-controls", listboxId!);
  await expect(question(page)).toHaveAttribute("aria-activedescendant", activeOptionId!);
  await expect(panel(page).getByRole("button", { name: "快捷提示词模板", exact: true })).toHaveAttribute("aria-haspopup", "listbox");
  await expect(panel(page).getByRole("button", { name: "快捷提示词模板", exact: true })).toHaveAttribute("aria-controls", listboxId!);

  await question(page).focus();
  await page.keyboard.press("Enter");
  await expect(slashListbox).toHaveCount(0);
  await expect(question(page)).toHaveValue(customPrompt);
  expect((await getFixture(page)).chats).toHaveLength(0);

  // Append extra context and send
  const fullSentQuestion = `${customPrompt} billing-api-7f8c9`;
  await question(page).fill(fullSentQuestion);
  await send(page).click();

  // 4. Verify `assistant_chat_stream` receives user memory block + template prompt, while `historyWrites` question omits memory block
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const firstTurnPayload = (await getFixture(page)).chats[0].messages[0].content ?? "";
  expect(firstTurnPayload).toContain(fullSentQuestion);
  expect(firstTurnPayload).toContain("用户长期运维偏好（请在不违背安全只读与审批策略的前提下遵循）");
  expect(firstTurnPayload).toContain(`- ${savedPreference}`);

  await emit(page, 0, { type: "delta", text: "请先执行 kubectl describe pod billing-api-7f8c9 查看退出码，变更前备份 Deployment。" });
  await finish(page, 0);

  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(1);
  const recordedTurn = (await getFixture(page)).historyWrites[0];
  expect(recordedTurn.question).toBe(fullSentQuestion);
  expect(recordedTurn.question).not.toContain("用户长期运维偏好");
  expect(recordedTurn.question).not.toContain(savedPreference);

  // Disable global memory toggle -> send another turn -> verify neither turn 1 nor turn 2 carries user memory block
  await openSettings(page);
  await settings(page).getByRole("checkbox", { name: "启用长期运维偏好记忆", exact: true }).click();
  await expect(settings(page).getByText("已关闭长期运维偏好记忆。", { exact: true })).toBeVisible();
  await settings(page).getByRole("button", { name: "关闭", exact: true }).last().click();

  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "AI 连接详情", exact: true })).toContainText("已关闭");
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();

  // Also verify toolbar `/` button opens built-in + custom templates and Escape dismisses cleanly
  await panel(page).getByRole("button", { name: "快捷提示词模板", exact: true }).click();
  await expect(slashListbox).toBeVisible();
  await expect(slashListbox).toContainText("/port");
  await page.keyboard.press("Escape");
  await expect(slashListbox).toHaveCount(0);

  await question(page).fill("继续核查 Pod 对应的 Service 端口映射");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  const secondChatMessages = (await getFixture(page)).chats[1].messages;
  expect(JSON.stringify(secondChatMessages)).not.toContain("用户长期运维偏好");
  expect(JSON.stringify(secondChatMessages)).not.toContain(savedPreference);
  await emit(page, 1, { type: "delta", text: "请执行 kubectl get svc,ep 核对后端 Endpoints。" });
  await finish(page, 1);
});

test("Stage 5+ Task 5 configures hybrid vector RAG, rebuilds chunk embeddings, recalls pure semantic & hybrid hits, and cites in Auto-RAG", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await toggle(page).click();

  // 1. Open Knowledge Base panel and import an ops runbook BEFORE enabling embeddings
  await panel(page).getByRole("button", { name: "知识库", exact: true }).click();
  const kbView = panel(page).getByRole("region", { name: "本地知识库", exact: true });
  await expect(kbView).toBeVisible();

  await kbView.getByTestId("knowledge-file-input").setInputFiles({
    name: "linux-oom-runbook.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(
      "# 异常退出定位\ndmesg 出现 Out of memory: Killed process，需调整 oom_score_adj 与内存限额。",
      "utf-8",
    ),
  });
  await expect(kbView.getByText("已成功解析并索引 1 篇文档。", { exact: true })).toBeVisible();

  // Lexical BM25 alone returns 0 hits for a purely semantic query with zero overlapping tokens/bigrams
  const semanticOnlyQuery = "应用实例莫名被宿主强杀怎么查";
  await kbView.getByLabel("检索知识库", { exact: true }).fill(semanticOnlyQuery);
  await kbView.getByRole("button", { name: "检索", exact: true }).click();
  const hitRegion = kbView.getByRole("region", { name: "知识库检索结果", exact: true });
  await expect(hitRegion).toContainText("未命中已启用的知识库分块。");

  // 2. Open Settings -> AI 助手 -> 本地知识库 (RAG), enable hybrid vector search, validate empty model rejection, save `nomic-embed-text`, and rebuild index
  await openSettings(page);
  const view = settings(page);
  await expect(view.getByText(/已建立向量分块 0 \/ 1/u)).toBeVisible();

  await view.getByRole("checkbox", { name: "启用语义向量混合检索 (Embeddings + BM25)", exact: true }).click();
  await expect(view.getByRole("button", { name: "补全向量索引", exact: true })).toBeDisabled();
  await view.getByRole("button", { name: "保存向量设置", exact: true }).click();
  await expect(
    view.getByText("启用语义向量检索时请填写有效的 Embedding 模型名称（如 text-embedding-3-small 或 nomic-embed-text）。", { exact: true }),
  ).toBeVisible();

  await view.getByLabel("Embedding 模型名称", { exact: true }).fill("nomic-embed-text");
  await expect(view.getByText(/待保存新 Embedding 模型/u)).toBeVisible();
  await expect(view.getByRole("button", { name: "补全向量索引", exact: true })).toBeEnabled();
  await view.getByRole("button", { name: "保存向量设置", exact: true }).click();
  await expect(view.getByText("知识库语义向量混合检索设置已保存。", { exact: true })).toBeVisible();
  await expect(view.getByText(/已建立向量分块 0 \/ 1/u)).toBeVisible();

  await view.getByRole("button", { name: "补全向量索引", exact: true }).click();
  await expect(view.getByText("已成功补全 1 个分块的语义向量索引。", { exact: true })).toBeVisible();
  await expect(view.getByText(/已建立向量分块 1 \/ 1/u)).toBeVisible();

  // Temporarily test graceful warning when importing while remote embedding endpoint is unreachable
  await view.getByLabel("Embedding 模型名称", { exact: true }).fill("offline-fail-embed");
  await expect(view.getByText(/待保存新 Embedding 模型/u)).toBeVisible();
  await view.getByRole("button", { name: "保存向量设置", exact: true }).click();
  await view.getByRole("button", { name: "关闭", exact: true }).last().click();

  await kbView.getByRole("button", { name: "新建笔记", exact: true }).click();
  await kbView.getByLabel("笔记标题", { exact: true }).fill("网关连接池调优笔记");
  await kbView.getByLabel("笔记内容（支持 Markdown # 标题分节）", { exact: true }).fill(
    "# 上游连接池\n当 502 Bad Gateway 激增时核查 upstream keepalive 阈值。",
  );
  await kbView.getByRole("button", { name: "保存笔记", exact: true }).click();
  await expect(kbView.getByText(/文档已入库并建立全文索引，但生成语义向量未完成/u)).toBeVisible();

  // Restore `nomic-embed-text` -> Knowledge Base panel shows `混合检索 · 向量 1/2` + convenient `补全向量` button -> click to complete `2/2`!
  await openSettings(page);
  await settings(page).getByLabel("Embedding 模型名称", { exact: true }).fill("nomic-embed-text");
  await settings(page).getByRole("button", { name: "保存向量设置", exact: true }).click();
  await settings(page).getByRole("button", { name: "关闭", exact: true }).last().click();

  await expect(kbView.getByText("混合检索 · 向量 1/2", { exact: true })).toBeVisible();
  await kbView.getByRole("button", { name: "补全向量", exact: true }).click();
  await expect(kbView.getByText("混合检索 · 向量 2/2", { exact: true })).toBeVisible();

  // 3. Re-run the pure semantic query inside Knowledge Base panel -> recalls OOM runbook with `语义向量` badge!
  await kbView.getByLabel("检索知识库", { exact: true }).fill(semanticOnlyQuery);
  await kbView.getByRole("button", { name: "检索", exact: true }).click();
  await expect(hitRegion).toContainText("《linux-oom-runbook》");
  await expect(hitRegion).toContainText("语义向量");

  // Run a combined lexical + semantic query -> recalls OOM runbook with `混合命中` badge!
  await kbView.getByLabel("检索知识库", { exact: true }).fill("Killed process 被宿主强杀");
  await kbView.getByRole("button", { name: "检索", exact: true }).click();
  await expect(hitRegion).toContainText("《linux-oom-runbook》");
  await expect(hitRegion).toContainText("混合命中");

  // 4. Return to chat, verify Connection Details, and ask a pure semantic question with Auto-RAG enabled
  await panel(page).getByRole("button", { name: "知识库", exact: true }).click();
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "AI 连接详情", exact: true })).toContainText(
    "已启用 2 篇（自动检索开启 · 混合检索 2/2）",
  );
  await panel(page).getByRole("button", { name: "AI 连接详情", exact: true }).click();

  await question(page).fill("生产应用实例莫名被宿主强杀怎么查？");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const autoRagMsg = (await getFixture(page)).chats[0].messages[0].content ?? "";
  expect(autoRagMsg).toContain("本地知识库检索参考片段");
  expect(autoRagMsg).toContain("《linux-oom-runbook》 · 异常退出定位");
  expect(autoRagMsg).toContain("Out of memory: Killed process");

  await emit(page, 0, {
    type: "delta",
    text: "请先执行 `dmesg -T | grep -i oom` 检查是否触发内核 OOM Killer（参考《linux-oom-runbook》· 异常退出定位）。",
  });
  await finish(page, 0);
  await expect(log(page)).toContainText("已引用知识库：《linux-oom-runbook》（1 处片段）");
  await log(page).getByText("查看引用的知识库片段（1 处）", { exact: true }).click();
  await expect(log(page)).toContainText("[1] 《linux-oom-runbook》 · 异常退出定位（语义向量）");
});

test("Phase 1 shell back navigation, scenario welcome cards, monospace code font, and 280px narrow layout", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await toggle(page).click();

  // 1. No-terminal welcome state: quick-start prompt card & slash menu card
  await expect(log(page).getByRole("heading", { name: "运维与连接助手已就绪", exact: true })).toBeVisible();
  const welcomeGroup = log(page).getByRole("group", { name: "快捷启动建议", exact: true });
  await expect(welcomeGroup.getByRole("button")).toHaveCount(3);

  await welcomeGroup.getByRole("button", { name: /排查 SSH 连接或配置问题/u }).click();
  await expect(question(page)).toHaveValue(/排查 SSH 连接超时/u);
  await expect(question(page)).toBeFocused();

  await welcomeGroup.getByRole("button", { name: /浏览 \/ 快捷提示词模板/u }).click();
  await expect(question(page)).toHaveValue("/");
  await expect(question(page)).toBeFocused();
  await expect(panel(page).getByRole("listbox", { name: "快捷提示词模板列表", exact: true })).toBeVisible();
  await question(page).fill("");

  // 2. Layered Escape inside Knowledge Base (note editor -> KB -> chat) & `返回对话` button focus return
  const kbTrigger = panel(page).getByRole("button", { name: "知识库", exact: true });
  await kbTrigger.click();
  const kbView = panel(page).getByRole("region", { name: "本地知识库", exact: true });
  await expect(kbView).toBeVisible();
  await expect(panel(page).getByRole("heading", { name: "本地知识库", exact: true })).toBeVisible();

  const newNoteBtn = kbView.getByRole("button", { name: "新建笔记", exact: true });
  await newNoteBtn.click();
  const noteTitleInput = kbView.getByLabel("笔记标题", { exact: true });
  await noteTitleInput.fill("未保存草稿测试");
  await page.keyboard.press("Escape");
  await expect(noteTitleInput).toHaveCount(0);
  await expect(kbView).toBeVisible();
  await expect(newNoteBtn).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(kbView).toHaveCount(0);
  await expect(kbTrigger).toBeFocused();

  await kbTrigger.click();
  await expect(kbView).toBeVisible();
  await newNoteBtn.click();
  await kbView.getByLabel("笔记标题", { exact: true }).fill("终端输出异常排障手册");
  await kbView.getByLabel("笔记内容（支持 Markdown # 标题分节）", { exact: true }).fill("# 端口监听排查\n终端异常时先使用 ss -lntp 检查监听队列。");
  await kbView.getByRole("button", { name: "保存笔记", exact: true }).click();
  await expect(kbView.getByText("知识笔记已保存并更新全文索引。", { exact: true })).toBeVisible();

  const backBtn = panel(page).getByRole("button", { name: "返回对话", exact: true });
  await expect(backBtn).toBeVisible();
  await backBtn.click();
  await expect(kbView).toHaveCount(0);
  await expect(kbTrigger).toBeFocused();

  const historyTrigger = panel(page).getByRole("button", { name: "历史会话", exact: true });
  await historyTrigger.click();
  await expect(panel(page).getByRole("heading", { name: "历史会话", exact: true })).toBeVisible();
  await expect(backBtn).toBeVisible();
  await backBtn.click();
  await expect(panel(page).getByRole("heading", { name: "AI 助手", exact: true })).toBeVisible();
  await expect(historyTrigger).toBeFocused();

  // 3. Active terminal + ready knowledge badges & terminal tail quick-start card
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).first().click();
  const backend = await activeBackendId(page);
  await outputSsh(page, backend, "nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)\r\n");

  await expect(log(page).getByRole("heading", { name: "终端排障助手已就绪", exact: true })).toBeVisible();
  const statusBadges = log(page).locator(".ai-assistant-welcome-badges");
  await expect(statusBadges).toContainText(`已关联 · ${host.name}`);
  await expect(statusBadges).toContainText("知识库 · 1 篇就绪");
  await expect(welcomeGroup.getByRole("button")).toHaveCount(4);

  await welcomeGroup.getByRole("button", { name: /分析最近终端输出/u }).click();
  await expect(panel(page).getByLabel("发送前核对终端附件", { exact: true })).toHaveValue(/bind\(\) to 0\.0\.0\.0:80 failed/u);
  await expect(question(page)).toHaveValue(/分析最近终端输出/u);
  await expect(question(page)).toBeFocused();

  // 4. Verify monospace code font (`Cascadia Code` / `Consolas`) on inline, fenced & tool/citation pre>code
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  await emit(page, 0, {
    type: "delta",
    text: "请先运行行内 `ss -lntp` 核对占用进程：\n\n```bash\nss -lntp '( sport = :80 )'\n```",
  });
  await finish(page, 0);
  await log(page).getByText(/查看引用的知识库片段/u).click();

  const codeFonts = await log(page).evaluate(root => {
    const blockCode = root.querySelector(".ai-assistant-code code");
    const inlineCode = root.querySelector(".ai-assistant-markdown :not(pre) > code");
    const toolPreCode = root.querySelector(".ai-assistant-tool-output code");
    return {
      blockFont: blockCode ? getComputedStyle(blockCode).fontFamily : "",
      inlineFont: inlineCode ? getComputedStyle(inlineCode).fontFamily : "",
      toolFont: toolPreCode ? getComputedStyle(toolPreCode).fontFamily : "",
    };
  });
  expect(codeFonts.blockFont).toMatch(/Cascadia Code|Consolas/i);
  expect(codeFonts.inlineFont).toMatch(/Cascadia Code|Consolas/i);
  expect(codeFonts.toolFont).toMatch(/Cascadia Code|Consolas/i);

  // 5. Narrow 280px sidebar & 920x620 short viewport: single-line title, unclipped mode pill, visible profile picker, zero overflow
  const resize = page.getByRole("separator", { name: "调整 AI 助手宽度", exact: true });
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "280");

  const checkNarrowLayout = async () => {
    const metrics = await panel(page).evaluate(aside => {
      const root = aside.querySelector(".ai-assistant") as HTMLElement;
      const heading = aside.querySelector(".ai-assistant-heading") as HTMLElement;
      const h2 = heading.querySelector("h2") as HTMLElement;
      const modeBtn = heading.querySelector('[aria-label="切换助手模式"]') as HTMLElement;
      const modeLabel = modeBtn.querySelector(".ui-button-label") as HTMLElement | null;
      const transcriptEl = aside.querySelector(".ai-assistant-transcript") as HTMLElement;
      const toolbarEl = aside.querySelector(".ai-assistant-editor-toolbar") as HTMLElement;
      const profileBtn = aside.querySelector('[aria-label="切换 AI 配置"]') as HTMLElement;
      return {
        rootOverflow: root.scrollWidth - root.clientWidth,
        headingOverflow: heading.scrollWidth - heading.clientWidth,
        transcriptOverflow: transcriptEl.scrollWidth - transcriptEl.clientWidth,
        toolbarOverflow: toolbarEl.scrollWidth - toolbarEl.clientWidth,
        h2Height: h2.getBoundingClientRect().height,
        h2Overflow: h2.scrollWidth - h2.clientWidth,
        modeClipped: modeLabel ? modeLabel.scrollWidth > modeLabel.clientWidth + 1 : false,
        modeWidth: modeBtn.getBoundingClientRect().width,
        profileWidth: profileBtn.getBoundingClientRect().width,
      };
    });
    expect(metrics.rootOverflow).toBeLessThanOrEqual(1);
    expect(metrics.headingOverflow).toBeLessThanOrEqual(1);
    expect(metrics.transcriptOverflow).toBeLessThanOrEqual(1);
    expect(metrics.toolbarOverflow).toBeLessThanOrEqual(1);
    expect(metrics.h2Height).toBeLessThan(26);
    expect(metrics.h2Overflow).toBeLessThanOrEqual(1);
    expect(metrics.modeClipped).toBe(false);
    expect(metrics.modeWidth).toBeGreaterThan(60);
    expect(metrics.profileWidth).toBeGreaterThan(80);
  };

  await checkNarrowLayout();

  // Also verify Knowledge Base subview header at 336px and 280px: zero horizontal overflow, unclipped close button, left-aligned title
  const checkSubviewHeader = async () => {
    const subviewMetrics = await panel(page).evaluate(aside => {
      const heading = aside.querySelector(".ai-assistant-heading") as HTMLElement;
      const backButton = heading.querySelector('[aria-label="返回对话"]') as HTMLElement;
      const h2 = heading.querySelector("h2") as HTMLElement;
      const closeBtn = heading.querySelector('[aria-label="收起 AI 助手"]') as HTMLElement;
      const headingRect = heading.getBoundingClientRect();
      const backRect = backButton.getBoundingClientRect();
      const h2Rect = h2.getBoundingClientRect();
      const closeRect = closeBtn.getBoundingClientRect();
      return {
        headingOverflow: heading.scrollWidth - heading.clientWidth,
        closeVisibleInHeader: closeRect.right <= headingRect.right + 1 && closeRect.left >= headingRect.left - 1,
        titleGapFromBack: h2Rect.left - backRect.right,
      };
    });
    expect(subviewMetrics.headingOverflow).toBeLessThanOrEqual(1);
    expect(subviewMetrics.closeVisibleInHeader).toBe(true);
    expect(subviewMetrics.titleGapFromBack).toBeLessThanOrEqual(12);
  };

  await kbTrigger.click();
  await expect(kbView).toBeVisible();
  await checkSubviewHeader(); // at 280px

  const sepBox = (await resize.boundingBox())!;
  await page.mouse.move(sepBox.x, sepBox.y + 40);
  await page.mouse.down();
  await page.mouse.move(sepBox.x - 56, sepBox.y + 40);
  await page.mouse.up();
  await expect(resize).toHaveAttribute("aria-valuenow", "336");
  await checkSubviewHeader(); // at 336px

  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "280");
  await backBtn.click();
  await expect(kbTrigger).toBeFocused();

  await page.setViewportSize({ width: 920, height: 620 });
  await panel(page).getByRole("button", { name: "新对话", exact: true }).click();
  await expect(log(page).getByRole("heading", { name: "终端排障助手已就绪", exact: true })).toBeVisible();
  await checkNarrowLayout();
});

test("Phase 2 compact composer rail, collapsible privacy drawer, floating slash menu, quiet pending toolbar, and 280px multi-chip layout", async ({ page }) => {
  await installAssistantMock(page);
  await page.setViewportSize({ width: 1320, height: 860 });
  await page.goto("/");

  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).first().click();
  const backend = await activeBackendId(page);
  await outputSsh(
    page,
    backend,
    "\r\nRAW-SECRET-LINE\r\n2026/11/22 18:20:11 [error] connect() failed (111: Connection refused)\r\n",
  );
  await expect(page.locator(".xterm-rows:visible")).toContainText("Connection refused");

  await toggle(page).click();
  const aside = panel(page);
  const compose = aside.locator(".ai-assistant-compose");
  const slashListbox = aside.getByRole("listbox", { name: "快捷提示词模板列表", exact: true });

  // 1. Mount context chip + terminal tail attachment + 2 image pills simultaneously
  await expect(aside.getByRole("region", { name: "当前会话信息", exact: true })).toContainText(`主机：${host.name} · 会话：SSH`);
  await aside.getByRole("button", { name: "添加终端摘录", exact: true }).click();
  const preview = aside.getByLabel("发送前核对终端附件", { exact: true });
  await expect(preview).toBeVisible();
  await expect(preview).toHaveValue(/RAW-SECRET-LINE/u);
  await preview.fill("已脱敏终端摘录：connect() failed (111: Connection refused)");

  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const pngBuffer = Buffer.from(pngBase64, "base64");
  await aside.getByTestId("assistant-image-input").setInputFiles([
    { name: "grafana-502-spike.png", mimeType: "image/png", buffer: pngBuffer },
    { name: "tcp-retrans-panel.png", mimeType: "image/png", buffer: pngBuffer },
  ]);
  const imageStrip = aside.getByRole("region", { name: "待发送图片附件", exact: true });
  await expect(imageStrip).toContainText("图片附件 · 已选 2/4 张");

  // 2. Measure compose height BEFORE opening `/` floating menu, then open `/` menu and verify zero layout push + <= 36% panel ratio
  const beforeSlashBox = (await compose.boundingBox())!;
  const panelBox = (await aside.boundingBox())!;
  await question(page).fill("/");
  await expect(slashListbox).toBeVisible();
  const afterSlashBox = (await compose.boundingBox())!;
  expect(Math.abs(afterSlashBox.height - beforeSlashBox.height)).toBeLessThanOrEqual(2);
  expect(afterSlashBox.height / panelBox.height).toBeLessThanOrEqual(0.36);

  // 2b. Short viewport `920 x 560` with attachment + 2 images + `/` menu: transcript retains >= 120px and `/` menu top is never clipped
  await page.setViewportSize({ width: 920, height: 560 });
  await expect.poll(async () => {
    const bounds = await aside.evaluate(el => {
      const body = el.querySelector(".ai-assistant-body") as HTMLElement;
      const transcriptEl = el.querySelector(".ai-assistant-transcript") as HTMLElement;
      const menu = el.querySelector(".ai-assistant-slash-menu") as HTMLElement;
      const firstOption = menu?.querySelector('[role="option"]') as HTMLElement | null;
      const bodyRect = body.getBoundingClientRect();
      const transcriptRect = transcriptEl.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const firstOptRect = firstOption?.getBoundingClientRect();
      return {
        transcriptHeight: transcriptRect.height,
        menuTopClearance: menuRect.top - bodyRect.top,
        firstOptUnclipped: firstOptRect ? firstOptRect.top >= menuRect.top - 1 : false,
      };
    });
    return (
      bounds.transcriptHeight >= 120
      && bounds.menuTopClearance >= 0
      && bounds.firstOptUnclipped
    );
  }).toBe(true);
  await page.setViewportSize({ width: 1320, height: 860 });

  // 2c. Forced-open `/` menu closes when clicking `AI 连接详情` inside `<form>` (no dual popover) and when clicking outside
  await question(page).fill("结合监控与日志定位 502 根因");
  await expect(slashListbox).toHaveCount(0);
  await aside.getByRole("button", { name: "快捷提示词模板", exact: true }).click();
  await expect(slashListbox).toBeVisible();
  await aside.getByRole("button", { name: "AI 连接详情", exact: true }).click();
  await expect(slashListbox).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "AI 连接详情", exact: true })).toBeVisible();
  await aside.getByRole("button", { name: "AI 连接详情", exact: true }).click();

  await aside.getByRole("button", { name: "快捷提示词模板", exact: true }).click();
  await expect(slashListbox).toBeVisible();
  await log(page).click({ position: { x: 24, y: 24 } });
  await expect(slashListbox).toHaveCount(0);

  // 2d. Repeated `stale` transitions: collapse -> switch host (auto-expands) -> switch back (stays expanded) -> collapse -> switch host again (auto-expands 2nd time!)
  await aside.getByRole("button", { name: "收起附件预览", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await page.getByRole("button", { name: `打开 ${otherHost.name} 终端`, exact: true }).first().click();
  await expect(preview).toBeVisible();
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await expect(preview).toBeVisible();
  await aside.getByRole("button", { name: "收起附件预览", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await page.getByRole("button", { name: `切换到 ${otherHost.name} 会话 1`, exact: true }).click();
  await expect(preview).toBeVisible();
  await page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true }).click();
  await expect(preview).toBeVisible();

  // 3. Test 280px narrow sidebar with context chip + attachment chip + 2 image pills (both expanded & collapsed)
  const resize = page.getByRole("separator", { name: "调整 AI 助手宽度", exact: true });
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "280");

  const measureNarrowComposerOverflow = () => aside.evaluate(el => {
    const root = el.querySelector(".ai-assistant") as HTMLElement;
    const form = el.querySelector(".ai-assistant-compose") as HTMLElement;
    const editor = el.querySelector(".ai-assistant-editor") as HTMLElement;
    const rail = el.querySelector(".ai-assistant-composer-rail") as HTMLElement;
    const toolbar = el.querySelector(".ai-assistant-editor-toolbar") as HTMLElement;
    return {
      rootOverflow: root.scrollWidth - root.clientWidth,
      formOverflow: form.scrollWidth - form.clientWidth,
      editorOverflow: editor.scrollWidth - editor.clientWidth,
      railOverflow: rail.scrollWidth - rail.clientWidth,
      toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth,
    };
  });

  const expandedNarrow = await measureNarrowComposerOverflow();
  expect(expandedNarrow.rootOverflow).toBeLessThanOrEqual(1);
  expect(expandedNarrow.formOverflow).toBeLessThanOrEqual(1);
  expect(expandedNarrow.editorOverflow).toBeLessThanOrEqual(1);
  expect(expandedNarrow.railOverflow).toBeLessThanOrEqual(1);
  expect(expandedNarrow.toolbarOverflow).toBeLessThanOrEqual(1);

  // 4. Collapse privacy drawer -> verify drawer hides, re-expand -> verify edited text intact, collapse again -> send preserves edited text!
  await aside.getByRole("button", { name: "收起附件预览", exact: true }).click();
  await expect(preview).toHaveCount(0);

  const collapsedNarrow = await measureNarrowComposerOverflow();
  expect(collapsedNarrow.railOverflow).toBeLessThanOrEqual(1);

  const expandBtn = aside.getByRole("button", { name: "展开附件预览", exact: true });
  await expect(expandBtn).toBeVisible();
  await expandBtn.click();
  await expect(preview).toHaveValue("已脱敏终端摘录：connect() failed (111: Connection refused)");

  await aside.getByRole("button", { name: "收起附件预览", exact: true }).click();
  await expect(preview).toHaveCount(0);

  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  const sentUserContent = (await getFixture(page)).chats[0].messages[0].content ?? "";
  expect(sentUserContent).toContain("已脱敏终端摘录：connect() failed (111: Connection refused)");
  expect(sentUserContent).not.toContain("RAW-SECRET-LINE");
  expect((await getFixture(page)).chats[0].messages[0].images).toHaveLength(2);

  // 5. During `pending` reply generation, left disabled capture buttons stay transparent and borderless (quiet state)
  await expect(aside.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  const disabledCaptureStyles = await aside.locator(".ai-assistant-capture-actions button:disabled").evaluateAll(buttons =>
    buttons.map(btn => {
      const style = getComputedStyle(btn);
      return {
        bg: style.backgroundColor,
        borderTop: style.borderTopColor,
      };
    }),
  );
  expect(disabledCaptureStyles.length).toBeGreaterThanOrEqual(2);
  for (const item of disabledCaptureStyles) {
    expect(item.bg).toBe("rgba(0, 0, 0, 0)");
    expect(item.borderTop).toBe("rgba(0, 0, 0, 0)");
  }

  await emit(page, 0, { type: "delta", text: "已确认上游 111 拒绝连接。" });
  await finish(page, 0);
  await expect(log(page)).toContainText("已确认上游 111 拒绝连接。");
});

test("Phase 3 flat subagent board, timeline trace, GFM table/blockquote/hr, 24x24 code icon actions, spotlight approval, and 280px table scroll", async ({ page }) => {
  await installAssistantMock(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as any).__copiedMarkdownCode = text;
        },
      },
    });
  });
  await page.setViewportSize({ width: 1320, height: 860 });
  await page.goto("/");

  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).first().click();
  const backend = await activeBackendId(page);
  await outputSsh(page, backend, "\r\nlistenOverflows: 428\r\n");
  await expect(page.locator(".xterm-rows:visible")).toContainText("listenOverflows: 428");

  await toggle(page).click();
  const aside = panel(page);

  // Switch to 多智能体 mode to exercise flattened SubagentBoard + timeline trace + GFM Markdown
  const modeButton = aside.getByRole("button", { name: "切换助手模式", exact: true });
  await modeButton.click();
  await page.getByRole("menuitem", { name: /多智能体/u }).click();

  await question(page).fill("协同核查网关内核连接队列并输出基线对比表");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);

  await emit(page, 0, {
    type: "toolCalls",
    calls: [{
      id: "p3_sup_dispatch",
      name: "dispatch_subagents",
      arguments: JSON.stringify({
        planSummary: "并行核查主机监听队列与手册调优基线",
        tasks: [
          { taskId: "insp-1", title: "采集监听队列参数", role: "host_inspector", hostId: "assistant-fixture", objective: "核查 somaxconn" },
          { taskId: "kb-1", title: "提取手册推荐阈值", role: "knowledge_researcher", objective: "查阅 502 手册" },
        ],
      }),
    }],
  });
  await finish(page, 0);

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(3);
  await emit(page, 1, { type: "delta", text: "当前主机 somaxconn=128，8080 端口存在溢出。" });
  await finish(page, 1);
  await emit(page, 2, { type: "delta", text: "手册要求生产网关 somaxconn >= 4096。" });
  await finish(page, 2);

  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(4);

  // Expand subagent report AND tool summary WHILE the turn is still streaming (pending -> turns state preservation!)
  const board = log(page).getByRole("region", { name: "多智能体任务看板", exact: true });
  await expect(board).toContainText("已完成 2/2");
  const reportBtn = board.getByRole("button", { name: "查看主机巡检员汇报", exact: true });
  const waveDetailsBtn = log(page).getByRole("button", { name: "查看本批并行子任务汇总（2 项）", exact: true });
  await expect(reportBtn).toHaveAttribute("aria-expanded", "false");
  await expect(waveDetailsBtn).toHaveAttribute("aria-expanded", "false");
  await reportBtn.click();
  await waveDetailsBtn.click();
  await expect(reportBtn).toHaveAttribute("aria-expanded", "true");
  await expect(waveDetailsBtn).toHaveAttribute("aria-expanded", "true");

  const fence = "`".repeat(3);
  const richMarkdown = [
    "### 网关内核基线对比",
    "",
    "> **风险提示**：当前队列上限 ~~128~~ 偏低，突发流量下易触发 ***半连接丢弃***（<img src=fixture-inert>）。",
    "",
    "| 内核指标与检查项 | 采样命令 | 当前值 | 评估状态 |",
    "| :--- | :--- | ---: | :---: |",
    "| 全连接队列上限 `somaxconn` | `ss -lnt | grep :8080` | 128 | 需调优 |",
    "| SYN 半连接队列 `tcp_max_syn_backlog` | `sysctl net.ipv4.tcp_max_syn_backlog` | 4096 | 正常 |",
    "",
    "---",
    "",
    "1. 先执行只读核验",
    "   - 对比 `:80` 与 `:8080` 当前 `Send-Q`",
    "   - 核查 `TcpExtListenOverflows` 增量",
    "",
    `${fence}bash`,
    "sysctl -n net.core.somaxconn net.ipv4.tcp_max_syn_backlog",
    fence,
  ].join("\n");
  await emit(page, 3, { type: "delta", text: richMarkdown });
  await finish(page, 3);

  // 1. Verify zero raw <details>/<summary>, preserved expanded state across pending->complete transition, and keyboard focus rings
  await expect(aside.locator("details, summary")).toHaveCount(0);
  await expect(aside.locator("img")).toHaveCount(0);
  await expect(log(page)).toContainText("<img src=fixture-inert>");

  await expect(reportBtn).toHaveAttribute("aria-expanded", "true");
  await expect(waveDetailsBtn).toHaveAttribute("aria-expanded", "true");
  await expect(board).toContainText("当前主机 somaxconn=128");
  await reportBtn.click();
  await waveDetailsBtn.click();
  await expect(reportBtn).toHaveAttribute("aria-expanded", "false");
  await expect(waveDetailsBtn).toHaveAttribute("aria-expanded", "false");

  // Enter keyboard input modality and verify visible focus ring on DisclosureToggle button
  await page.keyboard.press("Tab");
  await reportBtn.focus();
  await expect(reportBtn).toBeFocused();
  expect(await reportBtn.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe("none");

  const boardCollapseBtn = board.getByRole("button", { name: "收起子任务列表", exact: true });
  await boardCollapseBtn.click();
  await expect(board.getByRole("list", { name: "子智能体任务列表", exact: true })).toHaveCount(0);
  await board.getByRole("button", { name: "展开子任务列表", exact: true }).click();
  await expect(board.getByRole("list", { name: "子智能体任务列表", exact: true })).toBeVisible();

  // Verify flat borderless timeline step & flat top-divider subagent items (no nested cards)
  const borderGeometry = await log(page).evaluate(root => {
    const subItem = root.querySelector(".ai-assistant-subagent-item") as HTMLElement;
    const toolItem = root.querySelector(".ai-assistant-tool-item") as HTMLElement;
    const subStyle = getComputedStyle(subItem);
    const toolStyle = getComputedStyle(toolItem);
    return {
      subTop: subStyle.borderTopWidth,
      subLeft: subStyle.borderLeftWidth,
      subRight: subStyle.borderRightWidth,
      subBottom: subStyle.borderBottomWidth,
      toolTop: toolStyle.borderTopWidth,
      toolLeft: toolStyle.borderLeftWidth,
    };
  });
  expect(borderGeometry).toEqual({
    subTop: "1px",
    subLeft: "0px",
    subRight: "0px",
    subBottom: "0px",
    toolTop: "0px",
    toolLeft: "0px",
  });

  // 2. Verify GFM table, blockquote, hr, nested list, strikethrough & bold-italic rendering
  await expect(log(page).locator("blockquote.ai-assistant-blockquote")).toContainText("风险提示");
  await expect(log(page).locator(".ai-assistant-markdown del")).toHaveText("128");
  await expect(log(page).locator(".ai-assistant-markdown strong > em")).toHaveText("半连接丢弃");
  await expect(log(page).locator("hr.ai-assistant-hr")).toBeVisible();
  await expect(log(page).locator(".ai-assistant-markdown ol > li > ul > li")).toHaveCount(2);

  const tableWrap = log(page).locator(".ai-assistant-table-wrap.ui-scroll-area");
  await expect(tableWrap).toBeVisible();
  await expect(tableWrap).toHaveAttribute("tabindex", "0");
  await log(page).locator(".ai-assistant-code").getByRole("button", { name: "复制", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(tableWrap).toBeFocused();
  expect(await tableWrap.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe("none");
  await expect(tableWrap.locator("thead th")).toHaveCount(4);
  await expect(tableWrap.locator("tbody tr")).toHaveCount(2);
  await expect(tableWrap).toContainText("ss -lnt | grep :8080");
  await expect(tableWrap.locator('th[data-align="right"]')).toHaveText("当前值");
  await expect(tableWrap.locator('th[data-align="center"]')).toHaveText("评估状态");

  // 3. Verify compact 24x24 icon buttons on code block (Copy -> Check + status, Save Command, Draft Command)
  const codeBlock = log(page).locator(".ai-assistant-code");
  const copyBtn = codeBlock.getByRole("button", { name: "复制", exact: true });
  const saveBtn = codeBlock.getByRole("button", { name: "保存为指令", exact: true });
  const draftBtn = codeBlock.getByRole("button", { name: "放入命令草稿", exact: true });
  await expect(saveBtn).toBeVisible();
  await expect(draftBtn).toBeEnabled();
  await copyBtn.click();
  await expect(codeBlock.getByRole("status")).toHaveText("已复制");
  await expect(codeBlock.locator('.ai-assistant-code-action-slot[data-copied="true"]')).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).__copiedMarkdownCode)).toBe(
    "sysctl -n net.core.somaxconn net.ipv4.tcp_max_syn_backlog",
  );

  // 4. Resize to 280px narrow sidebar: verify internal table scroll, single-row 24x24 code actions, and spotlight approval card with zero overflow
  const resize = page.getByRole("separator", { name: "调整 AI 助手宽度", exact: true });
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "280");

  const narrowMetrics = await aside.evaluate(el => {
    const root = el.querySelector(".ai-assistant") as HTMLElement;
    const transcriptEl = el.querySelector(".ai-assistant-transcript") as HTMLElement;
    const tblWrap = el.querySelector(".ai-assistant-table-wrap") as HTMLElement;
    const codeActions = Array.from(
      el.querySelectorAll(".ai-assistant-code-actions button"),
    ) as HTMLElement[];
    const rects = codeActions.map(btn => btn.getBoundingClientRect());
    return {
      rootOverflow: root.scrollWidth - root.clientWidth,
      transcriptOverflow: transcriptEl.scrollWidth - transcriptEl.clientWidth,
      tableScrollsInternally: tblWrap.scrollWidth > tblWrap.clientWidth,
      actionCount: rects.length,
      all24x24: rects.every(r => Math.abs(r.width - 24) <= 1 && Math.abs(r.height - 24) <= 1),
      singleRowActions: rects.every(r => Math.abs(r.top - rects[0].top) <= 1),
    };
  });
  expect(narrowMetrics.rootOverflow).toBeLessThanOrEqual(1);
  expect(narrowMetrics.transcriptOverflow).toBeLessThanOrEqual(1);
  expect(narrowMetrics.tableScrollsInternally).toBe(true);
  expect(narrowMetrics.actionCount).toBe(3);
  expect(narrowMetrics.all24x24).toBe(true);
  expect(narrowMetrics.singleRowActions).toBe(true);

  // Trigger terminal_read approval at 280px and verify controlled excerpt disclosure + spotlight card zero overflow
  await modeButton.click();
  await page.getByRole("menuitem", { name: /排障助手/u }).click();
  await question(page).fill("读取当前终端确认溢出计数");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(5);
  await emit(page, 4, {
    type: "toolCalls",
    calls: [{
      id: "p3_term_read",
      name: "read_active_terminal_output",
      arguments: JSON.stringify({ maxLines: 15, reason: "核对实时 listenOverflows 计数" }),
    }],
  });
  await finish(page, 4);

  const approvalCard = log(page).getByRole("region", { name: "工具执行审批", exact: true });
  await expect(approvalCard).toContainText("待审批 · 读取当前终端输出");
  await expect(aside.locator("details, summary")).toHaveCount(0);
  const excerptToggle = approvalCard.getByRole("button", { name: /查看待发送的终端摘录/u });
  await expect(excerptToggle).toHaveAttribute("aria-expanded", "false");
  await excerptToggle.click();
  await expect(excerptToggle).toHaveAttribute("aria-expanded", "true");
  await expect(approvalCard).toContainText("listenOverflows: 428");

  const approvalOverflow = await aside.evaluate(el => {
    const transcriptEl = el.querySelector(".ai-assistant-transcript") as HTMLElement;
    const card = el.querySelector(".ai-assistant-approval-card") as HTMLElement;
    return {
      transcriptOverflow: transcriptEl.scrollWidth - transcriptEl.clientWidth,
      cardOverflow: card.scrollWidth - card.clientWidth,
    };
  });
  expect(approvalOverflow.transcriptOverflow).toBeLessThanOrEqual(1);
  expect(approvalOverflow.cardOverflow).toBeLessThanOrEqual(1);

  await approvalCard.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(6);
  await emit(page, 5, { type: "delta", text: "已跳过读取。" });
  await finish(page, 5);
});

test("Phase 4 single-row knowledge document headers at 400px/280px, scrollable pre regions, and history instant filter with layered Escape and focus ring", async ({ page }) => {
  await installAssistantMock(page);
  await page.setViewportSize({ width: 1320, height: 860 });
  await page.goto("/");
  await toggle(page).click();

  const aside = panel(page);
  const resize = page.getByRole("separator", { name: "调整 AI 助手宽度", exact: true });
  await expect(resize).toHaveAttribute("aria-valuenow", "400");

  // 1. Seed 2 conversation sessions so History has multiple items + an active session
  await question(page).fill("网关 502 Bad Gateway 与上游连接池耗尽排查");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  await emit(page, 0, { type: "delta", text: "请核查 upstream 8080 端口健康状态与 somaxconn。" });
  await finish(page, 0);
  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(1);

  await aside.getByRole("button", { name: "新对话", exact: true }).click();
  await question(page).fill("容器实例 OOM Killed 内核日志分析");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  await emit(page, 1, { type: "delta", text: "请检查 dmesg 与 cgroup memory.max 限额。" });
  await finish(page, 1);
  await expect.poll(async () => (await getFixture(page)).historyWrites.length).toBe(2);

  // 2. Open Knowledge Base subview -> import DOCX + create Markdown note + pause DOCX -> verify single-row header geometry at 400px & 280px
  const kbTrigger = aside.getByRole("button", { name: "知识库", exact: true });
  await kbTrigger.click();
  const kbView = aside.getByRole("region", { name: "本地知识库", exact: true });
  await expect(kbView).toBeVisible();

  await kbView.getByTestId("knowledge-file-input").setInputFiles({
    name: "legacy-backup-archive-policy-runbook.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from("# 旧版归档策略\n每周日凌晨 03:00 执行冷备压缩并校验归档哈希。"),
  });
  await expect(kbView.getByText("已成功解析并索引 1 篇文档。", { exact: true })).toBeVisible();

  await kbView.getByRole("button", { name: "新建笔记", exact: true }).click();
  await kbView.getByLabel("笔记标题", { exact: true }).fill("核心网关 Nginx 502 与连接池排障手册");
  await kbView.getByLabel("笔记内容（支持 Markdown # 标题分节）", { exact: true }).fill(
    "# 上游连接队列基线\n当 502 激增时核查 net.core.somaxconn 与 upstream keepalive 64。",
  );
  await kbView.getByRole("button", { name: "保存笔记", exact: true }).click();
  await expect(kbView.getByText("知识笔记已保存并更新全文索引。", { exact: true })).toBeVisible();
  await expect(kbView.getByRole("button", { name: "新建笔记", exact: true })).toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  await page.keyboard.press("Escape");
  await expect(kbView).toHaveCount(0);
  await expect(kbTrigger).toBeFocused();
  await kbTrigger.click();
  await expect(kbView).toBeVisible();

  // Pause the DOCX document to exercise disabled visual state (`data-disabled="true"`)
  await kbView
    .getByRole("checkbox", { name: "启用 legacy-backup-archive-policy-runbook", exact: true })
    .click();
  await expect(kbView.getByText(/已启用 1\/2 篇/u)).toBeVisible();
  await expect(kbView.locator('.ai-assistant-knowledge-item[data-disabled="true"]')).toHaveCount(1);

  // Verify search hit & document preview `<pre>` carry `ui-scroll-area` and `tabindex="0"`, plus `清除结果` focus retention & Escape
  await kbView.getByLabel("检索知识库", { exact: true }).fill("somaxconn");
  await kbView.getByRole("button", { name: "检索", exact: true }).click();
  const hitRegion = kbView.getByRole("region", { name: "知识库检索结果", exact: true });
  const hitPre = hitRegion.locator("pre.ai-assistant-tool-output.ui-scroll-area");
  await expect(hitPre).toBeVisible();
  await expect(hitPre).toHaveAttribute("tabindex", "0");
  await hitRegion.getByRole("button", { name: "清除结果", exact: true }).click();
  await expect(hitRegion).toHaveCount(0);
  await expect(kbView.getByLabel("检索知识库", { exact: true })).toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  await page.keyboard.press("Escape");
  await expect(kbView).toHaveCount(0);
  await expect(kbTrigger).toBeFocused();
  await kbTrigger.click();
  await expect(kbView).toBeVisible();

  await kbView.getByRole("button", { name: "预览 核心网关 Nginx 502 与连接池排障手册", exact: true }).click();
  const previewRegion = kbView.getByRole("region", { name: "预览 核心网关 Nginx 502 与连接池排障手册", exact: true });
  const previewPre = previewRegion.locator("pre.ai-assistant-tool-output.ui-scroll-area");
  await expect(previewPre).toBeVisible();
  await expect(previewPre).toHaveAttribute("tabindex", "0");
  await expect(kbView.locator('.ai-assistant-row-action-slot[data-active="true"]')).toHaveCount(1);
  // Panel-level Escape closes preview even when focus moves to toolbar search box
  await kbView.getByLabel("检索知识库", { exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(previewRegion).toHaveCount(0);
  await expect(kbView).toBeVisible();
  await expect(kbView.getByRole("button", { name: "预览 核心网关 Nginx 502 与连接池排障手册", exact: true })).toBeFocused();

  const inspectKnowledgeCardGeometry = () =>
    kbView.evaluate(region => {
      const root = region.closest(".ai-assistant") as HTMLElement;
      const items = Array.from(
        region.querySelectorAll(".ai-assistant-knowledge-item"),
      ) as HTMLElement[];
      return {
        rootOverflow: root.scrollWidth - root.clientWidth,
        kbOverflow: region.scrollWidth - region.clientWidth,
        cards: items.map(item => {
          const checkbox = item.querySelector('[data-ui-primitive="checkbox"]') as HTMLElement;
          const title = item.querySelector(".ai-assistant-knowledge-doc-title") as HTMLElement;
          const badge = item.querySelector(".ai-assistant-doc-type-badge") as HTMLElement;
          const actions = Array.from(
            item.querySelectorAll(".ai-assistant-row-actions button"),
          ) as HTMLElement[];
          const cbRect = checkbox.getBoundingClientRect();
          const titleRect = title.getBoundingClientRect();
          const badgeRect = badge.getBoundingClientRect();
          const actionRects = actions.map(btn => btn.getBoundingClientRect());
          const cbCenterY = cbRect.top + cbRect.height / 2;
          const titleCenterY = titleRect.top + titleRect.height / 2;
          const badgeCenterY = badgeRect.top + badgeRect.height / 2;
          return {
            badgeText: badge.textContent?.trim() ?? "",
            cardOverflow: item.scrollWidth - item.clientWidth,
            cbTitleDeltaY: Math.abs(cbCenterY - titleCenterY),
            badgeTitleDeltaY: Math.abs(badgeCenterY - titleCenterY),
            orderedHorizontally:
              cbRect.right <= titleRect.left + 1 && titleRect.right <= badgeRect.left + 1,
            titleSingleLine: titleRect.height <= 24,
            actionsSingleRow: actionRects.every(r => Math.abs(r.top - actionRects[0].top) <= 1),
            actionWidths: actionRects.map(r => Math.round(r.width)),
          };
        }),
      };
    });

  // Verify at 400px default sidebar width
  const kbAt400 = await inspectKnowledgeCardGeometry();
  expect(kbAt400.rootOverflow).toBeLessThanOrEqual(1);
  expect(kbAt400.kbOverflow).toBeLessThanOrEqual(1);
  expect(kbAt400.cards).toHaveLength(2);
  expect(kbAt400.cards.map(c => c.badgeText).sort()).toEqual(["DOCX", "MD"]);
  for (const card of kbAt400.cards) {
    expect(card.cardOverflow).toBeLessThanOrEqual(1);
    expect(card.cbTitleDeltaY).toBeLessThanOrEqual(4);
    expect(card.badgeTitleDeltaY).toBeLessThanOrEqual(4);
    expect(card.orderedHorizontally).toBe(true);
    expect(card.titleSingleLine).toBe(true);
    expect(card.actionsSingleRow).toBe(true);
    expect(card.actionWidths.every(w => Math.abs(w - 24) <= 1)).toBe(true);
  }

  // Verify at 280px narrow sidebar width
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "280");
  const kbAt280 = await inspectKnowledgeCardGeometry();
  expect(kbAt280.rootOverflow).toBeLessThanOrEqual(1);
  expect(kbAt280.kbOverflow).toBeLessThanOrEqual(1);
  for (const card of kbAt280.cards) {
    expect(card.cardOverflow).toBeLessThanOrEqual(1);
    expect(card.cbTitleDeltaY).toBeLessThanOrEqual(4);
    expect(card.badgeTitleDeltaY).toBeLessThanOrEqual(4);
    expect(card.orderedHorizontally).toBe(true);
    expect(card.titleSingleLine).toBe(true);
    expect(card.actionsSingleRow).toBe(true);
    expect(card.actionWidths.every(w => Math.abs(w - 22) <= 1)).toBe(true);
  }

  // Restore to 400px, verify `确认删除文档` focus retention off BODY + Escape back to Chat
  await resize.dblclick();
  await expect(resize).toHaveAttribute("aria-valuenow", "400");

  await kbView
    .getByRole("button", { name: "删除知识文档 legacy-backup-archive-policy-runbook", exact: true })
    .click();
  await kbView.getByRole("button", { name: "确认删除文档", exact: true }).click();
  await expect(kbView.getByText(/已启用 1\/1 篇/u)).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  expect(
    await aside.evaluate(el => el.contains(document.activeElement)),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(kbView).toHaveCount(0);
  await expect(kbTrigger).toBeFocused();

  const historyTrigger = aside.getByRole("button", { name: "历史会话", exact: true });
  await historyTrigger.click();
  const historyRegion = aside.getByRole("region", { name: "历史会话列表", exact: true });
  await expect(historyRegion).toBeVisible();

  // 3. Verify @sukit/core Button ownership, title-first accessible name with `当前` badge, and keyboard focus ring
  const activeOpenBtn = historyRegion.getByRole("button", { name: /^容器实例 OOM Killed 内核日志分析/u });
  const olderOpenBtn = historyRegion.getByRole("button", { name: /^网关 502 Bad Gateway/u });
  await expect(activeOpenBtn).toBeVisible();
  await expect(activeOpenBtn).toHaveAttribute("aria-current", "true");
  await expect(activeOpenBtn.locator(".ai-assistant-history-current-badge")).toHaveText("当前");
  await expect(olderOpenBtn).toBeVisible();

  // Enter keyboard modality and verify visible focus ring (normal + forced-colors)
  await page.keyboard.press("Tab");
  await activeOpenBtn.focus();
  await expect(activeOpenBtn).toBeFocused();
  expect(await activeOpenBtn.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe("none");

  await page.emulateMedia({ forcedColors: "active" });
  await expect(activeOpenBtn).toHaveCSS("outline-style", "solid");
  await page.emulateMedia({ forcedColors: "none" });

  // 4. Verify instant filter, no-match status, 280px zero overflow, and 3-tier root Escape priority
  const filterInput = historyRegion.getByLabel("筛选历史会话", { exact: true });
  await expect(filterInput).toBeVisible();
  await filterInput.fill("OOM");
  await expect(historyRegion.getByRole("button", { name: "清除筛选", exact: true })).toBeVisible();
  await expect(activeOpenBtn).toBeVisible();
  await expect(olderOpenBtn).toHaveCount(0);

  await filterInput.fill("不存在的历史关键词");
  await expect(
    historyRegion.getByText("未找到匹配「不存在的历史关键词」的历史会话。", { exact: true }),
  ).toBeVisible();
  await expect(historyRegion.getByText("暂无已保存的历史会话。", { exact: true })).toHaveCount(0);

  // Narrow 280px History layout check with active filter
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "280");
  await filterInput.fill("网关");
  await expect(olderOpenBtn).toBeVisible();
  const historyNarrowOverflow = await historyRegion.evaluate(region => {
    const root = region.closest(".ai-assistant") as HTMLElement;
    const item = region.querySelector(".ai-assistant-history-item") as HTMLElement;
    return {
      rootOverflow: root.scrollWidth - root.clientWidth,
      regionOverflow: region.scrollWidth - region.clientWidth,
      itemOverflow: item.scrollWidth - item.clientWidth,
    };
  });
  expect(historyNarrowOverflow.rootOverflow).toBeLessThanOrEqual(1);
  expect(historyNarrowOverflow.regionOverflow).toBeLessThanOrEqual(1);
  expect(historyNarrowOverflow.itemOverflow).toBeLessThanOrEqual(1);

  await resize.dblclick();
  await expect(resize).toHaveAttribute("aria-valuenow", "400");

  // 5. 3-tier Escape priority: filter `"网关"` + open inline rename + focus moved back to filter box:
  //    1st Escape closes rename & keeps `"网关"` -> 2nd Escape from row button clears `"网关"` & focuses filter -> 3rd Escape returns to Chat
  const olderRenameBtn = historyRegion.getByRole("button", {
    name: "重命名 网关 502 Bad Gateway 与上游连接池耗尽排查",
    exact: true,
  });
  await olderRenameBtn.click();
  const renameInput = historyRegion.getByLabel("重命名会话", { exact: true });
  await expect(renameInput).toBeVisible();

  await filterInput.focus();
  await expect(filterInput).toBeFocused();

  await page.keyboard.press("Escape"); // 1st Escape: closes inline rename without clearing filterQuery
  await expect(renameInput).toHaveCount(0);
  await expect(filterInput).toHaveValue("网关");
  await expect(historyRegion).toBeVisible();
  await expect(olderRenameBtn).toBeFocused();

  await page.keyboard.press("Escape"); // 2nd Escape (from row button outside toolbar): clears filter & focuses filterInput
  await expect(filterInput).toHaveValue("");
  await expect(filterInput).toBeFocused();
  await expect(historyRegion).toBeVisible();
  await expect(activeOpenBtn).toBeVisible();
  await expect(olderOpenBtn).toBeVisible();

  await page.keyboard.press("Escape"); // 3rd Escape: returns to Chat
  await expect(historyRegion).toHaveCount(0);
  await expect(aside.getByRole("heading", { name: "AI 助手", exact: true })).toBeVisible();
  await expect(historyTrigger).toBeFocused();

  // 6. Deleting the sole matching session while filtering keeps focus off BODY, then 2-step Escape clears filter & returns to Chat
  await historyTrigger.click();
  await expect(historyRegion).toBeVisible();
  const reopenedFilter = historyRegion.getByLabel("筛选历史会话", { exact: true });
  await reopenedFilter.fill("502");
  await expect(olderOpenBtn).toBeVisible();
  await expect(activeOpenBtn).toHaveCount(0);

  await historyRegion
    .getByRole("button", { name: "删除 网关 502 Bad Gateway 与上游连接池耗尽排查", exact: true })
    .click();
  await historyRegion.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(
    historyRegion.getByText("未找到匹配「502」的历史会话。", { exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  await expect(reopenedFilter).toBeFocused();

  await page.keyboard.press("Escape"); // 1st Escape: clears `"502"` filter, remaining session reappears
  await expect(reopenedFilter).toHaveValue("");
  await expect(reopenedFilter).toBeFocused();
  await expect(activeOpenBtn).toBeVisible();

  await page.keyboard.press("Escape"); // 2nd Escape: returns to Chat
  await expect(historyRegion).toHaveCount(0);
  await expect(aside.getByRole("heading", { name: "AI 助手", exact: true })).toBeVisible();
  await expect(historyTrigger).toBeFocused();
});
