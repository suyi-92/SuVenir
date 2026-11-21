import { expect, test, type Page } from "@playwright/test";
import { activeBackendId, chooseTerminalAction, installSshMock, outputSsh, sshCalls, terminalShortcut } from "./ssh-fixture";

const host = { id: "assistant-fixture", name: "助手测试主机", address: "192.0.2.42", user: "tester",
  port: 22, group: "测试", note: "" };
const otherHost = { ...host, id: "assistant-other", name: "另一测试主机", address: "192.0.2.43" };
const seeded = { endpoint: "https://assistant.example.test/v1/chat/completions", model: "fixture-model", revision: "fixture-profile", hasKey: true };
type Profile = typeof seeded;
type Message = { role: "user" | "assistant"; content: string };
type ChatCall = { requestId: string; revision: string; messages: Message[] };
type StreamMessage = { text: string } | { done: true };
type ModelQuery = { endpoint: string; expectedRevision: string | null; keyAction: string; keyProvided: boolean };
type AssistantFixture = {
  chats: ChatCall[];
  cancelled: string[];
  tests: string[];
  saves: Array<{ keyAction: string; keyProvided: boolean; expectedRevision: string | null }>;
  modelQueries: ModelQuery[];
  finishModelQuery(models: string[]): void;
  receive(index: number, message: StreamMessage): void;
  finish(index: number): void;
};

async function installAssistantMock(page: Page, profile: Profile | null = seeded) {
  await installSshMock(page);
  await page.addInitScript(({ profile, hosts }) => {
    const globals = window as typeof window & { __TAURI_INTERNALS__: { invoke(command: string, args?: Record<string, any>): Promise<unknown> };
      __assistantFixture: AssistantFixture };
    const fallback = globals.__TAURI_INTERNALS__.invoke;
    const storageKey = "e2e.assistant-profile";
    if (profile && !localStorage.getItem(storageKey)) localStorage.setItem(storageKey, JSON.stringify(profile));
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    const getProfile = () => JSON.parse(localStorage.getItem(storageKey) ?? "null") as Profile | null;
    const channels: Array<{ onmessage: (message: StreamMessage) => void; resolve(): void; reject(reason: string): void }> = [];
    let resolveModels: ((models: string[]) => void) | undefined;
    const fixture: AssistantFixture = {
      chats: [], tests: [], cancelled: [], saves: [], modelQueries: [],
      finishModelQuery(models) { resolveModels?.(models); },
      receive(index, message) { channels[index]?.onmessage(message); },
      finish(index) { channels[index]?.resolve(); },
    };
    globals.__assistantFixture = fixture;
    globals.__TAURI_INTERNALS__.invoke = async (command, args = {}) => {
      if (!command.startsWith("assistant_")) return fallback(command, args);
      const previous = getProfile();
      if (command === "assistant_profile_get") return previous;
      if (command === "assistant_profile_models") {
        const { endpoint, expectedRevision, keyAction, apiKey } = args.input;
        fixture.modelQueries.push({ endpoint, expectedRevision, keyAction, keyProvided: Boolean(apiKey) });
        const url = new URL(endpoint);
        if (previous?.hasKey && keyAction === "keep" && url.href !== previous.endpoint) {
          throw "服务地址已变化，请重新输入密钥或选择移除已保存的密钥。";
        }
        if (url.hostname === "unsupported.example.test") throw "该服务未提供兼容的模型列表，请手动填写模型名称。";
        if (url.hostname === "delayed.example.test") return new Promise<string[]>(resolve => { resolveModels = resolve; });
        return ["fixture-model", "vendor/reasoning:latest", "vendor/chat:fast"];
      }
      if (command === "assistant_profile_save") {
        const input = args.profile;
        fixture.saves.push({ keyAction: input.keyAction, keyProvided: Boolean(input.apiKey), expectedRevision: input.expectedRevision });
        if ((previous?.revision ?? null) !== input.expectedRevision) throw "助手配置已变化。";
        const endpoint = new URL(input.endpoint);
        const path = endpoint.pathname.replace(/\/+$/u, "");
        endpoint.pathname = path.endsWith("/chat/completions") ? path : (path || "/v1") + "/chat/completions";
        if (previous?.hasKey && input.keyAction === "keep" && endpoint.href !== previous.endpoint) {
          throw "服务地址已变化，请重新输入密钥或选择移除已保存的密钥。";
        }
        const updated = { endpoint: endpoint.href, model: input.model, revision: crypto.randomUUID(),
          hasKey: input.keyAction === "replace" || input.keyAction === "keep" && previous?.hasKey === true };
        localStorage.setItem(storageKey, JSON.stringify(updated));
        return updated;
      }
      if (command === "assistant_profile_test") {
        if (previous?.revision !== args.revision || Object.keys(args).length !== 1) throw "测试连接的配置已变化。";
        fixture.tests.push(args.revision);
        return;
      }
      if (command === "assistant_chat_stream") {
        if (previous?.revision !== args.request.revision) throw "助手配置已变化。";
        fixture.chats.push(structuredClone(args.request));
        return new Promise<void>((resolve, reject) => channels.push({ onmessage: args.onEvent.onmessage, resolve, reject }));
      }
      if (command === "assistant_chat_cancel") {
        fixture.cancelled.push(args.requestId);
        channels[fixture.chats.findIndex(chat => chat.requestId === args.requestId)]?.reject("已停止生成。");
        return;
      }
      throw new Error("Unexpected assistant command");
    };
  }, { profile, hosts: [host, otherHost] });
}

const getFixture = (page: Page) => page.evaluate(() => {
  const { chats, cancelled, tests, saves, modelQueries } = (window as any).__assistantFixture as AssistantFixture;
  return { chats, cancelled, tests, saves, modelQueries };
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
  expect((await getFixture(page)).modelQueries).toEqual([{ endpoint, expectedRevision: null, keyAction: "keep", keyProvided: false }]);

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
  expect(fixture.modelQueries[1]).toEqual({ endpoint, expectedRevision: null, keyAction: "replace", keyProvided: true });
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
  await endpoint.fill("https://ASSISTANT.example.test/v1/");
  await view.getByLabel("模型名称", { exact: true }).fill("fixture-model");
  await key.fill("synthetic-ai-credential");
  await save.click();
  await expect(endpoint).toHaveValue(seeded.endpoint);
  await expect(key).toHaveValue("");
  await view.getByRole("button", { name: "测试连接", exact: true }).click();
  await expect(view.getByText(/连接成功/u)).toBeVisible();
  let fixture = await getFixture(page);
  expect(fixture.tests).toHaveLength(1);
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
  expect((await getFixture(page)).chats[0]).toMatchObject({ revision: seeded.revision, messages: [{ role: "user", content: "普通问题" }] });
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
  expect(request.revision).not.toBe(seeded.revision);
  expect(request.messages).toEqual([{ role: "user", content: "配置更新后的问题" }]);
  await emit(page, 0, { text: "新配置已回复" });
  await finish(page, 0);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
});
