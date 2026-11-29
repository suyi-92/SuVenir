import { resolveEndpointPreview } from './endpointPreview.ts';
import { resolveModelCapabilities } from './modelCapabilities.ts';
import {
  formatWorkspaceShortLabel,
  normalizeWorkspaceDisplayPath,
  normalizeWorkspaceKey,
} from './workspacePath.ts';
import type {
  AllowedPrefixesOverview,
  ApplyFileContentInput,
  ApplyFileContentResult,
  ApprovalChoice,
  ApprovalMode,
  AskUserQuestion,
  BackgroundProcessInfo,
  CancelQueuedPromptInput,
  CompactThreadInput,
  CompactThreadResult,
  ContextUsage,
  ConversationItem,
  CreateThreadInput,
  EnqueuePromptInput,
  ExportMarkdownInput,
  ExportMarkdownResult,
  FetchModelsResult,
  FetchProviderModelsInput,
  FileChangeSource,
  FileNetDiffEntry,
  FilePreviewResult,
  ForkThreadInput,
  GitCommitInput,
  GitCommitResult,
  GitFileStatusKind,
  GitWorkingTreeFile,
  GitWorkingTreeOverview,
  HistoryGroup,
  HistoryOverview,
  HistorySearchHit,
  HistorySearchResult,
  ImageAttachmentInput,
  ImageAttachmentMeta,
  ImportCodexConfigResult,
  ImportCodexMcpResult,
  InboxDeliveryMode,
  InspectGitWorkingTreeInput,
  IsolateThreadWorktreeInput,
  McpServerProfile,
  McpServerTestResult,
  McpToolInfo,
  MergeThreadWorktreeInput,
  MergeThreadWorktreeResult,
  ModelOption,
  ModelSelection,
  PerModelCapability,
  PreviewFileApplyInput,
  PreviewFileApplyResult,
  PromptPreset,
  PromptsOverview,
  ProviderProfile,
  ProviderTestResult,
  QueuedPromptItem,
  ReadFilePreviewInput,
  ReasoningEffort,
  RenameThreadInput,
  RespondApprovalInput,
  RespondUserInput,
  RevertFileInput,
  RevertFileResult,
  RuntimeEvent,
  RuntimeEventPayload,
  SaveMcpServerInput,
  SavePromptPresetInput,
  SaveProviderInput,
  SelectModelInput,
  SelectModelResult,
  SetThreadPinnedInput,
  SetWorkspaceInput,
  SkillEntry,
  SkillsOverview,
  StartTurnInput,
  StartTurnOutcome,
  StopBackgroundProcessInput,
  SubscribeOptions,
  SuDexClient,
  TestProviderDraftInput,
  TextAttachmentInput,
  TextAttachmentMeta,
  ThreadSnapshot,
  ThreadSummary,
  TodoItem,
  TurnRecord,
  UndoActionInput,
  UndoTurnInput,
  UndoTurnResult,
  UpdateAllowedPrefixInput,
  UpdateThreadSettingsInput,
  UserQuestionAnswer,
  WorkspaceInfo,
  WorkspaceScopeInput,
} from './types.ts';

export interface MockClientOptions {
  chunkDelayMs?: number;
  seedSampleHistory?: boolean;
  initialWorkspacePath?: string | null;
  seedMissingWorkspace?: boolean;
  emptyProjects?: boolean;
}

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const MOCK_WORKSPACE_FILES: readonly string[] = [
  'src/',
  'packages/ui/src/',
  'crates/runtime/',
  'src/App.tsx',
  'src/SessionLatencyHint.tsx',
  'packages/ui/src/SuDexPanel.tsx',
  'packages/ui/src/types.ts',
  'packages/ui/src/styles.css',
  'crates/runtime/src/lib.rs',
  'crates/runtime/src/context.rs',
  'crates/local-tools/src/process.rs',
  'README.md',
];

interface MockFileChange {
  id: string;
  turnId: string;
  actionItemId: string;
  undoToken: string | null;
  filePath: string;
  existedBefore: boolean;
  existedAfter?: boolean;
  oldContent: string;
  newContent: string;
  source: FileChangeSource;
  undone: boolean;
}

function computeMockHash(text: string | undefined): string {
  if (text === undefined) return 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.repeat(4);
}

const INITIAL_MOCK_FILES: Record<string, string> = {
  'src/App.tsx': [
    'import React from "react";',
    'import { SessionLatencyHint } from "./SessionLatencyHint";',
    '',
    'export function App() {',
    '  return (',
    '    <main className="app-shell">',
    '      <SessionLatencyHint latencyMs={18} />',
    '    </main>',
    '  );',
    '}',
  ].join('\n'),
  'src/SessionLatencyHint.tsx': [
    'import React from "react";',
    '',
    'export function SessionLatencyHint({ latencyMs }: { latencyMs: number }) {',
    '  return <span>{`${latencyMs} ms`}</span>;',
    '}',
  ].join('\n'),
  'packages/ui/src/SuDexPanel.tsx': [
    'import React from "react";',
    'import { Badge, Button, Stack } from "@sukit/primitives";',
    'import { ComposerCard, DiffView } from "@sukit/workbench";',
    '',
    'export function SuDexPanel() {',
    '  // PlanOnly 模式与右栏净变更抽屉主组件入口',
    '  const [changesDrawerOpen, setChangesDrawerOpen] = React.useState(false);',
    '  return <div data-testid="sudex-panel-preview" />;',
    '}',
  ].join('\n'),
  'crates/runtime/src/lib.rs': [
    'pub const MAX_TOOL_ROUNDS: usize = 16;',
    '',
    'pub struct SuDexRuntime {',
    '    // SQLite 单事务开轮与持久化编辑快照协调器',
    '}',
  ].join('\n'),
};

function buildSimpleMockDiff(relPath: string, oldText: string, newText: string): {
  unifiedDiff: string;
  addedLines: number;
  removedLines: number;
} {
  const oldLines = oldText ? oldText.split('\n') : [];
  const newLines = newText ? newText.split('\n') : [];
  if (oldText === newText) {
    return {
      unifiedDiff: `--- a/${relPath}\n+++ b/${relPath}\n@@ 无行内容变更 @@\n`,
      addedLines: 0,
      removedLines: 0,
    };
  }
  let p = 0;
  while (p < oldLines.length && p < newLines.length && oldLines[p] === newLines[p]) {
    p += 1;
  }
  let s = 0;
  while (
    s < oldLines.length - p &&
    s < newLines.length - p &&
    oldLines[oldLines.length - 1 - s] === newLines[newLines.length - 1 - s]
  ) {
    s += 1;
  }
  const delSlice = oldLines.slice(p, oldLines.length - s);
  const addSlice = newLines.slice(p, newLines.length - s);
  const ctxStart = Math.max(0, p - 2);
  const ctxBefore = oldLines.slice(ctxStart, p);
  const ctxAfter = oldLines.slice(oldLines.length - s, Math.min(oldLines.length, oldLines.length - s + 2));
  const oldCount = ctxBefore.length + delSlice.length + ctxAfter.length;
  const newCount = ctxBefore.length + addSlice.length + ctxAfter.length;
  const lines = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${ctxStart + 1},${oldCount} +${ctxStart + 1},${newCount} @@`,
    ...ctxBefore.map((l) => ` ${l}`),
    ...delSlice.map((l) => `-${l}`),
    ...addSlice.map((l) => `+${l}`),
    ...ctxAfter.map((l) => ` ${l}`),
  ];
  return {
    unifiedDiff: `${lines.join('\n')}\n`,
    addedLines: addSlice.length,
    removedLines: delSlice.length,
  };
}

interface InternalThread {
  id: string;
  title: string;
  scopeLabel: string | null;
  workspaceRoot: string | null;
  worktreeBranch: string | null;
  worktreeBaseRoot: string | null;
  pinned: boolean;
  activeProviderId: string;
  activeModelId: string;
  pendingModelSwitch: ModelSelection | null;
  hasLocalHistory: boolean;
  reasoningEffort: ReasoningEffort;
  approvalMode: ApprovalMode;
  fastMode: boolean;
  contextWindowOverride: number | null;
  compactionSummary: string | null;
  compactionCutoffIndex: number;
  queuedPrompts: QueuedPromptItem[];
  todos: TodoItem[];
  fileChanges: MockFileChange[];
  turns: TurnRecord[];
  items: ConversationItem[];
  updatedAt: number;
}

function validateMockEndpoint(raw: string): { normalized: string; isLocalLoopback: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('接口地址不能为空');
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('接口地址格式无效');
  }
  const host = url.hostname.toLowerCase();
  const isLocalLoopback =
    host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalLoopback)) {
    throw new Error(
      '公网接口强制要求 https://；http:// 仅允许 localhost / 127.0.0.1 / [::1] 本地回环地址',
    );
  }
  return { normalized: trimmed, isLocalLoopback };
}

function buildSnippet(text: string, needle: string, radius = 28): string {
  const clean = text
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const lower = clean.toLowerCase();
  const idx = lower.indexOf(needle.toLowerCase());
  if (idx === -1) {
    return clean.length > radius * 2 ? `${clean.slice(0, radius * 2)}…` : clean;
  }
  const start = Math.max(0, idx - radius);
  const end = Math.min(clean.length, idx + needle.length + radius);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

export function createInMemorySuDexClient(options: MockClientOptions = {}): SuDexClient {
  const chunkDelayMs = options.chunkDelayMs ?? 35;
  const nowBase = Date.now();
  let seq = 0;
  let idSeq = 1;

  const secrets = new Map<string, string>([
    ['openai', 'sk-demo-openai'],
    ['anthropic', 'sk-demo-anthropic'],
    ['deepseek', 'sk-demo-deepseek'],
    ['openrouter', 'sk-demo-openrouter'],
  ]);
  const mcpSecrets = new Map<string, string>();
  const disabledSkillIds = new Set<string>(['global:rust-audit']);
  let activePromptPresetId: string | null = null;
  const builtinPromptPresets: PromptPreset[] = [
    {
      id: 'builtin-default',
      name: '默认务实助手',
      description: '克制、准确、先取证再修改，直接给出清晰结论与可验证方案。',
      content: '请保持务实、克制、准确的工程协作风格：先核对现有代码与事实证据，再给出最小可行修改方案。',
      isBuiltin: true,
    },
    {
      id: 'builtin-reviewer',
      name: '严格代码审阅',
      description: '优先排查安全、并发、边界条件与回归风险，按 P0-P3 分级并标明精确行号。',
      content: '你正在执行严格代码审阅。请按 P0-P3 分级列出安全、并发、边界和回归风险。',
      isBuiltin: true,
    },
    {
      id: 'builtin-concise',
      name: '极简中文直答',
      description: '直奔主题、少铺垫，优先输出可执行代码、命令与最小结论要点。',
      content: '请使用精炼中文直接回答：跳过寒暄与冗长铺垫，代码与命令优先。',
      isBuiltin: true,
    },
  ];
  const customPromptPresets: PromptPreset[] = [];
  const mcpServers: McpServerProfile[] = [
    {
      id: 'docs-http',
      name: '本地文档检索 MCP',
      transport: 'streamableHttp',
      enabled: true,
      command: null,
      args: [],
      envKeys: [],
      env: {},
      endpoint: 'http://127.0.0.1:8787/mcp',
      hasAuthToken: false,
      isLocalLoopback: true,
      approvalPolicy: 'alwaysAsk',
      disabledTools: [],
      cachedTools: [
        {
          name: 'search_docs',
          qualifiedName: 'mcp__docs-http__search_docs',
          description: '在本地工程文档中按关键词检索规范条目',
          inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
          readOnlyHint: true,
          destructiveHint: false,
          disabled: false,
        },
        {
          name: 'purge_cache',
          qualifiedName: 'mcp__docs-http__purge_cache',
          description: '清空远端文档索引缓存',
          inputSchema: { type: 'object', properties: {} },
          readOnlyHint: false,
          destructiveHint: true,
          disabled: false,
        },
      ],
      lastCheckedAt: nowBase - 30_000,
      lastError: null,
    },
  ];

  function mockProjectCatalog(ws: string) {
    const project = formatWorkspaceShortLabel(ws).toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    return project === 'sudex'
      ? { command: 'Fix-Issue', skill: 'mesh-check', server: 'github-docs' }
      : { command: `check-${project}`, skill: `${project}-check`, server: `${project}-docs` };
  }

  function buildMockSkillsOverview(scope?: WorkspaceScopeInput): SkillsOverview {
    const { effectiveWs: ws } = resolveMockWorkspaceScope(scope?.threadId, scope?.workspaceRoot);
    const project = ws ? mockProjectCatalog(ws) : null;
    const skills: SkillEntry[] = [];
    if (ws && project) {
      skills.push(
        {
          id: 'project:sukit-ui',
          name: 'sukit-ui',
          description: '在消费 @sukit/core 的前端或桌面工程中新增、修改与验收界面的标准工作流。',
          scope: 'project',
          sourceLabel: '相邻套件 (../SuKit/skills)',
          rootDir: `${ws}\\..\\SuKit\\skills\\sukit-ui`,
          skillFilePath: `${ws}\\..\\SuKit\\skills\\sukit-ui\\SKILL.md`,
          enabled: !disabledSkillIds.has('project:sukit-ui'),
        },
        {
          id: `project:${project.skill}`,
          name: project.skill,
          description: '检查工作区网格算法与拓扑边界条件的项目级 Skill。',
          scope: 'project',
          sourceLabel: '项目 (.agents/skills)',
          rootDir: `${ws}\\.agents\\skills\\${project.skill}`,
          skillFilePath: `${ws}\\.agents\\skills\\${project.skill}\\SKILL.md`,
          enabled: !disabledSkillIds.has(`project:${project.skill}`),
        },
      );
    }
    skills.push({
      id: 'global:rust-audit',
      name: 'rust-audit',
      description: '排查 Rust 异步锁序、TOCTOU 与不安全内存边界的全局 Skill。',
      scope: 'global',
      sourceLabel: '全局 (.codex/skills)',
      rootDir: 'C:\\Users\\demo\\.codex\\skills\\rust-audit',
      skillFilePath: 'C:\\Users\\demo\\.codex\\skills\\rust-audit\\SKILL.md',
      enabled: !disabledSkillIds.has('global:rust-audit'),
    });
    const projectRules = ws
      ? [
          {
            filename: 'AGENTS.md',
            path: `${ws}\\AGENTS.md`,
            charCount: 1420,
          },
        ]
      : [];
    return {
      skills,
      commands: project ? [{
        name: project.command,
        description: '修复指定问题',
        scope: 'project',
        sourceLabel: '项目 (.claude/commands)',
        filePath: `${ws}\\.claude\\commands\\${project.command}.md`,
      }] : [],
      projectRules,
      workspaceRoot: ws,
    };
  }

  function buildMockPromptsOverview(scope?: WorkspaceScopeInput): PromptsOverview {
    return {
      presets: [
        ...builtinPromptPresets.map((p) => ({ ...p })),
        ...customPromptPresets.map((p) => ({ ...p })),
      ],
      activePresetId: activePromptPresetId,
      projectRules: buildMockSkillsOverview(scope).projectRules,
    };
  }

  function sanitizeMockMcpId(raw: string): string {
    const clean = raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return clean.slice(0, 24) || `mcp-${idSeq++}`;
  }

  const providers: ProviderProfile[] = [
    {
      id: 'openai',
      name: 'OpenAI',
      protocol: 'openAiResponses',
      endpoint: 'https://api.openai.com/v1',
      hasApiKey: true,
      isLocalLoopback: false,
      models: [
        { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
        { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
        { id: 'gpt-5.5', label: 'GPT-5.5' },
        { id: 'gpt-5.4', label: 'GPT-5.4' },
      ],
      defaultModel: 'gpt-6.2-sol',
      externalConsentGranted: false,
      verifiedAt: nowBase - 60_000,
      capabilities: {
        supportsTools: true,
        supportsVision: true,
        supportsReasoning: true,
        contextWindow: null,
      },
    },
    {
      id: 'anthropic',
      name: 'Anthropic Claude',
      protocol: 'anthropicMessages',
      endpoint: 'https://api.anthropic.com/v1',
      hasApiKey: true,
      isLocalLoopback: false,
      models: [
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
        { id: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
        { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
      ],
      defaultModel: 'claude-sonnet-4-6',
      externalConsentGranted: false,
      verifiedAt: nowBase - 60_000,
      capabilities: {
        supportsTools: true,
        supportsVision: true,
        supportsReasoning: true,
        contextWindow: null,
      },
    },
    {
      id: 'deepseek',
      name: 'DeepSeek / OpenAI 兼容',
      protocol: 'openAiChatCompletions',
      endpoint: 'https://api.deepseek.com/v1',
      hasApiKey: true,
      isLocalLoopback: false,
      models: [
        { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
        { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' },
        { id: 'deepseek-chat', label: 'DeepSeek V3.2' },
        { id: 'deepseek-reasoner', label: 'DeepSeek R1' },
      ],
      defaultModel: 'deepseek-v4-pro',
      externalConsentGranted: false,
      verifiedAt: nowBase - 60_000,
      capabilities: {
        supportsTools: true,
        supportsVision: false,
        supportsReasoning: true,
        contextWindow: null,
      },
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      protocol: 'openAiChatCompletions',
      endpoint: 'https://openrouter.ai/api/v1',
      hasApiKey: true,
      isLocalLoopback: false,
      models: [
        { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol' },
        { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
        { id: 'openai/gpt-5.4', label: 'GPT-5.4' },
      ],
      defaultModel: 'openai/gpt-6.2-sol',
      externalConsentGranted: false,
      verifiedAt: nowBase - 60_000,
      capabilities: {
        supportsTools: true,
        supportsVision: true,
        supportsReasoning: true,
        contextWindow: null,
      },
    },
    {
      id: 'ollama',
      name: 'Ollama 本地',
      protocol: 'openAiChatCompletions',
      endpoint: 'http://127.0.0.1:11434/v1',
      hasApiKey: false,
      isLocalLoopback: true,
      models: [
        { id: 'qwen2.5-coder:14b', label: 'Qwen 2.5 Coder 14B' },
        { id: 'deepseek-r1:14b', label: 'DeepSeek R1 14B (本地)' },
      ],
      defaultModel: 'qwen2.5-coder:14b',
      externalConsentGranted: true,
      verifiedAt: nowBase - 60_000,
      capabilities: {
        supportsTools: true,
        supportsVision: false,
        supportsReasoning: true,
        contextWindow: 32_768,
      },
    },
  ];

  const threads = new Map<string, InternalThread>();
  const mockFiles = new Map<string, string>(Object.entries(INITIAL_MOCK_FILES));
  const committedBaselineFiles = new Map<string, string>(Object.entries(INITIAL_MOCK_FILES));
  const worktreeAheadMap = new Map<string, number>();
  const mockBgProcesses = new Map<string, BackgroundProcessInfo>();
  const failOnceTriggered = new Set<string>();
  const runningTimers = new Map<string, { turnId: string; cancel: () => void }>();
  const pendingApprovals = new Map<
    string,
    {
      approvalId: string;
      planDigest: string;
      category: string;
      suggestedPrefix?: string | null;
      workspaceRoot: string | null;
      resolve: (choice: ApprovalChoice) => void;
    }
  >();
  const pendingUserInputs = new Map<
    string,
    {
      requestId: string;
      resolve: (resp: { answers: UserQuestionAnswer[]; skipped: boolean }) => void;
    }
  >();
  const threadApprovals = new Set<string>();
  const allowedCommandPrefixes = new Map<string, Set<string>>();
  const eventLog: RuntimeEvent[] = [];
  const listeners = new Set<SubscribeOptions>();
  let recentWorkspaces: string[] = [];

  function recordRecentWorkspace(rawPath: string) {
    const cleaned = normalizeWorkspaceDisplayPath(rawPath);
    const cleanedKey = normalizeWorkspaceKey(cleaned);
    if (!cleaned || !cleanedKey) return;
    recentWorkspaces = [
      cleaned,
      ...recentWorkspaces.filter((p) => normalizeWorkspaceKey(p) !== cleanedKey),
    ].slice(0, 8);
  }

  function buildMockWorkspaceInfo(rawPath: string | null | undefined): WorkspaceInfo {
    const cleaned = normalizeWorkspaceDisplayPath(rawPath);
    if (!cleaned) {
      return {
        rootPath: null,
        displayName: null,
        isGitRepo: false,
        gitBranch: null,
        hasSukitSkill: false,
        hasSukitChecker: false,
        recentWorkspaces: [...recentWorkspaces],
      };
    }
    recordRecentWorkspace(cleaned);
    const displayName = formatWorkspaceShortLabel(cleaned);
    return {
      rootPath: cleaned,
      displayName,
      isGitRepo: true,
      gitBranch: 'main',
      hasSukitSkill: true,
      hasSukitChecker: true,
      recentWorkspaces: [...recentWorkspaces],
    };
  }

  let workspaceInfo: WorkspaceInfo = buildMockWorkspaceInfo(
    options.initialWorkspacePath ?? null,
  );

  if (options.seedSampleHistory !== false) {
    const yesterday = nowBase - 86_400_000 - 3_600_000;
    const earlierToday = nowBase - 7_200_000;

    threads.set('thread-seed-cert', {
      id: 'thread-seed-cert',
      title: '网关 TLS 证书续期与 443 端口排查',
      scopeLabel: 'SuTerm · prod-gateway',
      workspaceRoot: null,
      worktreeBranch: null,
      worktreeBaseRoot: null,
      pinned: false,
      activeProviderId: 'anthropic',
      activeModelId: 'claude-sonnet-4-5',
      pendingModelSwitch: null,
      hasLocalHistory: false,
      reasoningEffort: 'auto',
      approvalMode: 'confirmWrites',
      fastMode: false,
      contextWindowOverride: null,
      compactionSummary: null,
      compactionCutoffIndex: 0,
      queuedPrompts: [],
      todos: [],
      fileChanges: [],
      updatedAt: earlierToday,
      turns: [
        {
          id: 'turn-seed-1',
          threadId: 'thread-seed-cert',
          clientCommandId: 'seed-cmd-1',
          providerId: 'anthropic',
          modelId: 'claude-sonnet-4-5',
          status: 'completed',
          error: null,
          startedAt: earlierToday - 10_000,
          finishedAt: earlierToday,
        },
      ],
      items: [
        {
          kind: 'userMessage',
          id: 'item-seed-u1',
          turnId: 'turn-seed-1',
          text: '线上反向代理 443 端口握手偶发超时，请帮我核对 TLS 证书链与续期配置。',
          contextLabel: '@工作区',
          createdAt: earlierToday - 9_000,
        },
        {
          kind: 'action',
          id: 'item-seed-act1',
          turnId: 'turn-seed-1',
          toolCallId: 'call-seed-1',
          verb: '检查配置',
          targetLabel: '/etc/nginx/conf.d/gateway.conf',
          detail: '已读取 ssl_certificate 与 OCSP stapling 配置段',
          state: 'succeeded',
          operationId: 'op-seed-1',
          artifactRef: null,
          createdAt: earlierToday - 6_000,
        },
        {
          kind: 'assistantMessage',
          id: 'item-seed-a1',
          turnId: 'turn-seed-1',
          text: [
            '### 排查结论',
            '- 443 端口使用的中级**证书**缺少完整链拼接，部分客户端会额外触发 AIA 拉取。',
            '- 建议将 `fullchain.pem` 配置为唯一证书入口并执行平滑重载：',
            '```bash',
            'nginx -t && systemctl reload nginx',
            '```',
          ].join('\n'),
          providerId: 'anthropic',
          modelId: 'claude-sonnet-4-5',
          streaming: false,
          interrupted: false,
          createdAt: earlierToday - 2_000,
          usage: {
            inputTokens: 640,
            cacheReadTokens: 2560,
            cacheWriteTokens: 0,
            outputTokens: 186,
            reasoningTokens: 0,
            ttftMs: 280,
            durationMs: 2150,
          },
        },
      ],
    });

    threads.set('thread-seed-lock', {
      id: 'thread-seed-lock',
      title: '异步运行时互斥锁顺序审查',
      scopeLabel: 'SuDex · crates/runtime',
      workspaceRoot: options.emptyProjects ? null : 'D:\\SuMeshing\\SuVenir\\SuDex',
      worktreeBranch: null,
      worktreeBaseRoot: null,
      pinned: false,
      activeProviderId: 'openai',
      activeModelId: 'gpt-5.4',
      pendingModelSwitch: null,
      hasLocalHistory: false,
      reasoningEffort: 'auto',
      approvalMode: 'confirmWrites',
      fastMode: false,
      contextWindowOverride: null,
      compactionSummary: null,
      compactionCutoffIndex: 0,
      queuedPrompts: [],
      todos: [],
      fileChanges: [],
      updatedAt: yesterday,
      turns: [
        {
          id: 'turn-seed-2',
          threadId: 'thread-seed-lock',
          clientCommandId: 'seed-cmd-2',
          providerId: 'openai',
          modelId: 'gpt-5.4',
          status: 'completed',
          error: null,
          startedAt: yesterday - 5_000,
          finishedAt: yesterday,
        },
      ],
      items: [
        {
          kind: 'userMessage',
          id: 'item-seed-u2',
          turnId: 'turn-seed-2',
          text: '为什么跨 await 持有标准库互斥锁会导致工作线程饥饿？',
          contextLabel: null,
          createdAt: yesterday - 4_000,
        },
        {
          kind: 'assistantMessage',
          id: 'item-seed-a2',
          turnId: 'turn-seed-2',
          text: '同步锁在 `await` 挂起前必须先释放作用域，将磁盘写入收敛在短临界区内，避免死锁与调度阻塞。',
          providerId: 'openai',
          modelId: 'gpt-5.4',
          streaming: false,
          interrupted: false,
          createdAt: yesterday,
          usage: {
            inputTokens: 320,
            cacheReadTokens: 960,
            cacheWriteTokens: 0,
            outputTokens: 94,
            reasoningTokens: 42,
            ttftMs: 310,
            durationMs: 1420,
          },
        },
      ],
    });

    if (options.seedMissingWorkspace) {
      const twoDaysAgo = nowBase - 48 * 60 * 60 * 1000;
      threads.set('thread-seed-missing', {
        id: 'thread-seed-missing',
        title: '旧项目归档会话（目录已移除）',
        scopeLabel: '@ArchivedRepo',
        workspaceRoot: 'D:\\__nonexistent__\\ArchivedRepo',
        worktreeBranch: null,
        worktreeBaseRoot: null,
        pinned: false,
        activeProviderId: 'openai',
        activeModelId: 'gpt-5.4',
        pendingModelSwitch: null,
        hasLocalHistory: false,
        reasoningEffort: 'auto',
        approvalMode: 'confirmWrites',
        fastMode: false,
        contextWindowOverride: null,
        compactionSummary: null,
        compactionCutoffIndex: 0,
        queuedPrompts: [],
        todos: [],
        fileChanges: [],
        updatedAt: twoDaysAgo,
        turns: [
          {
            id: 'turn-seed-missing',
            threadId: 'thread-seed-missing',
            clientCommandId: 'seed-cmd-missing',
            providerId: 'openai',
            modelId: 'gpt-5.4',
            status: 'completed',
            error: null,
            startedAt: twoDaysAgo - 3_000,
            finishedAt: twoDaysAgo,
          },
        ],
        items: [
          {
            kind: 'userMessage',
            id: 'item-seed-missing-u1',
            turnId: 'turn-seed-missing',
            text: '回顾旧项目的打包脚本边界。',
            contextLabel: '@ArchivedRepo',
            createdAt: twoDaysAgo - 2_000,
          },
          {
            kind: 'assistantMessage',
            id: 'item-seed-missing-a1',
            turnId: 'turn-seed-missing',
            text: '原项目目录已归档，本会话历史内容仍可在本地只读查阅。',
            providerId: 'openai',
            modelId: 'gpt-5.4',
            streaming: false,
            interrupted: false,
            createdAt: twoDaysAgo,
          },
        ],
      });
    }
  }

  function nextId(prefix: string): string {
    idSeq += 1;
    return `${prefix}-${Date.now()}-${idSeq}`;
  }

  function emit(threadId: string, payload: RuntimeEventPayload): RuntimeEvent {
    seq += 1;
    const ev: RuntimeEvent = {
      seq,
      threadId,
      timestamp: Date.now(),
      payload,
    };
    eventLog.push(ev);
    if (eventLog.length > 1000) {
      eventLog.shift();
    }
    for (const sub of listeners) {
      if (!sub.threadId || sub.threadId === threadId) {
        sub.onEvent(ev);
      }
    }
    return ev;
  }

  function estimateMockTokens(str: string): number {
    if (!str) return 0;
    let ascii = 0;
    let nonAscii = 0;
    for (const ch of str) {
      if (ch.charCodeAt(0) < 128) ascii += 1;
      else nonAscii += 1;
    }
    return Math.max(1, Math.ceil(ascii / 4 + nonAscii / 1.5));
  }

  function computeMockContextUsage(t: InternalThread): ContextUsage {
    const prov = providers.find((p) => p.id === t.activeProviderId);
    const resolvedCaps = prov
      ? resolveModelCapabilities(prov.protocol, t.activeModelId, prov.capabilities)
      : null;
    const contextWindow = Math.max(
      4096,
      t.contextWindowOverride ??
        resolvedCaps?.contextWindow ??
        prov?.capabilities.contextWindow ??
        128_000,
    );
    let tokens = 48; // base system prompt
    if (t.compactionSummary) {
      tokens += estimateMockTokens(t.compactionSummary) + 24;
    }
    const activeItems = t.items.slice(t.compactionCutoffIndex);
    let activeMessageCount = 0;
    const perItemTokens: number[] = [];
    let latestRouteAnchor: { idx: number; promptTokens: number } | null = null;

    for (let idx = 0; idx < activeItems.length; idx += 1) {
      const it = activeItems[idx]!;
      let itemTok = 0;
      if (it.kind === 'userMessage') {
        activeMessageCount += 1;
        itemTok += estimateMockTokens(it.text) + 6;
        for (const rf of it.referencedFiles ?? []) {
          itemTok += estimateMockTokens(rf) + 120;
        }
        for (const att of it.attachments ?? []) {
          itemTok += 1024 + estimateMockTokens(att.name);
        }
        for (const tatt of it.textAttachments ?? []) {
          itemTok += Math.min(3000, Math.ceil(tatt.byteLen / 4)) + estimateMockTokens(tatt.name);
        }
      } else if (it.kind === 'assistantMessage' && it.text.trim()) {
        activeMessageCount += 1;
        itemTok += estimateMockTokens(it.text) + 6;
      } else if (it.kind === 'action') {
        activeMessageCount += 1;
        itemTok +=
          estimateMockTokens(`${it.verb} ${it.targetLabel}`) +
          estimateMockTokens(it.detail ?? '') +
          estimateMockTokens(it.outputText ?? '') +
          8;
      }
      perItemTokens.push(itemTok);
      tokens += itemTok;

      if (
        it.kind === 'assistantMessage' &&
        it.usage &&
        it.providerId === t.activeProviderId &&
        it.modelId === t.activeModelId
      ) {
        const promptTotal =
          it.usage.inputTokens +
          (it.usage.cacheReadTokens ?? 0) +
          (it.usage.cacheWriteTokens ?? 0);
        if (promptTotal > 0) {
          latestRouteAnchor = { idx, promptTokens: promptTotal };
        }
      }
    }

    let effectiveTokens = tokens;
    let anchoredToProviderUsage = false;
    if (latestRouteAnchor) {
      let tailDelta = 0;
      for (let i = latestRouteAnchor.idx; i < perItemTokens.length; i += 1) {
        tailDelta += perItemTokens[i] ?? 0;
      }
      effectiveTokens = latestRouteAnchor.promptTokens + tailDelta;
      anchoredToProviderUsage = true;
    }

    let lastStepCacheHitPercent: number | undefined;
    let sessionInputTokens = 0;
    let sessionCacheReadTokens = 0;
    let sessionOutputTokens = 0;
    let lastTtftMs: number | null = null;
    let lastDurationMs: number | null = null;
    let lastOutputTokens: number | null = null;
    for (const it of t.items) {
      if (it.kind === 'assistantMessage' && !it.streaming) lastStepCacheHitPercent = undefined;
      if (it.kind === 'assistantMessage' && it.usage) {
        const cacheRead = it.usage.cacheReadTokens ?? 0;
        const pTotal =
          it.usage.inputTokens + cacheRead + (it.usage.cacheWriteTokens ?? 0);
        lastStepCacheHitPercent = it.usage.cacheReadTokens != null && pTotal > 0
          ? Math.round((cacheRead / pTotal) * 100) : undefined;
        sessionInputTokens += pTotal;
        sessionCacheReadTokens += cacheRead;
        sessionOutputTokens += it.usage.outputTokens;
        if (it.usage.ttftMs != null || it.usage.durationMs != null || it.usage.outputTokens > 0) {
          lastTtftMs = it.usage.ttftMs ?? null;
          lastDurationMs = it.usage.durationMs ?? null;
          lastOutputTokens = it.usage.outputTokens > 0 ? it.usage.outputTokens : null;
        }
      }
    }

    const usagePercent = Math.min(
      100,
      Math.max(0, Math.round((effectiveTokens / contextWindow) * 100)),
    );
    return {
      estimatedTokens: effectiveTokens,
      contextWindow,
      usagePercent,
      activeMessageCount,
      hasCompactionSummary: Boolean(t.compactionSummary),
      anchoredToProviderUsage,
      lastStepCacheHitPercent,
      cacheStatusNote: lastStepCacheHitPercent ? '命中前缀缓存' : undefined,
      sessionInputTokens,
      sessionCacheReadTokens,
      sessionOutputTokens,
      lastTtftMs,
      lastDurationMs,
      lastOutputTokens,
    };
  }

  function toSummary(t: InternalThread): ThreadSummary {
    const lastTurn = t.turns.length > 0 ? t.turns[t.turns.length - 1]! : null;
    return {
      id: t.id,
      title: t.title,
      scopeLabel: t.scopeLabel,
      workspaceRoot: t.workspaceRoot,
      worktreeBranch: t.worktreeBranch,
      worktreeBaseRoot: t.worktreeBaseRoot,
      pinned: t.pinned,
      activeProviderId: t.activeProviderId,
      activeModelId: t.activeModelId,
      pendingModelSwitch: t.pendingModelSwitch ? { ...t.pendingModelSwitch } : null,
      hasLocalHistory: t.hasLocalHistory,
      runningTurnId: runningTimers.get(t.id)?.turnId ?? null,
      hasPendingApproval: pendingApprovals.has(t.id) || pendingUserInputs.has(t.id),
      lastTurnStatus: lastTurn ? lastTurn.status : null,
      queuedCount: t.queuedPrompts.length,
      updatedAt: t.updatedAt,
      reasoningEffort: t.reasoningEffort,
      approvalMode: t.approvalMode,
      fastMode: t.fastMode,
    };
  }

  function computeMockNetDiffs(t: InternalThread): FileNetDiffEntry[] {
    const active = t.fileChanges.filter((c) => !c.undone);
    const order: string[] = [];
    const grouped = new Map<string, MockFileChange[]>();
    for (const ch of active) {
      if (!grouped.has(ch.filePath)) {
        order.push(ch.filePath);
        grouped.set(ch.filePath, []);
      }
      grouped.get(ch.filePath)!.push(ch);
    }
    const entries: FileNetDiffEntry[] = [];
    for (const filePath of order) {
      const rows = grouped.get(filePath) ?? [];
      const turnIds = [...new Set(rows.map((r) => r.turnId))];
      const editRows = rows.filter((r) => r.source === 'fileEdit');
      if (editRows.length === 0) {
        entries.push({
          filePath,
          source: 'shellDetected',
          editCount: rows.length,
          addedLines: 0,
          removedLines: 0,
          unifiedDiff: null,
          canRevertFile: false,
          conflictReason: '由命令行工具产生的变更，未托管编辑前基线快照',
          turnIds,
        });
        continue;
      }
      const first = editRows[0]!;
      const last = editRows[editRows.length - 1]!;
      const lastExistedAfter = last.existedAfter ?? true;
      const liveContent = mockFiles.get(filePath);
      if (
        first.existedBefore &&
        lastExistedAfter &&
        first.oldContent === last.newContent &&
        liveContent === first.oldContent
      ) {
        continue;
      }
      if (!first.existedBefore && !lastExistedAfter && liveContent === undefined) {
        continue;
      }
      const canRevertFile = lastExistedAfter
        ? liveContent === last.newContent
        : liveContent === undefined;
      const conflictReason = canRevertFile
        ? null
        : '文件已在外部被修改，回退已锁定以保护最新内容';
      const diff = buildSimpleMockDiff(
        filePath,
        first.existedBefore ? first.oldContent : '',
        lastExistedAfter ? last.newContent : '',
      );
      entries.push({
        filePath,
        source: 'fileEdit',
        editCount: editRows.length,
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        unifiedDiff: diff.unifiedDiff,
        canRevertFile,
        conflictReason,
        turnIds,
      });
    }
    return entries;
  }

  function toSnapshot(t: InternalThread): ThreadSnapshot {
    return {
      id: t.id,
      title: t.title,
      scopeLabel: t.scopeLabel,
      workspaceRoot: t.workspaceRoot,
      worktreeBranch: t.worktreeBranch,
      worktreeBaseRoot: t.worktreeBaseRoot,
      pinned: t.pinned,
      activeProviderId: t.activeProviderId,
      activeModelId: t.activeModelId,
      pendingModelSwitch: t.pendingModelSwitch ? { ...t.pendingModelSwitch } : null,
      hasLocalHistory: t.hasLocalHistory,
      turns: t.turns.map((tr) => ({ ...tr })),
      items: t.items.map((it) => structuredClone(it)),
      queuedPrompts: structuredClone(t.queuedPrompts),
      todos: structuredClone(t.todos),
      netFileDiffs: computeMockNetDiffs(t),
      latestSeq: seq,
      updatedAt: t.updatedAt,
      reasoningEffort: t.reasoningEffort,
      approvalMode: t.approvalMode,
      fastMode: t.fastMode,
      contextWindowOverride: t.contextWindowOverride,
      contextUsage: computeMockContextUsage(t),
    };
  }

  const mockTextAttachmentContents = new Map<string, string>();

  function parseMockAttachments(rawAttachments: ImageAttachmentInput[]): ImageAttachmentMeta[] {
    if (rawAttachments.length > 4) throw new Error('单轮最多附加 4 张图片');
    const allowedMimes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    return rawAttachments.map((att, idx) => {
      const mime = att.mimeType.trim().toLowerCase();
      if (!allowedMimes.has(mime)) {
        throw new Error(`不支持的图片格式：${att.mimeType}`);
      }
      const rawB64 = att.base64Data.includes(';base64,')
        ? att.base64Data.split(';base64,')[1] ?? ''
        : att.base64Data;
      return {
        id: `mock-img-${Date.now()}-${idx}`,
        name: att.name || `image-${idx + 1}.png`,
        mimeType: mime,
        byteLen: Math.floor((rawB64.length * 3) / 4),
        previewDataUrl: `data:${mime};base64,${rawB64}`,
      };
    });
  }

  function parseMockTextAttachments(
    rawTextAttachments: TextAttachmentInput[],
  ): TextAttachmentMeta[] {
    if (rawTextAttachments.length > 4) {
      throw new Error('单轮最多附加 4 个文本或日志文件');
    }
    return rawTextAttachments.map((item, idx) => {
      const cleanName = (item.name || `attachment-${idx + 1}.txt`)
        .trim()
        .replace(/\\/g, '/')
        .split('/')
        .pop()
        ?.trim() ?? '';
      if (!cleanName) {
        throw new Error('附加的文本文件名称不能为空');
      }
      if (isMockSecretPath(cleanName)) {
        throw new Error(`安全拦截：禁止附加疑似密钥或敏感凭据文件「${cleanName}」`);
      }
      if (item.content.includes('\0')) {
        throw new Error(`安全拒绝：文件「${cleanName}」包含二进制数据，仅支持纯文本与日志文件`);
      }
      const normalized = item.content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
      const byteLen = new TextEncoder().encode(normalized).length;
      if (byteLen === 0) {
        throw new Error(`附加的文本文件「${cleanName}」内容为空`);
      }
      if (byteLen > 512 * 1024) {
        throw new Error(`文本附件「${cleanName}」体积超出 512 KiB 安全上限`);
      }
      const lineCount = Math.max(1, normalized.split('\n').length);
      const id = `tatt-${Date.now()}-${idx}`;
      const spillId = byteLen > 12 * 1024 ? `txtatt-${computeMockHash(`${cleanName}\n${normalized}`).slice(0, 20)}` : null;
      mockTextAttachmentContents.set(id, normalized);
      return {
        id,
        name: cleanName,
        byteLen,
        lineCount,
        previewSnippet: normalized.slice(0, 240),
        spillId,
      };
    });
  }

  function consumeSteersIntoTurn(t: InternalThread, turnId: string): QueuedPromptItem[] {
    const steers = t.queuedPrompts.filter((q) => q.mode === 'steer');
    if (steers.length === 0) return [];
    t.queuedPrompts = t.queuedPrompts.filter((q) => q.mode !== 'steer');
    emit(t.id, {
      type: 'queueUpdated',
      threadId: t.id,
      queuedPrompts: structuredClone(t.queuedPrompts),
    });
    for (const s of steers) {
      const matchedSteerSkills = resolveMockSkillLabels(s.pinnedSkills, s.text, t.id);
      const steerCtxParts: string[] = [];
      if (s.contextLabel?.trim()) steerCtxParts.push(s.contextLabel.trim());
      if (matchedSteerSkills.length > 0) {
        steerCtxParts.push(`技能 ${matchedSteerSkills.map((n) => `$${n}`).join(' ')}`);
      }
      const steerUserItem: ConversationItem = {
        kind: 'userMessage',
        id: nextId('item'),
        turnId,
        text: s.text,
        contextLabel: steerCtxParts.length > 0 ? steerCtxParts.join(' · ') : null,
        referencedFiles: s.referencedFiles ?? [],
        attachments: s.attachments ?? [],
        textAttachments: s.textAttachments ?? [],
        createdAt: Date.now(),
      };
      t.items.push(steerUserItem);
      t.updatedAt = steerUserItem.createdAt;
      emit(t.id, { type: 'itemUpserted', item: structuredClone(steerUserItem) });
    }
    emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
    return steers;
  }

  function drainNextFollowUpIfIdle(t: InternalThread) {
    if (runningTimers.has(t.id)) return;
    const idx = t.queuedPrompts.findIndex((q) => q.mode === 'followUp');
    if (idx < 0) return;
    const [next] = t.queuedPrompts.splice(idx, 1);
    if (!next) return;
    emit(t.id, {
      type: 'queueUpdated',
      threadId: t.id,
      queuedPrompts: structuredClone(t.queuedPrompts),
    });
    emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
    const rebuiltAttachments: ImageAttachmentInput[] = (next.attachments ?? []).map((att) => ({
      name: att.name,
      mimeType: att.mimeType,
      base64Data: att.previewDataUrl?.split(';base64,')[1] ?? '',
    }));
    const rebuiltTextAttachments: TextAttachmentInput[] = (next.textAttachments ?? []).map(
      (ta) => ({
        name: ta.name,
        content: mockTextAttachmentContents.get(ta.id) ?? ta.previewSnippet,
      }),
    );
    setTimeout(() => {
      if (runningTimers.has(t.id) || !threads.has(t.id)) return;
      void clientApi
        .startTurn({
          threadId: t.id,
          clientCommandId: next.clientCommandId,
          text: next.text,
          contextLabel: next.contextLabel ?? null,
          reasoningEffort: next.reasoningEffort ?? null,
          approvalMode: next.approvalMode ?? null,
          referencedFiles: next.referencedFiles ?? [],
          pinnedSkills: next.pinnedSkills ?? [],
          attachments: rebuiltAttachments,
          textAttachments: rebuiltTextAttachments,
        })
        .catch(() => {});
    }, 15);
  }

  function formatModelLabel(providerId: string, modelId: string): string {
    const p = providers.find((item) => item.id === providerId);
    if (!p) return modelId;
    const m = p.models.find((opt) => opt.id === modelId);
    return `${p.name} · ${m ? m.label : modelId}`;
  }

  function isMockSecretPath(relPath: string): boolean {
    const lower = relPath.trim().replace(/\\/g, '/').toLowerCase();
    const base = lower.split('/').pop() ?? lower;
    if (
      base === '.env' ||
      (base.startsWith('.env.') &&
        base !== '.env.example' &&
        base !== '.env.sample' &&
        base !== '.env.template')
    ) {
      return true;
    }
    return (
      base === 'id_rsa' ||
      base === 'id_ed25519' ||
      base === 'credentials.json' ||
      base.endsWith('.pem') ||
      base.endsWith('.key') ||
      base.endsWith('.pfx')
    );
  }

  function normalizeMockPrefixRule(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error('命令前缀白名单不能为空');
    }
    if (/[;&|><`\r\n]|\$\(/.test(trimmed)) {
      throw new Error(
        '安全拦截：命令前缀禁止包含管道、重定向、命令链接符（&& / || / ; / |）或子命令替换',
      );
    }
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      throw new Error('命令前缀白名单不能为空');
    }
    const prog = tokens[0]!.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
    if (
      ['powershell', 'pwsh', 'cmd', 'bash', 'sh', 'zsh', 'rm', 'del', 'Remove-Item'.toLowerCase()].includes(
        prog,
      )
    ) {
      throw new Error(`安全拦截：禁止将高危解释器或删除命令 \`${tokens[0]}\` 加入自动放行白名单`);
    }
    if (
      (prog === 'npm' || prog === 'pnpm' || prog === 'yarn') &&
      tokens[1]?.toLowerCase() === 'run' &&
      tokens[2]
    ) {
      return `${prog} run ${tokens[2]}`;
    }
    if (tokens.length >= 2 && !tokens[1]!.startsWith('-')) {
      return `${prog} ${tokens[1]}`;
    }
    return prog;
  }

  function resolveMockWorkspaceScope(
    threadId?: string | null,
    workspaceRoot?: string | null,
  ): {
    thread: InternalThread | null;
    effectiveWs: string | null;
    baseWs: string | null;
    wsKey: string;
  } {
    const t = threadId ? (threads.get(threadId) ?? null) : null;
    const effectiveWs =
      workspaceRoot != null ? normalizeWorkspaceDisplayPath(workspaceRoot) || null
        : t ? t.workspaceRoot : workspaceInfo.rootPath;
    const baseWs = t?.worktreeBaseRoot || effectiveWs;
    const wsKey = normalizeWorkspaceKey(baseWs) ?? '__global__';
    return { thread: t, effectiveWs, baseWs, wsKey };
  }

  function buildMockGitOverview(
    threadId?: string | null,
    workspaceRoot?: string | null,
  ): GitWorkingTreeOverview {
    const { thread: t, effectiveWs, baseWs } = resolveMockWorkspaceScope(
      threadId,
      workspaceRoot,
    );
    if (!effectiveWs) {
      return {
        isGitRepo: false,
        workspaceRoot: null,
        branch: null,
        baseBranch: null,
        aheadOfBase: 0,
        worktreeBranch: null,
        worktreeBaseRoot: null,
        files: [],
        totalAdded: 0,
        totalRemoved: 0,
        truncated: false,
      };
    }

    const allPaths = new Set<string>([
      ...committedBaselineFiles.keys(),
      ...mockFiles.keys(),
    ]);
    const sortedPaths = [...allPaths].sort((a, b) => a.localeCompare(b));
    const files: GitWorkingTreeFile[] = [];
    let totalAdded = 0;
    let totalRemoved = 0;

    for (const path of sortedPaths) {
      const baseContent = committedBaselineFiles.get(path);
      const liveContent = mockFiles.get(path);
      if (baseContent === liveContent) continue;

      let status: GitFileStatusKind = 'modified';
      if (baseContent === undefined && liveContent !== undefined) {
        status = 'untracked';
      } else if (baseContent !== undefined && liveContent === undefined) {
        status = 'deleted';
      }

      if (isMockSecretPath(path)) {
        files.push({
          path,
          origPath: null,
          status,
          staged: false,
          unstaged: true,
          addedLines: 0,
          removedLines: 0,
          unifiedDiff: `# 敏感凭据文件 \`${path}\` 已隐藏明文 Diff 预览（安全脱敏保护）`,
        });
        continue;
      }

      const diff = buildSimpleMockDiff(path, baseContent ?? '', liveContent ?? '');
      totalAdded += diff.addedLines;
      totalRemoved += diff.removedLines;
      files.push({
        path,
        origPath: null,
        status,
        staged: false,
        unstaged: true,
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        unifiedDiff: diff.unifiedDiff,
      });
    }

    const wtBranch = t?.worktreeBranch ?? null;
    const wtBase = t?.worktreeBaseRoot ?? (wtBranch ? baseWs : null);
    const aheadOfBase = wtBranch && t ? (worktreeAheadMap.get(t.id) ?? 0) : 0;

    return {
      isGitRepo: true,
      workspaceRoot: effectiveWs,
      branch: wtBranch || workspaceInfo.gitBranch || 'main',
      baseBranch: wtBranch ? workspaceInfo.gitBranch || 'main' : null,
      aheadOfBase,
      worktreeBranch: wtBranch,
      worktreeBaseRoot: wtBase,
      files,
      totalAdded,
      totalRemoved,
      truncated: false,
    };
  }

  function resolveMockSkillLabels(
    pinnedSkills: string[] | undefined,
    promptText: string,
    threadId: string,
  ): string[] {
    const inlineMatches = Array.from(promptText.matchAll(/(?:^|\s)\$([A-Za-z0-9_-]+)/g)).map(
      (m) => m[1]!,
    );
    const requested = [...(pinnedSkills ?? []), ...inlineMatches]
      .map((s) => s.trim().replace(/^\$/, ''))
      .filter(Boolean);
    if (requested.length === 0) return [];
    const enabled = buildMockSkillsOverview({ threadId }).skills.filter((s) => s.enabled);
    const matched: string[] = [];
    for (const tok of requested) {
      const lower = tok.toLowerCase();
      const found = enabled.find(
        (sk) =>
          sk.id.toLowerCase() === lower ||
          sk.name.toLowerCase() === lower ||
          sk.id.split(':')[1]?.toLowerCase() === lower,
      );
      if (found && !matched.includes(found.name)) {
        matched.push(found.name);
      }
    }
    return matched;
  }

  const clientApi: SuDexClient = {
    async listThreads() {
      return [...threads.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(toSummary);
    },

    async historyOverview(): Promise<HistoryOverview> {
      const summaries = [...threads.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(toSummary);
      const dayMs = 86_400_000;
      const now = Date.now();
      const todayStart = now - (now % dayMs);
      const yesterdayStart = todayStart - dayMs;
      const weekStart = todayStart - 7 * dayMs;

      const buckets: Record<HistoryGroup['bucket'], ThreadSummary[]> = {
        today: [],
        yesterday: [],
        previous7Days: [],
        older: [],
      };

      for (const s of summaries) {
        if (s.updatedAt >= todayStart) buckets.today.push(s);
        else if (s.updatedAt >= yesterdayStart) buckets.yesterday.push(s);
        else if (s.updatedAt >= weekStart) buckets.previous7Days.push(s);
        else buckets.older.push(s);
      }

      const defs: Array<{ bucket: HistoryGroup['bucket']; label: string }> = [
        { bucket: 'today', label: '今天' },
        { bucket: 'yesterday', label: '昨天' },
        { bucket: 'previous7Days', label: '近 7 天' },
        { bucket: 'older', label: '更早' },
      ];

      return {
        groups: defs
          .filter((d) => buckets[d.bucket].length > 0)
          .map((d) => ({
            bucket: d.bucket,
            label: d.label,
            threads: buckets[d.bucket],
          })),
      };
    },

    async searchHistory(
      query: string,
      workspaceRoot?: string | null,
    ): Promise<HistorySearchResult> {
      const trimmed = query.trim();
      const wsFilterKey = workspaceRoot ? normalizeWorkspaceKey(workspaceRoot) : null;
      const matchesWs = (candidate: string | null | undefined) =>
        !wsFilterKey || normalizeWorkspaceKey(candidate) === wsFilterKey;
      if (!trimmed) {
        const list = [...threads.values()]
          .filter((t) => matchesWs(t.worktreeBaseRoot ?? t.workspaceRoot))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        return {
          query: '',
          matchStrategy: 'recentOverview',
          hits: list.map((t) => ({
            threadId: t.id,
            threadTitle: t.title,
            itemId: null,
            snippet: t.title,
            scopeLabel: t.scopeLabel,
            workspaceRoot: t.worktreeBaseRoot ?? t.workspaceRoot,
            updatedAt: t.updatedAt,
          })),
        };
      }

      const lower = trimmed.toLowerCase();
      const hits: HistorySearchHit[] = [];
      const sorted = [...threads.values()]
        .filter((t) => matchesWs(t.worktreeBaseRoot ?? t.workspaceRoot))
        .sort((a, b) => b.updatedAt - a.updatedAt);

      for (const t of sorted) {
        let matchedItem = false;
        for (const item of [...t.items].reverse()) {
          let body = '';
          if (item.kind === 'userMessage' || item.kind === 'assistantMessage') {
            body = item.text;
          } else if (item.kind === 'action') {
            body = `${item.verb} ${item.targetLabel} ${item.detail ?? ''}`;
          }
          if (body && body.toLowerCase().includes(lower)) {
            hits.push({
              threadId: t.id,
              threadTitle: t.title,
              itemId: item.id,
              snippet: buildSnippet(body, trimmed),
              scopeLabel: t.scopeLabel,
              workspaceRoot: t.workspaceRoot,
              updatedAt: t.updatedAt,
            });
            matchedItem = true;
          }
        }
        if (!matchedItem && t.title.toLowerCase().includes(lower)) {
          hits.push({
            threadId: t.id,
            threadTitle: t.title,
            itemId: null,
            snippet: buildSnippet(t.title, trimmed),
            scopeLabel: t.scopeLabel,
            workspaceRoot: t.workspaceRoot,
            updatedAt: t.updatedAt,
          });
        }
      }

      return {
        query: trimmed,
        matchStrategy: [...trimmed].length >= 3 ? 'fts5Trigram' : 'substringFallback',
        hits,
      };
    },

    async createThread(input: CreateThreadInput = {}): Promise<ThreadSnapshot> {
      const chosenProvider =
        providers.find((p) => p.id === input.providerId) ??
        providers.find((p) => p.hasApiKey) ??
        providers[0];
      const chosenModel =
        chosenProvider.models.find((m) => m.id === input.modelId)?.id ??
        chosenProvider.defaultModel;
      const now = Date.now();
      const resolvedWorkspaceRoot =
        input.workspaceRoot !== undefined
          ? normalizeWorkspaceDisplayPath(input.workspaceRoot) || null
          : workspaceInfo.rootPath;
      let worktreeBranch: string | null = null;
      let worktreeBaseRoot: string | null = null;
      let effectiveWorkspaceRoot = resolvedWorkspaceRoot;
      const initialItems: ConversationItem[] = [];
      if (input.isolateWorktree && resolvedWorkspaceRoot) {
        const rawSlug = (input.title || 'session')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 18);
        const suffix = String(idSeq++).padStart(2, '0');
        const slug = `${rawSlug || 'wt'}-${suffix}`;
        worktreeBaseRoot = resolvedWorkspaceRoot;
        worktreeBranch = `sudex/${slug}`;
        effectiveWorkspaceRoot = `${resolvedWorkspaceRoot}\\.sudex-worktrees\\wt-${slug}`;
        initialItems.push({
          kind: 'systemNotice',
          id: nextId('item'),
          turnId: null,
          tone: 'info',
          text: `已创建独立 Git Worktree 分支 \`${worktreeBranch}\`（隔离目录 \`${effectiveWorkspaceRoot}\`），本会话改码与命令与主工作树完全隔离。`,
          createdAt: now,
        });
      }
      const thread: InternalThread = {
        id: nextId('thread'),
        title: input.title?.trim() || '新对话',
        scopeLabel: input.scopeLabel ?? null,
        workspaceRoot: effectiveWorkspaceRoot,
        worktreeBranch,
        worktreeBaseRoot,
        pinned: false,
        activeProviderId: chosenProvider.id,
        activeModelId: chosenModel,
        pendingModelSwitch: null,
        hasLocalHistory: false,
        reasoningEffort: input.reasoningEffort ?? 'auto',
        approvalMode: input.approvalMode ?? 'confirmWrites',
        fastMode: Boolean(input.fastMode),
        contextWindowOverride:
          input.contextWindowOverride && input.contextWindowOverride >= 4096
            ? Math.min(2_000_000, input.contextWindowOverride)
            : null,
        compactionSummary: null,
        compactionCutoffIndex: 0,
        queuedPrompts: [],
        todos: [],
        fileChanges: [],
        turns: [],
        items: initialItems,
        updatedAt: now,
      };
      threads.set(thread.id, thread);
      emit(thread.id, { type: 'threadSummaryUpdated', summary: toSummary(thread) });
      return toSnapshot(thread);
    },

    async openThread(threadId: string): Promise<ThreadSnapshot> {
      const t = threads.get(threadId);
      if (!t) {
        throw new Error(`未找到对话：${threadId}`);
      }
      return toSnapshot(t);
    },

    async deleteThread(threadId: string): Promise<void> {
      runningTimers.get(threadId)?.cancel();
      runningTimers.delete(threadId);
      threads.delete(threadId);
    },

    async setThreadPinned(input: SetThreadPinnedInput): Promise<ThreadSummary> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到对话：${input.threadId}`);
      t.pinned = Boolean(input.pinned);
      const summary = toSummary(t);
      emit(t.id, { type: 'threadSummaryUpdated', summary });
      return summary;
    },

    async renameThread(input: RenameThreadInput): Promise<ThreadSummary> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      const cleanTitle = input.title
        .replace(/[\x00-\x1F\x7F]/g, ' ')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 80);
      if (!cleanTitle) {
        throw new Error('会话标题不能为空');
      }
      t.title = cleanTitle;
      t.updatedAt = Date.now();
      const summary = toSummary(t);
      emit(t.id, { type: 'threadSummaryUpdated', summary });
      return summary;
    },

    async selectModel(input: SelectModelInput): Promise<SelectModelResult> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      const p = providers.find((item) => item.id === input.providerId);
      if (!p) throw new Error(`未找到服务商：${input.providerId}`);
      if (input.reasoningEffort) {
        t.reasoningEffort = input.reasoningEffort;
      }
      if (input.approvalMode) {
        t.approvalMode = input.approvalMode;
      }

      if (runningTimers.has(t.id)) {
        t.pendingModelSwitch = {
          providerId: input.providerId,
          modelId: input.modelId,
        };
        t.updatedAt = Date.now();
        emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        return {
          appliedImmediately: false,
          note: '当前正在生成回复，所选模型将在下一轮自动生效',
          snapshot: toSnapshot(t),
        };
      }

      if (t.activeProviderId !== input.providerId || t.activeModelId !== input.modelId) {
        const fromLabel = formatModelLabel(t.activeProviderId, t.activeModelId);
        const toLabel = formatModelLabel(input.providerId, input.modelId);
        t.activeProviderId = input.providerId;
        t.activeModelId = input.modelId;
        t.pendingModelSwitch = null;
        t.updatedAt = Date.now();

        if (t.items.length > 0) {
          const swItem: ConversationItem = {
            kind: 'modelSwitch',
            id: nextId('item'),
            turnId: null,
            fromLabel,
            toLabel,
            note: '后续轮次将按可移植消息上下文编译请求',
            createdAt: t.updatedAt,
          };
          t.items.push(swItem);
          emit(t.id, { type: 'itemUpserted', item: swItem });
        }
        emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        return {
          appliedImmediately: true,
          note: `已切换至 ${toLabel}`,
          snapshot: toSnapshot(t),
        };
      }

      return {
        appliedImmediately: true,
        note: '保持当前模型',
        snapshot: toSnapshot(t),
      };
    },

    async updateThreadSettings(input: UpdateThreadSettingsInput): Promise<ThreadSnapshot> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      if (input.clearContextWindowOverride || input.contextWindowOverride != null) {
        if (t.turns.length > 0 || t.items.length > 0) {
          throw new Error('已有对话记录的会话不支持修改上下文长度，请在新建对话尚未发送前设置');
        }
        t.contextWindowOverride = input.clearContextWindowOverride
          ? null
          : Math.min(4_000_000, Math.max(4096, input.contextWindowOverride!));
      }
      if (input.reasoningEffort) {
        t.reasoningEffort = input.reasoningEffort;
      }
      if (input.approvalMode) {
        t.approvalMode = input.approvalMode;
      }
      if (typeof input.fastMode === 'boolean') {
        t.fastMode = input.fastMode;
      }
      t.updatedAt = Date.now();
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      return toSnapshot(t);
    },

    async grantExternalDestination(providerId: string): Promise<ProviderProfile> {
      const p = providers.find((item) => item.id === providerId);
      if (!p) throw new Error(`未找到服务商：${providerId}`);
      p.externalConsentGranted = true;
      return structuredClone(p);
    },

    async startTurn(input: StartTurnInput): Promise<StartTurnOutcome> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      const text = input.text.trim();
      const rawAttachments = input.attachments ?? [];
      const rawTextAttachments = input.textAttachments ?? [];
      if (!text && rawAttachments.length === 0 && rawTextAttachments.length === 0) {
        throw new Error('发送内容不能为空');
      }
      const referencedFiles = (input.referencedFiles ?? [])
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 6);
      const savedAttachments = parseMockAttachments(rawAttachments);
      const savedTextAttachments = parseMockTextAttachments(rawTextAttachments);

      const existing = t.turns.find((tr) => tr.clientCommandId === input.clientCommandId);
      if (existing) {
        return {
          status: 'deduplicated',
          turn: { ...existing },
          snapshot: toSnapshot(t),
        };
      }

      if (runningTimers.has(t.id)) {
        throw new Error('当前对话正在生成中，请先等待完成或点击停止');
      }

      if (input.reasoningEffort) {
        t.reasoningEffort = input.reasoningEffort;
      }
      if (input.approvalMode) {
        t.approvalMode = input.approvalMode;
      }

      const provider = providers.find((p) => p.id === t.activeProviderId);
      if (!provider) throw new Error('未找到当前服务商');

      if (t.hasLocalHistory && !provider.isLocalLoopback && !provider.externalConsentGranted) {
        emit(t.id, {
          type: 'destinationConsentRequired',
          providerId: provider.id,
          providerName: provider.name,
          endpoint: provider.endpoint,
        });
        return {
          status: 'destinationConsentRequired',
          threadId: t.id,
          providerId: provider.id,
          providerName: provider.name,
          endpoint: provider.endpoint,
        };
      }

      if (!provider.isLocalLoopback && !provider.hasApiKey) {
        throw new Error(`服务商「${provider.name}」尚未配置 API 密钥，请在设置页填写密钥`);
      }

      const now = Date.now();
      const isSlashReview = text === '/review' || text.startsWith('/review ');
      const isSlashInit = text === '/init' || text.startsWith('/init ');
      if (t.items.filter((it) => it.kind !== 'systemNotice').length === 0 && t.title === '新对话') {
        if (isSlashReview) {
          const extra = text.slice('/review'.length).trim();
          t.title = extra ? `代码审查 · ${extra.slice(0, 18)}` : '代码审查 · 当前工作树变更';
        } else if (isSlashInit) {
          t.title = '初始化项目 AGENTS.md';
        } else {
          const fallbackName = savedAttachments[0]
            ? `图片 · ${savedAttachments[0].name}`
            : savedTextAttachments[0]
              ? `日志 · ${savedTextAttachments[0].name}`
              : '新对话';
          const firstLine = (text || fallbackName).split('\n')[0]!.trim();
          t.title = firstLine.length > 26 ? `${firstLine.slice(0, 26)}…` : firstLine;
        }
      }
      if (provider.isLocalLoopback) {
        t.hasLocalHistory = true;
      }

      const matchedSkills = resolveMockSkillLabels(input.pinnedSkills, text, t.id);
      const ctxParts: string[] = [];
      if (input.contextLabel?.trim()) {
        ctxParts.push(input.contextLabel.trim());
      } else if (isSlashReview) {
        ctxParts.push('Git 代码审查 (/review)');
      } else if (isSlashInit) {
        ctxParts.push('项目规范初始化 (/init)');
      }
      if (matchedSkills.length > 0) {
        ctxParts.push(`技能 ${matchedSkills.map((n) => `$${n}`).join(' ')}`);
      }
      const effectiveUserContextLabel = ctxParts.length > 0 ? ctxParts.join(' · ') : null;

      const turn: TurnRecord = {
        id: nextId('turn'),
        threadId: t.id,
        clientCommandId: input.clientCommandId,
        providerId: provider.id,
        modelId: t.activeModelId,
        status: 'running',
        error: null,
        startedAt: now,
        finishedAt: null,
      };
      t.turns.push(turn);

      const userItem: ConversationItem = {
        kind: 'userMessage',
        id: nextId('item'),
        turnId: turn.id,
        text,
        contextLabel: effectiveUserContextLabel,
        referencedFiles,
        attachments: savedAttachments,
        textAttachments: savedTextAttachments.length > 0 ? savedTextAttachments : undefined,
        createdAt: now,
      };
      const assistantId = nextId('item');
      const assistantItem: ConversationItem = {
        kind: 'assistantMessage',
        id: assistantId,
        turnId: turn.id,
        text: '',
        providerId: provider.id,
        modelId: t.activeModelId,
        streaming: true,
        interrupted: false,
        createdAt: now + 1,
      };
      t.items.push(userItem, assistantItem);
      t.updatedAt = now + 1;

      emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
      emit(t.id, { type: 'itemUpserted', item: structuredClone(userItem) });
      emit(t.id, { type: 'itemUpserted', item: structuredClone(assistantItem) });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });

      let timerId: ReturnType<typeof setTimeout> | null = null;
      let cancelled = false;

      const finalizePendingSwitch = () => {
        if (t.pendingModelSwitch) {
          const fromLabel = formatModelLabel(t.activeProviderId, t.activeModelId);
          const toLabel = formatModelLabel(
            t.pendingModelSwitch.providerId,
            t.pendingModelSwitch.modelId,
          );
          t.activeProviderId = t.pendingModelSwitch.providerId;
          t.activeModelId = t.pendingModelSwitch.modelId;
          t.pendingModelSwitch = null;
          const swItem: ConversationItem = {
            kind: 'modelSwitch',
            id: nextId('item'),
            turnId: null,
            fromLabel,
            toLabel,
            note: '上一轮已结束，预约切换的模型现已生效',
            createdAt: Date.now(),
          };
          t.items.push(swItem);
          emit(t.id, { type: 'itemUpserted', item: swItem });
        }
      };

      if (text.includes('[retry-429]') || text.includes('[auto-compact]')) {
        const runBatch8ResilienceFlow = async () => {
          if (cancelled) return;
          if (text.includes('[auto-compact]')) {
            const beforeItemsCount = Math.max(2, t.items.length - 2);
            t.compactionCutoffIndex = Math.max(0, t.items.length - 2);
            t.compactionSummary = `自动阈值压缩摘要：已归纳此前 ${beforeItemsCount} 条历史上下文事实，原对话记录在本地无损保留。`;
            const autoCompactNotice: ConversationItem = {
              kind: 'systemNotice',
              id: nextId('item'),
              turnId: turn.id,
              tone: 'info',
              text: `上下文已达 90% 自动压缩水位线，已自动提炼此前 ${beforeItemsCount} 条历史摘要并将窗口占比收敛至安全区间。`,
              createdAt: Date.now(),
            };
            t.items.push(autoCompactNotice);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(autoCompactNotice) });
          }

          if (text.includes('[retry-429]')) {
            const retryNoticeId = nextId('item');
            const retryNotice: ConversationItem = {
              kind: 'systemNotice',
              id: retryNoticeId,
              turnId: turn.id,
              tone: 'warning',
              text: '上游服务瞬态繁忙（HTTP 429 频率限流），将在 350ms 后自动进行第 1/3 次重连…',
              createdAt: Date.now(),
            };
            t.items.push(retryNotice);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(retryNotice) });
            await new Promise((r) => setTimeout(r, Math.max(30, chunkDelayMs * 2)));
            if (cancelled) return;
            retryNotice.tone = 'info';
            retryNotice.text = '上游瞬态抖动已恢复（第 1 次重试成功），继续生成回复';
            emit(t.id, { type: 'itemUpserted', item: structuredClone(retryNotice) });
          }

          const target = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (target) {
            const dirRefs = referencedFiles.filter((r) => r.endsWith('/'));
            const textAttNote =
              savedTextAttachments.length > 0
                ? `\n- **文本附件**：已解析 ${savedTextAttachments.map((a) => `\`${a.name}\` (${a.lineCount} 行${a.spillId ? `, spill_id=${a.spillId}` : ''})`).join('、')}。`
                : '';
            const dirNote =
              dirRefs.length > 0
                ? `\n- **目录结构摘要**：已注入 ${dirRefs.map((d) => `\`@${d}\``).join('、')} 的受界两层目录树。`
                : '';
            target.text = [
              '### 长程韧性自愈验证完成',
              text.includes('[retry-429]')
                ? '- **瞬态限流退避重连**：检测到上游 `HTTP 429` 后自动按 `Retry-After` 退避并在第 1 次重连恢复流式输出。'
                : '',
              text.includes('[auto-compact]')
                ? '- **自动阈值压缩**：已在步前达到 90% 水位线时无感完成历史摘要收敛。'
                : '',
              textAttNote,
              dirNote,
            ]
              .filter(Boolean)
              .join('\n');
            target.streaming = false;
            target.usage = {
              inputTokens: 410,
              cacheReadTokens: 1360,
              outputTokens: 142,
              ttftMs: 42,
              durationMs: 220,
            };
            emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
          }
          turn.status = 'completed';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            turn.status = 'cancelled';
            turn.error = '用户已停止生成';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          },
        });
        timerId = setTimeout(() => void runBatch8ResilienceFlow(), Math.max(15, chunkDelayMs));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      if (isSlashReview || isSlashInit || text.includes('[bg-dev]') || text.includes('[git-dirty]')) {
        const runBatch6Flow = () => {
          if (cancelled) return;
          const firstAsst = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (text.includes('[git-dirty]')) {
            mockFiles.set(
              'src/SessionLatencyHint.tsx',
              [
                'import React from "react";',
                'import { Badge } from "@sukit/primitives";',
                '',
                'export function SessionLatencyHint({ latencyMs }: { latencyMs: number }) {',
                '  return <Badge tone="positive">{`延迟 ${latencyMs} ms`}</Badge>;',
                '}',
              ].join('\n'),
            );
            mockFiles.set(
              'scripts/verify-release.ps1',
              'Write-Host "SuDex release check passed"\n',
            );
            mockFiles.set('.env.local', 'OPENAI_API_KEY=sk-secret-do-not-commit\n');
          }
          if (text.includes('[bg-dev]')) {
            const handleId = nextId('bg');
            const bgProc: BackgroundProcessInfo = {
              handleId,
              pid: 28410 + mockBgProcesses.size,
              command: 'npm run dev -- --port 5190',
              label: 'dev-preview',
              cwd: t.workspaceRoot ?? '.',
              status: 'running',
              exitCode: null,
              elapsedMs: 1240,
              recentOutput:
                'VITE v6.2.0 ready in 184 ms\n➜ Local: http://127.0.0.1:5190/\n[hmr] connected and watching workspace files…',
            };
            mockBgProcesses.set(handleId, bgProc);
            const bgAct: ConversationItem = {
              kind: 'action',
              id: nextId('item'),
              turnId: turn.id,
              assistantItemId: assistantId,
              toolCallId: nextId('call'),
              toolName: 'command_bg_start',
              argumentsJson: JSON.stringify({
                command: bgProc.command,
                label: bgProc.label,
              }),
              verb: '启动后台进程',
              targetLabel: `dev-preview (${bgProc.handleId})`,
              detail: `PID ${bgProc.pid} · 运行中`,
              outputText: bgProc.recentOutput,
              diffPreview: null,
              exitCode: 0,
              state: 'succeeded',
              operationId: nextId('op'),
              artifactRef: bgProc.handleId,
              createdAt: Date.now(),
            };
            t.items.push(bgAct);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(bgAct) });
          }

          if (firstAsst) {
            const gitOv = buildMockGitOverview(t.id, t.workspaceRoot);
            const skillBanner =
              matchedSkills.length > 0
                ? `\n> 已在首轮直接注入技能规范：${matchedSkills.map((s) => `\`$${s}\``).join('、')}（零额外工具轮次开销）\n`
                : '';
            if (isSlashReview) {
              firstAsst.text = [
                '### 代码审查结论 (`/review`)',
                skillBanner,
                `- **扫描范围**：分支 \`${gitOv.branch ?? 'main'}\` 下共 **${gitOv.files.length}** 个工作树变更文件（\`+${gitOv.totalAdded} / -${gitOv.totalRemoved}\`）。`,
                '- **`P2` 边界建议**：请核对 `src/SessionLatencyHint.tsx:5` 在高频流式刷新下的属性稳定性，避免不必要的重渲染。',
                '- **`P0 / P1` 阻断项**：未检出空指针、越界写盘或凭据泄露风险（敏感 `.env*` 已自动脱敏隔离）。',
              ]
                .filter(Boolean)
                .join('\n');
            } else if (isSlashInit) {
              firstAsst.text = [
                '### 项目规范初始化完成 (`/init`)',
                skillBanner,
                '- 已按最小必要范围梳理工程目录职责边界、构建测试门禁与安全约定，可直接审阅并落地至根目录 `AGENTS.md`。',
              ]
                .filter(Boolean)
                .join('\n');
            } else if (text.includes('[bg-dev]')) {
              firstAsst.text =
                '已在受管进程组启动开发预览服务 `dev-preview`，可在右侧检查器「后台进程」卡片查看实时日志或一键停止。';
            } else {
              firstAsst.text =
                '已在工作树产生多文件变更（含未跟踪脚本与受保护 `.env.local`），可打开右侧变更抽屉「Git 工作树」分栏勾选提交或合入主分支。';
            }
            firstAsst.streaming = false;
            firstAsst.usage = {
              inputTokens: 480,
              cacheReadTokens: 1420,
              outputTokens: 195,
              ttftMs: 95,
              durationMs: 420,
            };
            emit(t.id, { type: 'itemUpserted', item: structuredClone(firstAsst) });
          }
          turn.status = 'completed';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            runningTimers.delete(t.id);
          },
        });
        timerId = setTimeout(runBatch6Flow, Math.max(15, chunkDelayMs));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      if (
        text.includes('[cmd-prefix]') ||
        text.includes('[cmd-chained]') ||
        text.includes('[artifact-html]')
      ) {
        const runBatch5Flow = async () => {
          if (cancelled) return;
          const firstAsst = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (text.includes('[artifact-html]')) {
            if (firstAsst) {
              firstAsst.text = [
                '已为你生成可交互预览的状态卡片组件与性能对比表，可在右侧「输出内容」面板打开安全沙箱实时预览或切换查看高亮源码：',
                '',
                '```html',
                '<div style="padding:16px;border-radius:12px;border:1px solid #e4e4e7;background:linear-gradient(135deg,#f8fafc,#eff6ff);font-family:system-ui,sans-serif;">',
                '  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">',
                '    <strong style="font-size:15px;color:#0f172a;">SuDex Worktree 隔离状态卡片</strong>',
                '    <span style="padding:2px 8px;border-radius:999px;background:#dbeafe;color:#1d4ed8;font-size:12px;font-weight:600;">Active · Clean</span>',
                '  </div>',
                '  <p style="margin:0 0 10px;font-size:13px;color:#475569;line-height:1.5;">当前会话运行于独立 Git Worktree 分支，沙箱已阻断任意脚本执行并保留纯正样式排版。</p>',
                '  <script>window.__sudexSandboxEscaped = true;</script>',
                '  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;font-size:12px;">',
                '    <div style="padding:8px;border-radius:8px;background:#ffffff;border:1px solid #e2e8f0;"><div style="color:#64748b;">分支</div><div style="font-weight:600;color:#0f172a;margin-top:2px;">sudex/wt-01</div></div>',
                '    <div style="padding:8px;border-radius:8px;background:#ffffff;border:1px solid #e2e8f0;"><div style="color:#64748b;">白名单前缀</div><div style="font-weight:600;color:#059669;margin-top:2px;">cargo test</div></div>',
                '    <div style="padding:8px;border-radius:8px;background:#ffffff;border:1px solid #e2e8f0;"><div style="color:#64748b;">沙箱脚本</div><div style="font-weight:600;color:#dc2626;margin-top:2px;">已严格拦截</div></div>',
                '  </div>',
                '</div>',
                '```',
                '',
                '| 指标项 | 优化前 | 第五批升级后 |',
                '| --- | --- | --- |',
                '| 同仓并行改码 | 共享工作树易冲突 | 独立 Worktree 零串扰 |',
                '| 高频测试审批 | 每次手动点按 | 前缀白名单自动放行 |',
                '',
                '```ts',
                'export async function verifyWorktreeIsolation(branch: string): Promise<boolean> {',
                '  const normalized = branch.trim();',
                '  return normalized.startsWith("sudex/");',
                '}',
                '```',
              ].join('\n');
              firstAsst.streaming = false;
              firstAsst.usage = {
                inputTokens: 420,
                cacheReadTokens: 1280,
                outputTokens: 265,
                ttftMs: 140,
                durationMs: 680,
              };
              emit(t.id, { type: 'itemUpserted', item: structuredClone(firstAsst) });
            }
            turn.status = 'completed';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            finalizePendingSwitch();
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
            drainNextFollowUpIfIdle(t);
            return;
          }

          const isChained = text.includes('[cmd-chained]');
          const commandStr = isChained
            ? 'cargo test --lib; Write-Output chained-side-effect'
            : 'cargo test --lib';
          const suggestedPrefix = isChained ? null : 'cargo test';
          const wsKey =
            normalizeWorkspaceKey(
              t.worktreeBaseRoot ?? t.workspaceRoot,
            ) ?? '__global__';
          const prefixSet = allowedCommandPrefixes.get(wsKey);
          const autoByPrefix = Boolean(!isChained && prefixSet?.has('cargo test'));

          if (firstAsst) {
            firstAsst.text = autoByPrefix
              ? '检测到 `cargo test` 已在当前项目命令前缀白名单中，正在直接运行单元测试…'
              : '准备运行工作区单元测试验证改动：';
            firstAsst.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(firstAsst) });
          }

          const cmdActId = nextId('item');
          const cmdAct: ConversationItem = {
            kind: 'action',
            id: cmdActId,
            turnId: turn.id,
            assistantItemId: assistantId,
            toolCallId: nextId('call'),
            toolName: 'command_run',
            argumentsJson: JSON.stringify({ command: commandStr }),
            verb: '运行命令',
            targetLabel: commandStr,
            detail: autoByPrefix ? '命中前缀白名单 `cargo test` · 运行中' : '等待命令执行确认',
            outputText: null,
            diffPreview: `# cwd: ${t.workspaceRoot ?? '.'}\n$ ${commandStr}`,
            exitCode: null,
            state: autoByPrefix ? 'running' : 'awaitingApproval',
            operationId: nextId('op'),
            artifactRef: null,
            createdAt: Date.now(),
          };
          t.items.push(cmdAct);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(cmdAct) });

          let decision: ApprovalChoice = 'approveOnce';
          if (!autoByPrefix) {
            const approvalId = nextId('approval');
            const planDigest = `cmd-digest-${Date.now()}`;
            const lockedWs = t.workspaceRoot;
            const approvalItem: ConversationItem = {
              kind: 'approval',
              id: nextId('item'),
              turnId: turn.id,
              approvalId,
              title: `确认运行命令 ${commandStr}`,
              scopeLabel: commandStr,
              steps: [
                `工作目录：\`${t.workspaceRoot ?? '.'}\``,
                `待执行命令：\`${commandStr}\``,
              ],
              planDigest,
              diffPreview: `# cwd: ${t.workspaceRoot ?? '.'}\n$ ${commandStr}`,
              suggestedPrefix,
              decision: null,
              cancelled: false,
              createdAt: Date.now() + 1,
            };
            t.items.push(approvalItem);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(approvalItem) });

            const chosen = await new Promise<ApprovalChoice | null>((resolve) => {
              pendingApprovals.set(t.id, {
                approvalId,
                planDigest,
                category: 'command_run',
                suggestedPrefix,
                workspaceRoot: lockedWs,
                resolve: (c) => resolve(c),
              });
              emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
            });
            if (cancelled || !chosen) return;
            decision = chosen;
          }

          if (decision === 'reject') {
            cmdAct.state = 'cancelled';
            cmdAct.detail = '已拒绝执行该命令';
            emit(t.id, { type: 'itemUpserted', item: structuredClone(cmdAct) });
          } else {
            cmdAct.state = 'succeeded';
            cmdAct.exitCode = 0;
            cmdAct.detail = autoByPrefix
              ? '退出码 0 · 前缀白名单自动放行'
              : '退出码 0 · 18 passed; 0 failed';
            cmdAct.outputText = 'running 18 tests\ntest result: ok. 18 passed; 0 failed; 0 ignored';
            emit(t.id, { type: 'itemUpserted', item: structuredClone(cmdAct) });
          }

          const finalMsg: ConversationItem = {
            kind: 'assistantMessage',
            id: nextId('item'),
            turnId: turn.id,
            text:
              decision === 'reject'
                ? `已取消执行命令 \`${commandStr}\`。`
                : autoByPrefix
                  ? '已命中项目级命令前缀白名单（`cargo test`）免审批执行完毕，18 项测试全部通过。'
                  : '命令执行完毕，18 项单元测试全部通过。',
            providerId: provider.id,
            modelId: t.activeModelId,
            streaming: false,
            interrupted: false,
            createdAt: Date.now() + 2,
          };
          t.items.push(finalMsg);
          turn.status = 'completed';
          turn.finishedAt = Date.now() + 3;
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(finalMsg) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            pendingApprovals.delete(t.id);
            turn.status = 'cancelled';
            turn.error = '用户已停止生成';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          },
        });
        timerId = setTimeout(() => void runBatch5Flow(), Math.max(15, chunkDelayMs));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      if (text.includes('[subagent]') || text.includes('[ask]')) {
        const runBatch4Flow = async () => {
          if (cancelled) return;
          const firstAsst = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (firstAsst) {
            firstAsst.text = text.includes('[subagent]')
              ? '正在并行派生探索与审查子智能体梳理关键模块…'
              : '在落地实施方案前，请先确认以下关键技术选项：';
            firstAsst.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(firstAsst) });
          }

          if (text.includes('[subagent]')) {
            const subExploreId = nextId('item');
            const subReviewId = nextId('item');
            const subExplore: ConversationItem = {
              kind: 'action',
              id: subExploreId,
              turnId: turn.id,
              assistantItemId: assistantId,
              toolCallId: nextId('call'),
              toolName: 'delegate_subagent',
              argumentsJson: JSON.stringify({
                role: 'explore',
                title: '梳理上下文编译与缓存链路',
                prompt: '定位三协议请求组装与缓存键注入点',
              }),
              verb: '子智能体 · 探索',
              targetLabel: '梳理上下文编译与缓存链路',
              detail: '独立只读探索子任务运行中…',
              outputText: '▸ 启动探索子智能体「梳理上下文编译与缓存链路」\n▸ [第 1 步] 调用 `workspace_search` (`compile_provider_request`)\n',
              diffPreview: null,
              exitCode: null,
              state: 'running',
              operationId: nextId('op'),
              artifactRef: 'subagent:explore',
              createdAt: Date.now(),
            };
            const subReview: ConversationItem = {
              kind: 'action',
              id: subReviewId,
              turnId: turn.id,
              assistantItemId: assistantId,
              toolCallId: nextId('call'),
              toolName: 'delegate_subagent',
              argumentsJson: JSON.stringify({
                role: 'review',
                title: '审查审批门禁与并发边界',
                prompt: '检查 PlanOnly 与中断收口状态机是否存在竞态',
              }),
              verb: '子智能体 · 审查',
              targetLabel: '审查审批门禁与并发边界',
              detail: '独立只读审查子任务运行中…',
              outputText: '▸ 启动审查子智能体「审查审批门禁与并发边界」\n▸ [第 1 步] 调用 `file_read` (`crates/runtime/src/lib.rs`)\n',
              diffPreview: null,
              exitCode: null,
              state: 'running',
              operationId: nextId('op'),
              artifactRef: 'subagent:review',
              createdAt: Date.now() + 1,
            };
            t.items.push(subExplore, subReview);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(subExplore) });
            emit(t.id, { type: 'itemUpserted', item: structuredClone(subReview) });

            await new Promise((r) => setTimeout(r, Math.max(40, chunkDelayMs * 2)));
            if (cancelled) return;

            subExplore.state = 'succeeded';
            subExplore.exitCode = 0;
            subExplore.detail = '已完成 · 2 步 / 3 次只读调用';
            subExplore.outputText =
              '### 子智能体报告（探索 · 梳理上下文编译与缓存链路）\n> 独立上下文执行 2 步 · 3 次只读调用 · 输入 1,840 / 输出 310 tok · 缓存命中 1,200 tok\n\n- 已定位 `crates/runtime/src/context.rs:1548` 的 `prompt_cache_key` 与 Anthropic `cache_control` 注入点。';
            subReview.state = 'succeeded';
            subReview.exitCode = 0;
            subReview.detail = '已完成 · 2 步 / 2 次只读调用';
            subReview.outputText =
              '### 子智能体报告（审查 · 审查审批门禁与并发边界）\n> 独立上下文执行 2 步 · 2 次只读调用 · 输入 2,120 / 输出 390 tok\n\n- 已核验 `PlanOnly` 下只读子智能体与结构化提问均严格阻断写盘副作用。';
            emit(t.id, { type: 'itemUpserted', item: structuredClone(subExplore) });
            emit(t.id, { type: 'itemUpserted', item: structuredClone(subReview) });
          }

          let askSummaryNote = '';
          if (text.includes('[ask]')) {
            const askActionId = nextId('item');
            const askReqItemId = nextId('item');
            const requestId = nextId('ask');
            const questions: AskUserQuestion[] = [
              {
                id: 'q-cache',
                header: '缓存策略',
                question: '第三方中转网关若不支持显式缓存字段，应如何回退？',
                multiSelect: false,
                options: [
                  {
                    label: '自动剥离并重试（推荐）',
                    description: '遇到 400 参数未知错误时自动移除缓存字段无感重发',
                  },
                  {
                    label: '直接报错中止',
                    description: '严格暴露上游协议不兼容错误',
                  },
                ],
              },
              {
                id: 'q-roles',
                header: '子代理分工',
                question: '需要默认启用哪些内置只读子智能体角色？',
                multiSelect: true,
                options: [
                  { label: '探索检索 (explore)', description: '并行检索目录与调用链' },
                  { label: '代码审查 (review)', description: '独立上下文交叉审查改动' },
                ],
              },
            ];
            const askAction: ConversationItem = {
              kind: 'action',
              id: askActionId,
              turnId: turn.id,
              assistantItemId: assistantId,
              toolCallId: nextId('call'),
              toolName: 'ask_user',
              argumentsJson: JSON.stringify({ title: '确认第四批架构细节', questions }),
              verb: '提问确认',
              targetLabel: '确认第四批架构细节',
              detail: '共 2 项待确认问题',
              outputText: null,
              diffPreview: null,
              exitCode: null,
              state: 'awaitingApproval',
              operationId: nextId('op'),
              artifactRef: null,
              createdAt: Date.now(),
            };
            const askItem: ConversationItem = {
              kind: 'userInputRequest',
              id: askReqItemId,
              turnId: turn.id,
              requestId,
              title: '确认第四批架构细节',
              questions,
              answers: null,
              skipped: false,
              cancelled: false,
              createdAt: Date.now() + 1,
            };
            t.items.push(askAction, askItem);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(askAction) });
            emit(t.id, { type: 'itemUpserted', item: structuredClone(askItem) });

            const userResp = await new Promise<{
              answers: UserQuestionAnswer[];
              skipped: boolean;
            } | null>((resolve) => {
              pendingUserInputs.set(t.id, {
                requestId,
                resolve: (val) => resolve(val),
              });
              emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
            });

            if (cancelled || !userResp) return;
            const chosenLabels = userResp.skipped
              ? '已跳过（采用默认推荐方案）'
              : userResp.answers
                  .flatMap((a) => [
                    ...a.selectedOptions,
                    ...(a.customText ? [`补充：${a.customText}`] : []),
                  ])
                  .join('；');
            askSummaryNote = chosenLabels;
            askAction.state = 'succeeded';
            askAction.exitCode = 0;
            askAction.detail = `已确认：${chosenLabels}`;
            askAction.outputText = JSON.stringify({ ok: true, ...userResp }, null, 2);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(askAction) });
            await new Promise((r) => setTimeout(r, Math.max(15, chunkDelayMs)));
            if (cancelled) return;
          }

          const finalReply: ConversationItem = {
            kind: 'assistantMessage',
            id: nextId('item'),
            turnId: turn.id,
            text: askSummaryNote
              ? `已收到你的确认（${askSummaryNote}），并综合子智能体调研结论整理出最终实施方案。`
              : '已完成并行子智能体探索与独立代码审查，核心链路验证通过。',
            providerId: provider.id,
            modelId: t.activeModelId,
            streaming: false,
            interrupted: false,
            usage: {
              inputTokens: 620,
              cacheReadTokens: 1840,
              outputTokens: 210,
              ttftMs: 180,
              durationMs: 920,
            },
            createdAt: Date.now(),
          };
          t.items.push(finalReply);
          turn.status = 'completed';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(finalReply) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            pendingUserInputs.delete(t.id);
            for (const it of t.items) {
              if (
                it.kind === 'userInputRequest' &&
                it.turnId === turn.id &&
                !it.answers &&
                !it.skipped
              ) {
                it.cancelled = true;
                emit(t.id, { type: 'itemUpserted', item: structuredClone(it) });
              }
            }
            turn.status = 'cancelled';
            turn.error = '用户已停止生成';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          },
        });
        timerId = setTimeout(() => void runBatch4Flow(), Math.max(15, chunkDelayMs));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      const isPlanModeTurn = t.approvalMode === 'planOnly' || text.includes('[plan]');
      if (isPlanModeTurn) {
        const runPlanStep = () => {
          if (cancelled) return;
          const firstAsst = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (firstAsst) {
            firstAsst.text = '正在以只读规划模式核对目标模块并生成分步执行清单。';
            firstAsst.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(firstAsst) });
          }

          const searchAct: ConversationItem = {
            kind: 'action',
            id: nextId('item'),
            turnId: turn.id,
            assistantItemId: assistantId,
            toolCallId: nextId('call'),
            toolName: 'workspace_search',
            argumentsJson: '{"query":"SuDexPanel","is_regex":false}',
            verb: '搜索代码',
            targetLabel: '`SuDexPanel` (.)',
            detail: '扫描 12 个文本文件，命中 2 处',
            outputText: 'packages/ui/src/SuDexPanel.tsx:5: export function SuDexPanel()',
            diffPreview: null,
            exitCode: 0,
            state: 'succeeded',
            operationId: nextId('op'),
            artifactRef: null,
            createdAt: Date.now(),
          };
          t.items.push(searchAct);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(searchAct) });

          if (text.includes('[try-write]')) {
            const blockedAct: ConversationItem = {
              kind: 'action',
              id: nextId('item'),
              turnId: turn.id,
              assistantItemId: assistantId,
              toolCallId: nextId('call'),
              toolName: 'file_edit',
              argumentsJson: '{"path":"src/App.tsx"}',
              verb: '调用工具',
              targetLabel: 'file_edit',
              detail:
                '安全拦截（规划只读模式）：当前处于 Plan 只读模式，运行时已硬性禁止调用 `file_edit` 等写文件、运行命令或非只读工具。',
              outputText:
                '工具准备失败：安全拦截（规划只读模式）：当前处于 Plan 只读模式，运行时已硬性禁止调用 `file_edit` 等写文件、运行命令或非只读工具。',
              diffPreview: null,
              exitCode: null,
              state: 'failed',
              operationId: null,
              artifactRef: null,
              createdAt: Date.now(),
            };
            t.items.push(blockedAct);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(blockedAct) });
          }

          const planTodos: TodoItem[] = [
            { id: 'step-1', content: '只读核查入口组件与运行态协议定义', status: 'completed' },
            { id: 'step-2', content: '升级 SessionLatencyHint 与 App 组件属性边界', status: 'pending' },
            { id: 'step-3', content: '补充类型检查与界面回归测试', status: 'pending' },
          ];
          t.todos = planTodos;
          const todoAct: ConversationItem = {
            kind: 'action',
            id: nextId('item'),
            turnId: turn.id,
            assistantItemId: assistantId,
            toolCallId: nextId('call'),
            toolName: 'todo_write',
            argumentsJson: JSON.stringify({ todos: planTodos }),
            verb: '更新计划',
            targetLabel: '共 3 项任务步骤',
            detail: '已完成 1/3 步',
            outputText: JSON.stringify({ ok: true, total: 3, completed: 1 }, null, 2),
            diffPreview: null,
            exitCode: 0,
            state: 'succeeded',
            operationId: nextId('op'),
            artifactRef: null,
            createdAt: Date.now(),
          };
          t.items.push(todoAct);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(todoAct) });
          emit(t.id, {
            type: 'planUpdated',
            threadId: t.id,
            todos: structuredClone(planTodos),
          });

          const planReply: ConversationItem = {
            kind: 'assistantMessage',
            id: nextId('item'),
            turnId: turn.id,
            text: [
              '### 实施规划方案',
              '1. **入口与状态审计**：已定位 `packages/ui/src/SuDexPanel.tsx:6` 与 `crates/runtime/src/lib.rs:4` 的核心协调边界。',
              '2. **组件改造范围**：在 `src/SessionLatencyHint.tsx:4` 中替换为 `@sukit/primitives` 语义徽章，并在 `src/App.tsx:7` 同步属性传入。',
              '3. **验证计划**：执行类型检查与 UI 边界门禁确保 0 违例。',
            ].join('\n'),
            providerId: provider.id,
            modelId: t.activeModelId,
            streaming: false,
            interrupted: false,
            createdAt: Date.now(),
          };
          t.items.push(planReply);
          turn.status = 'completed';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(planReply) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            turn.status = 'cancelled';
            turn.error = '用户已停止生成';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          },
        });
        timerId = setTimeout(runPlanStep, Math.max(20, chunkDelayMs));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      if (text.includes('[multi-edit]')) {
        const runMultiEdit = () => {
          if (cancelled) return;
          const firstAsst = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (firstAsst) {
            firstAsst.text = '开始按计划分步修改组件代码并同步任务进度。';
            firstAsst.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(firstAsst) });
          }

          const hintPath = 'src/SessionLatencyHint.tsx';
          const v0 = mockFiles.get(hintPath) ?? INITIAL_MOCK_FILES[hintPath]!;
          const v1 = [
            'import React from "react";',
            'import { Badge } from "@sukit/primitives";',
            '',
            'export function SessionLatencyHint({ latencyMs }: { latencyMs: number }) {',
            '  return <Badge tone="neutral">{`${latencyMs} ms`}</Badge>;',
            '}',
          ].join('\n');
          const v2 = [
            'import React from "react";',
            'import { Badge } from "@sukit/primitives";',
            '',
            'export function SessionLatencyHint({ latencyMs }: { latencyMs: number }) {',
            '  const tone = latencyMs <= 50 ? "positive" : "neutral";',
            '  return <Badge tone={tone}>{`延迟 ${latencyMs} ms`}</Badge>;',
            '}',
          ].join('\n');
          const diff1 = buildSimpleMockDiff(hintPath, v0, v1);
          const diff2 = buildSimpleMockDiff(hintPath, v1, v2);
          mockFiles.set(hintPath, v2);

          const undoTok1 = nextId('undo');
          const act1Id = nextId('item');
          const act1: ConversationItem = {
            kind: 'action',
            id: act1Id,
            turnId: turn.id,
            assistantItemId: assistantId,
            toolCallId: nextId('call'),
            toolName: 'file_edit',
            argumentsJson: JSON.stringify({ path: hintPath }),
            verb: '修改文件',
            targetLabel: hintPath,
            detail: `+${diff1.addedLines} / -${diff1.removedLines} 行 · 初次接入 Badge`,
            outputText: JSON.stringify({ ok: true, path: hintPath }, null, 2),
            diffPreview: diff1.unifiedDiff,
            exitCode: 0,
            state: 'succeeded',
            operationId: nextId('op'),
            artifactRef: hintPath,
            undoToken: undoTok1,
            undone: false,
            createdAt: Date.now(),
          };
          const undoTok2 = nextId('undo');
          const act2Id = nextId('item');
          const act2: ConversationItem = {
            kind: 'action',
            id: act2Id,
            turnId: turn.id,
            assistantItemId: assistantId,
            toolCallId: nextId('call'),
            toolName: 'file_edit',
            argumentsJson: JSON.stringify({ path: hintPath }),
            verb: '修改文件',
            targetLabel: hintPath,
            detail: `+${diff2.addedLines} / -${diff2.removedLines} 行 · 补充延迟阈值配色`,
            outputText: JSON.stringify({ ok: true, path: hintPath }, null, 2),
            diffPreview: diff2.unifiedDiff,
            exitCode: 0,
            state: 'succeeded',
            operationId: nextId('op'),
            artifactRef: hintPath,
            undoToken: undoTok2,
            undone: false,
            createdAt: Date.now() + 1,
          };

          const appPath = 'src/App.tsx';
          const appV0 = mockFiles.get(appPath) ?? INITIAL_MOCK_FILES[appPath]!;
          const appV1 = appV0.replace('latencyMs={18}', 'latencyMs={16}');
          const diffApp = buildSimpleMockDiff(appPath, appV0, appV1);
          mockFiles.set(appPath, appV1);
          const undoTokApp = nextId('undo');
          const actAppId = nextId('item');
          const actApp: ConversationItem = {
            kind: 'action',
            id: actAppId,
            turnId: turn.id,
            assistantItemId: assistantId,
            toolCallId: nextId('call'),
            toolName: 'file_edit',
            argumentsJson: JSON.stringify({ path: appPath }),
            verb: '修改文件',
            targetLabel: appPath,
            detail: `+${diffApp.addedLines} / -${diffApp.removedLines} 行 · 更新示例入参`,
            outputText: JSON.stringify({ ok: true, path: appPath }, null, 2),
            diffPreview: diffApp.unifiedDiff,
            exitCode: 0,
            state: 'succeeded',
            operationId: nextId('op'),
            artifactRef: appPath,
            undoToken: undoTokApp,
            undone: false,
            createdAt: Date.now() + 2,
          };

          t.fileChanges.push(
            {
              id: nextId('fchg'),
              turnId: turn.id,
              actionItemId: act1Id,
              undoToken: undoTok1,
              filePath: hintPath,
              existedBefore: true,
              oldContent: v0,
              newContent: v1,
              source: 'fileEdit',
              undone: false,
            },
            {
              id: nextId('fchg'),
              turnId: turn.id,
              actionItemId: act2Id,
              undoToken: undoTok2,
              filePath: hintPath,
              existedBefore: true,
              oldContent: v1,
              newContent: v2,
              source: 'fileEdit',
              undone: false,
            },
            {
              id: nextId('fchg'),
              turnId: turn.id,
              actionItemId: actAppId,
              undoToken: undoTokApp,
              filePath: appPath,
              existedBefore: true,
              oldContent: appV0,
              newContent: appV1,
              source: 'fileEdit',
              undone: false,
            },
          );
          t.items.push(act1, act2, actApp);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(act1) });
          emit(t.id, { type: 'itemUpserted', item: structuredClone(act2) });
          emit(t.id, { type: 'itemUpserted', item: structuredClone(actApp) });

          if (t.todos.length > 0) {
            t.todos = t.todos.map((td) => ({ ...td, status: 'completed' }));
            emit(t.id, {
              type: 'planUpdated',
              threadId: t.id,
              todos: structuredClone(t.todos),
            });
          }

          const doneMsg: ConversationItem = {
            kind: 'assistantMessage',
            id: nextId('item'),
            turnId: turn.id,
            text: '已完成多文件迭代重构：对 `src/SessionLatencyHint.tsx:5` 连续优化 2 次并同步更新 `src/App.tsx:7`。可在右侧变更抽屉查看按文件合并后的净 Diff，或按单文件 / 整轮一键回退。',
            providerId: provider.id,
            modelId: t.activeModelId,
            streaming: false,
            interrupted: false,
            createdAt: Date.now() + 3,
          };
          t.items.push(doneMsg);
          turn.status = 'completed';
          turn.finishedAt = Date.now() + 4;
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(doneMsg) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            runningTimers.delete(t.id);
          },
        });
        timerId = setTimeout(runMultiEdit, Math.max(20, chunkDelayMs));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      if (text.includes('[budget-pause]')) {
        timerId = setTimeout(() => {
          if (cancelled) return;
          const firstAsst = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (firstAsst) {
            firstAsst.text = '已完成前 16 步模块排查，剩余子模块待继续检查。';
            firstAsst.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(firstAsst) });
          }
          const pauseNotice: ConversationItem = {
            kind: 'systemNotice',
            id: nextId('item'),
            turnId: turn.id,
            tone: 'warning',
            text: '已达到单轮工具调用安全上限（16 步），任务已自动暂停。请核对当前进展，可点击「继续执行」让助手接着完成剩余步骤。',
            createdAt: Date.now(),
          };
          t.items.push(pauseNotice);
          turn.status = 'interrupted';
          turn.error = '已达到单轮工具调用上限（16 步），已暂停自动执行';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(pauseNotice) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        }, Math.max(20, chunkDelayMs));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      const commandCluster = text.includes('[cmd-cluster]');
      const isCmdStreamPrompt = commandCluster || text.includes('[cmd-stream]');
      if (isCmdStreamPrompt) {
        const cmdActionId = nextId('item');
        const cmdDeltas = [
          '[1/3] 正在编译 sudex-runtime...\n',
          '[2/3] 运行流式输出中文校验：你好世界 ✓\n',
          '[3/3] 全部 42 项检查通过 (0.8s)\n',
        ];
        let stepIdx = 0;

        const runCmdStep = () => {
          if (cancelled) return;
          if (stepIdx === 0) {
            const asst = t.items.find(
              (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
                it.kind === 'assistantMessage' && it.id === assistantId,
            );
            if (asst) {
              if (commandCluster) asst.text = '先检查项目，再运行测试。';
              asst.streaming = false;
              emit(t.id, { type: 'itemUpserted', item: structuredClone(asst) });
            }
            const cmdAct: ConversationItem = {
              kind: 'action',
              id: cmdActionId,
              turnId: turn.id,
              toolCallId: nextId('call'),
              toolName: 'command_run',
              argumentsJson: '{"command":"cargo test --workspace"}',
              verb: '运行命令',
              targetLabel: 'cargo test --workspace',
              detail: '目录: . · 超时: 60s',
              outputText: '',
              diffPreview: '# cwd: .\n$ cargo test --workspace',
              exitCode: null,
              state: 'running',
              operationId: nextId('op'),
              artifactRef: null,
              createdAt: Date.now(),
            };
            if (commandCluster) {
              const failed: ConversationItem = {
                ...cmdAct, id: nextId('item'), toolCallId: nextId('call'), operationId: nextId('op'),
                targetLabel: 'cargo check', argumentsJson: '{"command":"cargo check"}',
                state: 'failed', exitCode: 1, detail: '退出码 1', diffPreview: null,
                outputText: 'error: missing fixture',
              };
              t.items.push(failed);
              emit(t.id, { type: 'itemUpserted', item: structuredClone(failed) });
              if (asst) {
                const step = { ...asst, id: nextId('item'), text: '' };
                t.items.push(step);
                emit(t.id, { type: 'itemUpserted', item: structuredClone(step) });
              }
            }
            t.items.push(cmdAct);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(cmdAct) });
          }

          if (stepIdx < cmdDeltas.length) {
            const delta = cmdDeltas[stepIdx]!;
            stepIdx += 1;
            const act = t.items.find(
              (it): it is Extract<ConversationItem, { kind: 'action' }> =>
                it.kind === 'action' && it.id === cmdActionId,
            );
            if (act) {
              act.outputText = `${act.outputText ?? ''}${delta}`;
              emit(t.id, {
                type: 'actionOutputDelta',
                turnId: turn.id,
                itemId: cmdActionId,
                delta,
                outputText: act.outputText,
              });
            }
            timerId = setTimeout(runCmdStep, Math.max(40, chunkDelayMs * 3));
          } else {
            const act = t.items.find(
              (it): it is Extract<ConversationItem, { kind: 'action' }> =>
                it.kind === 'action' && it.id === cmdActionId,
            );
            if (act) {
              act.state = 'succeeded';
              act.exitCode = 0;
              act.detail = '退出码 0';
              act.outputText = `exit_code: 0\n${cmdDeltas.join('')}`;
              emit(t.id, { type: 'itemUpserted', item: structuredClone(act) });
            }
            const doneMsg: ConversationItem = {
              kind: 'assistantMessage',
              id: nextId('item'),
              turnId: turn.id,
              text: '命令实时流式执行完成，退出码 `0`。',
              providerId: provider.id,
              modelId: t.activeModelId,
              streaming: false,
              interrupted: false,
              createdAt: Date.now(),
            };
            t.items.push(doneMsg);
            turn.status = 'completed';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(doneMsg) });
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            finalizePendingSwitch();
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
            drainNextFollowUpIfIdle(t);
          }
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            const act = t.items.find(
              (it): it is Extract<ConversationItem, { kind: 'action' }> =>
                it.kind === 'action' && it.id === cmdActionId,
            );
            if (act && act.state === 'running') {
              act.state = 'cancelled';
              act.detail = '用户已停止，子进程树已终止';
              emit(t.id, { type: 'itemUpserted', item: structuredClone(act) });
            }
            turn.status = 'cancelled';
            turn.error = '用户已停止生成';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            finalizePendingSwitch();
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          },
        });

        timerId = setTimeout(runCmdStep, Math.max(15, chunkDelayMs));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      const isMultiStepPrompt = text.includes('[multi-step]');
      if (isMultiStepPrompt) {
        const collectedSteers: string[] = [];
        const stepSpecs = [
          {
            toolName: 'workspace_search',
            verb: '检索代码',
            targetLabel: 'SuDexPanel · TurnProcessGroup',
            detail: '命中 4 处核心引用',
            outputText: 'packages/ui/src/SuDexPanel.tsx:3120\npackages/ui/src/styles.css:1180',
          },
          {
            toolName: 'file_read',
            verb: '读取文件',
            targetLabel: 'packages/ui/src/SuDexPanel.tsx',
            detail: '读取 L3100-L3260 · sha256 8d41c2b90e1f',
            outputText: 'path: packages/ui/src/SuDexPanel.tsx\nlines: 3100..3260',
          },
          {
            toolName: 'file_read',
            verb: '读取文件',
            targetLabel: 'crates/runtime/src/lib.rs',
            detail: '读取 L4200-L4380 · sha256 2a907fc118de',
            outputText: 'path: crates/runtime/src/lib.rs\nlines: 4200..4380',
          },
        ];
        let stepIdx = 0;

        const runMultiStep = () => {
          if (cancelled) return;
          if (stepIdx === 0) {
            const firstAsst = t.items.find(
              (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
                it.kind === 'assistantMessage' && it.id === assistantId,
            );
            if (firstAsst) {
              firstAsst.text = '先并行定位相关组件与运行时队列入口，再汇总修改边界。';
              firstAsst.streaming = false;
              emit(t.id, { type: 'itemUpserted', item: structuredClone(firstAsst) });
            }
          }

          const midSteers = consumeSteersIntoTurn(t, turn.id);
          for (const st of midSteers) {
            if (st.text.trim()) collectedSteers.push(st.text.trim());
          }

          if (stepIdx < stepSpecs.length) {
            const spec = stepSpecs[stepIdx]!;
            stepIdx += 1;
            const actItem: ConversationItem = {
              kind: 'action',
              id: nextId('item'),
              turnId: turn.id,
              assistantItemId: assistantId,
              toolCallId: nextId('call'),
              toolName: spec.toolName,
              argumentsJson: JSON.stringify({ target: spec.targetLabel }),
              verb: spec.verb,
              targetLabel: spec.targetLabel,
              detail: spec.detail,
              outputText: spec.outputText,
              diffPreview: null,
              exitCode: 0,
              state: 'succeeded',
              operationId: nextId('op'),
              artifactRef: spec.toolName === 'file_read' ? spec.targetLabel : null,
              createdAt: Date.now(),
            };
            t.items.push(actItem);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(actItem) });
            timerId = setTimeout(runMultiStep, Math.max(45, chunkDelayMs * 3));
            return;
          }

          const finishedNow = Date.now();
          const steerSuffix =
            collectedSteers.length > 0
              ? `\n\n- **已采纳本轮插话纠偏**：${collectedSteers.join('；')}`
              : '';
          const finalMsg: ConversationItem = {
            kind: 'assistantMessage',
            id: nextId('item'),
            turnId: turn.id,
            text: `### 多步排查结论\n- 已完成 **1 次代码检索** 与 **2 个核心文件读取**，调用链路清晰一致。${steerSuffix}`,
            providerId: provider.id,
            modelId: t.activeModelId,
            streaming: false,
            interrupted: false,
            createdAt: finishedNow,
            usage: {
              inputTokens: 520,
              cacheReadTokens: 1536,
              cacheWriteTokens: 0,
              outputTokens: 148,
              reasoningTokens: 0,
              ttftMs: Math.max(14, chunkDelayMs),
              durationMs: Math.max(120, finishedNow - now),
            },
          };
          t.items.push(finalMsg);
          turn.status = 'completed';
          turn.finishedAt = finishedNow;
          t.updatedAt = finishedNow;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(finalMsg) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            turn.status = 'cancelled';
            turn.error = '用户已停止生成';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            finalizePendingSwitch();
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          },
        });

        timerId = setTimeout(runMultiStep, Math.max(45, chunkDelayMs * 3));
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      const isCodingBootstrapPrompt =
        text.includes('[coding]') ||
        text.includes('SessionLatencyHint') ||
        text.includes('StatusBadge') ||
        text.includes('自举开发');

      if (isCodingBootstrapPrompt) {
        const finalizeAssistantStep = (itemId: string, fullText: string) => {
          const msg = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === itemId,
          );
          if (msg) {
            msg.text = fullText;
            msg.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(msg) });
          }
        };

        const sampleDiff = [
          '--- a/src/SessionLatencyHint.tsx',
          '+++ b/src/SessionLatencyHint.tsx',
          '@@ -1,7 +1,14 @@',
          " import React from 'react';",
          "+import { Badge, Button, Inline } from '@sukit/core';",
          ' ',
          ' export function SessionLatencyHint({ latencyMs, onRefresh }: { latencyMs: number; onRefresh: () => void }) {',
          '-  return <button className="raw-latency-pill" onClick={onRefresh}>{latencyMs} ms</button>;',
          '+  return (',
          '+    <Inline gap={2} wrap>',
          '+      <Badge tone={latencyMs < 80 ? "positive" : "neutral"}>延迟 {latencyMs} ms</Badge>',
          '+      <Button variant="ghost" size="sm" icon="refresh" onClick={onRefresh}>探测延迟并刷新状态参数验证窄栏横向滚动边界</Button>',
          '+    </Inline>',
          '+  );',
          ' }',
        ].join('\n');

        const runPostDecision = (decision: ApprovalChoice, editActionId: string) => {
          if (cancelled) return;
          const editAct = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'action' }> =>
              it.kind === 'action' && it.id === editActionId,
          );

          if (decision === 'reject') {
            if (editAct) {
              editAct.state = 'cancelled';
              editAct.detail = '用户已拒绝执行该操作';
              editAct.outputText = '用户拒绝执行修改';
              emit(t.id, { type: 'itemUpserted', item: structuredClone(editAct) });
            }
            const replyId = nextId('item');
            const replyItem: ConversationItem = {
              kind: 'assistantMessage',
              id: replyId,
              turnId: turn.id,
              text: '已按你的选择取消文件修改，`src/SessionLatencyHint.tsx` 保持原样未变动。',
              providerId: provider.id,
              modelId: t.activeModelId,
              streaming: false,
              interrupted: false,
              createdAt: Date.now(),
            };
            t.items.push(replyItem);
            turn.status = 'completed';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(replyItem) });
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            finalizePendingSwitch();
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
            drainNextFollowUpIfIdle(t);
            return;
          }

          if (editAct) {
            const hintPath = 'src/SessionLatencyHint.tsx';
            const oldHint = mockFiles.get(hintPath) ?? INITIAL_MOCK_FILES[hintPath]!;
            const newHint = [
              'import React from "react";',
              'import { Badge, Button, Inline } from "@sukit/primitives";',
              '',
              'export function SessionLatencyHint({ latencyMs }: { latencyMs: number }) {',
              '  return (',
              '    <Inline gap={2}>',
              '      <Badge tone="positive">{`${latencyMs} ms`}</Badge>',
              '      <Button variant="ghost" size="xs">详情</Button>',
              '    </Inline>',
              '  );',
              '}',
            ].join('\n');
            mockFiles.set(hintPath, newHint);
            const undoTok = nextId('undo');
            editAct.state = 'succeeded';
            editAct.detail = '+7 / -1 行 · 新 sha256 9f2c8d41b30a';
            editAct.outputText = JSON.stringify(
              {
                ok: true,
                path: hintPath,
                newSha256: '9f2c8d41b30a77e12904bc8812ef0034aa91bc228833445566778899aabbccdd',
                addedLines: 8,
                removedLines: 1,
              },
              null,
              2,
            );
            editAct.exitCode = 0;
            editAct.undoToken = undoTok;
            editAct.undone = false;
            t.fileChanges.push({
              id: nextId('fchg'),
              turnId: turn.id,
              actionItemId: editAct.id,
              undoToken: undoTok,
              filePath: hintPath,
              existedBefore: true,
              oldContent: oldHint,
              newContent: newHint,
              source: 'fileEdit',
              undone: false,
            });
            emit(t.id, { type: 'itemUpserted', item: structuredClone(editAct) });
          }

          const checkAct: ConversationItem = {
            kind: 'action',
            id: nextId('item'),
            turnId: turn.id,
            toolCallId: nextId('call'),
            toolName: 'sukit_check',
            argumentsJson: '{"project_path":"."}',
            verb: 'SuKit 门禁检查',
            targetLabel: `${workspaceInfo.displayName ?? 'SuTerm'} (0 违例)`,
            detail: '通过 · SuKit v2 (@sukit/primitives@2.0.0) 已校验 · activeFindingsCount = 0',
            outputText: JSON.stringify(
              {
                ok: true,
                status: 'passed',
                exitCode: 0,
                installedVersion: '2.0.0',
                installedVerified: true,
                activeFindingsCount: 0,
                findings: [],
              },
              null,
              2,
            ),
            diffPreview: null,
            exitCode: 0,
            state: 'succeeded',
            operationId: nextId('op'),
            artifactRef: 'SuTerm',
            createdAt: Date.now(),
          };
          t.items.push(checkAct);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(checkAct) });

          const doneReply: ConversationItem = {
            kind: 'assistantMessage',
            id: nextId('item'),
            turnId: turn.id,
            text: '已完成 `src/SessionLatencyHint.tsx` 的 SuKit v2 合规重构，改用 `@sukit/primitives` 的 `Badge` 与 `Button`，并通过 `check-ui-boundaries.mjs` 门禁校验（`activeFindingsCount === 0`）。',
            providerId: provider.id,
            modelId: t.activeModelId,
            streaming: false,
            interrupted: false,
            createdAt: Date.now(),
          };
          t.items.push(doneReply);
          turn.status = 'completed';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(doneReply) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (timerId !== null) clearTimeout(timerId);
            pendingApprovals.delete(t.id);
            for (const it of t.items) {
              if (it.kind === 'assistantMessage' && it.turnId === turn.id && it.streaming) {
                it.streaming = false;
                it.interrupted = true;
                emit(t.id, { type: 'itemUpserted', item: structuredClone(it) });
              }
              if (it.kind === 'action' && it.turnId === turn.id && it.state === 'awaitingApproval') {
                it.state = 'cancelled';
                it.detail = '用户已停止轮次，待审批操作已取消';
                it.outputText = '操作已随轮次取消';
                emit(t.id, { type: 'itemUpserted', item: structuredClone(it) });
              }
              if (
                it.kind === 'approval' &&
                it.turnId === turn.id &&
                it.decision === null &&
                !it.cancelled
              ) {
                it.cancelled = true;
                emit(t.id, { type: 'itemUpserted', item: structuredClone(it) });
              }
            }
            turn.status = 'cancelled';
            turn.error = '用户已停止生成';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            finalizePendingSwitch();
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          },
        });

        timerId = setTimeout(() => {
          if (cancelled) return;
          finalizeAssistantStep(assistantId, '');

          const ctxAct: ConversationItem = {
            kind: 'action',
            id: nextId('item'),
            turnId: turn.id,
            toolCallId: nextId('call'),
            toolName: 'sukit_context',
            argumentsJson: '{"topic":"components","component_filter":"Button,Badge"}',
            verb: '查阅 SuKit 规范',
            targetLabel: 'components · Button,Badge',
            detail: '已加载 @sukit/primitives@2.0.0 公开组件合同与边界红线',
            outputText: '禁止裸 <button>，使用 Button / Badge 公开语义属性。',
            diffPreview: null,
            exitCode: 0,
            state: 'succeeded',
            operationId: nextId('op'),
            artifactRef: null,
            createdAt: Date.now(),
          };
          const readAct: ConversationItem = {
            kind: 'action',
            id: nextId('item'),
            turnId: turn.id,
            toolCallId: nextId('call'),
            toolName: 'file_read',
            argumentsJson: '{"path":"src/SessionLatencyHint.tsx"}',
            verb: '读取文件',
            targetLabel: 'src/SessionLatencyHint.tsx',
            detail: '共 7 行 · sha256 4a18e0b2991c',
            outputText: 'path: src/SessionLatencyHint.tsx\nsha256: 4a18e0b2991c',
            diffPreview: null,
            exitCode: 0,
            state: 'succeeded',
            operationId: nextId('op'),
            artifactRef: 'src/SessionLatencyHint.tsx',
            createdAt: Date.now(),
          };
          t.items.push(ctxAct, readAct);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(ctxAct) });
          emit(t.id, { type: 'itemUpserted', item: structuredClone(readAct) });

          const editActionId = nextId('item');
          const sessionGrantKey = `${t.id}::${t.workspaceRoot ?? ''}::file_edit`;
          const autoApproved =
            threadApprovals.has(sessionGrantKey) ||
            ((t.approvalMode === 'workspaceAuto' || t.approvalMode === 'fullAccess') &&
              Boolean(t.workspaceRoot));

          const editAct: ConversationItem = {
            kind: 'action',
            id: editActionId,
            turnId: turn.id,
            toolCallId: nextId('call'),
            toolName: 'file_edit',
            argumentsJson: '{"path":"src/SessionLatencyHint.tsx"}',
            verb: '修改文件',
            targetLabel: 'src/SessionLatencyHint.tsx',
            detail: '+7 / -1 行 · 原摘要 4a18e0b2991c',
            outputText: null,
            diffPreview: sampleDiff,
            exitCode: null,
            state: autoApproved ? 'running' : 'awaitingApproval',
            operationId: nextId('op'),
            artifactRef: 'src/SessionLatencyHint.tsx',
            createdAt: Date.now(),
          };
          t.items.push(editAct);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(editAct) });

          if (autoApproved) {
            runPostDecision('approveForThread', editActionId);
            return;
          }

          const approvalId = nextId('approval');
          const planDigest = `digest-${Date.now()}`;
          const lockedWorkspaceRoot = t.workspaceRoot;
          const stepTargetPath = lockedWorkspaceRoot
            ? `${lockedWorkspaceRoot}\\src\\SessionLatencyHint.tsx`
            : 'src/SessionLatencyHint.tsx';
          const approvalItem: ConversationItem = {
            kind: 'approval',
            id: nextId('item'),
            turnId: turn.id,
            approvalId,
            title: '确认修改文件 src/SessionLatencyHint.tsx',
            scopeLabel: 'src/SessionLatencyHint.tsx',
            steps: [
              `修改工作区文件 \`${stepTargetPath}\`（+7 / -1 行）`,
              '写入前二次校验磁盘 SHA-256 仍为 `4a18e0b2991c`',
            ],
            planDigest,
            diffPreview: sampleDiff,
            decision: null,
            cancelled: false,
            createdAt: Date.now(),
          };
          t.items.push(approvalItem);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(approvalItem) });

          pendingApprovals.set(t.id, {
            approvalId,
            planDigest,
            category: 'file_edit',
            workspaceRoot: lockedWorkspaceRoot,
            resolve: (choice) => {
              runPostDecision(choice, editActionId);
            },
          });
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        }, chunkDelayMs);

        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      // Simulated external MCP tool call with mandatory approval card (NEVER bypassed by workspaceAuto)
      if (text.includes('[mcp]')) {
        const activeMcp = mcpServers.find((s) => s.enabled) ?? mcpServers[0];
        const serverName = activeMcp?.name ?? '本地文档检索 MCP';
        const serverId = activeMcp?.id ?? 'docs-http';
        const toolName =
          activeMcp?.cachedTools.find((tl) => !activeMcp.disabledTools.includes(tl.name))?.name ??
          'search_docs';
        const qualifiedName = `mcp__${serverId}__${toolName}`;
        const mcpActionId = nextId('item');
        const approvalId = nextId('approval');
        const planDigest = `mcp-digest-${Date.now()}`;
        const lockedWorkspaceRoot = t.workspaceRoot;
        let mcpTimer: ReturnType<typeof setTimeout> | null = null;

        const finishMcp = (choice: ApprovalChoice) => {
          if (cancelled) return;
          const act = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'action' }> =>
              it.kind === 'action' && it.id === mcpActionId,
          );
          if (choice === 'reject') {
            if (act) {
              act.state = 'cancelled';
              act.detail = '用户已拒绝调用外部 MCP 工具';
              act.outputText = '操作已取消，未联系外部 MCP 服务';
              emit(t.id, { type: 'itemUpserted', item: structuredClone(act) });
            }
            const target = t.items.find(
              (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
                it.kind === 'assistantMessage' && it.id === assistantId,
            );
            if (target) {
              target.text = `已取消调用外部 MCP 工具 \`${qualifiedName}\`。`;
              target.streaming = false;
              emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
            }
            turn.status = 'completed';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
            drainNextFollowUpIfIdle(t);
            return;
          }

          if (act) {
            act.state = 'succeeded';
            act.detail = `外部 MCP 返回 2 条检索命中 (${qualifiedName})`;
            act.outputText = JSON.stringify(
              {
                server: serverName,
                tool: toolName,
                hits: ['SuKit 所有权零债务红线', 'MCP 审批隔离规范'],
              },
              null,
              2,
            );
            emit(t.id, { type: 'itemUpserted', item: structuredClone(act) });
          }
          const target = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (target) {
            target.text = `已通过外部 MCP 工具 \`${qualifiedName}\` 检索到 2 条文档条目并完成汇总。`;
            target.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
          }
          turn.status = 'completed';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        };

        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            if (mcpTimer !== null) clearTimeout(mcpTimer);
            pendingApprovals.delete(t.id);
            for (const it of t.items) {
              if (it.kind === 'approval' && it.approvalId === approvalId && it.decision === null) {
                it.cancelled = true;
                emit(t.id, { type: 'itemUpserted', item: structuredClone(it) });
              }
            }
            turn.status = 'cancelled';
            turn.error = '用户已停止生成';
            turn.finishedAt = Date.now();
            t.updatedAt = turn.finishedAt;
            runningTimers.delete(t.id);
            emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
            emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          },
        });

        mcpTimer = setTimeout(() => {
          if (cancelled) return;
          const actionItem: ConversationItem = {
            kind: 'action',
            id: mcpActionId,
            turnId: turn.id,
            assistantItemId: assistantId,
            toolCallId: nextId('call-mcp'),
            toolName: qualifiedName,
            argumentsJson: JSON.stringify({ query: text }),
            verb: `MCP · ${serverName}`,
            targetLabel: toolName,
            detail: activeMcp?.endpoint ?? activeMcp?.command ?? 'Streamable HTTP',
            outputText: null,
            diffPreview: `# MCP ${serverName}\n# 工具: ${toolName}\n{\n  "query": ${JSON.stringify(text)}\n}`,
            exitCode: null,
            state: 'awaitingApproval',
            operationId: nextId('op'),
            artifactRef: qualifiedName,
            createdAt: Date.now(),
          };
          const approvalItem: ConversationItem = {
            kind: 'approval',
            id: nextId('item'),
            turnId: turn.id,
            approvalId,
            title: `确认调用外部 MCP 工具 ${serverName} / ${toolName}`,
            scopeLabel: toolName,
            steps: [
              `外部 MCP 服务：${serverName} (${activeMcp?.transport === 'stdio' ? `stdio: ${activeMcp.command}` : `Streamable HTTP: ${activeMcp?.endpoint ?? 'http://127.0.0.1:8787/mcp'}`})`,
              `调用工具：${toolName}（命名空间 ${qualifiedName}）`,
              '安全策略：WorkspaceAuto 绝不跳过外部 MCP 人工确认',
            ],
            planDigest,
            diffPreview: `# MCP ${serverName}\n# 工具: ${toolName}\n{\n  "query": ${JSON.stringify(text)}\n}`,
            decision: null,
            cancelled: false,
            createdAt: Date.now(),
          };
          t.items.push(actionItem, approvalItem);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(actionItem) });
          emit(t.id, { type: 'itemUpserted', item: structuredClone(approvalItem) });
          pendingApprovals.set(t.id, {
            approvalId,
            planDigest,
            category: `mcp:${serverId}:${toolName}`,
            workspaceRoot: lockedWorkspaceRoot,
            resolve: (choice) => finishMcp(choice),
          });
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        }, chunkDelayMs);

        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      // Simulated multi-file atomic `apply_patch` (`[patch]`)
      if (text.includes('[patch]')) {
        if (t.approvalMode === 'planOnly') {
          const blockNotice: ConversationItem = {
            kind: 'systemNotice',
            id: nextId('item'),
            turnId: turn.id,
            tone: 'warning',
            text: '当前处于规划只读模式（PlanOnly），已拒绝执行多文件补丁 `apply_patch`。',
            createdAt: Date.now(),
          };
          const target = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (target) {
            target.text = '当前会话为规划只读模式，仅展示多文件修改方案而不落盘写入。';
            target.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
          }
          t.items.push(blockNotice);
          turn.status = 'completed';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          emit(t.id, { type: 'itemUpserted', item: structuredClone(blockNotice) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          return { status: 'started', turn: { ...turn }, snapshot: toSnapshot(t) };
        }

        const appPath = 'src/App.tsx';
        const helperPath = 'src/PatchHelper.ts';
        const oldApp = mockFiles.get(appPath) ?? INITIAL_MOCK_FILES[appPath]!;
        const newApp = oldApp.replace(
          'latencyMs={18}',
          'latencyMs={12} /* patched via apply_patch */',
        );
        const newHelper = 'export const PATCH_VERSION = "v7-atomic";\n';
        const diff1 = buildSimpleMockDiff(appPath, oldApp, newApp);
        const diff2 = buildSimpleMockDiff(helperPath, '', newHelper);
        const combinedDiff = `${diff1.unifiedDiff}\n${diff2.unifiedDiff}`;
        const undoTok = nextId('undo-patch');
        const patchActionId = nextId('item');

        mockFiles.set(appPath, newApp);
        mockFiles.set(helperPath, newHelper);

        const patchAct: ConversationItem = {
          kind: 'action',
          id: patchActionId,
          turnId: turn.id,
          toolCallId: nextId('call-patch'),
          toolName: 'apply_patch',
          argumentsJson: JSON.stringify({ patch: '*** Begin Patch ... *** End Patch' }),
          verb: '批量补丁',
          targetLabel: `${appPath} 等 2 项`,
          detail: `+${diff1.addedLines + diff2.addedLines} / -${diff1.removedLines + diff2.removedLines} 行 · 原子修改 1 项、新建 1 项`,
          outputText: JSON.stringify({ ok: true, filesChanged: 2 }, null, 2),
          diffPreview: combinedDiff,
          exitCode: 0,
          state: 'succeeded',
          undoToken: undoTok,
          undone: false,
          operationId: nextId('op'),
          artifactRef: appPath,
          createdAt: Date.now(),
        };
        t.fileChanges.push(
          {
            id: nextId('fchg'),
            turnId: turn.id,
            actionItemId: patchActionId,
            undoToken: undoTok,
            filePath: appPath,
            existedBefore: true,
            existedAfter: true,
            oldContent: oldApp,
            newContent: newApp,
            source: 'fileEdit',
            undone: false,
          },
          {
            id: nextId('fchg'),
            turnId: turn.id,
            actionItemId: patchActionId,
            undoToken: undoTok,
            filePath: helperPath,
            existedBefore: false,
            existedAfter: true,
            oldContent: '',
            newContent: newHelper,
            source: 'fileEdit',
            undone: false,
          },
        );
        t.items.push(patchAct);
        emit(t.id, { type: 'itemUpserted', item: structuredClone(patchAct) });

        const target = t.items.find(
          (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
            it.kind === 'assistantMessage' && it.id === assistantId,
        );
        if (target) {
          target.text =
            '已通过 `apply_patch` 原子完成跨文件修改（更新 `src/App.tsx` 并新建 `src/PatchHelper.ts`），支持一键整批撤销或按文件独立回退。';
          target.streaming = false;
          target.usage = {
            inputTokens: 460,
            cacheReadTokens: 1840,
            cacheWriteTokens: 0,
            outputTokens: 132,
            reasoningTokens: 28,
            ttftMs: 18,
            durationMs: 120,
          };
          emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
        }
        turn.status = 'completed';
        turn.finishedAt = Date.now();
        t.updatedAt = turn.finishedAt;
        emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
        emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        return { status: 'started', turn: { ...turn }, snapshot: toSnapshot(t) };
      }

      // Simulated controlled `web_fetch` (`[web-fetch]`)
      if (text.includes('[web-fetch]')) {
        const docAct: ConversationItem = {
          kind: 'action',
          id: nextId('item'),
          turnId: turn.id,
          toolCallId: nextId('call-wf'),
          toolName: 'web_fetch',
          argumentsJson: JSON.stringify({ url: 'https://doc.rust-lang.org/std/vec/struct.Vec.html' }),
          verb: '抓取网页',
          targetLabel: 'doc.rust-lang.org/std/vec/struct.Vec.html',
          detail: 'HTTP 200 · 提取正文 3.4 KiB（公网 IP 校验通过）',
          outputText: '# Struct std::vec::Vec\nA contiguous growable array type.',
          diffPreview: null,
          exitCode: 0,
          state: 'succeeded',
          operationId: nextId('op'),
          artifactRef: 'https://doc.rust-lang.org/std/vec/struct.Vec.html',
          createdAt: Date.now(),
        };
        t.items.push(docAct);
        emit(t.id, { type: 'itemUpserted', item: structuredClone(docAct) });
        const target = t.items.find(
          (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
            it.kind === 'assistantMessage' && it.id === assistantId,
        );
        if (target) {
          target.text =
            '已通过受控只读 `web_fetch` 提取 `doc.rust-lang.org` 官方文档摘要，未触碰任何内网或本地敏感资源。';
          target.streaming = false;
          target.usage = {
            inputTokens: 380,
            cacheReadTokens: 1520,
            cacheWriteTokens: 0,
            outputTokens: 96,
            reasoningTokens: 0,
            ttftMs: 22,
            durationMs: 95,
          };
          emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
        }
        turn.status = 'completed';
        turn.finishedAt = Date.now();
        t.updatedAt = turn.finishedAt;
        emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
        emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        return { status: 'started', turn: { ...turn }, snapshot: toSnapshot(t) };
      }

      // Simulated Markdown fenced code block with target path (`[code-apply]`)
      if (text.includes('[code-apply]')) {
        const target = t.items.find(
          (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
            it.kind === 'assistantMessage' && it.id === assistantId,
        );
        if (target) {
          target.text = [
            '已整理好 `src/App.tsx` 的无侵入状态栏增强方案，可点击代码块右上角 **预览并应用** 核对差异后写入工作区：',
            '',
            '```tsx src/App.tsx',
            'import React from "react";',
            'import { Badge } from "@sukit/primitives";',
            'import { SessionLatencyHint } from "./SessionLatencyHint";',
            '',
            'export function App() {',
            '  return (',
            '    <main className="app-shell">',
            '      <Badge tone="positive">工作台就绪</Badge>',
            '      <SessionLatencyHint latencyMs={15} />',
            '    </main>',
            '  );',
            '}',
            '```',
          ].join('\n');
          target.streaming = false;
          target.usage = {
            inputTokens: 540,
            cacheReadTokens: 2160,
            cacheWriteTokens: 0,
            outputTokens: 168,
            reasoningTokens: 40,
            ttftMs: 19,
            durationMs: 135,
          };
          emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
        }
        turn.status = 'completed';
        turn.finishedAt = Date.now();
        t.updatedAt = turn.finishedAt;
        emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
        emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        return { status: 'started', turn: { ...turn }, snapshot: toSnapshot(t) };
      }

      // Simulated single failure for testing retry & "check API settings" UX
      const failKey = `${t.id}::${text}`;
      if (text.includes('[fail-once]') && !failOnceTriggered.has(failKey)) {
        failOnceTriggered.add(failKey);
        const failErr =
          'POST https://zzz.suyi92.com/v1/responses 返回 HTTP 404（服务端未返回正文）。建议：请核对接口地址（Base URL）是否正确，或尝试切换 OpenAI Responses / Chat Completions 协议。';
        const failTimer = setTimeout(() => {
          if (cancelled) return;
          const target = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === assistantId,
          );
          if (target) {
            target.streaming = false;
            target.interrupted = true;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
          }
          const notice: ConversationItem = {
            kind: 'systemNotice',
            id: nextId('item'),
            turnId: turn.id,
            tone: 'danger',
            text: failErr,
            createdAt: Date.now(),
          };
          t.items.push(notice);
          turn.status = 'failed';
          turn.error = failErr;
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(notice) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        }, Math.max(10, chunkDelayMs));
        runningTimers.set(t.id, {
          turnId: turn.id,
          cancel: () => {
            cancelled = true;
            clearTimeout(failTimer);
            runningTimers.delete(t.id);
          },
        });
        return {
          status: 'started',
          turn: { ...turn },
          snapshot: toSnapshot(t),
        };
      }

      const reasoningChunks =
        t.reasoningEffort !== 'auto' || text.includes('[think]')
          ? [
              `正在以思考强度「${t.reasoningEffort}」拆解问题边界…\n`,
              '核对协议隔离约束与上下文压缩策略，准备输出结构化结论。',
            ]
          : [];

      const chunks = [
        `已使用 **${provider.name} (${t.activeModelId})** 处理你的请求：\n\n`,
        `- 通信协议：\`${provider.protocol}\`\n`,
        `- 提问摘要：${text.slice(0, 36)}\n\n`,
        '```ts\n',
        'export function verifyContextIsolation() {\n',
        '  return "portable-items-only";\n',
        '}\n',
        '```\n\n',
        '如需对比其他模型结论，可直接从输入框右下角模型菜单切换后继续追问。',
      ];

      let currentAssistantId = assistantId;
      let reasoningIdx = 0;
      let chunkIdx = 0;

      const step = () => {
        if (cancelled) return;
        const target = t.items.find(
          (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
            it.kind === 'assistantMessage' && it.id === currentAssistantId,
        );
        if (!target) return;

        if (reasoningIdx < reasoningChunks.length) {
          const rDelta = reasoningChunks[reasoningIdx]!;
          reasoningIdx += 1;
          target.reasoningText = `${target.reasoningText ?? ''}${rDelta}`;
          t.updatedAt = Date.now();
          emit(t.id, {
            type: 'assistantReasoningDelta',
            turnId: turn.id,
            itemId: currentAssistantId,
            delta: rDelta,
          });
          timerId = setTimeout(step, chunkDelayMs);
        } else if (chunkIdx < chunks.length) {
          const delta = chunks[chunkIdx]!;
          chunkIdx += 1;
          target.text += delta;
          t.updatedAt = Date.now();
          emit(t.id, {
            type: 'assistantDelta',
            turnId: turn.id,
            itemId: currentAssistantId,
            delta,
          });
          timerId = setTimeout(step, chunkDelayMs);
        } else {
          const steers = consumeSteersIntoTurn(t, turn.id);
          if (steers.length > 0) {
            target.streaming = false;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
            const nextAsstId = nextId('item');
            const steerAsst: ConversationItem = {
              kind: 'assistantMessage',
              id: nextAsstId,
              turnId: turn.id,
              text: '',
              providerId: provider.id,
              modelId: t.activeModelId,
              streaming: true,
              interrupted: false,
              createdAt: Date.now(),
            };
            t.items.push(steerAsst);
            emit(t.id, { type: 'itemUpserted', item: structuredClone(steerAsst) });
            currentAssistantId = nextAsstId;
            const summaryText = steers.map((s) => s.text.trim()).filter(Boolean).join('；');
            chunks.push(
              `已收到本轮插话纠偏（${summaryText || '附加附件'}），已在同一轮次内调整后续输出结论。`,
            );
            timerId = setTimeout(step, chunkDelayMs);
            return;
          }

          const finishedNow = Date.now();
          const outTok = estimateMockTokens(target.text);
          const rTok = target.reasoningText ? estimateMockTokens(target.reasoningText) : 0;
          target.streaming = false;
          target.usage = {
            inputTokens: 280 + estimateMockTokens(text),
            cacheReadTokens: 1024,
            cacheWriteTokens: 0,
            outputTokens: outTok + rTok,
            reasoningTokens: rTok,
            ttftMs: Math.max(12, chunkDelayMs),
            durationMs: Math.max(40, finishedNow - now),
          };
          turn.status = 'completed';
          turn.finishedAt = finishedNow;
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
          drainNextFollowUpIfIdle(t);
        }
      };

      runningTimers.set(t.id, {
        turnId: turn.id,
        cancel: () => {
          cancelled = true;
          if (timerId !== null) clearTimeout(timerId);
          const target = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
              it.kind === 'assistantMessage' && it.id === currentAssistantId,
          );
          if (target) {
            target.streaming = false;
            target.interrupted = true;
            emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
          }
          turn.status = 'cancelled';
          turn.error = '用户已停止生成';
          turn.finishedAt = Date.now();
          t.updatedAt = turn.finishedAt;
          runningTimers.delete(t.id);
          emit(t.id, { type: 'turnUpdated', turn: { ...turn } });
          finalizePendingSwitch();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        },
      });

      timerId = setTimeout(step, chunkDelayMs);

      return {
        status: 'started',
        turn: { ...turn },
        snapshot: toSnapshot(t),
      };
    },

    async enqueuePrompt(input: EnqueuePromptInput): Promise<ThreadSnapshot> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      const text = input.text.trim();
      const rawAttachments = input.attachments ?? [];
      const rawTextAttachments = input.textAttachments ?? [];
      if (!text && rawAttachments.length === 0 && rawTextAttachments.length === 0) {
        throw new Error('发送内容不能为空');
      }
      if (!runningTimers.has(t.id)) {
        const out = await clientApi.startTurn({
          threadId: input.threadId,
          clientCommandId: input.clientCommandId,
          text: input.text,
          contextLabel: input.contextLabel ?? null,
          reasoningEffort: input.reasoningEffort ?? null,
          approvalMode: input.approvalMode ?? null,
          referencedFiles: input.referencedFiles ?? [],
          pinnedSkills: input.pinnedSkills ?? [],
          attachments: rawAttachments,
          textAttachments: rawTextAttachments,
        });
        if (out.status === 'destinationConsentRequired') {
          throw new Error(`需要确认发送至外部服务商「${out.providerName}」（${out.endpoint}）`);
        }
        return out.snapshot;
      }
      if (t.queuedPrompts.some((q) => q.clientCommandId === input.clientCommandId)) {
        return toSnapshot(t);
      }
      const referencedFiles = (input.referencedFiles ?? [])
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 6);
      const pinnedSkills = (input.pinnedSkills ?? [])
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4);
      const savedAttachments = parseMockAttachments(rawAttachments);
      const savedTextAttachments = parseMockTextAttachments(rawTextAttachments);
      const mode: InboxDeliveryMode = input.mode === 'steer' ? 'steer' : 'followUp';
      const item: QueuedPromptItem = {
        id: nextId('queue'),
        threadId: t.id,
        clientCommandId: input.clientCommandId,
        mode,
        text,
        contextLabel: input.contextLabel ?? null,
        referencedFiles,
        pinnedSkills,
        attachments: savedAttachments,
        textAttachments: savedTextAttachments.length > 0 ? savedTextAttachments : undefined,
        reasoningEffort: input.reasoningEffort ?? null,
        approvalMode: input.approvalMode ?? null,
        createdAt: Date.now(),
      };
      t.queuedPrompts.push(item);
      emit(t.id, {
        type: 'queueUpdated',
        threadId: t.id,
        queuedPrompts: structuredClone(t.queuedPrompts),
      });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      return toSnapshot(t);
    },

    async cancelQueuedPrompt(input: CancelQueuedPromptInput): Promise<ThreadSnapshot> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      const before = t.queuedPrompts.length;
      t.queuedPrompts = t.queuedPrompts.filter((q) => q.id !== input.queueId);
      if (t.queuedPrompts.length !== before) {
        emit(t.id, {
          type: 'queueUpdated',
          threadId: t.id,
          queuedPrompts: structuredClone(t.queuedPrompts),
        });
        emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      }
      return toSnapshot(t);
    },

    async forkThread(input: ForkThreadInput): Promise<ThreadSnapshot> {
      const src = threads.get(input.sourceThreadId);
      if (!src) throw new Error(`未找到源会话：${input.sourceThreadId}`);
      const effectiveMode =
        input.mode ?? (input.beforeTurn ? 'retryEdit' : 'inclusive');
      const now = Date.now();
      const baseTitle = src.title.trim().replace(/ · (?:分叉|摘要分叉)$/, '');

      if (effectiveMode === 'summarySeed') {
        const targetTid =
          input.upToTurnId ?? src.turns[src.turns.length - 1]?.id ?? null;
        let userExcerpt = '';
        let asstExcerpt = '';
        for (const it of src.items) {
          if (!targetTid || it.turnId === targetTid) {
            if (it.kind === 'userMessage' && it.text.trim()) {
              userExcerpt = it.text.trim().slice(0, 480);
            } else if (it.kind === 'assistantMessage' && it.text.trim()) {
              asstExcerpt = it.text.trim().slice(0, 1600);
            }
          }
        }
        const noticeItem: ConversationItem = {
          kind: 'systemNotice',
          id: nextId('item'),
          turnId: null,
          tone: 'info',
          text: '已携带本轮结论摘要创建净空分叉（剥离早期历史与工具输出以节省上下文空间）',
          createdAt: now,
        };
        const forkedSeed: InternalThread = {
          id: nextId('thread'),
          title: input.title?.trim() || `${baseTitle} · 摘要分叉`,
          scopeLabel: src.scopeLabel,
          workspaceRoot: src.workspaceRoot,
          worktreeBranch: src.worktreeBranch,
          worktreeBaseRoot: src.worktreeBaseRoot,
          pinned: false,
          activeProviderId: src.activeProviderId,
          activeModelId: src.activeModelId,
          pendingModelSwitch: null,
          hasLocalHistory: src.hasLocalHistory,
          reasoningEffort: src.reasoningEffort,
          approvalMode: src.approvalMode,
          fastMode: src.fastMode,
          contextWindowOverride: src.contextWindowOverride,
          compactionSummary: `【源会话结论摘要】\n提问：${userExcerpt}\n结论：${asstExcerpt}`,
          compactionCutoffIndex: 1,
          queuedPrompts: [],
          todos: [],
          fileChanges: [],
          turns: [],
          items: [noticeItem],
          updatedAt: now,
        };
        threads.set(forkedSeed.id, forkedSeed);
        emit(forkedSeed.id, {
          type: 'threadSummaryUpdated',
          summary: toSummary(forkedSeed),
        });
        return toSnapshot(forkedSeed);
      }

      const effectiveBefore = effectiveMode === 'retryEdit' || Boolean(input.beforeTurn);
      let endExclusive = src.turns.length;
      if (input.upToTurnId) {
        const turnIdx = src.turns.findIndex((tr) => tr.id === input.upToTurnId);
        if (turnIdx < 0) throw new Error(`未找到目标轮次：${input.upToTurnId}`);
        endExclusive = effectiveBefore ? turnIdx : turnIdx + 1;
      }
      const srcTurns = src.turns.slice(0, endExclusive);
      const turnMap = new Map<string, string>();
      const clonedTurns: TurnRecord[] = srcTurns.map((tr) => {
        const newTid = nextId('turn');
        turnMap.set(tr.id, newTid);
        return {
          ...tr,
          id: newTid,
          clientCommandId: `fork-${newTid}`,
        };
      });
      const itemMap = new Map<string, string>();
      const lastIncludedTurn = srcTurns[srcTurns.length - 1] ?? null;
      const maxCreatedAt = lastIncludedTurn
        ? (lastIncludedTurn.finishedAt ?? lastIncludedTurn.startedAt)
        : -1;
      const clonedItems: ConversationItem[] = [];
      for (const it of src.items) {
        if (it.turnId !== null) {
          const mappedTid = turnMap.get(it.turnId);
          if (!mappedTid) continue;
          const newItemId = nextId('item');
          itemMap.set(it.id, newItemId);
          const copy = structuredClone(it);
          copy.id = newItemId;
          copy.turnId = mappedTid;
          if (copy.kind === 'action') {
            if (copy.assistantItemId) {
              copy.assistantItemId = itemMap.get(copy.assistantItemId) ?? copy.assistantItemId;
            }
            copy.undoToken = null;
            copy.operationId = null;
          }
          clonedItems.push(copy);
        } else if (srcTurns.length > 0 && it.createdAt <= maxCreatedAt) {
          const copy = structuredClone(it);
          copy.id = nextId('item');
          clonedItems.push(copy);
        }
      }
      const forked: InternalThread = {
        id: nextId('thread'),
        title: input.title?.trim() || `${baseTitle} · 分叉`,
        scopeLabel: src.scopeLabel,
        workspaceRoot: src.workspaceRoot,
        worktreeBranch: src.worktreeBranch,
        worktreeBaseRoot: src.worktreeBaseRoot,
        pinned: false,
        activeProviderId: src.activeProviderId,
        activeModelId: src.activeModelId,
        pendingModelSwitch: null,
        hasLocalHistory: src.hasLocalHistory && clonedTurns.length > 0,
        reasoningEffort: src.reasoningEffort,
        approvalMode: src.approvalMode,
        fastMode: src.fastMode,
        contextWindowOverride: src.contextWindowOverride,
        compactionSummary: clonedItems.length > 0 ? src.compactionSummary : null,
        compactionCutoffIndex:
          clonedItems.length > 0 ? Math.min(src.compactionCutoffIndex, clonedItems.length) : 0,
        queuedPrompts: [],
        todos: structuredClone(src.todos),
        fileChanges: [],
        turns: clonedTurns,
        items: clonedItems,
        updatedAt: now,
      };
      threads.set(forked.id, forked);
      emit(forked.id, { type: 'threadSummaryUpdated', summary: toSummary(forked) });
      return toSnapshot(forked);
    },

    async isolateThreadWorktree(input: IsolateThreadWorktreeInput): Promise<ThreadSnapshot> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      if (t.worktreeBranch) {
        return toSnapshot(t);
      }
      if (t.turns.length > 0) {
        throw new Error('已有执行记录的会话不支持中途切换 Worktree，请新建独立 Worktree 会话');
      }
      const baseRoot = t.worktreeBaseRoot ?? t.workspaceRoot;
      if (!baseRoot) {
        throw new Error('请先绑定本地 Git 项目目录后再启用 Worktree 隔离');
      }
      const rawSlug = (input.branchHint || t.title || 'session')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 18);
      const suffix = String(idSeq++).padStart(2, '0');
      const slug = `${rawSlug || 'wt'}-${suffix}`;
      t.worktreeBaseRoot = baseRoot;
      t.worktreeBranch = `sudex/${slug}`;
      t.workspaceRoot = `${baseRoot}\\.sudex-worktrees\\wt-${slug}`;
      const notice: ConversationItem = {
        kind: 'systemNotice',
        id: nextId('item'),
        turnId: null,
        tone: 'info',
        text: `已创建独立 Git Worktree 分支 \`${t.worktreeBranch}\`（隔离目录 \`${t.workspaceRoot}\`）。`,
        createdAt: Date.now(),
      };
      t.items.push(notice);
      t.updatedAt = notice.createdAt;
      emit(t.id, { type: 'itemUpserted', item: structuredClone(notice) });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      return toSnapshot(t);
    },

    async inspectGitWorkingTree(
      input: InspectGitWorkingTreeInput = {},
    ): Promise<GitWorkingTreeOverview> {
      return structuredClone(buildMockGitOverview(input.threadId, input.workspaceRoot));
    },

    async commitGitChanges(input: GitCommitInput): Promise<GitCommitResult> {
      const cleanMsg = input.message.trim();
      if (!cleanMsg) {
        throw new Error('Git 提交说明不能为空');
      }
      const cleanPaths = (input.paths ?? [])
        .map((p) => p.trim().replace(/\\/g, '/'))
        .filter(Boolean);
      if (cleanPaths.length === 0) {
        throw new Error('请至少勾选 1 个需要提交的变更文件');
      }
      for (const p of cleanPaths) {
        if (isMockSecretPath(p)) {
          throw new Error(`安全拦截：禁止提交敏感凭据文件 \`${p}\``);
        }
      }
      const { thread: t, effectiveWs } = resolveMockWorkspaceScope(
        input.threadId,
        input.workspaceRoot,
      );
      if (!effectiveWs) {
        throw new Error('当前未绑定 Git 工作区目录');
      }

      let committedCount = 0;
      for (const p of cleanPaths) {
        const live = mockFiles.get(p);
        const base = committedBaselineFiles.get(p);
        if (live === base) continue;
        if (live === undefined) {
          committedBaselineFiles.delete(p);
        } else {
          committedBaselineFiles.set(p, live);
        }
        committedCount += 1;
      }
      if (committedCount === 0) {
        throw new Error('所选文件无未提交改动');
      }

      if (t?.worktreeBranch) {
        worktreeAheadMap.set(t.id, (worktreeAheadMap.get(t.id) ?? 0) + 1);
      }
      const sha = Math.random().toString(16).slice(2, 9).padEnd(7, 'a');
      const branch = t?.worktreeBranch || workspaceInfo.gitBranch || 'main';
      const summary = `已在分支 \`${branch}\` 完成本地提交 \`${sha}\`（共 ${committedCount} 个文件）：${cleanMsg}`;

      if (t) {
        const notice: ConversationItem = {
          kind: 'systemNotice',
          id: nextId('item'),
          turnId: null,
          tone: 'info',
          text: summary,
          createdAt: Date.now(),
        };
        t.items.push(notice);
        t.updatedAt = notice.createdAt;
        emit(t.id, { type: 'itemUpserted', item: structuredClone(notice) });
        emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      }

      return {
        commitSha: sha,
        branch,
        committedFiles: committedCount,
        summary,
        overview: buildMockGitOverview(input.threadId, input.workspaceRoot),
      };
    },

    async mergeThreadWorktree(
      input: MergeThreadWorktreeInput,
    ): Promise<MergeThreadWorktreeResult> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      if (runningTimers.has(t.id)) {
        throw new Error('当前会话正在运行中，请等待完成后再合入分支');
      }
      if (!t.worktreeBranch || !t.worktreeBaseRoot) {
        throw new Error('当前会话未启用独立 Git Worktree 分支');
      }

      const ovBefore = buildMockGitOverview(t.id, t.workspaceRoot);
      const committable = ovBefore.files.filter((f) => !isMockSecretPath(f.path));
      if (committable.length > 0) {
        const autoMsg = input.commitMessage?.trim();
        if (!autoMsg) {
          throw new Error(
            '独立 Worktree 中仍有未提交改动，请先填写提交说明或勾选提交后再合入主分支',
          );
        }
        await clientApi.commitGitChanges!({
          threadId: t.id,
          paths: committable.map((f) => f.path),
          message: autoMsg,
        });
      }

      const mergedCommits = Math.max(1, worktreeAheadMap.get(t.id) ?? 1);
      const mergedBranch = t.worktreeBranch;
      const targetBranch = workspaceInfo.gitBranch || 'main';
      const baseRoot = t.worktreeBaseRoot;

      t.workspaceRoot = baseRoot;
      t.worktreeBranch = null;
      t.worktreeBaseRoot = null;
      worktreeAheadMap.delete(t.id);

      const detail = `已将独立分支 \`${mergedBranch}\`（${mergedCommits} 个提交）合入 \`${targetBranch}\`，并安全回收临时 Worktree 目录。`;
      const notice: ConversationItem = {
        kind: 'systemNotice',
        id: nextId('item'),
        turnId: null,
        tone: 'info',
        text: detail,
        createdAt: Date.now(),
      };
      t.items.push(notice);
      t.updatedAt = notice.createdAt;
      emit(t.id, { type: 'itemUpserted', item: structuredClone(notice) });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });

      return {
        mergedBranch,
        targetBranch,
        mergedCommits,
        removedWorktree: true,
        detail,
        snapshot: toSnapshot(t),
      };
    },

    async listAllowedCommandPrefixes(
      input: WorkspaceScopeInput = {},
    ): Promise<AllowedPrefixesOverview> {
      const { baseWs, wsKey } = resolveMockWorkspaceScope(
        input.threadId,
        input.workspaceRoot,
      );
      const set = allowedCommandPrefixes.get(wsKey);
      return {
        workspaceRoot: baseWs,
        prefixes: set ? [...set].sort((a, b) => a.localeCompare(b)) : [],
      };
    },

    async addAllowedCommandPrefix(
      input: UpdateAllowedPrefixInput,
    ): Promise<AllowedPrefixesOverview> {
      const canonical = normalizeMockPrefixRule(input.prefix);
      const { baseWs, wsKey } = resolveMockWorkspaceScope(
        input.threadId,
        input.workspaceRoot,
      );
      let set = allowedCommandPrefixes.get(wsKey);
      if (!set) {
        set = new Set<string>();
        allowedCommandPrefixes.set(wsKey, set);
      }
      set.add(canonical);
      return {
        workspaceRoot: baseWs,
        prefixes: [...set].sort((a, b) => a.localeCompare(b)),
      };
    },

    async removeAllowedCommandPrefix(
      input: UpdateAllowedPrefixInput,
    ): Promise<AllowedPrefixesOverview> {
      const target = input.prefix.trim().toLowerCase();
      const { baseWs, wsKey } = resolveMockWorkspaceScope(
        input.threadId,
        input.workspaceRoot,
      );
      const set = allowedCommandPrefixes.get(wsKey);
      if (set) {
        for (const item of [...set]) {
          if (item.toLowerCase() === target) {
            set.delete(item);
          }
        }
      }
      return {
        workspaceRoot: baseWs,
        prefixes: set ? [...set].sort((a, b) => a.localeCompare(b)) : [],
      };
    },

    async clearAllowedCommandPrefixes(
      input: WorkspaceScopeInput = {},
    ): Promise<AllowedPrefixesOverview> {
      const { baseWs, wsKey } = resolveMockWorkspaceScope(
        input.threadId,
        input.workspaceRoot,
      );
      allowedCommandPrefixes.delete(wsKey);
      return {
        workspaceRoot: baseWs,
        prefixes: [],
      };
    },

    async listBackgroundProcesses(
      input: WorkspaceScopeInput = {},
    ): Promise<BackgroundProcessInfo[]> {
      const { effectiveWs } = resolveMockWorkspaceScope(
        input.threadId,
        input.workspaceRoot,
      );
      const key = normalizeWorkspaceKey(effectiveWs);
      return [...mockBgProcesses.values()]
        .filter((p) => !key || normalizeWorkspaceKey(p.cwd) === key)
        .map((p) => structuredClone(p));
    },

    async stopBackgroundProcess(
      input: StopBackgroundProcessInput,
    ): Promise<BackgroundProcessInfo> {
      const proc = mockBgProcesses.get(input.handleId);
      if (!proc) {
        throw new Error(`未找到后台进程句柄：${input.handleId}`);
      }
      proc.status = 'stopped';
      proc.exitCode = -1;
      proc.recentOutput = `${proc.recentOutput}\n[SuDex] 进程已由用户手动终止。`;
      return structuredClone(proc);
    },

    async interruptTurn(threadId: string): Promise<ThreadSnapshot> {
      runningTimers.get(threadId)?.cancel();
      const t = threads.get(threadId);
      if (!t) throw new Error(`未找到会话：${threadId}`);
      return toSnapshot(t);
    },

    async respondApproval(input: RespondApprovalInput): Promise<ThreadSnapshot> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      const pending = pendingApprovals.get(input.threadId);
      if (!pending || pending.approvalId !== input.approvalId) {
        throw new Error('该审批请求不存在或已处理');
      }
      if (
        input.expectedPlanDigest &&
        input.expectedPlanDigest.trim() &&
        input.expectedPlanDigest !== pending.planDigest
      ) {
        throw new Error('审批计划摘要不匹配，目标状态已变化');
      }
      if (t.workspaceRoot !== pending.workspaceRoot) {
        throw new Error('工作区目录已变更，原审批计划已失效，请停止后重试');
      }
      pendingApprovals.delete(input.threadId);
      if (input.decision === 'approveForThread') {
        threadApprovals.add(
          `${input.threadId}::${t.workspaceRoot ?? ''}::${pending.category}`,
        );
      } else if (input.decision === 'approvePrefix' && pending.suggestedPrefix) {
        const wsKey =
          normalizeWorkspaceKey(
            t.worktreeBaseRoot ?? t.workspaceRoot,
          ) ?? '__global__';
        let set = allowedCommandPrefixes.get(wsKey);
        if (!set) {
          set = new Set<string>();
          allowedCommandPrefixes.set(wsKey, set);
        }
        set.add(pending.suggestedPrefix);
      }
      for (const it of t.items) {
        if (it.kind === 'approval' && it.approvalId === input.approvalId) {
          it.decision = input.decision;
          emit(t.id, { type: 'itemUpserted', item: structuredClone(it) });
          break;
        }
      }
      pending.resolve(input.decision);
      return toSnapshot(t);
    },

    async respondUserInput(input: RespondUserInput): Promise<ThreadSnapshot> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      const pending = pendingUserInputs.get(input.threadId);
      if (!pending || pending.requestId !== input.requestId) {
        throw new Error('该提问请求不存在或已提交');
      }
      pendingUserInputs.delete(input.threadId);
      for (const it of t.items) {
        if (it.kind === 'userInputRequest' && it.requestId === input.requestId) {
          it.skipped = Boolean(input.skipped);
          it.answers = input.skipped ? null : structuredClone(input.answers);
          emit(t.id, { type: 'itemUpserted', item: structuredClone(it) });
          break;
        }
      }
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      pending.resolve({
        answers: structuredClone(input.answers),
        skipped: Boolean(input.skipped),
      });
      return toSnapshot(t);
    },

    async getWorkspace(): Promise<WorkspaceInfo> {
      return structuredClone(workspaceInfo);
    },

    async setWorkspace(input: SetWorkspaceInput): Promise<WorkspaceInfo> {
      const raw = input.rootPath?.trim() ?? '';
      if (raw && raw.includes('__nonexistent__')) {
        throw new Error(`指定的工作区目录不存在：${raw}`);
      }
      if (runningTimers.size > 0) {
        throw new Error(
          '当前有正在运行或等待审批的对话轮次，请先等待完成或点击停止后再切换工作区',
        );
      }
      workspaceInfo = buildMockWorkspaceInfo(raw || null);
      emit('', { type: 'workspaceUpdated', workspace: structuredClone(workspaceInfo) });
      return structuredClone(workspaceInfo);
    },

    async pickWorkspaceFolder(): Promise<string | null> {
      return 'D:\\SuMeshing\\SuVenir\\SuTerm';
    },

    async listWorkspaceFiles(query: string, limit = 20, scope?: WorkspaceScopeInput): Promise<string[]> {
      const needle = query.trim().replace(/\\/g, '/').toLowerCase();
      const maxOut = Math.min(30, Math.max(1, limit));
      const { effectiveWs } = resolveMockWorkspaceScope(scope?.threadId, scope?.workspaceRoot);
      const files = effectiveWs
        ? [...MOCK_WORKSPACE_FILES, `.claude/commands/${mockProjectCatalog(effectiveWs).command}.md`]
        : [];
      const matched = files.filter((p) =>
        needle ? p.toLowerCase().includes(needle) : true,
      );
      matched.sort((a, b) => {
        const rankEntry = (entry: string) => {
          const lower = entry.toLowerCase();
          const isDir = entry.endsWith('/');
          const clean = isDir ? entry.slice(0, -1) : entry;
          const cleanLower = clean.toLowerCase();
          const base = clean.split('/').pop()?.toLowerCase() ?? cleanLower;
          if (!needle) return isDir ? 1 : 0;
          if (lower === needle || cleanLower === needle) return 0;
          if (isDir && (needle.endsWith('/') || needle === base)) {
            return lower.startsWith(needle) ? 1 : 2;
          }
          if (!isDir && base.startsWith(needle)) return 1;
          if (!isDir && base.includes(needle)) return 2;
          return isDir ? 3 : 4;
        };
        return rankEntry(a) - rankEntry(b) || a.length - b.length || a.localeCompare(b);
      });
      return matched.slice(0, maxOut);
    },

    async pickImageFiles(): Promise<ImageAttachmentInput[]> {
      return [
        {
          name: 'screenshot-demo.png',
          mimeType: 'image/png',
          base64Data: SAMPLE_PNG_BASE64,
        },
      ];
    },

    async pickTextFiles(): Promise<TextAttachmentInput[]> {
      return [
        {
          name: 'panic-backtrace.log',
          content: [
            '[2026-11-28T19:42:08Z ERROR sudex_runtime] upstream gateway transient 503',
            'thread "tokio-runtime-worker" survived via retry #1 (backoff=350ms)',
            'at crates/runtime/src/providers.rs:584',
          ].join('\n'),
        },
      ];
    },

    async exportMarkdownFile(input: ExportMarkdownInput): Promise<ExportMarkdownResult> {
      const safeName =
        input.suggestedFilename
          .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
          .trim() || 'sudex-session.md';
      const finalName = safeName.toLowerCase().endsWith('.md') ? safeName : `${safeName}.md`;
      const savedPath = `D:\\SuMeshing\\SuVenir\\SuDex\\exports\\${finalName}`;
      return {
        saved: true,
        savedPath,
      };
    },

    async compactThread(input: CompactThreadInput): Promise<CompactThreadResult> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      if (runningTimers.has(t.id)) {
        throw new Error('当前对话正在运行或等待审批，请先等待完成或点击停止后再压缩上下文');
      }
      const activeSlice = t.items.slice(t.compactionCutoffIndex);
      const factItems = activeSlice.filter(
        (it) => it.kind === 'userMessage' || it.kind === 'assistantMessage' || it.kind === 'action',
      );
      if (factItems.length < 2) {
        return {
          snapshot: toSnapshot(t),
          compactedCount: 0,
          usedModelSummary: false,
          note: '当前上下文已足够精简，无需压缩',
        };
      }
      const lastUserIdx = [...t.items]
        .map((it, i) => ({ it, i }))
        .filter(({ it, i }) => i >= t.compactionCutoffIndex && it.kind === 'userMessage');
      const newCutoff =
        lastUserIdx.length >= 2 ? lastUserIdx[lastUserIdx.length - 1]!.i : t.items.length;
      const compactedCount = t.items
        .slice(t.compactionCutoffIndex, newCutoff)
        .filter(
          (it) =>
            it.kind === 'userMessage' || it.kind === 'assistantMessage' || it.kind === 'action',
        ).length;
      if (compactedCount === 0) {
        return {
          snapshot: toSnapshot(t),
          compactedCount: 0,
          usedModelSummary: false,
          note: '当前上下文已足够精简，无需压缩',
        };
      }
      const focusPart = input.focusNote?.trim() ? `（重点：${input.focusNote.trim()}）` : '';
      t.compactionCutoffIndex = newCutoff;
      t.compactionSummary = `已压缩此前 ${compactedCount} 条对话事实${focusPart}，历史记录完整保留在本地。`;
      const usageAfter = computeMockContextUsage(t);
      const note = `已压缩此前 ${compactedCount} 条消息（本地结构化摘要），上下文占比降至 ${usageAfter.usagePercent}%`;
      const notice: ConversationItem = {
        kind: 'systemNotice',
        id: nextId('item'),
        turnId: null,
        tone: 'info',
        text: note,
        createdAt: Date.now(),
      };
      t.items.push(notice);
      t.updatedAt = notice.createdAt;
      emit(t.id, { type: 'itemUpserted', item: structuredClone(notice) });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      return {
        snapshot: toSnapshot(t),
        compactedCount,
        usedModelSummary: false,
        note,
      };
    },

    async undoActionEdit(input: UndoActionInput): Promise<ThreadSnapshot> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      if (runningTimers.has(t.id)) {
        throw new Error('当前对话正在运行或等待审批，请等待完成或停止后再撤销文件修改');
      }
      const target = t.items.find(
        (it): it is Extract<ConversationItem, { kind: 'action' }> =>
          it.kind === 'action' && it.id === input.itemId,
      );
      if (!target || target.state !== 'succeeded' || !target.undoToken || target.undone) {
        throw new Error('该操作不可撤销或已被撤销');
      }
      const ledgerEntries = t.fileChanges.filter(
        (c) => c.actionItemId === target.id && !c.undone,
      );
      if (ledgerEntries.length > 0) {
        for (const entry of ledgerEntries) {
          const expectedLive = (entry.existedAfter ?? true) ? entry.newContent : undefined;
          const current = mockFiles.get(entry.filePath);
          if (current !== expectedLive) {
            throw new Error(
              `安全拒绝撤销：文件 \`${entry.filePath}\` 已被后续操作修改，请使用按文件回退`,
            );
          }
        }
        for (const entry of [...ledgerEntries].reverse()) {
          if (entry.existedBefore) {
            mockFiles.set(entry.filePath, entry.oldContent);
          } else {
            mockFiles.delete(entry.filePath);
          }
          entry.undone = true;
        }
      }
      target.undone = true;
      target.undoToken = null;
      target.detail = target.detail ? `${target.detail} · 已撤销` : '已撤销';
      const notice: ConversationItem = {
        kind: 'systemNotice',
        id: nextId('item'),
        turnId: null,
        tone: 'info',
        text: `已撤销对 \`${target.targetLabel}\` 的修改（已恢复至原内容）`,
        createdAt: Date.now(),
      };
      t.items.push(notice);
      t.updatedAt = notice.createdAt;
      emit(t.id, { type: 'itemUpserted', item: structuredClone(target) });
      emit(t.id, { type: 'itemUpserted', item: structuredClone(notice) });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      return toSnapshot(t);
    },

    async revertFile(input: RevertFileInput): Promise<RevertFileResult> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      if (runningTimers.has(t.id)) {
        throw new Error('当前对话正在运行，请先等待完成或停止后再回退文件');
      }
      const matching = t.fileChanges.filter(
        (c) => !c.undone && c.filePath === input.filePath && c.source === 'fileEdit',
      );
      if (matching.length === 0) {
        throw new Error(`文件 \`${input.filePath}\` 当前没有可回退的修改记录`);
      }
      const first = matching[0]!;
      const last = matching[matching.length - 1]!;
      const expectedLive = (last.existedAfter ?? true) ? last.newContent : undefined;
      if (mockFiles.get(input.filePath) !== expectedLive) {
        throw new Error(`安全拒绝回退：文件 \`${input.filePath}\` 已在外部被修改`);
      }
      if (first.existedBefore) {
        mockFiles.set(input.filePath, first.oldContent);
      } else {
        mockFiles.delete(input.filePath);
      }
      for (const ch of matching) {
        ch.undone = true;
        const stillActiveForAction = t.fileChanges.some(
          (other) => !other.undone && other.actionItemId === ch.actionItemId,
        );
        if (!stillActiveForAction) {
          const act = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'action' }> =>
              it.kind === 'action' && it.id === ch.actionItemId,
          );
          if (act) {
            act.undone = true;
            act.undoToken = null;
            if (!act.detail?.includes('已撤销')) {
              act.detail = act.detail ? `${act.detail} · 已撤销` : '已撤销';
            }
            emit(t.id, { type: 'itemUpserted', item: structuredClone(act) });
          }
        }
      }
      const detail = `已合并回退 ${matching.length} 次修改并恢复初始基线`;
      const notice: ConversationItem = {
        kind: 'systemNotice',
        id: nextId('item'),
        turnId: null,
        tone: 'info',
        text: `已将 \`${input.filePath}\` 回退至对话初始基线（${detail}）`,
        createdAt: Date.now(),
      };
      t.items.push(notice);
      t.updatedAt = notice.createdAt;
      emit(t.id, { type: 'itemUpserted', item: structuredClone(notice) });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      return {
        filePath: input.filePath,
        detail,
        snapshot: toSnapshot(t),
      };
    },

    async undoTurnEdits(input: UndoTurnInput): Promise<UndoTurnResult> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      if (runningTimers.has(t.id)) {
        throw new Error('当前对话正在运行，请先等待完成或停止后再回退整轮修改');
      }
      const active = t.fileChanges.filter((c) => !c.undone && c.source === 'fileEdit');
      const turnRows = active.filter((c) => c.turnId === input.turnId);
      if (turnRows.length === 0) {
        throw new Error('该轮次没有可回退的受管文件修改记录');
      }
      const fileOrder = [...new Set(turnRows.map((r) => r.filePath))];
      for (const fp of fileOrder) {
        const rowsForFile = turnRows.filter((r) => r.filePath === fp);
        const lastInTurn = rowsForFile[rowsForFile.length - 1]!;
        const globalRows = active.filter((r) => r.filePath === fp);
        const globalLast = globalRows[globalRows.length - 1]!;
        if (globalLast.id !== lastInTurn.id || mockFiles.get(fp) !== lastInTurn.newContent) {
          throw new Error(`安全拒绝整轮回退：文件 \`${fp}\` 在后续轮次或外部已有新修改`);
        }
      }
      for (const fp of [...fileOrder].reverse()) {
        const rowsForFile = turnRows.filter((r) => r.filePath === fp);
        const firstInTurn = rowsForFile[0]!;
        if (firstInTurn.existedBefore) {
          mockFiles.set(fp, firstInTurn.oldContent);
        } else {
          mockFiles.delete(fp);
        }
        for (const ch of rowsForFile) {
          ch.undone = true;
          const act = t.items.find(
            (it): it is Extract<ConversationItem, { kind: 'action' }> =>
              it.kind === 'action' && it.id === ch.actionItemId,
          );
          if (act) {
            act.undone = true;
            act.undoToken = null;
            if (!act.detail?.includes('已撤销')) {
              act.detail = act.detail ? `${act.detail} · 已撤销` : '已撤销';
            }
            emit(t.id, { type: 'itemUpserted', item: structuredClone(act) });
          }
        }
      }
      const detail = `已原子回退该轮修改的 ${fileOrder.length} 个文件：${fileOrder.join('、')}`;
      const notice: ConversationItem = {
        kind: 'systemNotice',
        id: nextId('item'),
        turnId: input.turnId,
        tone: 'info',
        text: detail,
        createdAt: Date.now(),
      };
      t.items.push(notice);
      t.updatedAt = notice.createdAt;
      emit(t.id, { type: 'itemUpserted', item: structuredClone(notice) });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      return {
        revertedFiles: fileOrder,
        detail,
        snapshot: toSnapshot(t),
      };
    },

    async readFilePreview(input: ReadFilePreviewInput): Promise<FilePreviewResult> {
      const cleanPath = input.path.trim().replace(/\\/g, '/').replace(/^\.\//, '');
      const content =
        mockFiles.get(cleanPath) ??
        INITIAL_MOCK_FILES[cleanPath] ??
        `// ${cleanPath}\nexport const placeholder = true;`;
      const rawLines = content.split('\n');
      const totalLines = rawLines.length;
      const radius = Math.min(80, Math.max(5, input.contextLines ?? 20));
      const focusLine =
        typeof input.line === 'number' && input.line >= 1
          ? Math.min(totalLines, Math.max(1, input.line))
          : null;
      const startLine = focusLine ? Math.max(1, focusLine - radius) : 1;
      const endLine = focusLine
        ? Math.min(totalLines, focusLine + radius)
        : Math.min(totalLines, radius * 2);
      const lines = [];
      for (let ln = startLine; ln <= endLine; ln += 1) {
        lines.push({
          lineNumber: ln,
          text: rawLines[ln - 1] ?? '',
        });
      }
      return {
        path: cleanPath,
        totalLines,
        startLine,
        endLine,
        focusLine,
        lines,
      };
    },

    async previewFileApply(input: PreviewFileApplyInput): Promise<PreviewFileApplyResult> {
      const cleanPath = input.path.trim().replace(/\\/g, '/').replace(/^\.\//, '');
      if (!cleanPath || cleanPath.includes('..') || isMockSecretPath(cleanPath)) {
        throw new Error(`安全拒绝：禁止写入敏感或非法路径 \`${cleanPath || input.path}\``);
      }
      const existing = mockFiles.get(cleanPath);
      const existedBefore = existing !== undefined;
      const baseSha256 = computeMockHash(existing);
      const normalizedNew = input.content.replace(/\r\n/g, '\n');
      const unchanged = existedBefore && existing === normalizedNew;
      const diff = buildSimpleMockDiff(cleanPath, existing ?? '', normalizedNew);
      return {
        path: cleanPath,
        existedBefore,
        baseSha256,
        unifiedDiff: diff.unifiedDiff,
        addedLines: unchanged ? 0 : diff.addedLines,
        removedLines: unchanged ? 0 : diff.removedLines,
        unchanged,
      };
    },

    async applyFileContent(input: ApplyFileContentInput): Promise<ApplyFileContentResult> {
      const t = threads.get(input.threadId);
      if (!t) throw new Error(`未找到会话：${input.threadId}`);
      if (runningTimers.has(t.id)) {
        throw new Error('当前对话正在运行，请先等待完成或停止后再应用代码块');
      }
      const cleanPath = input.path.trim().replace(/\\/g, '/').replace(/^\.\//, '');
      if (!cleanPath || cleanPath.includes('..') || isMockSecretPath(cleanPath)) {
        throw new Error(`安全拒绝：禁止写入敏感或非法路径 \`${cleanPath || input.path}\``);
      }
      const existing = mockFiles.get(cleanPath);
      const existedBefore = existing !== undefined;
      const actualSha = computeMockHash(existing);
      if (
        input.expectedBaseSha256 &&
        input.expectedBaseSha256.trim() &&
        input.expectedBaseSha256.trim() !== actualSha
      ) {
        throw new Error(
          `TOCTOU 冲突拦截：预览期间文件 \`${cleanPath}\` 已在外部被修改，请重新点击「预览并应用」`,
        );
      }
      const normalizedNew = input.content.replace(/\r\n/g, '\n');
      const diff = buildSimpleMockDiff(cleanPath, existing ?? '', normalizedNew);
      mockFiles.set(cleanPath, normalizedNew);

      const now = Date.now();
      const actionId = nextId('item');
      const undoTok = nextId('undo-apply');
      const turnId = t.turns.length > 0 ? t.turns[t.turns.length - 1]!.id : 'manual-apply';
      const detail = `${existedBefore ? '已更新' : '已新建'} \`${cleanPath}\`（+${diff.addedLines} / -${diff.removedLines} 行）`;

      const actItem: ConversationItem = {
        kind: 'action',
        id: actionId,
        turnId,
        toolCallId: nextId('manual-apply'),
        toolName: 'code_block_apply',
        argumentsJson: JSON.stringify({ path: cleanPath }),
        verb: existedBefore ? '应用代码块' : '新建并写入',
        targetLabel: cleanPath,
        detail: `+${diff.addedLines} / -${diff.removedLines} 行`,
        outputText: detail,
        diffPreview: diff.unifiedDiff,
        exitCode: 0,
        state: 'succeeded',
        undoToken: undoTok,
        undone: false,
        operationId: null,
        artifactRef: cleanPath,
        createdAt: now,
      };
      const noticeItem: ConversationItem = {
        kind: 'systemNotice',
        id: nextId('item'),
        turnId: null,
        tone: 'info',
        text: `已将代码块受控写入工作区文件：${detail}（支持一键撤销或按文件回退）`,
        createdAt: now,
      };
      t.fileChanges.push({
        id: nextId('fchg'),
        turnId,
        actionItemId: actionId,
        undoToken: undoTok,
        filePath: cleanPath,
        existedBefore,
        existedAfter: true,
        oldContent: existing ?? '',
        newContent: normalizedNew,
        source: 'fileEdit',
        undone: false,
      });
      t.items.push(actItem, noticeItem);
      t.updatedAt = now;
      emit(t.id, { type: 'itemUpserted', item: structuredClone(actItem) });
      emit(t.id, { type: 'itemUpserted', item: structuredClone(noticeItem) });
      emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
      return {
        path: cleanPath,
        existedBefore,
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        detail,
        snapshot: toSnapshot(t),
      };
    },

    async listProviders(): Promise<ProviderProfile[]> {
      return providers.map((p) => structuredClone(p));
    },

    async saveProvider(input: SaveProviderInput): Promise<ProviderProfile> {
      const name = input.name.trim();
      if (!name) throw new Error('服务商名称不能为空');
      const checked = validateMockEndpoint(input.endpoint);
      const cleanedModels = input.models
        .map((m) => ({ id: m.id.trim(), label: m.label.trim() || m.id.trim() }))
        .filter((m) => m.id.length > 0);
      if (cleanedModels.length === 0) {
        throw new Error('请至少保留一个可用模型');
      }

      const id = input.id?.trim() || nextId('provider');
      if (input.clearApiKey) {
        secrets.delete(id);
      } else if (input.apiKey && input.apiKey.trim()) {
        secrets.set(id, input.apiKey.trim());
      }

      const defaultModel = cleanedModels.some((m) => m.id === input.defaultModel)
        ? input.defaultModel
        : cleanedModels[0].id;

      const existingIdx = providers.findIndex((p) => p.id === id);
      const existing = existingIdx >= 0 ? providers[existingIdx] : null;
      const updated: ProviderProfile = {
        id,
        name,
        protocol: input.protocol,
        endpoint: checked.normalized,
        hasApiKey: secrets.has(id),
        isLocalLoopback: checked.isLocalLoopback,
        models: cleanedModels,
        defaultModel,
        externalConsentGranted: checked.isLocalLoopback
          ? true
          : existing?.endpoint === checked.normalized
            ? existing.externalConsentGranted
            : false,
        verifiedAt: existing?.verifiedAt ?? null,
        capabilities: input.capabilities ??
          existing?.capabilities ?? {
            supportsTools: true,
            supportsVision: false,
            supportsReasoning: false,
            contextWindow: 128_000,
          },
      };

      if (existingIdx >= 0) {
        providers[existingIdx] = updated;
      } else {
        providers.push(updated);
      }
      return structuredClone(updated);
    },

    async deleteProvider(providerId: string): Promise<void> {
      for (const [tid] of runningTimers.entries()) {
        const tr = threads.get(tid);
        if (tr && tr.activeProviderId === providerId) {
          throw new Error('该服务商正被运行中的对话使用，请先点击停止生成后再删除');
        }
      }
      if (providers.length <= 1) {
        throw new Error('至少需要保留一个服务商配置');
      }
      const idx = providers.findIndex((p) => p.id === providerId);
      if (idx < 0) {
        throw new Error('未找到指定服务商');
      }
      providers.splice(idx, 1);
      secrets.delete(providerId);
      const fallback = providers[0]!;
      const fallbackModel = fallback.defaultModel || fallback.models[0]?.id || '';
      for (const t of threads.values()) {
        let changed = false;
        if (t.activeProviderId === providerId) {
          t.activeProviderId = fallback.id;
          t.activeModelId = fallbackModel;
          changed = true;
        }
        if (t.pendingModelSwitch?.providerId === providerId) {
          t.pendingModelSwitch = null;
          changed = true;
        }
        if (changed) {
          t.updatedAt = Date.now();
          emit(t.id, { type: 'threadSummaryUpdated', summary: toSummary(t) });
        }
      }
    },

    async testProvider(providerId: string): Promise<ProviderTestResult> {
      const p = providers.find((item) => item.id === providerId);
      if (!p) throw new Error(`未找到服务商：${providerId}`);
      const preview = resolveEndpointPreview(p.endpoint, p.protocol);
      if (!preview.ok) {
        return {
          ok: false,
          providerId,
          latencyMs: 0,
          message: preview.error,
          verifiedAt: null,
          resolvedUrl: null,
        };
      }
      if (!p.isLocalLoopback && !p.hasApiKey) {
        return {
          ok: false,
          providerId,
          latencyMs: 0,
          message: '公网服务商尚未配置 API 密钥',
          verifiedAt: null,
          resolvedUrl: preview.requestUrl,
        };
      }
      const now = Date.now();
      p.verifiedAt = now;
      return {
        ok: true,
        providerId,
        latencyMs: 18,
        message: `连接成功（HTTP 200，耗时 18 ms · ${preview.requestUrl}）`,
        verifiedAt: now,
        resolvedUrl: preview.requestUrl,
      };
    },

    async testProviderDraft(input: TestProviderDraftInput): Promise<ProviderTestResult> {
      const preview = resolveEndpointPreview(input.endpoint, input.protocol);
      const pid = input.providerId?.trim() ?? '';
      if (!preview.ok) {
        return {
          ok: false,
          providerId: pid,
          latencyMs: 0,
          message: preview.error,
          verifiedAt: null,
          resolvedUrl: null,
        };
      }
      const effectiveKey =
        input.apiKey?.trim() ||
        (!input.clearApiKey && pid ? secrets.get(pid) ?? '' : '');
      if (!preview.isLocalLoopback && !effectiveKey) {
        return {
          ok: false,
          providerId: pid,
          latencyMs: 0,
          message: '公网服务商尚未配置 API 密钥，请先填写 API Key 再测试连接',
          verifiedAt: null,
          resolvedUrl: preview.requestUrl,
        };
      }
      if (input.endpoint.includes('404')) {
        return {
          ok: false,
          providerId: pid,
          latencyMs: 12,
          message: `POST ${preview.requestUrl} 返回 HTTP 404（服务端未返回正文）。建议：请核对接口地址（Base URL）是否正确，或尝试切换 OpenAI Responses / Chat Completions 协议。`,
          verifiedAt: null,
          resolvedUrl: preview.requestUrl,
        };
      }
      const now = Date.now();
      const existing = pid ? providers.find((item) => item.id === pid) : undefined;
      if (existing && existing.endpoint === preview.normalizedInput && existing.protocol === input.protocol) {
        existing.verifiedAt = now;
      }
      return {
        ok: true,
        providerId: pid,
        latencyMs: 21,
        message: `连接成功（HTTP 200，耗时 21 ms · ${preview.requestUrl}）`,
        verifiedAt: existing ? now : null,
        resolvedUrl: preview.requestUrl,
      };
    },

    async fetchProviderModels(input: FetchProviderModelsInput): Promise<FetchModelsResult> {
      const preview = resolveEndpointPreview(input.endpoint, input.protocol);
      if (!preview.ok) {
        throw new Error(preview.error);
      }
      const pid = input.providerId?.trim() ?? '';
      const effectiveKey =
        input.apiKey?.trim() ||
        (!input.clearApiKey && pid ? secrets.get(pid) ?? '' : '');
      if (!preview.isLocalLoopback && !effectiveKey) {
        throw new Error('公网服务商尚未配置 API 密钥，请先填写 API Key 再拉取模型列表');
      }

      let models: ModelOption[];
      if (input.endpoint.includes('openrouter')) {
        models = [
          { id: 'anthropic/claude-sonnet-4.5', label: 'anthropic/claude-sonnet-4.5' },
          { id: 'deepseek/deepseek-r1', label: 'deepseek/deepseek-r1' },
          { id: 'openai/gpt-5.4', label: 'openai/gpt-5.4' },
        ];
      } else if (input.protocol === 'anthropicMessages') {
        models = [
          { id: 'claude-3-7-sonnet', label: 'Claude 3.7 Sonnet' },
          { id: 'claude-opus-4-5', label: 'Claude Opus 4.5' },
          { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
        ];
      } else if (preview.isLocalLoopback) {
        models = [
          { id: 'deepseek-r1:14b', label: 'deepseek-r1:14b' },
          { id: 'llama3.3:70b', label: 'llama3.3:70b' },
          { id: 'qwen2.5-coder:14b', label: 'qwen2.5-coder:14b' },
        ];
      } else {
        models = [
          { id: 'gpt-5.4', label: 'gpt-5.4' },
          { id: 'gpt-5.4-codex', label: 'gpt-5.4-codex' },
          { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini' },
          { id: 'o4-mini', label: 'o4-mini' },
        ];
      }

      const modelCapabilities: Record<string, PerModelCapability> = {};
      for (const m of models) {
        const resolved = resolveModelCapabilities(input.protocol, m.id, null);
        modelCapabilities[m.id] = {
          contextWindow: resolved.contextWindow,
          supportsReasoning: resolved.supportsReasoning,
          reasoningEfforts: resolved.reasoningEfforts,
          supportsVision: resolved.supportsVision,
          supportsTools: resolved.supportsTools,
        };
      }

      return {
        models,
        resolvedUrl: preview.modelsUrl,
        message: `已从 ${preview.modelsUrl} 拉取 ${models.length} 个可用模型`,
        modelCapabilities,
      };
    },

    async importCodexConfig(): Promise<ImportCodexConfigResult> {
      const id = 'codex-relay';
      secrets.set(id, 'sk-mock-codex-imported');
      const imported: ProviderProfile = {
        id,
        name: 'SuRelay (Codex)',
        protocol: 'openAiResponses',
        endpoint: 'https://zzz.suyi92.com/v1',
        hasApiKey: true,
        isLocalLoopback: false,
        models: [
          { id: 'gpt-5.4', label: 'gpt-5.4' },
          { id: 'gpt-5.4-codex', label: 'gpt-5.4-codex' },
        ],
        defaultModel: 'gpt-5.4',
        externalConsentGranted: false,
        verifiedAt: null,
        capabilities: {
          supportsTools: true,
          supportsVision: true,
          supportsReasoning: true,
          contextWindow: 400_000,
        },
      };
      const idx = providers.findIndex((p) => p.id === id);
      if (idx >= 0) {
        providers[idx] = imported;
      } else {
        providers.push(imported);
      }
      return {
        importedCount: 1,
        importedProviderIds: [id],
        importedProviderNames: [imported.name],
        activeProviderId: id,
        activeModelId: 'gpt-5.4',
        reasoningEffort: 'high',
        message: '已只读导入 1 个 Codex 服务商配置：SuRelay (Codex)（其中 1 项密钥已安全写入系统凭据箱）',
      };
    },

    async listSkills(scope?: WorkspaceScopeInput): Promise<SkillsOverview> {
      return structuredClone(buildMockSkillsOverview(scope));
    },

    async setSkillEnabled(skillId: string, enabled: boolean, scope?: WorkspaceScopeInput): Promise<SkillsOverview> {
      if (enabled) {
        disabledSkillIds.delete(skillId);
      } else {
        disabledSkillIds.add(skillId);
      }
      return structuredClone(buildMockSkillsOverview(scope));
    },

    async listPrompts(scope?: WorkspaceScopeInput): Promise<PromptsOverview> {
      return structuredClone(buildMockPromptsOverview(scope));
    },

    async savePromptPreset(input: SavePromptPresetInput): Promise<PromptsOverview> {
      const cleanName = input.name.trim();
      const cleanContent = input.content.trim();
      if (!cleanName) throw new Error('系统提示词预设名称不能为空');
      if (!cleanContent) throw new Error('系统提示词正文内容不能为空');
      const existingId = input.id?.trim() || null;
      if (existingId && builtinPromptPresets.some((p) => p.id === existingId)) {
        throw new Error('内置系统提示词预设为只读，请另建自定义预设');
      }
      const id = existingId || nextId('prompt');
      const rec: PromptPreset = {
        id,
        name: cleanName,
        description: input.description.trim(),
        content: cleanContent,
        isBuiltin: false,
      };
      const idx = customPromptPresets.findIndex((p) => p.id === id);
      if (idx >= 0) {
        customPromptPresets[idx] = rec;
      } else {
        customPromptPresets.push(rec);
      }
      return structuredClone(buildMockPromptsOverview());
    },

    async deletePromptPreset(presetId: string): Promise<PromptsOverview> {
      if (builtinPromptPresets.some((p) => p.id === presetId)) {
        throw new Error('内置系统提示词预设不允许删除');
      }
      const idx = customPromptPresets.findIndex((p) => p.id === presetId);
      if (idx < 0) throw new Error(`未找到自定义提示词预设：${presetId}`);
      customPromptPresets.splice(idx, 1);
      if (activePromptPresetId === presetId) {
        activePromptPresetId = null;
      }
      return structuredClone(buildMockPromptsOverview());
    },

    async setActivePromptPreset(presetId: string | null): Promise<PromptsOverview> {
      const cleaned = presetId?.trim() || null;
      if (cleaned) {
        const all = [...builtinPromptPresets, ...customPromptPresets];
        if (!all.some((p) => p.id === cleaned)) {
          throw new Error(`未找到系统提示词预设：${cleaned}`);
        }
      }
      activePromptPresetId = cleaned;
      return structuredClone(buildMockPromptsOverview());
    },

    async listMcpServers(): Promise<McpServerProfile[]> {
      return mcpServers.map((s) =>
        structuredClone({
          ...s,
          hasAuthToken: mcpSecrets.has(s.id),
          cachedTools: s.cachedTools.map((t) => ({
            ...t,
            disabled: s.disabledTools.includes(t.name),
          })),
        }),
      );
    },

    async saveMcpServer(input: SaveMcpServerInput): Promise<McpServerProfile> {
      const cleanName = input.name.trim();
      if (!cleanName) throw new Error('MCP Server 名称不能为空');
      let isLoopback = false;
      let normalizedEndpoint: string | null = null;
      let cleanCommand: string | null = null;
      if (input.transport === 'streamableHttp') {
        const checked = validateMockEndpoint(input.endpoint ?? '');
        normalizedEndpoint = checked.normalized;
        isLoopback = checked.isLocalLoopback;
      } else {
        cleanCommand = input.command?.trim() ?? '';
        if (!cleanCommand) throw new Error('Stdio MCP Server 必须填写启动命令 command');
      }

      const id = input.id?.trim() || sanitizeMockMcpId(cleanName);
      if (input.clearAuthToken) {
        mcpSecrets.delete(id);
      } else if (input.authToken && input.authToken.trim()) {
        mcpSecrets.set(id, input.authToken.trim());
      }

      const existingIdx = mcpServers.findIndex((s) => s.id === id);
      const existing = existingIdx >= 0 ? mcpServers[existingIdx] : null;
      const sameTarget =
        existing &&
        existing.transport === input.transport &&
        existing.command === cleanCommand &&
        existing.endpoint === normalizedEndpoint;
      const cachedTools: McpToolInfo[] = sameTarget
        ? existing.cachedTools.map((t) => ({
            ...t,
            disabled: input.disabledTools.includes(t.name),
          }))
        : [];
      const updated: McpServerProfile = {
        id,
        name: cleanName,
        transport: input.transport,
        enabled: input.enabled,
        command: cleanCommand,
        args: input.transport === 'stdio' ? [...input.args] : [],
        envKeys: Object.keys(input.env ?? {}),
        env: { ...(input.env ?? {}) },
        endpoint: normalizedEndpoint,
        hasAuthToken: mcpSecrets.has(id),
        isLocalLoopback: isLoopback,
        approvalPolicy: input.approvalPolicy,
        disabledTools: [...input.disabledTools],
        cachedTools,
        lastCheckedAt: sameTarget ? existing.lastCheckedAt : null,
        lastError: sameTarget ? existing.lastError : null,
      };
      if (existingIdx >= 0) {
        mcpServers[existingIdx] = updated;
      } else {
        mcpServers.push(updated);
      }
      return structuredClone(updated);
    },

    async deleteMcpServer(serverId: string): Promise<void> {
      const idx = mcpServers.findIndex((s) => s.id === serverId);
      if (idx < 0) throw new Error(`未找到 MCP Server：${serverId}`);
      mcpServers.splice(idx, 1);
      mcpSecrets.delete(serverId);
    },

    async testMcpServer(serverId: string): Promise<McpServerTestResult> {
      const srv = mcpServers.find((s) => s.id === serverId);
      if (!srv) throw new Error(`未找到 MCP Server：${serverId}`);
      const now = Date.now();
      const tools: McpToolInfo[] =
        srv.transport === 'stdio'
          ? [
              {
                name: 'read_status',
                qualifiedName: `mcp__${srv.id}__read_status`,
                description: '读取本地 Stdio MCP 运行状态',
                inputSchema: { type: 'object', properties: {} },
                readOnlyHint: true,
                destructiveHint: false,
                disabled: srv.disabledTools.includes('read_status'),
              },
              {
                name: 'run_action',
                qualifiedName: `mcp__${srv.id}__run_action`,
                description: '执行外部 MCP 写入动作（需人工审批）',
                inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
                readOnlyHint: false,
                destructiveHint: true,
                disabled: srv.disabledTools.includes('run_action'),
              },
            ]
          : [
              {
                name: 'search_docs',
                qualifiedName: `mcp__${srv.id}__search_docs`,
                description: '在远端知识库按关键词检索文档',
                inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
                readOnlyHint: true,
                destructiveHint: false,
                disabled: srv.disabledTools.includes('search_docs'),
              },
              {
                name: 'purge_cache',
                qualifiedName: `mcp__${srv.id}__purge_cache`,
                description: '清空远端文档索引缓存',
                inputSchema: { type: 'object', properties: {} },
                readOnlyHint: false,
                destructiveHint: true,
                disabled: srv.disabledTools.includes('purge_cache'),
              },
            ];
      srv.cachedTools = tools;
      srv.lastCheckedAt = now;
      srv.lastError = null;
      return {
        ok: true,
        serverId: srv.id,
        latencyMs: 24,
        message: `连接成功（MockMCP 1.0），发现 ${tools.length} 个可用工具（耗时 24 ms）`,
        serverInfo: 'MockMCP 1.0',
        tools: structuredClone(tools),
        checkedAt: now,
      };
    },

    async importCodexMcp(scope?: WorkspaceScopeInput): Promise<ImportCodexMcpResult> {
      const { effectiveWs } = resolveMockWorkspaceScope(scope?.threadId, scope?.workspaceRoot);
      const server = effectiveWs ? mockProjectCatalog(effectiveWs).server : 'github-docs';
      const id = `codex-${server}`;
      const imported: McpServerProfile = {
        id,
        name: `${server} (${effectiveWs ? '.mcp.json' : 'Codex'})`,
        transport: 'stdio',
        enabled: false,
        command: 'npx',
        args: ['-y', `@example/mcp-${server}`],
        envKeys: [],
        env: {},
        endpoint: null,
        hasAuthToken: false,
        isLocalLoopback: false,
        approvalPolicy: 'alwaysAsk',
        disabledTools: [],
        cachedTools: [],
        lastCheckedAt: null,
        lastError: null,
      };
      const idx = mcpServers.findIndex((s) => s.id === id);
      if (idx >= 0) {
        mcpServers[idx] = imported;
      } else {
        mcpServers.push(imported);
      }
      return {
        importedCount: 1,
        importedServerIds: [id],
        importedServerNames: [imported.name],
        skippedNotices: [],
        message: `已只读导入 1 个本地 MCP Server（全部默认禁用，请核对配置后手动开启）：${imported.name}`,
      };
    },

    subscribe(sub: SubscribeOptions): () => void {
      if (typeof sub.afterSeq === 'number') {
        for (const ev of eventLog) {
          if (ev.seq > sub.afterSeq && (!sub.threadId || ev.threadId === sub.threadId)) {
            sub.onEvent(ev);
          }
        }
      }
      listeners.add(sub);
      return () => {
        listeners.delete(sub);
      };
    },
  };

  return clientApi;
}
