import assert from "node:assert/strict";
import test from "node:test";
import type { Host } from "../src/hosts.ts";
import {
  buildSyncedWorkbenchContext,
  sanitizeClientTerminalExcerpt,
  type SessionRuntimeReader,
  type SessionSnapshotLike,
  type WorkbenchSessionManagerLike,
  type WorkbenchSftpManagerLike,
} from "../src/sudex-client.ts";

const sampleHost: Host = {
  id: "host-prod-1",
  name: "生产网关节点",
  address: "10.20.30.40",
  user: "ops",
  port: 2222,
  group: "生产",
  note: "",
};

const secondaryHost: Host = {
  id: "host-stage-2",
  name: "预发测试机",
  address: "10.20.30.41",
  user: "dev",
  port: 22,
  group: "预发",
  note: "",
};

function createRuntimeStub(options: {
  attempt?: number;
  epoch?: string;
  status?: string;
  paneId?: string;
  paneShellKind?: string;
  tail?: string;
  selection?: string;
  onReadTail?: () => void;
  onReadSelection?: () => void;
}): SessionRuntimeReader {
  const paneId = options.paneId ?? "pane-main";
  return {
    getSnapshot: () => ({
      attempt: options.attempt ?? 0,
      epoch: options.epoch ?? "epoch-1",
      status: options.status ?? "connected",
      shellKind: "bash",
      knownShellKind: "bash",
      shellIntegration: { cwd: "/srv/app" },
    }),
    getActivePaneId: () => paneId,
    getPaneShellKind: () => options.paneShellKind ?? "bash",
    readAssistantTail: () => {
      options.onReadTail?.();
      return options.tail ?? "default-tail-line\n";
    },
    getSelection: () => {
      options.onReadSelection?.();
      return options.selection ?? "";
    },
  };
}

test("sanitizeClientTerminalExcerpt strips ANSI CSI/OSC, removes control chars, and preserves valid UTF-8 on byte truncation", () => {
  const raw =
    "\u001b]0;ops@prod:/srv/app\u0007\u001b[31;1mERROR:\u001b[0m 连接超时\u0000\u0007\r\n" +
    "line-2\tkeep-tab\u001b[2K\r\n" +
    "\u001b]8;;https://example.com\u001b\\链接文本\u001b]8;;\u001b\\\r\n";

  const cleaned = sanitizeClientTerminalExcerpt(raw, 10, 4096);
  assert.equal(cleaned, "ERROR: 连接超时\nline-2\tkeep-tab\n链接文本");
  assert.equal(cleaned.includes("\u001b"), false);
  assert.equal(cleaned.includes("\u0000"), false);

  // Line limit retains only the most recent N lines
  const multiLine = ["L1", "L2", "L3", "L4", "L5"].join("\n");
  assert.equal(sanitizeClientTerminalExcerpt(multiLine, 2, 4096), "L4\nL5");

  // Multi-byte UTF-8 Chinese + emoji slicing must never emit U+FFFD replacement characters
  const utf8Heavy = "前缀🚀中文日志条目——数据库连接池耗尽告警🔥尾部标记";
  for (const byteBudget of [13, 14, 15, 16, 17, 25, 31]) {
    const truncated = sanitizeClientTerminalExcerpt(utf8Heavy, 10, byteBudget);
    assert.equal(
      truncated.includes("\uFFFD"),
      false,
      `byteBudget=${byteBudget} produced replacement char: ${truncated}`,
    );
    assert.equal(
      Buffer.byteLength(truncated, "utf8") <= byteBudget,
      true,
      `byteBudget=${byteBudget} exceeded byte limit`,
    );
    assert.equal(truncated.endsWith("尾部标记"), true);
  }
});

test("buildSyncedWorkbenchContext enforces strict privacy, active-session isolation, and connected generation guards", () => {
  const sessions: SessionSnapshotLike[] = [
    {
      sessionId: "sess-active",
      source: { type: "ssh" },
      host: sampleHost,
      status: "connected",
      attempt: 2,
      epoch: "gen-active-2",
      shellKind: "bash",
      shellIntegration: { cwd: "/var/log/nginx" },
    },
    {
      sessionId: "sess-bg",
      source: { type: "ssh" },
      host: secondaryHost,
      status: "connected",
      attempt: 1,
      epoch: "gen-bg-1",
      shellKind: "zsh",
      shellIntegration: { cwd: "/home/dev" },
    },
  ];

  let activeTailReads = 0;
  let bgTailReads = 0;
  const runtimes = new Map<string, SessionRuntimeReader>([
    [
      "sess-active",
      createRuntimeStub({
        attempt: 2,
        epoch: "gen-active-2",
        paneId: "pane-left",
        tail: "\u001b[32mACTIVE_SECRET_OUTPUT\u001b[0m\r\n",
        selection: "SELECTED_TOKEN",
        onReadTail: () => {
          activeTailReads += 1;
        },
      }),
    ],
    [
      "sess-bg",
      createRuntimeStub({
        attempt: 1,
        epoch: "gen-bg-1",
        paneId: "pane-bg",
        tail: "BG_PRIVATE_SHOULD_NEVER_BE_READ",
        selection: "BG_SELECTION",
        onReadTail: () => {
          bgTailReads += 1;
        },
      }),
    ],
  ]);

  const sessionManager: WorkbenchSessionManagerLike = {
    getSnapshot: () => sessions,
    get: id => runtimes.get(id),
  };
  const sftpManager: WorkbenchSftpManagerLike = {
    getSnapshot: () => [],
  };

  // 1. When contextAttached === false, zero terminal tails or selections are read or sent
  const detachedCtx = buildSyncedWorkbenchContext({
    sessionManager,
    sftpManager,
    activeSessionId: "sess-active",
    contextAttached: false,
  });
  assert.equal(activeTailReads, 0);
  assert.equal(bgTailReads, 0);
  assert.equal(detachedCtx.sessions[0].recentTail, null);
  assert.equal(detachedCtx.sessions[0].selectionText, null);
  assert.equal(detachedCtx.sessions[1].recentTail, null);

  // 2. When contextAttached === true, ONLY the active connected session (attempt >= 0) carries sanitized tail/selection
  const attachedCtx = buildSyncedWorkbenchContext({
    sessionManager,
    sftpManager,
    activeSessionId: "sess-active",
    contextAttached: true,
  });
  assert.equal(activeTailReads, 1);
  assert.equal(bgTailReads, 0);
  assert.equal(attachedCtx.sessions[0].attempt, 2);
  assert.equal(attachedCtx.sessions[0].epoch, "gen-active-2");
  assert.equal(attachedCtx.sessions[0].paneId, "pane-left");
  assert.equal(attachedCtx.sessions[0].recentTail, "ACTIVE_SECRET_OUTPUT");
  assert.equal(attachedCtx.sessions[0].selectionText, "SELECTED_TOKEN");
  assert.equal(attachedCtx.sessions[1].recentTail, null);
  assert.equal(attachedCtx.sessions[1].selectionText, null);

  // 3. Disconnected or reconnecting sessions NEVER expose stale screen buffers even when active & contextAttached
  sessions[0] = {
    ...sessions[0],
    status: "disconnected",
  };
  const disconnectedCtx = buildSyncedWorkbenchContext({
    sessionManager,
    sftpManager,
    activeSessionId: "sess-active",
    contextAttached: true,
  });
  assert.equal(activeTailReads, 1);
  assert.equal(disconnectedCtx.sessions[0].recentTail, null);
  assert.equal(disconnectedCtx.sessions[0].selectionText, null);

  // 4. Unconnected workspace-restored stub (attempt < 0) NEVER exposes screen buffers even if status were marked connected
  sessions[0] = {
    ...sessions[0],
    status: "connected",
    attempt: -1,
  };
  const restoredStubCtx = buildSyncedWorkbenchContext({
    sessionManager,
    sftpManager,
    activeSessionId: "sess-active",
    contextAttached: true,
  });
  assert.equal(activeTailReads, 1);
  assert.equal(restoredStubCtx.sessions[0].attempt, -1);
  assert.equal(restoredStubCtx.sessions[0].recentTail, null);
  assert.equal(restoredStubCtx.sessions[0].selectionText, null);
});
