import assert from "node:assert/strict";
import test from "node:test";
import { commandHistoryKey } from "../src/command-history.ts";
import { commandPreviewPreferenceKey, commandSortPreferenceKey, commandStorageKey, type SavedCommand } from "../src/command-storage.ts";
import { encryptHostBackup } from "../src/config-backup.ts";
import {
  applyAppRestore,
  collectAppBackup,
  collectAppExternalRefs,
  createFullBackupPayload,
  decryptFullBackup,
  encryptFullBackup,
  previewAppRestore,
  remapPathForHome,
  snapshotAppStorage,
  type FullStorageLike,
  type SshBackupBundle,
} from "../src/full-backup.ts";
import { hostStorageKey, type Host } from "../src/hosts.ts";
import type { ForwardRule } from "../src/port-forward-rules.ts";
import { forwardStorageKey } from "../src/port-forward-storage.ts";
import { sidebarPreferenceKey, workspaceStorageKey } from "../src/workspace-storage.ts";

const passphrase = "full-backup-secure-passphrase-2026";

function memoryStorage(initial: Record<string, string> = {}): FullStorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() { return map.size; },
    key(index: number) { return [...map.keys()][index] ?? null; },
    getItem(key: string) { return map.has(key) ? map.get(key)! : null; },
    setItem(key: string, value: string) { map.set(key, value); },
    removeItem(key: string) { map.delete(key); },
    dump() { return Object.fromEntries(map.entries()); },
  };
}

const sampleHostA: Host = {
  id: "host-prod-a",
  name: "生产服务器 A",
  address: "198.51.100.10",
  port: 2222,
  user: "ops",
  group: "生产/华东",
  tags: ["核心", "Linux"],
  note: "主业务节点",
  auth: "dedicated",
  keyPath: "C:\\Users\\olduser\\.ssh\\id_prod",
  sshAlias: "prod-a",
  configLinked: true,
  routeManaged: true,
};

const sampleHostB: Host = {
  id: "host-jump-b",
  name: "跳板机 B",
  address: "198.51.100.20",
  port: 22,
  user: "bastion",
  group: "基础设施",
  note: "跳板入口",
  auth: "common",
  isJumpHost: true,
};

const sampleCommand: SavedCommand = {
  id: "cmd-restart-app",
  name: "重启业务服务",
  group: "运维",
  description: "安全重载服务",
  template: "sudo systemctl reload myapp",
  pinned: true,
  addedAt: 1734000000000,
  hostIds: ["host-prod-a"],
  hostGroups: ["生产/华东"],
  parameters: [],
};

const sampleForward: ForwardRule = {
  id: "fwd-db",
  name: "数据库本地隧道",
  hostId: "host-prod-a",
  kind: "local",
  localPort: 15432,
  target: "127.0.0.1",
  targetPort: 5432,
  autoStart: true,
  autoReconnect: true,
};

const sampleTrigger = {
  id: "trg-oom",
  name: "OOM 告警",
  pattern: "Out of memory",
  regex: false,
  hostId: "host-prod-a",
  enabled: true,
  action: "program" as const,
  value: "C:\\Tools\\alert.exe",
  arguments: ["--notify"],
  cooldown: 5000,
  maxHits: 10,
};

const sampleSsh: SshBackupBundle = {
  sourceHomePath: "C:\\Users\\olduser",
  customConfigPath: false,
  customKnownHostsPath: false,
  configFiles: [
    {
      relativePath: "config",
      isRoot: true,
      content: "Host prod-a\n  HostName 198.51.100.10\n  User ops\n  Port 2222\n",
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
  ],
  knownHostsFiles: [
    {
      name: "known_hosts",
      content: "[198.51.100.10]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISample\n",
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
  ],
  externalReferences: [
    { kind: "identity-file", path: "~/.ssh/id_prod", source: "SSH config (config)" },
  ],
  warnings: [],
};

function buildSourceStorage() {
  const bookmarkKey = "suterm.sftp.remote-bookmarks.v1:" + JSON.stringify(["host-prod-a", "198.51.100.10", 2222, "ops", "prod-a"]);
  return memoryStorage({
    [hostStorageKey]: JSON.stringify([sampleHostA, sampleHostB, { ...sampleHostB, id: "removed-host", removed: true }]),
    "suterm.ssh.common-key.v1": "C:\\Users\\olduser\\.ssh\\id_common",
    [commandStorageKey]: JSON.stringify({ version: 1, commands: [sampleCommand] }),
    [commandSortPreferenceKey]: "manual",
    [commandPreviewPreferenceKey]: "true",
    [forwardStorageKey]: JSON.stringify({ version: 2, rules: [sampleForward] }),
    "suterm.terminal-triggers.v1": JSON.stringify({ version: 1, rules: [sampleTrigger] }),
    "suterm.encoding.host-prod-a": "gb18030",
    [bookmarkKey]: JSON.stringify([{ path: "/var/log/app", localHint: "D:\\logs" }]),
    [commandHistoryKey]: JSON.stringify({
      version: 1,
      persistentConnections: ["host-prod-a"],
      records: [
        {
          id: "rec-1",
          connectionId: "host-prod-a",
          hostId: "host-prod-a",
          channelId: "ch-1",
          attempt: "1",
          generation: "g-1",
          sequence: 1,
          command: "echo secret-should-not-be-exported",
          cwd: "/root",
          startedAt: Date.now(),
          finishedAt: Date.now(),
          exitCode: 0,
          redacted: false,
        },
      ],
    }),
    [workspaceStorageKey]: JSON.stringify({
      version: 1,
      workspace: { tabs: [], activeTabId: null },
      sessions: [],
      recentHostIds: ["host-prod-a"],
      terminalSettings: { fontSize: 16, lineHeight: 1.4, scrollback: 25000, colorScheme: "dark" },
      preferences: { connectionsOpen: true, commandsOpen: true },
    }),
    [sidebarPreferenceKey]: "commands",
    "suterm.sidebar-width.v1": "320",
    "suterm.host-sort.v1": "name-desc",
    "suterm.paste.confirm-multiline.v1": "true",
    "suterm-theme-v2": JSON.stringify({ preset: "botanical", mode: "light" }),
    "mono-theme": "light",
  });
}

test("full backup collects every setting, encrypts without leaking plaintext, and excludes raw command history", async () => {
  const source = buildSourceStorage();
  const recordingSettings = {
    fileBytes: 64 * 1024 * 1024,
    totalBytes: 512 * 1024 * 1024,
    rotate: true,
    autoPrune: true,
    retentionDays: 14,
    retentionCount: 200,
  };
  const { app, extraExternalRefs } = collectAppBackup({ storage: source, recordingSettings });
  assert.equal(app.hosts.length, 2);
  assert.equal(app.commonKeyPath, "C:\\Users\\olduser\\.ssh\\id_common");
  assert.equal(app.commands.length, 1);
  assert.equal(app.commandSort, "manual");
  assert.equal(app.quickCommandPreview, true);
  assert.equal(app.portForwards.length, 1);
  assert.equal(app.terminalTriggers.length, 1);
  assert.deepEqual(app.hostEncodings, { "host-prod-a": "gb18030" });
  assert.equal(app.sftpBookmarks.length, 1);
  assert.deepEqual(app.persistentHistoryHostIds, ["host-prod-a"]);
  assert.deepEqual(app.theme, { preset: "botanical", mode: "light" });
  assert.equal(app.sidebar, "commands");
  assert.equal(app.sidebarWidth, "320");
  assert.equal(app.hostSort, "name-desc");
  assert.equal(app.multilinePasteConfirm, true);
  assert.deepEqual(app.recordingSettings, recordingSettings);

  // External references include common key, dedicated key, and trigger program
  assert.equal(extraExternalRefs.length, 3);
  assert.deepEqual(collectAppExternalRefs(app), extraExternalRefs);

  const payload = createFullBackupPayload(app, sampleSsh);
  const encrypted = await encryptFullBackup(payload, passphrase);
  for (const sensitive of [
    passphrase,
    "198.51.100.10",
    "id_common",
    "id_prod",
    "systemctl reload",
    "secret-should-not-be-exported",
  ]) {
    assert.equal(encrypted.includes(sensitive), false);
  }

  const decrypted = await decryptFullBackup(encrypted, passphrase);
  assert.deepEqual(decrypted, payload);

  // Wrong passphrase, tampering, and legacy host-only backups fail closed
  await assert.rejects(() => decryptFullBackup(encrypted, "wrong-long-passphrase-123"), /无法解密/u);
  const env = JSON.parse(encrypted);
  env.ciphertext = (env.ciphertext.startsWith("A") ? "B" : "A") + env.ciphertext.slice(1);
  await assert.rejects(() => decryptFullBackup(JSON.stringify(env), passphrase), /无法解密/u);
  const legacyHostBackup = await encryptHostBackup([sampleHostA], passphrase);
  await assert.rejects(() => decryptFullBackup(legacyHostBackup, passphrase), /旧版「仅主机资料」备份/u);
});

test("replace mode reproduces all settings with original host IDs and remaps cross-user home paths", async () => {
  const source = buildSourceStorage();
  const { app } = collectAppBackup({ storage: source });
  const payload = createFullBackupPayload(app, sampleSsh);

  // Target machine has an existing stale encoding and a live workspace tab
  const target = memoryStorage({
    "suterm.encoding.stale-old-host": "gbk",
    [workspaceStorageKey]: JSON.stringify({
      version: 1,
      workspace: { tabs: [{ id: "tab-live", root: { type: "pane", pane: { id: "pane-1", sessionId: "sess-1", number: 1 } }, activePaneId: "pane-1" }], activeTabId: "tab-live" },
      sessions: [{ kind: "local-powershell", sessionId: "sess-1", fontSize: 14 }],
      recentHostIds: ["stale-old-host"],
      terminalSettings: { fontSize: 14, lineHeight: 1.55, scrollback: 3000, colorScheme: "follow" },
      preferences: { connectionsOpen: true, commandsOpen: false },
    }),
  });

  const rollbackJson = snapshotAppStorage(target);
  assert.ok(rollbackJson.includes("stale-old-host"));

  const preview = previewAppRestore(payload, "replace", {
    storage: target,
    targetHomePath: "C:\\Users\\newuser",
  });
  assert.equal(preview.remappedKeyPaths, 2);
  assert.equal(preview.hosts.added.length, 2);
  assert.equal(preview.portForwards.autoStartCount, 1);

  const result = await applyAppRestore(payload, "replace", {
    storage: target,
    targetHomePath: "C:\\Users\\newuser",
    expectedBaselines: preview.baselines,
  });

  assert.equal(result.summary.hostsAdded, 2);
  assert.equal(result.summary.remappedKeyPaths, 2);
  assert.equal(target.getItem("suterm.encoding.stale-old-host"), null);
  assert.equal(target.getItem("suterm.encoding.host-prod-a"), "gb18030");
  assert.equal(target.getItem("suterm.ssh.common-key.v1"), "C:\\Users\\newuser\\.ssh\\id_common");
  assert.equal(target.getItem("mono-theme"), "light");
  assert.deepEqual(JSON.parse(target.getItem("suterm-theme-v2")!), { preset: "botanical", mode: "light" });

  // Original host IDs are preserved so forwards/commands/bookmarks stay bound
  const restoredHosts = JSON.parse(target.getItem(hostStorageKey)!) as Host[];
  assert.equal(restoredHosts[0].id, "host-prod-a");
  assert.equal(restoredHosts[0].keyPath, "C:\\Users\\newuser\\.ssh\\id_prod");
  const restoredForwards = JSON.parse(target.getItem(forwardStorageKey)!).rules as ForwardRule[];
  assert.equal(restoredForwards[0].hostId, "host-prod-a");

  // Live workspace tab is preserved while terminalSettings and recentHostIds are restored
  const restoredWs = JSON.parse(target.getItem(workspaceStorageKey)!);
  assert.equal(restoredWs.workspace.tabs.length, 1);
  assert.equal(restoredWs.terminalSettings.fontSize, 16);
  assert.deepEqual(restoredWs.recentHostIds, ["host-prod-a"]);
});

test("merge mode keeps target preferences and existing hosts while rebinding merged forwards/commands to matched host IDs", async () => {
  const source = buildSourceStorage();
  const { app } = collectAppBackup({ storage: source });
  const payload = createFullBackupPayload(app, sampleSsh);

  // Target already has a host with the SAME sshAlias "prod-a" under a DIFFERENT local host ID
  const targetExistingHost: Host = {
    ...sampleHostA,
    id: "target-local-prod-id",
    name: "目标机已有生产机",
  };
  const target = memoryStorage({
    [hostStorageKey]: JSON.stringify([targetExistingHost]),
    "suterm-theme-v2": JSON.stringify({ preset: "pure", mode: "dark" }),
    "mono-theme": "dark",
    "suterm.host-sort.v1": "original",
    "suterm.encoding.target-local-prod-id": "utf-8",
  });

  const preview = previewAppRestore(payload, "merge", {
    storage: target,
    targetHomePath: "C:\\Users\\newuser",
  });
  assert.equal(preview.hosts.added.length, 1);
  assert.equal(preview.hosts.added[0].id, "host-jump-b");
  assert.equal(preview.hosts.skipped.length, 1);
  assert.equal(preview.hosts.skipped[0].reason, "target");
  assert.equal(preview.hostEncodings.skipped, 1);
  assert.equal(preview.preferencesWillOverwrite, false);

  const result = await applyAppRestore(payload, "merge", {
    storage: target,
    targetHomePath: "C:\\Users\\newuser",
    expectedBaselines: preview.baselines,
  });

  assert.equal(result.summary.hostsAdded, 1);
  assert.equal(result.summary.hostsSkipped, 1);
  assert.equal(result.summary.forwardsAdded, 1);
  // Target existing theme & host sort & encoding remain untouched
  assert.deepEqual(JSON.parse(target.getItem("suterm-theme-v2")!), { preset: "pure", mode: "dark" });
  assert.equal(target.getItem("suterm.host-sort.v1"), "original");
  assert.equal(target.getItem("suterm.encoding.target-local-prod-id"), "utf-8");

  // Merged forward, command, trigger, and bookmark were rebound to targetExistingHost.id!
  const forwards = JSON.parse(target.getItem(forwardStorageKey)!).rules as ForwardRule[];
  assert.equal(forwards[0].hostId, "target-local-prod-id");
  const commands = JSON.parse(target.getItem(commandStorageKey)!).commands as SavedCommand[];
  const mergedCmd = commands.find(c => c.id === "cmd-restart-app")!;
  assert.deepEqual(mergedCmd.hostIds, ["target-local-prod-id"]);
  const expectedBookmarkKey = "suterm.sftp.remote-bookmarks.v1:" + JSON.stringify(["target-local-prod-id", "198.51.100.10", 2222, "ops", "prod-a"]);
  assert.ok(target.getItem(expectedBookmarkKey)?.includes("/var/log/app"));

  // Stale baselines fail closed
  await assert.rejects(
    () => applyAppRestore(payload, "merge", { storage: target, expectedBaselines: preview.baselines }),
    /已发生变化/u,
  );
});

test("remapPathForHome handles case-insensitive Windows paths and preserves slash separators", () => {
  assert.deepEqual(
    remapPathForHome("C:\\Users\\OldUser\\.ssh\\id_ed25519", "c:\\users\\olduser", "C:\\Users\\NewUser"),
    { path: "C:\\Users\\NewUser\\.ssh\\id_ed25519", remapped: true },
  );
  assert.deepEqual(
    remapPathForHome("C:/Users/OldUser/.ssh/id_ed25519", "C:\\Users\\OldUser", "C:\\Users\\NewUser"),
    { path: "C:/Users/NewUser/.ssh/id_ed25519", remapped: true },
  );
  assert.deepEqual(
    remapPathForHome("D:\\Keys\\prod.pem", "C:\\Users\\OldUser", "C:\\Users\\NewUser"),
    { path: "D:\\Keys\\prod.pem", remapped: false },
  );
});
