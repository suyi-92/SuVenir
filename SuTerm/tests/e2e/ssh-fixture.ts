import { expect, type Locator, type Page } from "@playwright/test";
import type { SshConfigHost } from "../../src/hosts";

export interface SshCall {
  command: string;
  args: Record<string, any>;
}

export async function enableMultilinePasteConfirmation(page: Page) {
  await page.addInitScript(() => localStorage.setItem("suterm.paste.confirm-multiline.v1", "true"));
}

export async function installSshMock(page: Page, autoConnect = true, configHosts: SshConfigHost[] = []) {
  // This transport exists only in isolated browser tests. Production uses the
  // Tauri commands, including the real Channel ordering callback below.
  await page.addInitScript(({ autoConnect, configHosts }) => {
    const callbacks = new Map<number, (value: unknown) => void>();
    const channels = new Map<string, { id: number; index: number; sequence: number }>();
    const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
    const controls = { failAck: false, holdConnect: false, holdWrite: false, echoStringWrites: true, holdToolCancel: false,
      localShells: ["windowsPowerShell", "powerShell7", "cmd", "gitBash"].map(id => ({ id, available: true })),
      configHosts, configComplete: true, configDefaults: { user: "inherited-user", port: 2217, identityFile: "~/.ssh/inherited-key" },
      targetRevisions: {} as Record<string, string> };
    const fixturePath = "C:\\fixture-user\\.ssh\\config";
    const fixtureKey = "mock.openssh." + JSON.stringify(configHosts);
    const saved = sessionStorage.getItem(fixtureKey);
    if (saved) controls.configHosts = JSON.parse(saved);
    function configSnapshot(targets: readonly string[] = []) {
      const hosts = controls.configHosts.map(host => ({editable:true,sourcePaths:[fixturePath],
        localIdentities:host.identityFile ? [host.identityFile] : [], ...host}));
      const raw = JSON.stringify(hosts);
      let digest = 0;
      for (const char of raw) digest = Math.imul(digest + char.charCodeAt(0), 31);
      const targetRevisions = Object.fromEntries(targets.map(target => [
        target, controls.targetRevisions[target] ?? `host-${"a".repeat(64)}`,
      ]));
      return {path:fixturePath,hosts,message:`从 config 检测到 ${hosts.length} 台主机`,complete:controls.configComplete,revision:String(digest),writable:true,sourceDigests:{[fixturePath]:String(digest)},targetRevisions};
    }
    const pendingConnects = new Map<string, () => void>();
    const pendingWrites = new Map<string, () => void>();
    let nextCallback = 1;
    let nextEventId = 1;
    const eventListeners = new Map<number, { event: string; handler: number }>();
    const emitTauriEvent = (eventName: string, payload: unknown) => {
      for (const [eventId, entry] of eventListeners.entries()) {
        if (entry.event === eventName) {
          callbacks.get(entry.handler)?.({ event: eventName, id: eventId, payload });
        }
      }
    };

    // Stateful SuDex IPC mock mirroring SuTerm's Rust `sudex_host` runtime
    let sudexSeq = 0;
    let sudexIdCounter = 1;
    const nextSudexId = (prefix: string) => `${prefix}-${sudexIdCounter++}`;
    const sudexEvents: Array<{ seq: number; threadId: string; timestamp: number; payload: unknown }> = [];
    const emitSudex = (threadId: string, payload: unknown) => {
      const ev = { seq: ++sudexSeq, threadId, timestamp: Date.now(), payload };
      sudexEvents.push(ev);
      emitTauriEvent("sudex://runtime-event", ev);
      return ev;
    };
    const sudexProviders: Array<Record<string, any>> = [
      {
        id: "anthropic",
        name: "Anthropic Claude",
        protocol: "anthropicMessages",
        endpoint: "https://api.anthropic.com/v1/messages",
        hasApiKey: true,
        isLocalLoopback: false,
        models: [{ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" }],
        defaultModel: "claude-sonnet-4-5",
        externalConsentGranted: true,
        verifiedAt: Date.now(),
        capabilities: { supportsTools: true, supportsVision: false, supportsReasoning: true, contextWindow: 200000 },
      },
      {
        id: "openai",
        name: "OpenAI",
        protocol: "openAiResponses",
        endpoint: "https://api.openai.com/v1/responses",
        hasApiKey: true,
        isLocalLoopback: false,
        models: [{ id: "gpt-5.4", label: "GPT-5.4" }],
        defaultModel: "gpt-5.4",
        externalConsentGranted: true,
        verifiedAt: Date.now(),
        capabilities: { supportsTools: true, supportsVision: false, supportsReasoning: true, contextWindow: 128000 },
      },
      {
        id: "deepseek",
        name: "DeepSeek",
        protocol: "openAiChatCompletions",
        endpoint: "https://api.deepseek.com/chat/completions",
        hasApiKey: true,
        isLocalLoopback: false,
        models: [{ id: "deepseek-chat", label: "DeepSeek V3" }],
        defaultModel: "deepseek-chat",
        externalConsentGranted: true,
        verifiedAt: Date.now(),
        capabilities: { supportsTools: true, supportsVision: false, supportsReasoning: true, contextWindow: 128000 },
      },
    ];
    const sudexThreads = new Map<string, Record<string, any>>();
    const pendingTailResolvers = new Map<string, (resp: Record<string, any>) => void>();
    const pendingApprovals = new Map<string, (decision: string) => void>();
    const sudexTurns: Array<Record<string, any>> = [];
    let syncedWorkbench: Record<string, any> = {
      activeSessionId: null,
      contextAttached: false,
      sessions: [],
      activeSftpJobId: null,
      sftpViews: [],
    };
    const modelLabelOf = (providerId: string, modelId: string) => {
      const p = sudexProviders.find(item => item.id === providerId);
      const m = p?.models?.find((item: any) => item.id === modelId);
      return m ? `${p!.name} · ${m.label}` : modelId;
    };
    const snapshotOf = (thread: Record<string, any>) => JSON.parse(JSON.stringify({
      ...thread,
      latestSeq: sudexSeq,
    }));
    const summaryOf = (thread: Record<string, any>) => ({
      id: thread.id,
      title: thread.title,
      scopeLabel: thread.scopeLabel,
      activeProviderId: thread.activeProviderId,
      activeModelId: thread.activeModelId,
      pendingModelSwitch: thread.pendingModelSwitch,
      hasLocalHistory: thread.hasLocalHistory,
      runningTurnId: thread.turns.find((t: any) => t.status === "running")?.id ?? null,
      updatedAt: thread.updatedAt,
    });

    const emit = (sessionId: string, event: unknown) => {
      const channel = channels.get(sessionId);
      if (!channel) return;
      const message = (event as { type?: string }).type === "data"
        ? { ...(event as object), sequence: ++channel.sequence }
        : event;
      callbacks.get(channel.id)?.({ index: channel.index++, message });
    };
    const output = (sessionId: string, text: string) => {
      emit(sessionId, { type: "data", data: Array.from(new TextEncoder().encode(text)) });
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback(callback: (value: unknown) => void) {
          const id = nextCallback++;
          callbacks.set(id, callback);
          return id;
        },
        unregisterCallback(id: number) { callbacks.delete(id); },
        async invoke(command: string, args: Record<string, any> = {}) {
          const { onEvent, ...record } = args;
          calls.push({ command, args: JSON.parse(JSON.stringify(record)) });
          if (command === "ssh_shared_new_generation") return "mock-generation";
          if (command === "terminal_action_epoch") return 1;
          if (command === "terminal_read_clipboard") return navigator.clipboard.readText();
          if (command === "terminal_write_clipboard") {
            await navigator.clipboard.writeText(args.text);
            return null;
          }
          if (["ssh_shared_auth_state", "ssh_shared_transport_state", "terminal_recording_list"].includes(command)) return [];
          if (command === "ssh_pick_identity") return "C:\\fixture-user\\.ssh\\server-specific";
          if (command === "ssh_config_snapshot") return configSnapshot(args.targets ?? []);
          if (command === "ssh_config_write" || command === "ssh_config_prepare") {
            const original=controls.configHosts.slice();
            const edit = args.edit;
            const config = configSnapshot();
            if (config.revision !== edit.expectedRevision) throw new Error("SSH 配置已在外部更改");
            if (edit.originalAlias !== edit.alias && controls.configHosts.some(item => item.alias === edit.alias)) throw new Error("SSH 别名已经存在");
            const index = controls.configHosts.findIndex(host => host.alias === edit.originalAlias);
            if (edit.remove) controls.configHosts.splice(index,1);
            else {
              const previous = config.hosts[index];
              const keys = previous?.localIdentities.slice() ?? [];
              if (edit.identity !== null) keys.splice(edit.identityIndex ?? keys.length, edit.identityIndex === null ? 0 : 1, ...(edit.identity ? [edit.identity] : []));
              const next = {...previous,alias:edit.alias,address:edit.address,
                port:edit.inheritPort ? controls.configDefaults.port : edit.port,
                user:edit.inheritUser ? controls.configDefaults.user : edit.user,
                localProxyConfigured:edit.writeConfigProxy ?? previous?.localProxyConfigured,
                localIdentities:keys,identityFile:keys[0] ?? controls.configDefaults.identityFile};
              if (index >= 0) controls.configHosts[index] = next; else controls.configHosts.push(next);
            }
            if (command === "ssh_config_prepare") {
              const candidate=configSnapshot();
              const target = candidate.hosts.find(host => host.alias === edit.alias);
              controls.configHosts=original;
              return {path:fixturePath,diff:"fixture candidate",digest:candidate.revision,
                target: !edit.remove && target ? { user: target.user, port: target.port } : undefined};
            }
            sessionStorage.setItem(fixtureKey, JSON.stringify(controls.configHosts));
            return configSnapshot();
          }
          if (command === "ssh_local_shells") return controls.localShells;
          if (command === "ssh_environment") {
            const config = configSnapshot(args.targets ?? []);
            return {
              available: true,
              sshDirectory: "C:\\fixture-user\\.ssh",
              keys: [
                { name: "id_ed25519", path: "C:\\fixture-user\\.ssh\\id_ed25519" },
                { name: "server-specific", path: "C:\\fixture-user\\.ssh\\server-specific" },
              ],
              message: "已检测到 OpenSSH 和 2 个私钥文件",
              configPath: config.path,
              hosts: config.hosts,
              configRevision: config.revision,
              configTargetRevisions: config.targetRevisions,
              configSourceDigests: config.sourceDigests,
              configMessage: config.message,
              configComplete: config.complete,
            };
          }
          if (command === "ssh_connect" || command === "local_powershell_connect") {
            const local = command === "local_powershell_connect";
            channels.set(args.sessionId, { id: onEvent.id, index: 0, sequence: 0 });
            emit(args.sessionId, { type: "status", status: "connecting" });
            if (controls.holdConnect) {
              await new Promise<void>(resolve => pendingConnects.set(args.sessionId, resolve));
              pendingConnects.delete(args.sessionId);
            }
            if (autoConnect) {
              setTimeout(() => {
                emit(args.sessionId, { type: "status", status: "connected",
                  ...(local ? { phase: "process", message: "本地终端已启动", windowsPty: { backend: "conpty", buildNumber: 22621 } } : {}) });
                if (local && args.shell !== "cmd" && args.shell !== "gitBash") emit(args.sessionId, {
                  type: "localShellInfo", shellVersion: args.shell === "windowsPowerShell" ? "5.1.22621.4111" : "7.6.9",
                });
                output(args.sessionId, local ? "fixture-local PS> " : "fixture-remote$ ");
              }, 0);
            }
          }
          if (command === "tool_start") {
            channels.set(args.request.jobId, { id: onEvent.id, index: 0, sequence: 0 });
            emit(args.request.jobId, { type: "started", pid: 12345 });
          }
          if (command === "sftp_history") return { records: [], next: null, issues: [] };
          if (command === "tool_cancel" && !controls.holdToolCancel) {
            emit(args.jobId, { type: "finished", reason: "cancelled", exitCode: 1, message: "工具作业已取消" });
          }
          if (command === "tool_respond") {
            emit(args.jobId, { type: "promptClosed", id: args.promptId });
          }
          if (command === "ssh_write") {
            if (controls.holdWrite) {
              await new Promise<void>(resolve => pendingWrites.set(args.sessionId, resolve));
              pendingWrites.delete(args.sessionId);
            }
            if (controls.echoStringWrites && typeof args.data === "string") output(args.sessionId, args.data);
          }
          if (command === "ssh_ack" && controls.failAck) {
            throw new Error("Synthetic SSH acknowledgement failure");
          }
          if (command === "ssh_disconnect") {
            emit(args.sessionId, { type: "status", status: "disconnected" });
          }
          if (command === "plugin:event|listen") {
            const eventId = nextEventId++;
            if (typeof args.event === "string" && typeof args.handler === "number") {
              eventListeners.set(eventId, { event: args.event, handler: args.handler });
            }
            return eventId;
          }
          if (command === "plugin:event|unlisten") {
            if (typeof args.eventId === "number") {
              eventListeners.delete(args.eventId);
            }
            return null;
          }
          if (command === "sudex_sync_workbench_context") {
            const incoming = JSON.parse(JSON.stringify(args.context ?? {}));
            if (Array.isArray(incoming.sessions)) {
              for (const sess of incoming.sessions) {
                const isActiveConnected =
                  Boolean(incoming.contextAttached) &&
                  incoming.activeSessionId === sess.sessionId &&
                  sess.status === "connected" &&
                  (sess.attempt ?? 0) >= 0;
                if (!isActiveConnected) {
                  sess.recentTail = null;
                  sess.selectionText = null;
                }
              }
            }
            syncedWorkbench = incoming;
            return null;
          }
          if (command === "sudex_provide_terminal_tail") {
            const resp = args.response ?? {};
            pendingTailResolvers.get(resp.requestId)?.(resp);
            pendingTailResolvers.delete(resp.requestId);
            return null;
          }
          if (command === "sudex_get_workspace") {
            return {
              rootPath: null,
              displayName: "SuTerm 工作台",
              isGitRepo: false,
              hasSukitSkill: false,
              hasSukitChecker: false,
            };
          }
          if (command === "sudex_set_workspace") {
            throw new Error("SuTerm 宿主不开放任意本机目录读写工作区；文件传输请通过已授权 SFTP 目录完成。");
          }
          if (command === "sudex_list_providers") {
            return JSON.parse(JSON.stringify(sudexProviders));
          }
          if (command === "sudex_save_provider") {
            const input = args.input;
            const id = input.id || nextSudexId("provider");
            const existingIdx = sudexProviders.findIndex(p => p.id === id);
            const savedProvider = {
              id,
              name: input.name,
              protocol: input.protocol,
              endpoint: input.endpoint,
              hasApiKey: input.clearApiKey ? false : Boolean(input.apiKey || sudexProviders[existingIdx]?.hasApiKey),
              isLocalLoopback: /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])/iu.test(input.endpoint),
              models: input.models,
              defaultModel: input.defaultModel,
              externalConsentGranted: true,
              verifiedAt: Date.now(),
              capabilities: input.capabilities ?? { supportsTools: true, supportsVision: false, supportsReasoning: false, contextWindow: 128000 },
            };
            if (existingIdx >= 0) sudexProviders[existingIdx] = savedProvider;
            else sudexProviders.push(savedProvider);
            return JSON.parse(JSON.stringify(savedProvider));
          }
          if (command === "sudex_test_provider") {
            return { ok: true, providerId: args.providerId, latencyMs: 12, message: "连接成功（HTTP 200）", verifiedAt: Date.now() };
          }
          if (command === "sudex_grant_external_destination") {
            const p = sudexProviders.find(item => item.id === args.providerId);
            if (!p) throw new Error("未找到服务商");
            p.externalConsentGranted = true;
            return JSON.parse(JSON.stringify(p));
          }
          if (command === "sudex_list_threads") {
            return [...sudexThreads.values()]
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map(summaryOf);
          }
          if (command === "sudex_history_overview") {
            const list = [...sudexThreads.values()]
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map(summaryOf);
            return { groups: list.length ? [{ bucket: "today", label: "今天", threads: list }] : [] };
          }
          if (command === "sudex_search_history") {
            const kw = String(args.query ?? "").trim();
            if (!kw) return { query: "", matchStrategy: "none", hits: [] };
            const hits: Array<Record<string, any>> = [];
            for (const thread of sudexThreads.values()) {
              for (const item of thread.items) {
                const text = item.kind === "userMessage" || item.kind === "assistantMessage" ? item.text : "";
                if (text && text.includes(kw)) {
                  hits.push({
                    threadId: thread.id,
                    threadTitle: thread.title,
                    itemId: item.id,
                    snippet: text.slice(0, 80),
                    updatedAt: item.createdAt ?? thread.updatedAt,
                  });
                }
              }
            }
            return {
              query: kw,
              matchStrategy: [...kw].length <= 2 ? "substringFallback" : "fts5",
              hits,
            };
          }
          if (command === "sudex_create_thread") {
            const input = args.input ?? {};
            const provider = sudexProviders.find(p => p.id === input.providerId) ?? sudexProviders[0];
            const id = nextSudexId("thread");
            const now = Date.now();
            const thread = {
              id,
              title: input.title || "新对话",
              scopeLabel: input.scopeLabel ?? null,
              activeProviderId: provider.id,
              activeModelId: input.modelId || provider.defaultModel,
              pendingModelSwitch: null,
              hasLocalHistory: false,
              turns: [],
              items: [],
              updatedAt: now,
            };
            sudexThreads.set(id, thread);
            return snapshotOf(thread);
          }
          if (command === "sudex_open_thread") {
            const thread = sudexThreads.get(args.threadId);
            if (!thread) throw new Error("未找到会话");
            return snapshotOf(thread);
          }
          if (command === "sudex_delete_thread") {
            sudexThreads.delete(args.threadId);
            return null;
          }
          if (command === "sudex_events_after") {
            const afterSeq = Number(args.afterSeq ?? 0);
            const filterThread = args.threadId;
            return sudexEvents.filter(ev => ev.seq > afterSeq && (!filterThread || ev.threadId === filterThread));
          }
          if (command === "sudex_select_model") {
            const { threadId, providerId, modelId } = args.input;
            const thread = sudexThreads.get(threadId);
            if (!thread) throw new Error("未找到会话");
            const fromLabel = modelLabelOf(thread.activeProviderId, thread.activeModelId);
            const toLabel = modelLabelOf(providerId, modelId);
            thread.activeProviderId = providerId;
            thread.activeModelId = modelId;
            thread.updatedAt = Date.now();
            const switchItem = {
              kind: "modelSwitch",
              id: nextSudexId("item"),
              turnId: null,
              fromLabel,
              toLabel,
              note: `已切换至 ${toLabel}`,
              createdAt: Date.now(),
            };
            thread.items.push(switchItem);
            emitSudex(thread.id, { type: "itemUpserted", item: switchItem });
            return {
              appliedImmediately: true,
              note: `已切换至 ${toLabel}`,
              snapshot: snapshotOf(thread),
            };
          }
          if (command === "sudex_interrupt_turn") {
            const thread = sudexThreads.get(args.threadId);
            if (!thread) throw new Error("未找到会话");
            for (const turn of thread.turns) {
              if (turn.status === "running") {
                turn.status = "cancelled";
                turn.finishedAt = Date.now();
                emitSudex(thread.id, { type: "turnUpdated", turn });
              }
            }
            return snapshotOf(thread);
          }
          if (command === "sudex_respond_approval") {
            const { threadId, approvalId, decision } = args.input;
            const thread = sudexThreads.get(threadId);
            if (!thread) throw new Error("未找到会话");
            const approvalItem = thread.items.find(
              (it: any) => it.kind === "approval" && it.approvalId === approvalId,
            );
            if (approvalItem) {
              approvalItem.decision = decision;
              emitSudex(threadId, { type: "itemUpserted", item: { ...approvalItem } });
            }
            const resolver = pendingApprovals.get(approvalId);
            if (resolver) {
              pendingApprovals.delete(approvalId);
              setTimeout(() => resolver(decision), 5);
            }
            return snapshotOf(thread);
          }
          if (command === "sudex_start_turn") {
            const { threadId, clientCommandId, text, contextLabel } = args.input;
            const thread = sudexThreads.get(threadId);
            if (!thread) throw new Error("未找到会话");
            const now = Date.now();
            if (thread.title === "新对话") {
              thread.title = String(text).trim().slice(0, 24) || "新对话";
            }
            const turn = {
              id: nextSudexId("turn"),
              threadId,
              clientCommandId,
              providerId: thread.activeProviderId,
              modelId: thread.activeModelId,
              status: "running",
              error: null,
              startedAt: now,
              finishedAt: null,
            };
            thread.turns.push(turn);
            const activeSess = Array.isArray(syncedWorkbench.sessions) && syncedWorkbench.activeSessionId
              ? syncedWorkbench.sessions.find((s: any) => s.sessionId === syncedWorkbench.activeSessionId) ?? null
              : null;
            const targetHost = typeof contextLabel === "string" && contextLabel.startsWith("@")
              ? contextLabel.slice(1).trim()
              : "";
            const canAttachTail =
              Boolean(targetHost) &&
              Boolean(syncedWorkbench.contextAttached) &&
              Boolean(activeSess) &&
              activeSess.status === "connected" &&
              (activeSess.attempt ?? 0) >= 0 &&
              (activeSess.hostName === targetHost || targetHost === "工作台");
            const attachedTail = canAttachTail ? (activeSess?.recentTail ?? null) : null;
            const turnLog: Record<string, any> = {
              threadId,
              turnId: turn.id,
              providerId: turn.providerId,
              modelId: turn.modelId,
              text,
              contextLabel: contextLabel ?? null,
              attachedTerminalTail: attachedTail,
              toolObservedTail: null,
            };
            sudexTurns.push(turnLog);

            const userItem = {
              kind: "userMessage",
              id: nextSudexId("item"),
              turnId: turn.id,
              text,
              contextLabel: contextLabel ?? null,
              createdAt: now,
            };
            const assistantItem = {
              kind: "assistantMessage",
              id: nextSudexId("item"),
              turnId: turn.id,
              text: "",
              providerId: turn.providerId,
              modelId: turn.modelId,
              streaming: true,
              interrupted: false,
              createdAt: now + 1,
            };
            thread.items.push(userItem, assistantItem);
            thread.updatedAt = now;
            emitSudex(threadId, { type: "turnUpdated", turn: { ...turn } });
            emitSudex(threadId, { type: "itemUpserted", item: { ...userItem } });
            emitSudex(threadId, { type: "itemUpserted", item: { ...assistantItem } });

            setTimeout(() => {
              void (async () => {
                const promptStr = String(text);
                if (promptStr.includes("只读观察终端")) {
                  const targetSessionId = activeSess?.sessionId ?? "";
                  const reqId = nextSudexId("tail-req");
                  const tailPromise = new Promise<Record<string, any>>(resolve => {
                    pendingTailResolvers.set(reqId, resolve);
                    setTimeout(() => {
                      if (pendingTailResolvers.has(reqId)) {
                        pendingTailResolvers.delete(reqId);
                        resolve({ recentTail: null });
                      }
                    }, 1500);
                  });
                  emitTauriEvent("sudex://request-terminal-tail", {
                    requestId: reqId,
                    sessionId: targetSessionId,
                    attempt: activeSess?.attempt ?? 0,
                    epoch: activeSess?.epoch ?? null,
                    paneId: activeSess?.paneId ?? null,
                    maxLines: 50,
                  });
                  const liveResp = await tailPromise;
                  const tailText = liveResp.recentTail ?? null;
                  turnLog.toolObservedTail = tailText;
                  const readAction = {
                    kind: "action",
                    id: nextSudexId("item"),
                    turnId: turn.id,
                    assistantItemId: assistantItem.id,
                    toolCallId: nextSudexId("tc"),
                    toolName: "suterm_terminal_read",
                    verb: "读取终端输出",
                    targetLabel: activeSess?.hostName ?? "当前终端",
                    detail: "已只读读取最新屏幕尾部",
                    outputText: tailText ?? "",
                    state: "succeeded",
                    operationId: null,
                    artifactRef: null,
                    createdAt: Date.now(),
                  };
                  thread.items.push(readAction);
                  emitSudex(threadId, { type: "itemUpserted", item: readAction });

                  const finalText = `已通过只读工具观察终端：${tailText ? "成功定位输出摘录" : "空输出"}`;
                  assistantItem.text = finalText;
                  assistantItem.streaming = false;
                  emitSudex(threadId, { type: "assistantDelta", turnId: turn.id, itemId: assistantItem.id, delta: finalText, text: finalText });
                  emitSudex(threadId, { type: "itemUpserted", item: { ...assistantItem } });
                  turn.status = "completed";
                  turn.finishedAt = Date.now();
                  emitSudex(threadId, { type: "turnUpdated", turn: { ...turn } });
                  return;
                }

                if (promptStr.includes("SFTP上传") || promptStr.includes("SFTP下载")) {
                  const isDownload = promptStr.includes("SFTP下载");
                  const actionItem: Record<string, any> = {
                    kind: "action",
                    id: nextSudexId("item"),
                    turnId: turn.id,
                    assistantItemId: assistantItem.id,
                    toolCallId: nextSudexId("tc"),
                    toolName: isDownload ? "suterm_sftp_download" : "suterm_sftp_upload",
                    verb: isDownload ? "下载远端文件" : "上传本地文件",
                    targetLabel: isDownload
                      ? "助手测试主机:/opt/releases/remote-log.txt → 本地受权目录"
                      : "release.tar.gz → 助手测试主机:/opt/releases",
                    detail: "等待用户确认传输计划",
                    outputText: null,
                    state: "awaitingApproval",
                    operationId: null,
                    artifactRef: null,
                    createdAt: Date.now(),
                  };
                  const approvalId = nextSudexId("approval");
                  const approvalItem: Record<string, any> = {
                    kind: "approval",
                    id: nextSudexId("item"),
                    turnId: turn.id,
                    approvalId,
                    title: isDownload
                      ? "从 助手测试主机 下载 1 项至本地受权目录"
                      : "上传 1 个文件至 助手测试主机:/opt/releases",
                    scopeLabel: "SFTP 受权传输队列 (rev=1)",
                    steps: [
                      isDownload
                        ? "远端源路径：/opt/releases/remote-log.txt"
                        : "本地受权文件：release.tar.gz (16 B)",
                      "同名文件不会覆盖，提交至 SuTerm 原生 SFTP 队列执行",
                    ],
                    planDigest: "digest-sftp-fixture-1",
                    decision: null,
                    cancelled: false,
                    createdAt: Date.now() + 1,
                  };
                  thread.items.push(actionItem, approvalItem);
                  emitSudex(threadId, { type: "itemUpserted", item: { ...actionItem } });
                  emitSudex(threadId, { type: "itemUpserted", item: { ...approvalItem } });

                  const decision = await new Promise<string>(resolve => {
                    pendingApprovals.set(approvalId, resolve);
                  });

                  if (decision === "reject") {
                    actionItem.state = "cancelled";
                    actionItem.detail = "用户已拒绝本次传输";
                    emitSudex(threadId, { type: "itemUpserted", item: { ...actionItem } });
                    assistantItem.text = "已按您的决定取消 SFTP 传输。";
                    assistantItem.streaming = false;
                    emitSudex(threadId, { type: "itemUpserted", item: { ...assistantItem } });
                    turn.status = "completed";
                    turn.finishedAt = Date.now();
                    emitSudex(threadId, { type: "turnUpdated", turn: { ...turn } });
                    return;
                  }

                  const opId = nextSudexId("sftp-op");
                  actionItem.operationId = opId;
                  actionItem.state = "queued";
                  actionItem.detail = "已排入 SuTerm SFTP 队列，等待传输完成";
                  actionItem.outputText = "已提交至 SuTerm SFTP 传输队列，task_ids=[task-fixture-1]";
                  emitSudex(threadId, { type: "itemUpserted", item: { ...actionItem } });

                  const reply = isDownload
                    ? "下载批次已排入 SuTerm SFTP 受权队列。"
                    : "上传文件已排入 SuTerm SFTP 受权队列。";
                  assistantItem.text = reply;
                  assistantItem.streaming = false;
                  emitSudex(threadId, { type: "assistantDelta", turnId: turn.id, itemId: assistantItem.id, delta: reply, text: reply });
                  emitSudex(threadId, { type: "itemUpserted", item: { ...assistantItem } });
                  turn.status = "completed";
                  turn.finishedAt = Date.now();
                  emitSudex(threadId, { type: "turnUpdated", turn: { ...turn } });

                  setTimeout(() => {
                    actionItem.state = "succeeded";
                    actionItem.detail = "已完成 SFTP 传输 (1/1)";
                    emitSudex(threadId, { type: "itemUpserted", item: { ...actionItem } });
                  }, 120);
                  return;
                }

                const modelDisplay = modelLabelOf(turn.providerId, turn.modelId);
                const replyText = promptStr.includes("排查证书")
                  ? `[${modelDisplay}] 网关证书链正常，未发现死锁异常。`
                  : `[${modelDisplay}] 回复：${promptStr}${attachedTail ? "（已含终端上下文）" : "（无终端上下文）"}`;
                assistantItem.text = replyText;
                assistantItem.streaming = false;
                emitSudex(threadId, { type: "assistantDelta", turnId: turn.id, itemId: assistantItem.id, delta: replyText, text: replyText });
                emitSudex(threadId, { type: "itemUpserted", item: { ...assistantItem } });
                turn.status = "completed";
                turn.finishedAt = Date.now();
                emitSudex(threadId, { type: "turnUpdated", turn: { ...turn } });
              })();
            }, 10);

            return {
              status: "started",
              turn: { ...turn },
              snapshot: snapshotOf(thread),
            };
          }
          return null;
        },
      },
      __sshTest: {
        calls, emit, output, controls, sudexTurns,
        dispatchEvent: (handler: number, payload: unknown) => callbacks.get(handler)?.({ payload }),
        releaseConnect: (sessionId: string) => pendingConnects.get(sessionId)?.(),
        releaseWrite: (sessionId: string) => pendingWrites.get(sessionId)?.(),
      },
    });
  }, { autoConnect, configHosts });
}

export async function sshCalls(page: Page, command?: string): Promise<SshCall[]> {
  return page.evaluate((command) => {
    const calls = (window as any).__sshTest.calls;
    return command ? calls.filter((call: SshCall) => call.command === command) : calls;
  }, command);
}

export async function activeBackendId(page: Page) {
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).length).toBeGreaterThan(0);
  const calls = await sshCalls(page, "ssh_connect");
  return calls.at(-1)!.args.sessionId as string;
}

export async function emitSsh(page: Page, sessionId: string, event: unknown) {
  await page.evaluate(({ sessionId, event }) => (window as any).__sshTest.emit(sessionId, event), { sessionId, event });
}

export async function outputSsh(page: Page, sessionId: string, text: string) {
  await page.evaluate(({ sessionId, text }) => (window as any).__sshTest.output(sessionId, text), { sessionId, text });
}

export async function setConnectionPanelOpen(page: Page, open: boolean) {
  const toggle = page.getByRole("button", { name: "主机", exact: true });
  await expect(toggle).toBeVisible();
  if (await toggle.getAttribute("aria-expanded") !== String(open)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", String(open));
}

export async function chooseHostScope(page: Page, name: "全部" | "已打开" | "最近") {
  await page.getByRole("button", { name: "筛选主机", exact: true }).click();
  await page.getByRole("group", { name: "主机范围" }).getByRole("button", { name, exact: true }).click();
}

export function hostRowConnect(row: Locator) {
  return row.getByRole("button", { name: /^(打开|切换到|在右侧打开) /u });
}

export async function chooseHostRowAction(page: Page, host: string, name: string) {
  await setConnectionPanelOpen(page, true);
  await hostRowConnect(page.getByRole("article", { name: host, exact: true })).click({ button: "right" });
  await page.getByRole("menuitem", { name, exact: true }).click();
}

export async function chooseApplicationAction(page: Page, name: string) {
  const tool = name.replace(/ · \d+$/u, "");
  if (["文件", "Linux 主机监控", "端口转发"].includes(tool)) {
    await page.getByRole("navigation", { name: "活动栏" }).getByRole("button", { name: tool, exact: true }).click();
    return;
  }
  if (tool === "主机诊断") {
    await setConnectionPanelOpen(page, true);
    await hostRowConnect(page.getByRole("article").first()).click({ button: "right" });
    await page.getByRole("menuitem", { name: "编辑主机", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "主机诊断", exact: true }).click();
    return;
  }
  const center = page.getByRole("dialog", { name: "应用设置", exact: true });
  if (!await center.isVisible()) await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const section = name === "SSH 设置" ? "SSH 与主机" : name === "使用帮助" ? "帮助" : "终端外观";
  await center.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: section, exact: true }).click();
  if (name === "使用帮助") await center.getByRole("button", { name, exact: true }).click();
}

export async function chooseTerminalAction(page: Page, name: string) {
  const tab = page.locator('.session-tab-trigger[aria-pressed="true"]');
  if (["另开会话", "左右分屏", "上下分屏", "重连", "关闭标签"].includes(name)) {
    await tab.click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
    return;
  }
  await tab.press("Alt+F10");
  const palette = page.getByRole("dialog", { name: "终端命令", exact: true });
  await palette.getByRole("combobox", { name: "搜索终端命令" }).fill(name);
  await palette.getByRole("option", { name, exact: true }).click();
}

export async function terminalShortcut(page: Page, key: string) {
  const input = page.locator('.session-pane[data-primary="true"] textarea.xterm-helper-textarea');
  await input.focus();
  await input.press(key);
}

export async function readWorkspaceAfterConflict(page: Page, raw: string) {
  await chooseApplicationAction(page, "终端设置");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  const fontSize = settings.getByLabel("默认字号", { exact: true });
  const nextFontSize = await fontSize.inputValue() === "14" ? "15" : "14";
  await page.evaluate(raw => localStorage.setItem("suterm.workspace.v1", raw), raw);
  await fontSize.fill(nextFontSize);
  await settings.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await expect(settings).toBeVisible();
  await expect(fontSize).toHaveValue(nextFontSize);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("suterm.workspace.v1"))).toBe(raw);
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "重新读取工作区", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "重新读取工作区", exact: true });
  await confirmation.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(confirmation).not.toBeVisible();
}

export async function expectTabInsideStrip(page: Page, button: Locator) {
  const tab = page.locator(".session-tab").filter({ has: button });
  await expect.poll(() => tab.evaluate(element => {
    const strip = element.closest(".session-tabs")!;
    const stripBox = strip.getBoundingClientRect();
    const left = stripBox.left + strip.clientLeft;
    const top = stripBox.top + strip.clientTop;
    const right = left + strip.clientWidth;
    const bottom = top + strip.clientHeight;
    const tabBox = element.getBoundingClientRect();
    const close = element.querySelector<HTMLButtonElement>(".session-tab-close button")!;
    const closeBox = close.getBoundingClientRect();
    const inside = (box: DOMRect) => box.left >= left - 1 && box.right <= right + 1
      && box.top >= top - 1 && box.bottom <= bottom + 1;
    return {
      tabInside: inside(tabBox),
      closeInside: inside(closeBox),
      closeHit: close.contains(document.elementFromPoint(closeBox.left + closeBox.width / 2, closeBox.top + closeBox.height / 2)),
    };
  })).toEqual({ tabInside: true, closeInside: true, closeHit: true });
}

export async function fillSavedCommand(page: Page, name = "查看目录") {
  const dialog = page.getByRole("dialog", { name: "命令", exact: true });
  await dialog.getByRole("button", { name, exact: true }).click();
  await dialog.getByRole("button", { name: "填入终端", exact: true }).click();
}
