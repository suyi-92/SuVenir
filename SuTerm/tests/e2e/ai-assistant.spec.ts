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
type Message = { role: "user" | "assistant" | "tool"; content: string | null; toolCalls?: ToolCallPayload[]; toolCallId?: string };
type ChatCall = { requestId: string; profileId: string; revision: string; activationEpoch: string; messages: Message[]; enableTools?: boolean };
type StreamMessage =
  | { type: "delta"; text: string }
  | { type: "toolCallDelta"; index: number; id?: string; name: string }
  | { type: "toolCalls"; calls: ToolCallPayload[] }
  | { type: "done"; truncated?: boolean };
type ModelQuery = { id: string | null; endpoint: string; expectedRevision: string | null; keyAction: string; keyProvided: boolean };
type ToolAuditRecord = { id: string; summary: string; tone: "neutral" | "success" | "warning"; command?: string };
type HistoryTurnRecord = {
  sessionId: string; turnId: string; titleHint?: string; question: string; answer: string;
  outcome: "complete" | "stopped" | "failed"; truncated: boolean; profileId: string; profileRevision: string;
  attachedTerminal: boolean; attachmentKind?: "selection" | "tail" | "local-file" | "sftp-file" | null;
  attachmentLabel?: string | null; toolAudit?: ToolAuditRecord[];
};
type StoredHistoryState = {
  enabled: boolean;
  retentionDays: number;
  sessions: Array<{
    id: string; title: string; profileId: string; createdAt: number; updatedAt: number;
    turns: Array<{
      id: string; question: string; answer: string; outcome: "complete" | "stopped" | "failed"; truncated: boolean;
      profileId: string; profileRevision: string; attachedTerminal: boolean;
      attachmentKind: "selection" | "tail" | "local-file" | "sftp-file" | null; attachmentLabel: string | null;
      toolAudit?: ToolAuditRecord[]; createdAt: number;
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
  finishModelQuery(models: string[]): void;
  finishProbe(): void;
  receive(index: number, message: StreamMessage): void;
  finish(index: number): void;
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
      mcpProbes: [], mcpCalls: [],
      finishModelQuery(models) { resolveModels?.(models); },
      finishProbe() { resolveProbe?.(); },
      receive(index, message) { channels[index]?.onmessage(message); },
      finish(index) { const channel = channels[index]; if (channel) { channel.finished = true; channel.resolve(); } },
    };
    const getProfile = (id: string | null) => saved.profiles.find(profile => profile.id === id) ?? null;
    const canonical = (endpoint: string) => {
      const url = new URL(endpoint);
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
      throw new Error("Unexpected assistant command");
    };
  }, { initial: { profiles: [...(profile ? [profile] : []), ...extras], defaultId: profile?.id ?? null }, hosts: [host, otherHost] });
}

const getFixture = (page: Page) => page.evaluate(() => {
  const { chats, cancelled, nativeCancelled, tests, saves, modelQueries, historyWrites, mcpProbes, mcpCalls } = (window as any).__assistantFixture as AssistantFixture;
  return { chats, cancelled, nativeCancelled, tests, saves, modelQueries, historyWrites, mcpProbes, mcpCalls };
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
  await log(page).locator("summary", { hasText: "查看命令与输出" }).click();
  await expect(log(page)).toContainText("apache2");
});

test("Phase 3 attaches local config files, searches and saves workbench commands, and restores persisted tool audit trails from history", async ({ page }) => {
  await installAssistantMock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "打开 " + host.name + " 终端", exact: true }).first().click();
  await activeBackendId(page);

  await toggle(page).click();

  // 1. Attach a local config file via hidden file input and edit/verify preview
  const fileInput = panel(page).locator('input[type="file"]');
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
  await log(page).locator("summary", { hasText: "查看当时诊断命令" }).click();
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
