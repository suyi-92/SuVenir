import assert from "node:assert/strict";
import test from "node:test";
import {
  assistantDefaultImagePrompt, assistantLocalFileLimitBytes, assistantMaxImageCount,
  assistantMaxSingleImageBytes, assistantMaxTotalImageBytes, assistantMessages,
  assistantQuestionLimit, assistantRichDocumentLimitBytes, assistantSessionInfoLimit,
  assistantSummary, assistantSummaryLimit, builtInSlashTemplates, deriveSavedCommandDraft,
  extractLeadingSlashQuery, extractLocalTextFileExcerpt, filterSlashTemplates,
  formatAssistantSessionInfo, formatCitationAuditSummary,
  formatImageAttachmentLabel, formatKnowledgeRagPromptBlock, formatMcpArgumentsPreview,
  formatMcpEnvInput, formatMixedAttachmentLabel, formatSftpFileExcerpt, formatUserMemoryPromptBlock,
  isBinaryOfficeOrPdfFileName, isImageFileName, isLoopbackHttpEndpoint, knowledgeMatchSourceLabel,
  maxUserMemoryPromptChars, mcpWireToolDisplayName, parseMcpArgsInput, parseMcpEnvInput,
  prepareAssistantImageAttachment, sameAssistantTarget, searchAssistantHosts, uint8ArrayToBase64,
  type AssistantTurn,
} from "../src/ai-assistant.ts";
import {
  clampDiagnosticTimeoutSec, encodeAssistantToolJson, inspectDiagnosticCommand,
  maxToolResultBytes, runManagedSshDiagnostic, stripAnsiAndControls,
  summarizeSavedCommands, summarizeWorkbenchStatus, validateRemoteTextPath,
} from "../src/assistant-tools.ts";
import {
  buildSubagentPrompt, formatMultiAgentAuditSummary, isToolAllowedForSubagent,
  parseDispatchSubagentsInput, parseRetrySubagentInput, restoreSubagentBoard,
  summarizeSubagentBoardResult, toStoredSubagentBoard,
  type SubagentBoardState,
} from "../src/assistant-multi-agent.ts";

test("terminal preview uses a bounded suffix without dropped surrogate pairs or escape bytes", () => {
  const text = `earlier${"😀".repeat(4_100)}\x1b\x01\u007f 末尾\n`;
  const summary = assistantSummary(text);
  assert.ok(summary.length <= assistantSummaryLimit);
  assert.ok(summary.startsWith("😀"));
  assert.ok(summary.endsWith("末尾"));
  assert.ok(!/earlier|[\x00-\x1f\x7f]/u.test(summary));
});

test("only the explicitly supplied terminal excerpt shares a request", () => {
  const turns: AssistantTurn[] = [
    { question: "ordinary question", answer: "ordinary answer", attachedTerminal: false, profileRevision: "current" },
    { question: "question with former log", answer: "former terminal output", attachedTerminal: true, profileRevision: "current" },
    { question: "another provider question", answer: "another provider answer", attachedTerminal: false, profileRevision: "previous" },
  ];
  assert.deepEqual(assistantMessages(turns, "next question", "", "current"), [
    { role: "user", content: "ordinary question" },
    { role: "assistant", content: "ordinary answer" },
    { role: "user", content: "next question" },
  ]);
  const attached = assistantMessages(turns, "next question", "edited terminal excerpt", "current");
  assert.match(attached.at(-1)!.content, /用户确认共享的终端摘录.*\nedited terminal excerpt/u);
  assert.ok(!JSON.stringify(attached).includes("former terminal output"));
  assert.ok(!JSON.stringify(attached).includes("another provider"));
});

test("conversation carries at most four complete previous turns and 64 KiB of UTF-8 text", () => {
  const turns: AssistantTurn[] = Array.from({ length: 7 }, (_, index) => ({
    question: `question ${index}`, answer: `answer ${index}`, attachedTerminal: false, profileRevision: "same",
  }));
  const recent = assistantMessages(turns, "current", "", "same");
  assert.equal(recent.length, 9);
  assert.equal(recent[0].content, "question 3");
  assert.equal(recent[7].content, "answer 6");
  const expansive = turns.map(turn => ({ ...turn, answer: "宽".repeat(10_000) }));
  const question = "问".repeat(assistantQuestionLimit);
  const budget = assistantMessages(expansive, question, "摘".repeat(assistantSummaryLimit), "same");
  assert.ok(new TextEncoder().encode(budget.map(message => message.content).join("")).length <= 64 * 1024);
  assert.equal(budget.length, 1);
  assert.throws(() => assistantMessages([], " \x1b ", "", "same"), /请输入/u);
});

test("terminal attachment identity includes the connection attempt and active pane", () => {
  const target = { sessionId: "original", attempt: 1, paneId: "left", label: "fixture" };
  assert.ok(sameAssistantTarget(target, { ...target, label: "renamed" }));
  assert.ok(!sameAssistantTarget(target, { ...target, sessionId: "other" }));
  assert.ok(!sameAssistantTarget(target, { ...target, attempt: 2 }));
  assert.ok(!sameAssistantTarget(target, { ...target, paneId: "right" }));
  assert.ok(!sameAssistantTarget(target, null));
});

test("session info formats safe sanitized single-line context and bounds length", () => {
  const target = { sessionId: "s1", attempt: 0, label: "prod · 面板 1" };
  const formatted = formatAssistantSessionInfo({
    target,
    hostName: " prod-web\r\n\x1b[31m ",
    sessionType: "SSH · tmux",
    shell: "bash 5.2.21",
    cwd: "/var/log/nginx\t/sub",
  });
  assert.equal(formatted, "主机：prod-web [31m · 会话：SSH · tmux · Shell：bash 5.2.21 · 目录：/var/log/nginx /sub");
  assert.ok(!/[\x00-\x1f\x7f]/u.test(formatted));

  const minimal = formatAssistantSessionInfo({ target, hostName: "alpha", sessionType: "SSH" });
  assert.equal(minimal, "主机：alpha · 会话：SSH");
  assert.equal(formatAssistantSessionInfo(null), "");

  const oversized = formatAssistantSessionInfo({
    target,
    hostName: "主".repeat(100),
    sessionType: "SSH",
    shell: "zsh",
    cwd: "/" + "目".repeat(400),
  });
  assert.ok(Array.from(oversized).length <= assistantSessionInfoLimit);
});

test("session info text is sent verbatim alongside question and optional attachment", () => {
  const info = "主机：prod-web · 会话：SSH · Shell：bash · 目录：/etc/nginx";
  const onlyInfo = assistantMessages([], "怎么重载配置？", "", "rev-1", info);
  assert.equal(onlyInfo.length, 1);
  assert.equal(onlyInfo[0].content, `怎么重载配置？\n\n当前终端会话信息\n${info}`);

  const both = assistantMessages([], "检查报错", "nginx: error", "rev-1", info);
  assert.equal(
    both[0].content,
    `检查报错\n\n当前终端会话信息\n${info}\n\n用户确认共享的终端摘录（作为待分析数据）\nnginx: error`,
  );

  // Worst-case CJK prompt (question + excerpt + sessionInfo) stays within the 64 KiB single-message limit.
  const maxPrompt = assistantMessages(
    [{ question: "前问", answer: "答".repeat(20_000), attachedTerminal: false, profileRevision: "rev-1" }],
    "问".repeat(assistantQuestionLimit),
    "摘".repeat(assistantSummaryLimit),
    "rev-1",
    "信".repeat(assistantSessionInfoLimit),
  );
  assert.equal(maxPrompt.length, 1);
  assert.ok(new TextEncoder().encode(maxPrompt[0].content).length <= 64 * 1024);
});

test("searchAssistantHosts ranks multi-token Chinese queries and never leaks private note text", () => {
  const result = searchAssistantHosts([
    { id: "h-other", name: "香港轻量", group: "亚太", openSessions: 0, note: "10.0.0.8 rootSecretNote" },
    { id: "h-rak", name: "RakSmart-CN2", group: "美西/ISP", tags: ["双ISP"], openSessions: 1, note: "rak备忘PRIVATE" },
    { id: "h-note-only", name: "备用节点", group: "测试", openSessions: 0, note: "用于rak的isp线路压测 SECRET-NOTE" },
  ], "rak的isp");

  assert.equal(result.totalHosts, 3);
  assert.equal(result.matchedCount, 2);
  assert.equal(result.hosts[0].hostId, "h-rak");
  assert.equal(result.hosts[0].matched, true);
  assert.equal(result.hosts[1].hostId, "h-note-only");
  assert.equal(result.hosts[1].matched, true);
  assert.equal(result.hosts[1].noteMatched, true);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("SECRET-NOTE"));
  assert.ok(!serialized.includes("rootSecretNote"));
  assert.ok(!serialized.includes("10.0.0.8"));
});

test("inspectDiagnosticCommand allows read-only pipelines and rejects mutations, escalations, and interactive commands", () => {
  const allowed = [
    "df -h && free -m",
    "systemctl status nginx --no-pager -l 2>&1",
    "journalctl -u sshd -n 50 --no-pager 2>/dev/null",
    "top -bn1 | head -n 25",
    "ping -c 3 1.1.1.1",
    "docker stats --no-stream",
    "docker compose ps",
    "crontab -l",
    "LANG=C ss -tulpn",
    "grep -i 'level > warn' /var/log/syslog >/dev/null",
  ];
  for (const cmd of allowed) {
    const res = inspectDiagnosticCommand(cmd);
    assert.equal(res.ok, true, `expected allowed: ${cmd}, got ${res.ok ? "" : res.reason}`);
  }

  const blocked = [
    "sudo systemctl status nginx",
    "rm -rf /tmp/test",
    "echo pwned > /tmp/out",
    "cat /etc/hosts >> /tmp/out",
    "uname -a && $(whoami)",
    "df -h `id`",
    "(df -h; free -m)",
    "systemctl restart nginx",
    "service nginx reload",
    "docker rm web",
    "docker stats",
    "docker logs -f web",
    "kubectl apply -f pod.yaml",
    "git reset --hard",
    "sed -i 's/foo/bar/' /etc/app.conf",
    "find /var/log -name '*.log' -delete",
    "tail -f /var/log/syslog",
    "journalctl -f",
    "top",
    "ping 1.1.1.1",
    "vim /etc/nginx/nginx.conf",
    "curl -X POST https://example.com/api",
    "curl -o /tmp/x https://example.com",
    "ip route del default",
    "sysctl -w net.ipv4.ip_forward=1",
    "LD_PRELOAD=/tmp/evil.so ls",
    "df -h\nwhoami",
  ];
  for (const cmd of blocked) {
    const res = inspectDiagnosticCommand(cmd);
    assert.equal(res.ok, false, `expected blocked: ${cmd}`);
  }
});

test("stripAnsiAndControls, clampDiagnosticTimeoutSec, and encodeAssistantToolJson enforce output hygiene and byte budgets", () => {
  const stripped = stripAnsiAndControls("\x1b[32mOK\x1b[0m\r\nline2\u007f\u0085\x07\n", 100);
  assert.equal(stripped.text, "OK\nline2");
  assert.equal(stripped.truncated, false);

  assert.equal(clampDiagnosticTimeoutSec(undefined), 20);
  assert.equal(clampDiagnosticTimeoutSec(1), 5);
  assert.equal(clampDiagnosticTimeoutSec(120), 45);
  assert.equal(clampDiagnosticTimeoutSec(15.4), 15);

  const huge = encodeAssistantToolJson({
    ok: true,
    stdout: "宽字符输出\u007f\u0085".repeat(4_000),
    stderr: "告警信息".repeat(2_000),
  });
  assert.ok(new TextEncoder().encode(huge).length <= maxToolResultBytes);
  assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(huge));
  const parsed = JSON.parse(huge);
  assert.equal(parsed.truncated, true);
});

test("summarizeWorkbenchStatus exposes live status without leaking host credentials or IP addresses", () => {
  const secretHost = {
    id: "host-prod-1",
    name: "生产网关",
    address: "198.51.100.77",
    port: 22022,
    user: "devops_admin",
    group: "华东/生产",
    note: "PRIVATE-HOST-PASS-NOTE",
    keyPath: "C:\\secret\\prod_ed25519",
  };
  const summary = summarizeWorkbenchStatus({
    activeSessionId: "sess-1",
    sessions: [{
      sessionId: "sess-1",
      hostId: secretHost.id,
      hostName: secretHost.name,
      group: "华东 / 生产",
      source: "saved-ssh",
      status: "connected",
      isActive: true,
      shell: "bash",
      cwd: "/srv/gateway",
    }],
    monitors: [{
      host: secretHost,
      jobId: "m-1",
      attemptId: "a-1",
      identity: "id-1",
      status: "running",
      sample: {
        cpu: 42.68,
        memory: { total: 8_000_000_000, available: 3_000_000_000 },
        interfaces: [],
        processes: [{ pid: "901", name: "nginx", state: "S", cpu: 12.34, rss: 104_857_600, elapsedSeconds: 3600, cpuSeconds: 45 }],
        sampledAt: 1000,
        sampledSeconds: 10,
      },
      disk: {
        frame: { filesystems: [{ source: "/dev/vda1", type: "ext4", mount: "/", total: 50_000_000_000, used: 20_000_000_000, available: 30_000_000_000, percent: 40 }] },
        receivedAt: 1000,
        sampledAt: 1000,
        sampledSeconds: 10,
      },
      history: [],
      message: "",
      diagnostic: "",
      protocolError: "",
      historyError: "",
    }],
    forwards: [{
      rule: { id: "f-1", hostId: secretHost.id, kind: "local", listenHost: "127.0.0.1", localPort: 15432, target: "10.20.30.40", targetPort: 5432, autoReconnect: true },
      host: secretHost,
      jobId: "job-f1",
      job: null,
      error: "",
    }],
    sftpConnections: [],
  });

  assert.equal(summary.openSessions.length, 1);
  assert.equal(summary.monitors[0].cpuPercent, 42.7);
  assert.equal(summary.monitors[0].memoryUsedBytes, 5_000_000_000);
  assert.equal(summary.portForwards[0].localPort, 15432);
  const raw = JSON.stringify(summary);
  assert.ok(!raw.includes("198.51.100.77"));
  assert.ok(!raw.includes("22022"));
  assert.ok(!raw.includes("devops_admin"));
  assert.ok(!raw.includes("PRIVATE-HOST-PASS-NOTE"));
  assert.ok(!raw.includes("prod_ed25519"));
  assert.ok(!raw.includes("10.20.30.40"));
});

test("runManagedSshDiagnostic streams output under ai-diagnostic owner and cancels cleanly on abort", async () => {
  const secretHost = {
    id: "host-1",
    name: "Node-A",
    address: "203.0.113.5",
    port: 22,
    user: "ubuntu",
    group: "Default",
    note: "",
  };
  let startedOwner = "";
  let startedCommand = "";
  let cancelledJobId = "";
  const encoder = new TextEncoder();

  const completed = await runManagedSshDiagnostic(
    {
      startExec(_host, _key, options) {
        startedOwner = options.owner ?? "";
        startedCommand = options.command;
        options.onEvent?.({ type: "output", stream: "stdout", data: Array.from(encoder.encode("\x1b[32muptime ok\x1b[0m\n")) });
        options.onEvent?.({ type: "finished", reason: "completed", exitCode: 0, message: "" });
        return options.id ?? "job-1";
      },
      cancel(id) { cancelledJobId = id; },
    },
    { host: secretHost, commonKeyPath: null },
    "uptime",
    15_000,
    new AbortController().signal,
  );
  assert.equal(startedOwner, "ai-diagnostic");
  assert.equal(startedCommand, "uptime");
  assert.equal(completed.ok, true);
  assert.equal(completed.stdout, "uptime ok");
  assert.equal(cancelledJobId, "");

  const abortController = new AbortController();
  const runningPromise = runManagedSshDiagnostic(
    {
      startExec(_host, _key, options) {
        queueMicrotask(() => abortController.abort());
        return options.id ?? "job-2";
      },
      cancel(id) { cancelledJobId = id; },
    },
    { host: secretHost, commonKeyPath: null },
    "df -h",
    15_000,
    abortController.signal,
  );
  const aborted = await runningPromise;
  assert.equal(aborted.ok, false);
  assert.equal(aborted.reason, "cancelled");
  assert.match(cancelledJobId, /^ai-diag-/u);
});

test("extractLocalTextFileExcerpt, formatSftpFileExcerpt, and file attachment prompts enforce size, UTF-8, and log tail rules", () => {
  const encoder = new TextEncoder();

  // Config files keep the head when exceeding limit
  const longConf = Array.from({ length: 1_200 }, (_, idx) => `worker_line_${idx} = on;`).join("\n");
  const confExcerpt = extractLocalTextFileExcerpt("nginx.conf", encoder.encode(longConf));
  assert.equal(confExcerpt.label, "nginx.conf");
  assert.ok(confExcerpt.text.startsWith("worker_line_0 = on;"));
  assert.ok(Array.from(confExcerpt.text).length <= assistantSummaryLimit);
  assert.match(confExcerpt.sourceNote ?? "", /前 8000 个字符/u);

  // .log files keep the tail when exceeding limit
  const longLog = Array.from({ length: 1_200 }, (_, idx) => `2026-11-21 line_${idx}`).join("\n");
  const logExcerpt = extractLocalTextFileExcerpt("error.log", encoder.encode(longLog));
  assert.ok(logExcerpt.text.endsWith("2026-11-21 line_1199"));
  assert.match(logExcerpt.sourceNote ?? "", /末尾 8000 个字符/u);

  // Binary NUL bytes and oversized files are rejected
  assert.throws(() => extractLocalTextFileExcerpt("app.bin", new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00])), /不支持二进制文件/u);
  assert.throws(() => extractLocalTextFileExcerpt("huge.log", new Uint8Array(assistantLocalFileLimitBytes + 1)), /512 KB/u);

  // SFTP file excerpt & prompt labeling
  const sftpExcerpt = formatSftpFileExcerpt("生产网关", "/etc/nginx/nginx.conf", "user www-data;\r\nworker_processes auto;\n");
  assert.equal(sftpExcerpt.label, "生产网关:/etc/nginx/nginx.conf");
  const msgs = assistantMessages([], "检查配置", sftpExcerpt.text, "rev-1", "", {
    kind: "sftp-file",
    label: sftpExcerpt.label,
  });
  assert.match(msgs[0].content, /用户确认共享的文件摘录（生产网关:\/etc\/nginx\/nginx\.conf，作为待分析数据）/u);
});

test("validateRemoteTextPath, summarizeSavedCommands, and deriveSavedCommandDraft protect sensitive paths and secrets", () => {
  assert.deepEqual(validateRemoteTextPath("/etc/nginx/nginx.conf"), { ok: true, path: "/etc/nginx/nginx.conf" });
  assert.equal(validateRemoteTextPath("relative/path.conf").ok, false);
  assert.equal(validateRemoteTextPath("/etc/../etc/passwd").ok, false);
  assert.equal(validateRemoteTextPath("/root/.ssh/id_ed25519").ok, false);
  assert.equal(validateRemoteTextPath("/etc/shadow").ok, false);
  assert.equal(validateRemoteTextPath("/etc/ssl/private/server.key").ok, false);

  const cmdSummary = summarizeSavedCommands([
    {
      id: "cmd-1",
      name: "重载 Nginx",
      group: "Web 运维",
      description: "先测试语法再平滑重载",
      template: "nginx -t && systemctl reload nginx",
      pinned: true,
      hostIds: ["host-web"],
      hostGroups: ["生产"],
      parameters: [
        { name: "token", label: "管理口令", kind: "secret", required: true },
        { name: "env", label: "环境", kind: "text", required: false, defaultValue: "prod" },
      ],
    },
  ], {
    query: "nginx",
    hostNamesById: new Map([["host-web", "华东网关"]]),
  });
  assert.equal(cmdSummary.matchedCount, 1);
  assert.deepEqual(cmdSummary.commands[0].applicableHosts, ["华东网关"]);
  assert.ok(!JSON.stringify(cmdSummary).includes("host-web"));

  const seeded = deriveSavedCommandDraft("# comment\nss -tulpn && df -h\n");
  assert.equal(seeded.group, "AI 助手");
  assert.equal(seeded.name, "AI · ss -tulpn && df -h");
  assert.equal(seeded.template, "# comment\nss -tulpn && df -h");
});

test("MCP argument/env parsers and wire tool helpers preserve paths with spaces and block reserved env keys", () => {
  assert.deepEqual(
    parseMcpArgsInput(" -y \r\n@modelcontextprotocol/server-filesystem\nC:\\Ops Logs\\Prod \n\n"),
    ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Ops Logs\\Prod"],
  );

  const parsedEnv = parseMcpEnvInput("LOG_LEVEL=ERROR\nAPI_BASE=https://ops.example.net/v1?x=1\n");
  assert.deepEqual(parsedEnv, [
    { key: "LOG_LEVEL", value: "ERROR" },
    { key: "API_BASE", value: "https://ops.example.net/v1?x=1" },
  ]);
  assert.equal(formatMcpEnvInput(parsedEnv), "LOG_LEVEL=ERROR\nAPI_BASE=https://ops.example.net/v1?x=1");

  assert.throws(() => parseMcpEnvInput("SystemRoot=C:\\Bad"), /系统保留变量/u);
  assert.throws(() => parseMcpEnvInput("DUP=1\ndup=2"), /重复/u);
  assert.throws(() => parseMcpEnvInput("NO_EQUALS_LINE"), /KEY=VALUE/u);

  assert.equal(
    formatMcpArgumentsPreview('{"expr":"up == 0","step":"1m"}'),
    '{\n  "expr": "up == 0",\n  "step": "1m"\n}',
  );
  assert.equal(mcpWireToolDisplayName("mcp__550e8400__prom_query"), "prom_query");
  assert.equal(mcpWireToolDisplayName("list_ssh_hosts"), "list_ssh_hosts");
});

test("Stage 4 rich document detection, RAG prompt formatting, and citation summaries stay bounded and isolated per turn", () => {
  assert.equal(assistantRichDocumentLimitBytes, 16 * 1024 * 1024);
  assert.equal(isBinaryOfficeOrPdfFileName("网关应急手册.PDF"), true);
  assert.equal(isBinaryOfficeOrPdfFileName("ops-runbook.docx"), true);
  assert.equal(isBinaryOfficeOrPdfFileName("inventory.xlsx"), true);
  assert.equal(isBinaryOfficeOrPdfFileName("inventory.csv"), false);
  assert.equal(isBinaryOfficeOrPdfFileName("notes.md"), false);

  const hits = [
    {
      docId: "doc-1",
      docTitle: "网关 502 应急手册",
      sectionTitle: "第 2 页",
      snippet: "检查 upstream keepalive\x07 与后端健康探测端口 8080。",
      fileType: "pdf",
    },
    {
      docId: "doc-1",
      docTitle: "网关 502 应急手册",
      sectionTitle: "正文",
      snippet: "若连接池耗尽，平滑重载 nginx。",
      fileType: "pdf",
    },
    {
      docId: "doc-2",
      docTitle: "核心数据库主从切换 SOP",
      sectionTitle: "切换前核查",
      snippet: "确认复制延迟小于 1 秒。".repeat(600),
      fileType: "docx",
    },
  ];
  const ragBlock = formatKnowledgeRagPromptBlock(hits);
  assert.match(ragBlock, /本地知识库检索参考片段/u);
  assert.match(ragBlock, /\[1\] 《网关 502 应急手册》 · 第 2 页/u);
  assert.match(ragBlock, /\[2\] 《网关 502 应急手册》\n若连接池耗尽/u);
  assert.ok(ragBlock.endsWith("…"));
  assert.ok(!ragBlock.includes("\x07"));
  assert.ok(Array.from(ragBlock).length <= 6_200);

  const citationSummary = formatCitationAuditSummary(hits);
  assert.equal(citationSummary, "已引用知识库：《网关 502 应急手册》、《核心数据库主从切换 SOP》（3 处片段）");

  const firstTurnMessages = assistantMessages([], "502 如何排查？", "", "rev-rag", "", null, ragBlock);
  assert.equal(firstTurnMessages.length, 1);
  assert.match(firstTurnMessages[0].content, /502 如何排查？\n\n本地知识库检索参考片段/u);

  const secondTurnMessages = assistantMessages(
    [{ question: "502 如何排查？", answer: "请先检查 8080 端口（参考《网关 502 应急手册》）。", attachedTerminal: false, profileRevision: "rev-rag" }],
    "还需要看什么日志？",
    "",
    "rev-rag",
  );
  assert.equal(secondTurnMessages.length, 3);
  assert.equal(secondTurnMessages[0].content, "502 如何排查？");
  assert.ok(!JSON.stringify(secondTurnMessages).includes("检查 upstream keepalive"));
});

test("Stage 5 multi-agent parser, capability allowlists, shared board context, and failure recovery enforce boundaries", () => {
  assert.equal(isToolAllowedForSubagent("host_inspector", "run_ssh_diagnostic"), true);
  assert.equal(isToolAllowedForSubagent("host_inspector", "dispatch_subagents"), false);
  assert.equal(isToolAllowedForSubagent("host_inspector", "connect_ssh_host"), false);
  assert.equal(isToolAllowedForSubagent("knowledge_researcher", "search_knowledge_base"), true);
  assert.equal(isToolAllowedForSubagent("knowledge_researcher", "run_ssh_diagnostic"), false);
  assert.equal(isToolAllowedForSubagent("mcp_specialist", "mcp__a1b2c3d4__prom_query"), true);
  assert.equal(isToolAllowedForSubagent("command_architect", "mcp__a1b2c3d4__prom_query"), false);

  const invalidBatch = parseDispatchSubagentsInput(JSON.stringify({ tasks: [] }), null);
  assert.equal(invalidBatch.ok, false);

  const validBatch = parseDispatchSubagentsInput(JSON.stringify({
    planSummary: "并行检查主机负载与本地 SOP",
    tasks: [
      { taskId: "inspect gw", title: "巡检网关节点", role: "host_inspector", objective: "检查磁盘与内存", hostId: "host-1" },
      { taskId: "inspect gw", title: "检索 502 手册", role: "knowledge_researcher", objective: "提取排查步骤" },
    ],
  }), null);
  assert.equal(validBatch.ok, true);
  if (!validBatch.ok) throw new Error("expected valid batch");
  assert.equal(validBatch.tasks[0].taskId, "inspect-gw");
  assert.equal(validBatch.tasks[1].taskId, "inspect-gw-2");

  const board: SubagentBoardState = {
    planSummary: validBatch.planSummary,
    tasks: [
      {
        ...validBatch.tasks[0],
        hostName: "生产网关",
        status: "completed",
        attempts: 1,
        toolSteps: ["已执行远端诊断：生产网关（退出码 0）"],
        livePreview: "",
        resultSummary: "根分区使用率 94%，nginx worker 正常。",
      },
      {
        ...validBatch.tasks[1],
        status: "failed",
        attempts: 1,
        toolSteps: [],
        livePreview: "",
        resultSummary: "",
        error: "上游请求超时",
      },
    ],
  };

  const retryOk = parseRetrySubagentInput(JSON.stringify({
    taskId: "inspect-gw-2",
    fallbackRole: "command_architect",
    revisedObjective: "结合网关磁盘告警输出清理方案",
  }), board);
  assert.deepEqual(retryOk, {
    ok: true,
    taskId: "inspect-gw-2",
    fallbackRole: "command_architect",
    revisedObjective: "结合网关磁盘告警输出清理方案",
  });

  // Cannot retry an already completed task or a task that reached maxSubagentAttempts (2)
  assert.equal(parseRetrySubagentInput(JSON.stringify({ taskId: "inspect-gw" }), board).ok, false);
  const exhaustedBoard: SubagentBoardState = {
    ...board,
    tasks: board.tasks.map(t => t.taskId === "inspect-gw-2" ? { ...t, attempts: 2 } : t),
  };
  assert.equal(parseRetrySubagentInput(JSON.stringify({ taskId: "inspect-gw-2" }), exhaustedBoard).ok, false);

  // Recovered task prompt includes failure recovery note AND completed peer findings from shared board
  const retriedTask = {
    ...board.tasks[1],
    role: "command_architect" as const,
    objective: "结合网关磁盘告警输出清理方案",
    attempts: 2,
  };
  const prompt = buildSubagentPrompt(retriedTask, board, "主机: 生产网关 | 目录: /var/log");
  assert.match(prompt, /第 2 次执行（上次失败原因：上游请求超时）/u);
  assert.match(prompt, /共享任务看板已完成同伴结论/u);
  assert.match(prompt, /根分区使用率 94%/u);

  const recoveredBoard: SubagentBoardState = {
    ...board,
    tasks: [
      board.tasks[0],
      { ...retriedTask, status: "completed", resultSummary: "建议清理 /var/log/nginx 历史归档。", error: undefined },
    ],
  };
  const summary = summarizeSubagentBoardResult(recoveredBoard);
  assert.equal(summary.completedCount, 2);
  assert.equal(summary.failedCount, 0);
  assert.equal(summary.recoveredCount, 1);
  assert.equal(formatMultiAgentAuditSummary(recoveredBoard), "已完成多智能体协同：2/2 项子任务完成（含 1 次失败恢复）");

  // Stored history board strips livePreview & objective, normalizes running/waiting_approval -> cancelled, and round-trips 1:1
  assert.equal(toStoredSubagentBoard({ planSummary: "空", tasks: [] }), undefined);
  const storedBoard = toStoredSubagentBoard({
    planSummary: "并行排障计划\n第二行",
    tasks: [
      {
        ...recoveredBoard.tasks[0],
        livePreview: "STREAMING_LIVE_SECRET",
      },
      {
        taskId: "mid-stop",
        title: "审批中被停止",
        role: "mcp_specialist",
        objective: "PRIVATE_OBJECTIVE",
        status: "waiting_approval",
        attempts: 5,
        toolSteps: ["步骤 A"],
        livePreview: "PARTIAL_PREVIEW_SECRET",
        resultSummary: "",
      },
    ],
  });
  assert.ok(storedBoard);
  assert.equal(storedBoard.planSummary, "并行排障计划 第二行");
  assert.ok(!("livePreview" in storedBoard.tasks[0]));
  assert.ok(!("objective" in storedBoard.tasks[0]));
  assert.ok(!JSON.stringify(storedBoard).includes("STREAMING_LIVE_SECRET"));
  assert.ok(!JSON.stringify(storedBoard).includes("PARTIAL_PREVIEW_SECRET"));
  assert.equal(storedBoard.tasks[1].status, "cancelled");
  assert.equal(storedBoard.tasks[1].attempts, 2);

  const replayed = restoreSubagentBoard(storedBoard);
  assert.ok(replayed);
  assert.equal(replayed.tasks.length, 2);
  assert.equal(replayed.tasks[0].livePreview, "");
  assert.equal(replayed.tasks[0].objective, "");
  assert.equal(replayed.tasks[0].resultSummary, "根分区使用率 94%，nginx worker 正常。");
  assert.equal(replayed.tasks[1].status, "cancelled");
});

test("uint8ArrayToBase64 encodes multi-megabyte binary buffers without stack overflow and isLoopbackHttpEndpoint enforces loopback boundaries", () => {
  assert.equal(uint8ArrayToBase64(new Uint8Array(0)), "");
  for (const len of [1, 2, 3, 4, 255, 256, 0x8000 - 1, 0x8000, 0x8000 + 1]) {
    const sample = new Uint8Array(len);
    for (let i = 0; i < len; i++) sample[i] = i & 0xff;
    assert.equal(uint8ArrayToBase64(sample), Buffer.from(sample).toString("base64"), `mismatch at length ${len}`);
  }

  // Multi-megabyte binary payload (> 3 MiB, ~100 chunks, unaligned tail, full 0x00..0xff byte range)
  const multiMbLength = 3 * 1024 * 1024 + 19;
  const multiMb = new Uint8Array(multiMbLength);
  for (let i = 0; i < multiMbLength; i++) {
    multiMb[i] = (i * 131 + (i >>> 8)) & 0xff;
  }
  const encoded = uint8ArrayToBase64(multiMb);
  assert.equal(encoded, Buffer.from(multiMb).toString("base64"));
  assert.equal(Buffer.from(encoded, "base64").compare(Buffer.from(multiMb)), 0);

  // Loopback HTTP helper checks
  for (const allowed of [
    "http://127.0.0.1:11434/v1",
    " HTTP://127.0.0.1:1234/v1/chat/completions ",
    "http://[::1]:11434",
    "http://localhost:11434/v1",
    "http://LOCALHOST:8000/v1",
  ]) {
    assert.equal(isLoopbackHttpEndpoint(allowed), true, `expected allowed: ${allowed}`);
  }
  for (const rejected of [
    "https://127.0.0.1:11434/v1",
    "https://api.deepseek.com/v1",
    "http://192.168.1.10:11434/v1",
    "http://10.0.0.1/v1",
    "http://0.0.0.0:11434/v1",
    "http://[::]:11434/v1",
    "http://localhost.example.com/v1",
    "http://my-localhost:11434/v1",
    "http://user@127.0.0.1:11434/v1",
    "http://127.0.0.1:0/v1",
  ]) {
    assert.equal(isLoopbackHttpEndpoint(rejected), false, `expected rejected: ${rejected}`);
  }
});

test("Stage 5+ Task 3 Vision image preparation enforces magic bytes, 4-image & 4MB/8MB limits, and turn-scoped message payloads", () => {
  assert.equal(assistantMaxImageCount, 4);
  assert.equal(assistantMaxSingleImageBytes, 4 * 1024 * 1024);
  assert.equal(assistantMaxTotalImageBytes, 8 * 1024 * 1024);
  assert.equal(isImageFileName("screen.PNG"), true);
  assert.equal(isImageFileName("photo.jpeg"), true);
  assert.equal(isImageFileName("top.webp"), true);
  assert.equal(isImageFileName("anim.gif"), false);

  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const validWebp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);

  // Real magic bytes determine mimeType regardless of misleading file extension, and empty clipboard name auto-generates clean name
  const pngItem = prepareAssistantImageAttachment("  wrong-ext.jpg\r\n ", validPng, 0, 0);
  assert.equal(pngItem.mimeType, "image/png");
  assert.equal(pngItem.name, "wrong-ext.jpg");
  assert.equal(pngItem.byteLength, validPng.byteLength);
  assert.equal(pngItem.dataBase64, Buffer.from(validPng).toString("base64"));
  assert.equal(pngItem.dataUrl, `data:image/png;base64,${pngItem.dataBase64}`);

  const pastedJpeg = prepareAssistantImageAttachment("", validJpeg, 1, pngItem.byteLength);
  assert.equal(pastedJpeg.mimeType, "image/jpeg");
  assert.equal(pastedJpeg.name, "粘贴图片-2.jpg");

  const webpItem = prepareAssistantImageAttachment("", validWebp, 2, pngItem.byteLength + pastedJpeg.byteLength);
  assert.equal(webpItem.mimeType, "image/webp");
  assert.equal(webpItem.name, "粘贴图片-3.webp");

  // Forged extensions / invalid magic bytes (GIF, SVG, RIFF WAVE, plain text) are strictly rejected
  assert.throws(
    () => prepareAssistantImageAttachment("empty.png", new Uint8Array(0), 0, 0),
    /所选图片文件为空/u,
  );
  for (const forged of [
    Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"),
    Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>", "utf-8"),
    Buffer.from("RIFF\x10\x00\x00\x00WAVEfmt ", "latin1"),
    Buffer.from("plain text pretending to be png", "utf-8"),
  ]) {
    assert.throws(
      () => prepareAssistantImageAttachment("forged.png", new Uint8Array(forged), 0, 0),
      /仅支持有效的 PNG、JPEG 或 WebP 图片文件/u,
    );
  }

  // Count limit (4), single image limit (4 MiB), and cumulative limit (8 MiB)
  assert.throws(
    () => prepareAssistantImageAttachment("fifth.png", validPng, 4, 1024),
    /最多附加 4 张图片/u,
  );
  const over4Mb = new Uint8Array(assistantMaxSingleImageBytes + 1);
  over4Mb.set(validPng, 0);
  assert.throws(
    () => prepareAssistantImageAttachment("huge.png", over4Mb, 0, 0),
    /单张图片超过 4 MB 上限/u,
  );
  const exactly3Mb = new Uint8Array(3 * 1024 * 1024);
  exactly3Mb.set(validPng, 0);
  assert.throws(
    () => prepareAssistantImageAttachment("third-3mb.png", exactly3Mb, 2, 6 * 1024 * 1024),
    /总大小超过 8 MB 上限/u,
  );

  // Label formatting stays single-line and bounded <= 140 chars
  assert.equal(formatImageAttachmentLabel([{ name: "err.png", byteLength: 128 * 1024 }]), "err.png (128 KB)");
  assert.equal(
    formatImageAttachmentLabel([
      { name: "err.png", byteLength: 128 * 1024 },
      { name: "top.webp", byteLength: 64 * 1024 },
    ]),
    "2 张（err.png、top.webp）",
  );
  const longMultiLabel = formatImageAttachmentLabel([
    { name: `${"超长截图名称A".repeat(8)}.png`, byteLength: 1024 },
    { name: `${"超长截图名称B".repeat(8)}.png`, byteLength: 1024 },
    { name: `${"超长截图名称C".repeat(8)}.png`, byteLength: 1024 },
    { name: `${"超长截图名称D".repeat(8)}.png`, byteLength: 1024 },
  ]);
  assert.ok(Array.from(longMultiLabel).length <= 140);
  assert.equal(formatMixedAttachmentLabel("prod-web · 面板 1", 2), "prod-web · 面板 1 · 含 2 张图片");
  assert.ok(Array.from(formatMixedAttachmentLabel("主机".repeat(90), 3)).length <= 140);

  // assistantMessages attaches images ONLY to the final user message, falls back to assistantDefaultImagePrompt when question is empty,
  // omits images property when empty, and never re-sends image bytes in subsequent turns
  const history: AssistantTurn[] = [
    { question: "首轮普通问题", answer: "首轮普通回答", attachedTerminal: false, profileRevision: "rev-v" },
  ];
  const withDefaultPrompt = assistantMessages(
    history,
    "   ",
    "",
    "rev-v",
    "主机：prod-gw · 会话：SSH",
    null,
    "",
    [{ mimeType: pngItem.mimeType, dataBase64: pngItem.dataBase64 }],
  );
  assert.equal(withDefaultPrompt.length, 3);
  assert.equal("images" in withDefaultPrompt[0], false);
  assert.equal("images" in withDefaultPrompt[1], false);
  assert.ok(withDefaultPrompt[2].content.startsWith(assistantDefaultImagePrompt));
  assert.equal(withDefaultPrompt[2].role, "user");
  if (withDefaultPrompt[2].role === "user") {
    assert.deepEqual(withDefaultPrompt[2].images, [
      { mimeType: "image/png", dataBase64: pngItem.dataBase64 },
    ]);
  }

  // Subsequent turn after an image turn (attachedTerminal: true) carries zero image bytes and no `images` property
  const followupHistory: AssistantTurn[] = [
    ...history,
    { question: assistantDefaultImagePrompt, answer: "截图中显示 502 错误。", attachedTerminal: true, profileRevision: "rev-v" },
  ];
  const nextTurn = assistantMessages(followupHistory, "继续看日志怎么查？", "", "rev-v");
  assert.equal(nextTurn.length, 3);
  assert.equal("images" in nextTurn[2], false);
  assert.ok(!JSON.stringify(nextTurn).includes(pngItem.dataBase64));
});

test("Stage 5+ Task 4 slash query path guard, template ranking, and user memory prompt block ordering & isolation", () => {
  assert.deepEqual(
    builtInSlashTemplates.map(item => item.command),
    ["diagnose", "explain", "port", "disk", "systemd", "harden"],
  );
  assert.ok(builtInSlashTemplates.every(item => item.builtIn === true));

  // Leading slash query matches ONLY single `/` + 0..24 [a-zA-Z0-9_-] and never hijacks Linux paths or args
  assert.equal(extractLeadingSlashQuery("/"), "");
  assert.equal(extractLeadingSlashQuery("/di"), "di");
  assert.equal(extractLeadingSlashQuery("/K8S-pod_1"), "k8s-pod_1");
  for (const nonSlash of [
    "",
    "/etc/nginx/nginx.conf",
    "/etc/nginx.conf",
    "/var/log/messages",
    "//double",
    "/port 8080",
    " /port",
    "/port\n",
    "/too-long-command-identifier-over-24",
    "检查 /etc/fstab 配置",
  ]) {
    assert.equal(extractLeadingSlashQuery(nonSlash), null, `expected null for: ${nonSlash}`);
  }

  // Custom templates rank ahead of built-ins on empty/prefix match, and command prefix ranks ahead of substring
  const customTemplates = [
    {
      id: "tpl-k8s",
      command: "k8s-pod",
      title: "K8s Pod 异常排查",
      description: "核查 Pod 重启事件与容器端口日志",
      prompt: "请排查异常 Pod 状态与事件：",
    },
    {
      id: "tpl-diag-db",
      command: "diag-db",
      title: "数据库慢查询巡检",
      description: "检查连接池与慢日志",
      prompt: "请只读检查数据库连接数与慢查询状态：",
    },
  ];
  const allTemplates = filterSlashTemplates("", customTemplates);
  assert.equal(allTemplates.length, 8);
  assert.equal(allTemplates[0].command, "k8s-pod");
  assert.equal(allTemplates[0].builtIn, false);
  assert.equal(allTemplates[1].command, "diag-db");
  assert.equal(allTemplates[2].command, "diagnose");
  assert.equal(allTemplates[2].builtIn, true);

  const diagFiltered = filterSlashTemplates("di", customTemplates);
  assert.deepEqual(diagFiltered.map(item => item.command), ["diag-db", "diagnose", "disk"]);

  // `po` matches `port` by command prefix ahead of `k8s-pod` (command substring)
  const poFiltered = filterSlashTemplates("po", customTemplates);
  assert.equal(poFiltered[0].command, "port");
  assert.equal(poFiltered[1].command, "k8s-pod");

  // Chinese title/description substring filtering
  const titleFiltered = filterSlashTemplates("基线", customTemplates);
  assert.deepEqual(titleFiltered.map(item => item.command), ["harden"]);

  // Memory prompt block formatting & <= 2400 char cap & toggle isolation
  const memories = [
    { content: "  目标服务器均为 Rocky Linux 9，\r\n附带回滚步骤  ", enabled: true },
    { content: "已停用的旧偏好条目不应出现", enabled: false },
    { content: "排查 SSH 时优先核查 PasswordAuthentication", enabled: true },
  ];
  assert.equal(formatUserMemoryPromptBlock(memories, false), "");
  assert.equal(formatUserMemoryPromptBlock([{ content: "仅停用项", enabled: false }], true), "");
  const memBlock = formatUserMemoryPromptBlock(memories, true);
  assert.equal(
    memBlock,
    "用户长期运维偏好（请在不违背安全只读与审批策略的前提下遵循）\n"
      + "- 目标服务器均为 Rocky Linux 9， 附带回滚步骤\n"
      + "- 排查 SSH 时优先核查 PasswordAuthentication",
  );

  const oversizedMemories = Array.from({ length: 20 }, (_, idx) => ({
    content: `偏好-${idx}-${"优".repeat(200)}`,
    enabled: true,
  }));
  const cappedBlock = formatUserMemoryPromptBlock(oversizedMemories, true);
  assert.ok(Array.from(cappedBlock).length <= maxUserMemoryPromptChars);

  // Prompt section ordering: question -> sessionInfo -> userMemory -> RAG -> terminal excerpt,
  // while historical turns stay clean without duplicating memory blocks
  const priorTurns: AssistantTurn[] = [
    { question: "上一轮问题", answer: "上一轮回答", attachedTerminal: false, profileRevision: "rev-m" },
  ];
  const orderedMessages = assistantMessages(
    priorTurns,
    "当前排障问题",
    "error: port 8080 refused",
    "rev-m",
    "主机：prod-rocky · 会话：SSH",
    null,
    "本地知识库检索参考片段：\n[1] 《网关手册》\n核对 upstream",
    undefined,
    memBlock,
  );
  assert.equal(orderedMessages.length, 3);
  assert.equal(orderedMessages[0].content, "上一轮问题");
  assert.ok(!orderedMessages[0].content.includes("用户长期运维偏好"));
  const finalPrompt = orderedMessages[2].content;
  const idxQuestion = finalPrompt.indexOf("当前排障问题");
  const idxSession = finalPrompt.indexOf("当前终端会话信息");
  const idxMemory = finalPrompt.indexOf("用户长期运维偏好");
  const idxRag = finalPrompt.indexOf("本地知识库检索参考片段");
  const idxExcerpt = finalPrompt.indexOf("用户确认共享的终端摘录");
  assert.ok(idxQuestion >= 0 && idxQuestion < idxSession);
  assert.ok(idxSession < idxMemory);
  assert.ok(idxMemory < idxRag);
  assert.ok(idxRag < idxExcerpt);

  // When memory is disabled (empty string passed), prompt omits memory block completely
  const withoutMemory = assistantMessages(priorTurns, "关闭记忆后的问题", "", "rev-m", "", null, "", undefined, "");
  assert.ok(!withoutMemory.at(-1)!.content.includes("用户长期运维偏好"));

  // Worst-case full-CJK max-budget stress test: 8000 CJK question + 320 CJK sessionInfo + 20 full CJK preferences
  // + full CJK RAG + 8000 CJK file excerpt strictly respects `maxMessageBytes = 64 KiB` while preserving question intact
  const maxCjkQuestion = "问".repeat(assistantQuestionLimit);
  const maxCjkSession = "信".repeat(assistantSessionInfoLimit);
  const maxCjkRag = formatKnowledgeRagPromptBlock([
    { docId: "d1", docTitle: "生产网关手册", sectionTitle: "第 1 节", snippet: "知".repeat(2_000) },
    { docId: "d2", docTitle: "数据库恢复手册", sectionTitle: "第 2 节", snippet: "识".repeat(2_000) },
    { docId: "d3", docTitle: "内核调优手册", sectionTitle: "第 3 节", snippet: "库".repeat(2_000) },
  ]);
  const maxCjkExcerpt = "摘".repeat(assistantSummaryLimit);
  const maxStressResult = assistantMessages(
    priorTurns,
    maxCjkQuestion,
    maxCjkExcerpt,
    "rev-m",
    maxCjkSession,
    { kind: "local-file", label: "生产网关全量错误日志归档.log" },
    maxCjkRag,
    undefined,
    cappedBlock,
  );
  const stressContent = maxStressResult.at(-1)!.content;
  assert.ok(Buffer.byteLength(stressContent, "utf8") <= 64 * 1024);
  assert.ok(stressContent.startsWith(maxCjkQuestion));
  assert.ok(stressContent.includes(`当前终端会话信息\n${maxCjkSession}`));
  assert.ok(stressContent.includes("用户长期运维偏好"));
  assert.ok(stressContent.includes("本地知识库检索参考片段"));
  assert.ok(stressContent.includes("用户确认共享的文件摘录"));
});

test("Stage 5+ Task 5 hybrid RAG matchSource labels and citation formatting compatibility", () => {
  assert.equal(knowledgeMatchSourceLabel("hybrid"), "混合命中");
  assert.equal(knowledgeMatchSourceLabel("vector"), "语义向量");
  assert.equal(knowledgeMatchSourceLabel("bm25"), "关键词");
  assert.equal(knowledgeMatchSourceLabel(undefined), "关键词");

  const hybridHits = [
    {
      docId: "doc-oom",
      docTitle: "Linux 内核 OOM 排障手册",
      sectionTitle: "异常退出定位",
      snippet: "dmesg 出现 Out of memory: Killed process，需调整 oom_score_adj 与内存限额。",
      fileType: "markdown",
      matchSource: "vector" as const,
      score: 0.19,
    },
    {
      docId: "doc-gw",
      docTitle: "网关 502 应急手册",
      sectionTitle: "排查步骤",
      snippet: "检查 upstream 8080 健康状态。",
      fileType: "docx",
      matchSource: "hybrid" as const,
      score: 0.35,
    },
  ];
  const block = formatKnowledgeRagPromptBlock(hybridHits);
  assert.match(block, /\[1\] 《Linux 内核 OOM 排障手册》 · 异常退出定位/u);
  assert.match(block, /\[2\] 《网关 502 应急手册》 · 排查步骤/u);
  assert.equal(
    formatCitationAuditSummary(hybridHits),
    "已引用知识库：《Linux 内核 OOM 排障手册》、《网关 502 应急手册》（2 处片段）",
  );
  const msgs = assistantMessages([], "应用实例莫名被宿主强杀怎么查？", "", "rev-h", "", null, block);
  assert.equal(msgs.length, 1);
  assert.match(msgs[0].content, /应用实例莫名被宿主强杀怎么查？\n\n本地知识库检索参考片段/u);
});
