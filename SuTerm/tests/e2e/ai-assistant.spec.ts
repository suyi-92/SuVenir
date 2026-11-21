import { expect, test, type Page } from "@playwright/test";
import { activeBackendId, chooseTerminalAction, installSshMock, outputSsh, sshCalls, terminalShortcut } from "./ssh-fixture";

const host = { id: "assistant-fixture", name: "助手测试主机", address: "192.0.2.42", user: "tester",
  port: 22, group: "测试", note: "" };
const otherHost = { ...host, id: "assistant-other", name: "另一测试主机", address: "192.0.2.43" };
const seeded = { id: "fixture-a", name: "服务 A", endpoint: "https://assistant.example.test/v1/chat/completions",
  model: "fixture-model", revision: "fixture-profile", connectionRevision: "fixture-connection-a", hasKey: true };
const another = { ...seeded, id: "fixture-b", name: "服务 B", endpoint: "https://assistant.example.test/another/v1/chat/completions",
  model: "other-model", revision: "fixture-other-profile", connectionRevision: "fixture-connection-b" };
type Profile = typeof seeded;
type SavedProfiles = { profiles: Profile[]; defaultId: string | null };
type Activation = { profileId: string; epoch: string };
type Message = { role: "user" | "assistant"; content: string };
type ChatCall = { requestId: string; profileId: string; revision: string; activationEpoch: string; messages: Message[] };
type StreamMessage = { text: string } | { done: true };
type ModelQuery = { id: string | null; endpoint: string; expectedRevision: string | null; keyAction: string; keyProvided: boolean };
type AssistantFixture = {
  chats: ChatCall[];
  cancelled: string[];
  nativeCancelled: string[];
  tests: Array<ModelQuery & { model: string }>;
  saves: Array<{ keyAction: string; keyProvided: boolean; expectedRevision: string | null }>;
  modelQueries: ModelQuery[];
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
    let saved = (JSON.parse(localStorage.getItem(storageKey) ?? "null") as SavedProfiles | null) ?? initial;
    localStorage.setItem(storageKey, JSON.stringify(saved));
    let active: Activation | null = saved.defaultId ? { profileId: saved.defaultId, epoch: crypto.randomUUID() } : null;
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    const collection = () => structuredClone({ ...saved, active });
    const persist = (value: SavedProfiles) => { saved = value; localStorage.setItem(storageKey, JSON.stringify(value)); };
    const channels: Array<{ onmessage: (message: StreamMessage) => void; finished: boolean; resolve(): void; reject(reason: string): void }> = [];
    let resolveModels: ((models: string[]) => void) | undefined;
    let resolveProbe: (() => void) | undefined;
    const fixture: AssistantFixture = {
      chats: [], tests: [], cancelled: [], nativeCancelled: [], saves: [], modelQueries: [],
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
        const connectionChanged = !prior || endpoint !== prior.endpoint || input.model !== prior.model || input.keyAction !== "keep";
        const updated = { id: prior?.id ?? crypto.randomUUID(), name: input.name, endpoint, model: input.model, revision: crypto.randomUUID(),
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
      throw new Error("Unexpected assistant command");
    };
  }, { initial: { profiles: [...(profile ? [profile] : []), ...extras], defaultId: profile?.id ?? null }, hosts: [host, otherHost] });
}

const getFixture = (page: Page) => page.evaluate(() => {
  const { chats, cancelled, nativeCancelled, tests, saves, modelQueries } = (window as any).__assistantFixture as AssistantFixture;
  return { chats, cancelled, nativeCancelled, tests, saves, modelQueries };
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

async function finish(page: Page, index: number) {
  await emit(page, index, { done: true });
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
  await emit(page, 0, { text: "离线对话已回复" });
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
  await question(page).fill("普通问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(1);
  expect((await getFixture(page)).chats[0]).toMatchObject({ profileId: seeded.id, revision: seeded.connectionRevision, messages: [{ role: "user", content: "普通问题" }] });
  expect((await getFixture(page)).chats[0]).not.toHaveProperty("apiKey");
  await emit(page, 0, { text: "<img src=fixture-inert>第一段文字\n" });
  await expect(log(page)).toContainText("第一段文字");
  await expect(panel(page).getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  const fence = String.fromCharCode(96).repeat(3);
  await emit(page, 0, { text: "\n" + fence + "bash\nprintf assistant-fixture\n" + fence });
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
  await emit(page, 1, { text: "仅属于摘要的一次回复" });
  await finish(page, 1);
  await expect(log(page)).toContainText("仅属于摘要的一次回复");

  await question(page).fill("后续问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(3);
  const third = (await getFixture(page)).chats[2].messages;
  expect(third.map(entry => entry.role)).toEqual(["user", "assistant", "user"]);
  expect(JSON.stringify(third)).not.toMatch(/编辑摘录|仅属于摘要的一次回复/u);
  await emit(page, 2, { text: "后续回答" });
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
  await emit(page, 0, { text: "停止前的文本" });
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
  await emit(page, 0, { text: "旧请求的迟到片段" });
  await emit(page, 1, { text: "新对话的回复" });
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
  expect(request.messages).toEqual([{ role: "user", content: "配置更新后的问题" }]);
  await emit(page, 0, { text: "新配置已回复" });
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
  await emit(page, 0, { text: "第一套流式回复" });
  await expect(log(page)).toContainText("第一套流式回复");
  await chooseAssistantProfile(page, another.name);
  await expect(question(page)).toHaveValue("");
  await expect(attachment).toHaveCount(0);
  await expect.poll(async () => (await getFixture(page)).nativeCancelled).toEqual([first.requestId]);
  await emit(page, 0, { text: "第一套迟到内容" });
  await question(page).fill("服务 B 的全新问题");
  await send(page).click();
  await expect.poll(async () => (await getFixture(page)).chats.length).toBe(2);
  const second = (await getFixture(page)).chats[1];
  expect(second).toMatchObject({ profileId: another.id, revision: another.connectionRevision,
    messages: [{ role: "user", content: "服务 B 的全新问题" }] });
  expect(second.activationEpoch).not.toBe(first.activationEpoch);
  await emit(page, 1, { text: "第二套流式回复" });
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
