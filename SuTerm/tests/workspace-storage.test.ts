import assert from "node:assert/strict";
import test from "node:test";
import {
  createWorkspaceDocument,
  defaultTerminalSettings,
  isTerminalSettings,
  MAX_RECENT_HOSTS,
  parseWorkspaceStorage,
  readSidebarPreference,
  readWorkspaceStorage,
  workspaceStorageKey,
  writeWorkspaceStorage,
  type WorkspaceDocument,
  type WorkspaceStorageAccess,
} from "../src/workspace-storage.ts";
import {
  createWorkspace,
  MAX_WORKSPACE_TABS,
  openWorkspaceTab,
  resizeWorkspaceSplit,
  splitWorkspacePane,
} from "../src/workspace.ts";

function document(): WorkspaceDocument {
  let workspace = openWorkspaceTab(createWorkspace(), "tab-a", { id: "pane-a", sessionId: "session-a", number: 1 });
  workspace = splitWorkspacePane(workspace, "session-a", { id: "pane-b", sessionId: "session-b", number: 2 }, "split-ab", "vertical");
  workspace = resizeWorkspaceSplit(workspace, "split-ab", 0.37);
  return createWorkspaceDocument(workspace, [
    { sessionId: "session-a", host: { id: "host-a", name: "主机 A" }, fontSize: 17 },
    { sessionId: "session-b", host: { id: "ssh-config:cluster", name: "cluster" }, fontSize: 14 },
  ], ["ssh-config:cluster", "host-a"], { fontSize: 16, lineHeight: 1.4, scrollback: 5000 }, { connectionsOpen: false, commandsOpen: true });
}

function memory(initial: string | null = null) {
  const values = new Map<string, string>();
  if (initial !== null) values.set(workspaceStorageKey, initial);
  let writes = 0;
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); writes++; },
  };
  const access: WorkspaceStorageAccess = { getStorage: () => storage, withLock: async action => action() };
  return { values, storage, access, writes: () => writes };
}

test("temporary panes disappear from archives while a local shell keeps its layout identity", () => {
  let workspace = openWorkspaceTab(createWorkspace(), "tab", { id: "local", sessionId: "local-id", number: 1 });
  workspace = splitWorkspacePane(workspace, "local-id", { id: "temporary", sessionId: "secret-id", number: 1 }, "branch", "horizontal");
  const archived = createWorkspaceDocument(workspace, [
    { sessionId: "local-id", source: "local-powershell", host: { id: "local:powershell", name: "PowerShell" }, fontSize: 16 },
    { sessionId: "secret-id", source: "temporary-ssh", host: { id: "secret-target", name: "user@private.example" }, fontSize: 15 },
  ], ["secret-target", "local:powershell", "saved"], defaultTerminalSettings, { connectionsOpen: true, commandsOpen: false });
  assert.deepEqual(archived.sessions, [{ kind: "local-powershell", sessionId: "local-id", fontSize: 16 }]);
  assert.deepEqual(archived.workspace.tabs[0].root, { type: "pane", pane: { id: "local", sessionId: "local-id", number: 1 } });
  assert.equal(archived.workspace.tabs[0].activePaneId, "local");
  assert.deepEqual(archived.recentHostIds, ["saved"]);
  const raw = JSON.stringify(archived);
  assert.doesNotMatch(raw, /secret|private\.example/);
  assert.equal(parseWorkspaceStorage(raw).status, "ready");
});

test("a sidebar choice is independent of the original workspace preferences schema", () => {
  assert.equal(readSidebarPreference(() => null), undefined);
  assert.equal(readSidebarPreference(() => "closed"), null);
  assert.equal(readSidebarPreference(() => "background"), "hosts");
  assert.equal(readSidebarPreference(() => "hosts"), "hosts");
  assert.equal(readSidebarPreference(() => "unknown"), undefined);
  assert.equal(readSidebarPreference(() => { throw new Error("unavailable"); }), undefined);
  assert.deepEqual(Object.keys(document().preferences).sort(), ["commandsOpen", "connectionsOpen"]);
});

test("a saved SSH session retains its local launcher alongside existing sessions", () => {
  const original = document();
  const archived = createWorkspaceDocument(original.workspace, [
    { sessionId: "session-a", host: { id: "host-a", name: "主机 A" }, fontSize: 17, localShell: "gitBash" },
    { sessionId: "session-b", host: { id: "ssh-config:cluster", name: "cluster" }, fontSize: 14 },
  ], original.recentHostIds, original.terminalSettings, original.preferences);
  assert.deepEqual(parseWorkspaceStorage(JSON.stringify(archived)).document.sessions, archived.sessions);
  assert.equal(parseWorkspaceStorage(JSON.stringify(archived).replace('"gitBash"', '"cmd.exe"')).status, "invalid");
  assert.equal(parseWorkspaceStorage(JSON.stringify(original)).status, "ready");
});

test("empty storage has safe defaults and reading does not write", () => {
  const fixture = memory();
  const snapshot = readWorkspaceStorage(fixture.access);
  assert.equal(snapshot.status, "missing");
  assert.deepEqual(snapshot.document.workspace, createWorkspace());
  assert.deepEqual(snapshot.document.terminalSettings, defaultTerminalSettings);
  assert.deepEqual(snapshot.document.preferences, { connectionsOpen: true, commandsOpen: false });
  assert.deepEqual(snapshot.document.sessions, []);
  assert.equal(fixture.writes(), 0);
  snapshot.document.terminalSettings.fontSize = 24;
  assert.equal(readWorkspaceStorage(fixture.access).document.terminalSettings.fontSize, 14);
});

test("nested layout round trip retains ratios, focus, references and independent settings", async () => {
  const fixture = memory();
  const expected = document();
  const result = await writeWorkspaceStorage(expected, null, fixture.access);
  assert.equal(result.ok, true);
  const snapshot = readWorkspaceStorage(fixture.access);
  assert.equal(snapshot.status, "ready");
  assert.deepEqual(snapshot.document, expected);
  assert.equal(snapshot.document.workspace.tabs[0].root.type, "split");
  assert.equal(snapshot.document.workspace.tabs[0].activePaneId, "pane-b");
  assert.equal(snapshot.document.sessions[0].fontSize, 17);
  assert.equal(snapshot.document.terminalSettings.fontSize, 16);
  assert.equal(fixture.writes(), 1);
  assert.equal((await writeWorkspaceStorage(expected, snapshot.raw, fixture.access)).ok, true);
  assert.equal(fixture.writes(), 1);
});

test("early v1 terminal settings default to follow while preserving the source bytes for safe writes", async () => {
  const legacy = document();
  delete legacy.terminalSettings.colorScheme;
  const raw = JSON.stringify(legacy, null, 2);
  const fixture = memory(raw);
  const snapshot = readWorkspaceStorage(fixture.access);
  assert.equal(snapshot.status, "ready");
  assert.equal(snapshot.raw, raw);
  assert.deepEqual(snapshot.document.terminalSettings, { ...legacy.terminalSettings, colorScheme: "follow" });
  assert.equal(fixture.writes(), 0);
  assert.equal(fixture.storage.getItem(workspaceStorageKey), raw);

  snapshot.document.terminalSettings.colorScheme = "light";
  assert.equal((await writeWorkspaceStorage(snapshot.document, raw, fixture.access)).ok, true);
  assert.equal(readWorkspaceStorage(fixture.access).document.terminalSettings.colorScheme, "light");
  assert.equal(fixture.writes(), 1);
});

test("terminal color preferences round trip and invalid choices retain the original archive", async () => {
  for (const colorScheme of ["follow", "light", "dark"] as const) {
    const value = document();
    value.terminalSettings.colorScheme = colorScheme;
    const fixture = memory();
    assert.equal(isTerminalSettings(value.terminalSettings), true);
    assert.equal((await writeWorkspaceStorage(value, null, fixture.access)).ok, true);
    assert.equal(readWorkspaceStorage(fixture.access).document.terminalSettings.colorScheme, colorScheme);
  }
  for (const colorScheme of ["auto", "system", "", null, true, 1]) {
    const value = { ...document(), terminalSettings: { ...defaultTerminalSettings, colorScheme } };
    const raw = JSON.stringify(value);
    assert.equal(isTerminalSettings(value.terminalSettings), false);
    const parsed = parseWorkspaceStorage(raw);
    assert.equal(parsed.status, "invalid");
    assert.equal(parsed.raw, raw);
  }
});

test("the model tab limit stays writable and rejects the next tab before storage becomes invalid", async () => {
  let workspace = createWorkspace();
  for (let index = 0; index < MAX_WORKSPACE_TABS; index++) {
    workspace = openWorkspaceTab(workspace, `tab-${index}`, { id: `pane-${index}`, sessionId: `session-${index}`, number: 1 });
  }
  assert.equal(openWorkspaceTab(workspace, "tab-extra", { id: "pane-extra", sessionId: "session-extra", number: 1 }), workspace);
  const sessions = workspace.tabs.map(tab => {
    assert.equal(tab.root.type, "pane");
    if (tab.root.type !== "pane") throw new Error("Expected a single pane");
    return { sessionId: tab.root.pane.sessionId, host: { id: "host", name: "host" }, fontSize: 14 };
  });
  const value = createWorkspaceDocument(workspace, sessions, [], defaultTerminalSettings, { connectionsOpen: true, commandsOpen: false });
  const fixture = memory();
  assert.equal((await writeWorkspaceStorage(value, null, fixture.access)).ok, true);
  assert.equal(readWorkspaceStorage(fixture.access).document.workspace.tabs.length, MAX_WORKSPACE_TABS);
});

test("legacy host references are preserved while only the workspace display name is normalized", () => {
  const workspace = openWorkspaceTab(createWorkspace(), "tab", { id: "pane", sessionId: "session", number: 1 });
  const host = { id: "legacy\nhost", name: "old\nname" + "x".repeat(300) };
  const value = createWorkspaceDocument(workspace, [{ sessionId: "session", host, fontSize: 14 }], [host.id], defaultTerminalSettings, { connectionsOpen: true, commandsOpen: false });
  assert.equal(parseWorkspaceStorage(JSON.stringify(value)).status, "ready");
  assert.equal(value.sessions[0].hostId, host.id);
  assert.equal(value.sessions[0].hostName.length, 256);
  assert.ok(!value.sessions[0].hostName.includes("\n"));
  assert.equal(host.name.length, 308);
});

test("document builder selects only host identity and never retains credentials or output", () => {
  const workspace = document().workspace;
  const session = {
    sessionId: "session-a", fontSize: 14,
    host: { id: "host-a", name: "主机 A", address: "private.internal", keyPath: "C:/secret/key", user: "admin" },
    commonKeyPath: "C:/common/key", password: "secret", output: "private output", backendId: "live-attempt",
  };
  const result = createWorkspaceDocument(workspace, [session], [], defaultTerminalSettings, { connectionsOpen: true, commandsOpen: false });
  assert.deepEqual(result.sessions[0], { sessionId: "session-a", hostId: "host-a", hostName: "主机 A", fontSize: 14 });
  const raw = JSON.stringify(result);
  for (const privateValue of ["private.internal", "C:/secret/key", "C:/common/key", "secret", "private output", "live-attempt", "admin"]) {
    assert.ok(!raw.includes(privateValue));
  }
  session.host.name = "changed";
  assert.equal(result.sessions[0].hostName, "主机 A");
});

test("recent host references are ordered, deduplicated and bounded separately from open sessions", () => {
  const recent = ["old-closed", "old-closed", ...Array.from({ length: 30 }, (_, index) => `host-${index}`)];
  const result = createWorkspaceDocument(createWorkspace(), [], recent, defaultTerminalSettings, { connectionsOpen: true, commandsOpen: false });
  assert.equal(result.recentHostIds.length, MAX_RECENT_HOSTS);
  assert.deepEqual(result.recentHostIds.slice(0, 3), ["old-closed", "host-0", "host-1"]);
  assert.equal(parseWorkspaceStorage(JSON.stringify(result)).status, "ready");
});

test("corrupt and future formats keep exact original bytes and cannot be overwritten", async () => {
  for (const raw of [" {broken", JSON.stringify({ ...document(), version: 2 }), "[]", "null"]) {
    const fixture = memory(raw);
    const snapshot = readWorkspaceStorage(fixture.access);
    assert.equal(snapshot.status, "invalid");
    assert.equal(snapshot.raw, raw);
    assert.deepEqual(snapshot.document.workspace.tabs, []);
    const result = await writeWorkspaceStorage(document(), raw, fixture.access);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "invalid");
    assert.equal(fixture.storage.getItem(workspaceStorageKey), raw);
    assert.equal(fixture.writes(), 0);
  }
});

test("invalid tree ownership, missing references and stale active focus are rejected", () => {
  const mutations: ((value: any) => void)[] = [
    value => value.workspace.tabs.push(structuredClone(value.workspace.tabs[0])),
    value => value.workspace.tabs[0].root.children[1].pane.id = "pane-a",
    value => value.workspace.tabs[0].root.children[1].pane.sessionId = "session-a",
    value => value.workspace.tabs[0].root.id = "tab-a",
    value => value.workspace.tabs[0].activePaneId = "missing-pane",
    value => value.workspace.activeTabId = "missing-tab",
    value => value.sessions.pop(),
    value => value.sessions.push({ ...value.sessions[0] }),
    value => value.sessions[0].sessionId = "missing-session",
    value => value.workspace.tabs[0].root.children.pop(),
    value => value.workspace.tabs[0].root.direction = "diagonal",
    value => value.workspace.tabs[0].root.ratio = -0.1,
    value => value.workspace.tabs[0].root.ratio = 1.1,
    value => value.workspace.tabs[0].root.children[0].pane.number = 0,
  ];
  for (const mutate of mutations) {
    const value = document();
    mutate(value);
    assert.equal(parseWorkspaceStorage(JSON.stringify(value)).status, "invalid", String(mutate));
  }
});

test("settings validate useful ranges and reject non-finite, fractional and unexpected fields", () => {
  assert.equal(isTerminalSettings(defaultTerminalSettings), true);
  assert.equal(isTerminalSettings({ fontSize: 10, lineHeight: 1, scrollback: 100 }), true);
  assert.equal(isTerminalSettings({ fontSize: 24, lineHeight: 2, scrollback: 100_000 }), true);
  for (const fields of [
    { fontSize: 9 }, { fontSize: 25 }, { fontSize: 14.5 }, { lineHeight: NaN }, { lineHeight: Infinity },
    { lineHeight: 0.9 }, { lineHeight: 2.1 }, { scrollback: 99 }, { scrollback: 100_001 }, { scrollback: 3000.5 }, { address: "private" },
  ]) assert.equal(isTerminalSettings({ ...defaultTerminalSettings, ...fields }), false);
  const value = document();
  value.sessions[0].fontSize = 25;
  assert.equal(parseWorkspaceStorage(JSON.stringify(value)).status, "invalid");
});

test("unexpected connection fields and invalid recent or UI state cannot enter the stored schema", () => {
  const mutations: ((value: any) => void)[] = [
    value => value.sessions[0].address = "private.internal",
    value => value.workspace.tabs[0].root.children[0].pane.password = "secret",
    value => value.preferences.connectionsOpen = "true",
    value => delete value.preferences.commandsOpen,
    value => value.recentHostIds.push(value.recentHostIds[0]),
    value => value.recentHostIds = Array.from({ length: MAX_RECENT_HOSTS + 1 }, (_, index) => `host-${index}`),
    value => value.sessions[0].hostId = "",
    value => value.sessions[0].hostName = "invalid\nname",
    value => value.workspace.tabs[0].id = "a".repeat(129),
  ];
  for (const mutate of mutations) {
    const value = document();
    mutate(value);
    assert.equal(parseWorkspaceStorage(JSON.stringify(value)).status, "invalid", String(mutate));
  }
});

test("oversized and excessively deep layouts are rejected without writes", () => {
  assert.equal(parseWorkspaceStorage(" ".repeat(1_000_001)).status, "invalid");
  const value: any = document();
  let root = value.workspace.tabs[0].root;
  for (let index = 0; index < 21; index++) root = { type: "split", id: `deep-${index}`, direction: "horizontal", ratio: 0.5, children: [root, { type: "pane", pane: { id: `p-${index}`, sessionId: `s-${index}`, number: 1 } }] };
  value.workspace.tabs[0].root = root;
  assert.equal(parseWorkspaceStorage(JSON.stringify(value)).status, "invalid");
});

test("stale source text and external deletion preserve the other window's snapshot", async () => {
  const raw = JSON.stringify(document());
  const fixture = memory(raw);
  const changed = document();
  changed.preferences.connectionsOpen = true;
  const changedRaw = JSON.stringify(changed);
  fixture.values.set(workspaceStorageKey, changedRaw);
  const result = await writeWorkspaceStorage(document(), raw, fixture.access);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "conflict");
  assert.equal(fixture.storage.getItem(workspaceStorageKey), changedRaw);
  fixture.values.delete(workspaceStorageKey);
  const deleted = await writeWorkspaceStorage(document(), changedRaw, fixture.access);
  assert.equal(deleted.ok, false);
  if (!deleted.ok) assert.equal(deleted.reason, "conflict");
  assert.equal(fixture.storage.getItem(workspaceStorageKey), null);
  assert.equal(fixture.writes(), 0);
});

test("storage getters and quota errors preserve current data and return actionable failures", async () => {
  const denied: WorkspaceStorageAccess = { getStorage: () => { throw new Error("denied"); }, withLock: async action => action() };
  assert.equal(readWorkspaceStorage(denied).status, "unavailable");
  const unreadable = await writeWorkspaceStorage(document(), null, denied);
  assert.equal(unreadable.ok, false);
  if (!unreadable.ok) assert.equal(unreadable.reason, "unavailable");
  const fixture = memory();
  fixture.storage.setItem = () => { throw new Error("quota exceeded"); };
  const failed = await writeWorkspaceStorage(document(), null, fixture.access);
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.equal(failed.reason, "write");
  assert.equal(fixture.storage.getItem(workspaceStorageKey), null);
});

test("writes acquire the shared lock before checking the latest source and reject invalid outgoing documents", async () => {
  const fixture = memory();
  let acquired = false;
  fixture.access.withLock = async action => {
    acquired = true;
    fixture.values.set(workspaceStorageKey, JSON.stringify(document()));
    return action();
  };
  const stale = await writeWorkspaceStorage(document(), null, fixture.access);
  assert.equal(acquired, true);
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.reason, "conflict");
  const invalid: any = document();
  invalid.workspace.activeTabId = "absent";
  const fresh = memory();
  const result = await writeWorkspaceStorage(invalid, null, fresh.access);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "invalid");
  assert.equal(fresh.writes(), 0);
});

test("a rejected lock leaves storage untouched and allows retrying the latest document", async () => {
  const initial = JSON.stringify(document());
  const fixture = memory(initial);
  let rejectNext = true;
  fixture.access.withLock = async action => {
    if (rejectNext) {
      rejectNext = false;
      throw new Error("temporary lock failure");
    }
    return action();
  };
  const changed = document();
  changed.sessions[0].fontSize = 18;
  const failed = await writeWorkspaceStorage(changed, initial, fixture.access);
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.reason, "lock");
    assert.equal(failed.snapshot.raw, initial);
  }
  assert.equal(fixture.storage.getItem(workspaceStorageKey), initial);
  assert.equal(fixture.writes(), 0);

  changed.preferences.connectionsOpen = true;
  assert.equal((await writeWorkspaceStorage(changed, initial, fixture.access)).ok, true);
  assert.deepEqual(readWorkspaceStorage(fixture.access).document, changed);
  assert.equal(fixture.writes(), 1);
});

test("retrying after a rejected lock still checks the original archive for conflicts", async () => {
  const initial = JSON.stringify(document());
  const fixture = memory(initial);
  fixture.access.withLock = async () => { throw new Error("temporary lock failure"); };
  assert.equal((await writeWorkspaceStorage(document(), initial, fixture.access)).ok, false);
  const external = document();
  external.sessions[0].fontSize = 20;
  const externalRaw = JSON.stringify(external);
  fixture.values.set(workspaceStorageKey, externalRaw);
  fixture.access.withLock = async action => action();

  const result = await writeWorkspaceStorage(document(), initial, fixture.access);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "conflict");
  assert.equal(fixture.storage.getItem(workspaceStorageKey), externalRaw);
  assert.equal(fixture.writes(), 0);
});

test("a reset cancels a pending write after the held lock is released", async () => {
  const initial = JSON.stringify(document());
  const fixture = memory(initial);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let currentGeneration = 0;
  const generation = currentGeneration;
  fixture.access.shouldWrite = () => generation === currentGeneration;
  fixture.access.withLock = async action => { await gate; return action(); };
  const changed = document();
  changed.preferences.connectionsOpen = true;
  const pending = writeWorkspaceStorage(changed, initial, fixture.access);
  // Reload adopts the current archive while the old request is still queued.
  currentGeneration++;
  release();
  const result = await pending;
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "cancelled");
  assert.equal(fixture.storage.getItem(workspaceStorageKey), initial);
  assert.equal(fixture.writes(), 0);
});
