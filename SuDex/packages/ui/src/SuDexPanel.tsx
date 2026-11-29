import React from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Code2,
  Command,
  Copy,
  CornerDownRight,
  Download,
  Eye,
  FileCode2,
  FileDiff,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Hand,
  Layers,
  ListTodo,
  Lock,
  Moon,
  MoreHorizontal,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Share,
  ShieldAlert,
  Sparkles,
  Square,
  SquarePen,
  Sun,
  Terminal,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  Collapsible,
  DropdownMenu,
  EmptyState,
  IconButton,
  Inline,
  Kbd,
  NavItem,
  Notice,
  Popover,
  SegmentedControl,
  Spinner,
  Stack,
  Text,
  TextArea,
  Tooltip,
  useTheme,
  useToast,
  type ThemeMode,
} from '@sukit/primitives';
import { ComposerCard, DiffView } from '@sukit/workbench';
import { resolveEndpointPreview, sanitizeUrlForDisplay } from './endpointPreview.ts';
import {
  ArtifactPreviewPane,
  detectCodeArtifactKind,
  type ThreadArtifactItem,
} from './panel/ArtifactPreviewPane.tsx';
import { DiffViewerCard, type DiffRenderMode } from './panel/DiffSplitView.tsx';
import { GitWorkingTreePane } from './panel/GitWorkingTreePane.tsx';
import { InspectorRail } from './panel/InspectorRail.tsx';
import { UserInputRequestCard } from './panel/UserInputRequestCard.tsx';
import { isImeComposing, shouldSubmitComposerKey } from './ime.ts';

const LazyMcpSettingsTab = React.lazy(() =>
  import('./ExtensionsSettingsTabs.tsx').then((m) => ({ default: m.McpSettingsTab })),
);
const LazySkillsSettingsTab = React.lazy(() =>
  import('./ExtensionsSettingsTabs.tsx').then((m) => ({ default: m.SkillsSettingsTab })),
);
const LazyHistorySubView = React.lazy(() =>
  import('./panel/HistorySubView.tsx').then((m) => ({ default: m.HistorySubView })),
);
const LazySettingsSubView = React.lazy(() =>
  import('./panel/SettingsSubView.tsx').then((m) => ({ default: m.SettingsSubView })),
);
const LazyCommandPalette = React.lazy(() =>
  import('./panel/CommandPalette.tsx').then((m) => ({ default: m.CommandPalette })),
);
import type { CommandPaletteAction } from './panel/CommandPalette.tsx';
import {
  MarkdownContent,
  parseMarkdownBlocks,
  serializeMarkdownTable,
} from './markdown.tsx';
import {
  estimateUsageCostBreakdown,
  formatContextWindowShort,
  formatModelDisplayLabel,
  formatProviderGroupHeader,
  formatUsdCost,
  getModelReasoningMenuMeta,
  resolveCompatibleReasoningEffort,
  resolveModelCapabilities,
  type ReasoningMenuOptionMeta,
} from './modelCapabilities.ts';
import { normalizeWorkspaceKey } from './workspacePath.ts';
import type {
  ActionState,
  ApprovalChoice,
  ApprovalMode,
  BackgroundProcessInfo,
  ConversationItem,
  FilePreviewResult,
  ForkMode,
  GitWorkingTreeOverview,
  HistoryOverview,
  HistorySearchResult,
  ImageAttachmentInput,
  ImageAttachmentMeta,
  InboxDeliveryMode,
  McpServerProfile,
  ModelCapabilities,
  ModelOption,
  NoticeTone,
  PerModelCapability,
  PreviewFileApplyResult,
  PromptsOverview,
  ProviderCompatConfig,
  ProviderProfile,
  QueuedPromptItem,
  ReasoningEffort,
  RuntimeEvent,
  SkillEntry,
  TextAttachmentInput,
  TextAttachmentMeta,
  UserQuestionAnswer,
  SkillsOverview,
  SuDexClient,
  ThreadSnapshot,
  TodoStatus,
  TurnRecord,
  WireProtocol,
} from './types.ts';

export type SuDexView = 'chat' | 'history' | 'settings' | 'customize';
export type SettingsTabKey =
  | 'models'
  | 'general'
  | 'appearance'
  | 'prompts'
  | 'shortcuts'
  | 'skills'
  | 'mcp';
export type CustomizeTabKey = 'mcp' | 'skills';

export interface ExtensionsCatalogSummary {
  mcpServers: Array<{ id: string; name: string; enabled: boolean }>;
  skills: Array<{ id: string; name: string; enabled: boolean }>;
}

function PanelSectionCard({
  title,
  description,
  children,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="sudex-section-card">
      <div className="sudex-section-card-head">
        <Text size="label">{title}</Text>
        {description ? (
          <Text size="small" tone="muted">
            {description}
          </Text>
        ) : null}
      </div>
      {children}
    </section>
  );
}

export interface SuDexPanelProps {
  client: SuDexClient;
  presentation?: 'sidebar' | 'workspace';
  /** Controlled active view (`chat` | `history` | `settings` | `customize`). Falls back to internal state when omitted. */
  view?: SuDexView;
  onViewChange?: (next: SuDexView) => void;
  /** Controlled active settings tab when `view === 'settings'`. */
  settingsTab?: SettingsTabKey;
  onSettingsTabChange?: (next: SettingsTabKey) => void;
  /** Controlled active customize tab (`mcp` | `skills`) when `view === 'customize'`. */
  customizeTab?: CustomizeTabKey;
  onCustomizeTabChange?: (next: CustomizeTabKey) => void;
  /** Optional external MCP server id clicked from the Customize sidebar's Installed list. */
  externalSelectedMcpId?: string | null;
  onExternalSelectMcpHandled?: () => void;
  /** Hide subview header chrome & horizontal tab strip when an external 2nd-column Settings/Customize sidebar owns navigation. */
  hideSubViewChrome?: boolean;
  /** Optional callback reporting installed MCP servers and scanned Skills for external Customize sidebar lists. */
  onExtensionsCatalogChange?: (catalog: ExtensionsCatalogSummary) => void;
  /** Optional host callback when clicking the folder icon in the stage header to bind/switch project. */
  onRequestWorkspacePicker?: () => void;
  /** Optional leading slot in panel header (e.g. expand-sidebar toggle in desktop workspace mode). */
  headerLeading?: React.ReactNode;
  /** Optional extra trailing controls in panel header (e.g. workspace & theme controls when external rail is collapsed). */
  headerExtra?: React.ReactNode;
  /** Optional frameless window caption controls (`—`, `□`, `×`) rendered at the far right of the stage header. */
  windowControls?: React.ReactNode;
  /** Optional frameless window drag handler attached to empty space in the stage header. */
  onHeaderMouseDown?: (e: React.MouseEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: (e: React.MouseEvent<HTMLElement>) => void;
  /** Optional interactive project selector pill rendered inside the empty new-chat hero. */
  heroProjectSlot?: React.ReactNode;
  /** Hide duplicate new-thread / history / settings header actions when an external navigation rail owns them. */
  hideHeaderNavigation?: boolean;
  /** Optional callback reporting enabled Skills/MCP counts for external navigation badges. */
  onExtensionsSummaryChange?: (summary: {
    enabledSkillsCount: number;
    enabledMcpCount: number;
  }) => void;
  /** Explicitly opt in/out of the workspace auto-approve selector. Defaults to true only in `workspace` presentation so embedded sidebars (e.g. SuTerm) never expose it accidentally. */
  allowApprovalModeToggle?: boolean;
  activeThreadId?: string | null;
  /** Incremented by external host when explicitly requesting a fresh unsent draft session (`activeThreadId = null`). */
  draftSessionSeq?: number;
  onActiveThreadChange?: (threadId: string | null) => void;
  /** Optional host hook invoked when the user explicitly opens a thread from History view so desktop shells can sync workspace binding identically to rail clicks. */
  onSelectThreadWorkspace?: (workspaceRoot: string | null) => void | Promise<void>;
  onThreadsChanged?: () => void;
  defaultScopeLabel?: string;
  defaultWorkspaceRoot?: string | null;
  onContextChipChange?: (active: boolean) => void;
  onClose?: () => void;
}

const STARTER_PROMPTS = [
  '分析项目结构与模块职责边界',
  '解释报错日志并定位根因',
  '对比两种技术方案的取舍',
] as const;

const REASONING_EFFORT_OPTIONS: ReadonlyArray<{
  value: ReasoningEffort;
  label: string;
  shortLabel: string;
}> = [
  { value: 'auto', label: '自动', shortLabel: '自动' },
  { value: 'none', label: '不思考', shortLabel: '关闭' },
  { value: 'minimal', label: '极速', shortLabel: '极速' },
  { value: 'low', label: '低', shortLabel: '低' },
  { value: 'medium', label: '中', shortLabel: '中' },
  { value: 'high', label: '高', shortLabel: '高' },
  { value: 'xhigh', label: '极高', shortLabel: '极高' },
  { value: 'max', label: 'Max', shortLabel: 'Max' },
  { value: 'ultra', label: 'Ultra', shortLabel: 'Ultra' },
];

const APPROVAL_MODE_OPTIONS: ReadonlyArray<{
  value: ApprovalMode;
  label: string;
  description: string;
  buttonLabel: string;
  shortLabel: string;
  isPrimary?: boolean;
}> = [
  {
    value: 'confirmWrites',
    label: '请求批准',
    description: '改码、命令与外部调用前始终询问',
    buttonLabel: '请求批准',
    shortLabel: '请求批准',
    isPrimary: true,
  },
  {
    value: 'workspaceAuto',
    label: '自动批准改码',
    description: '仅对终端命令与风险操作请求批准',
    buttonLabel: '自动改码',
    shortLabel: '自动改码',
    isPrimary: true,
  },
  {
    value: 'fullAccess',
    label: '完全访问权限',
    description: '工作区内改码与常规命令免确认执行',
    buttonLabel: '完全访问',
    shortLabel: '完全访问',
    isPrimary: true,
  },
  {
    value: 'planOnly',
    label: '规划只读模式',
    description: '仅只读检索与制定计划，禁写与命令',
    buttonLabel: '规划模式',
    shortLabel: '规划',
    isPrimary: false,
  },
];

interface ProviderPreset {
  id: string;
  buttonLabel: string;
  name: string;
  protocol: WireProtocol;
  endpoint: string;
  models: ModelOption[];
  defaultModel: string;
  capabilities?: ModelCapabilities;
}

const PROVIDER_PRESETS: ReadonlyArray<ProviderPreset> = [
  {
    id: 'openai-compat',
    buttonLabel: '新增 OpenAI 兼容',
    name: 'OpenAI 兼容中转',
    protocol: 'openAiResponses',
    endpoint: 'https://api.openai.com/v1',
    models: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
      { id: 'gpt-5.5', label: 'GPT-5.5' },
    ],
    defaultModel: 'gpt-6.2-sol',
  },
  {
    id: 'deepseek-preset',
    buttonLabel: 'DeepSeek 官方',
    name: 'DeepSeek 官方',
    protocol: 'openAiChatCompletions',
    endpoint: 'https://api.deepseek.com/v1',
    models: [
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
      { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' },
      { id: 'deepseek-chat', label: 'DeepSeek V3.2' },
      { id: 'deepseek-reasoner', label: 'DeepSeek R1' },
    ],
    defaultModel: 'deepseek-v4-pro',
    capabilities: {
      supportsTools: true,
      supportsVision: false,
      supportsReasoning: true,
      contextWindow: null,
      compat: {
        supportsDeveloperRole: false,
        maxTokensField: 'maxTokens',
        thinkingFormat: 'deepSeekThinking',
      },
    },
  },
  {
    id: 'gemini-preset',
    buttonLabel: 'Google Gemini',
    name: 'Google Gemini',
    protocol: 'openAiChatCompletions',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: [
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
      { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
    ],
    defaultModel: 'gemini-3.1-pro-preview',
    capabilities: {
      supportsTools: true,
      supportsVision: true,
      supportsReasoning: true,
      contextWindow: null,
    },
  },
  {
    id: 'grok-preset',
    buttonLabel: 'xAI Grok',
    name: 'xAI Grok',
    protocol: 'openAiResponses',
    endpoint: 'https://api.x.ai/v1',
    models: [{ id: 'grok-4.7', label: 'Grok 4.7' }],
    defaultModel: 'grok-4.7',
    capabilities: {
      supportsTools: true,
      supportsVision: true,
      supportsReasoning: true,
      contextWindow: null,
    },
  },
  {
    id: 'moonshot-preset',
    buttonLabel: 'Kimi / Moonshot',
    name: 'Kimi (Moonshot)',
    protocol: 'openAiChatCompletions',
    endpoint: 'https://api.moonshot.cn/v1',
    models: [
      { id: 'kimi-k3', label: 'Kimi K3' },
      { id: 'kimi-k2.6', label: 'Kimi K2.6' },
      { id: 'kimi-k2-thinking', label: 'Kimi K2 Thinking' },
    ],
    defaultModel: 'kimi-k3',
    capabilities: {
      supportsTools: true,
      supportsVision: false,
      supportsReasoning: false,
      contextWindow: null,
      compat: {
        supportsDeveloperRole: false,
        maxTokensField: 'maxCompletionTokens',
      },
    },
  },
  {
    id: 'zhipu-preset',
    buttonLabel: '智谱 GLM',
    name: '智谱清言 GLM',
    protocol: 'openAiChatCompletions',
    endpoint: 'https://open.bigmodel.cn/api/paas/v4',
    models: [
      { id: 'glm-4.6', label: 'GLM-4.6' },
      { id: 'glm-4.5', label: 'GLM-4.5' },
    ],
    defaultModel: 'glm-4.6',
    capabilities: {
      supportsTools: true,
      supportsVision: false,
      supportsReasoning: false,
      contextWindow: null,
      compat: {
        supportsDeveloperRole: false,
        maxTokensField: 'maxTokens',
      },
    },
  },
  {
    id: 'qwen-preset',
    buttonLabel: '通义百炼 (Qwen)',
    name: '阿里云百炼 Qwen',
    protocol: 'openAiChatCompletions',
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: [
      { id: 'qwen4-max', label: 'Qwen4 Max' },
      { id: 'qwen3.8-max', label: 'Qwen3.8 Max' },
      { id: 'qwen3-coder-flash', label: 'Qwen3 Coder Flash' },
      { id: 'qwen3-coder-plus', label: 'Qwen3 Coder Plus' },
    ],
    defaultModel: 'qwen4-max',
    capabilities: {
      supportsTools: true,
      supportsVision: false,
      supportsReasoning: true,
      contextWindow: null,
      compat: {
        supportsDeveloperRole: false,
        maxTokensField: 'maxTokens',
      },
    },
  },
  {
    id: 'siliconflow-preset',
    buttonLabel: '硅基流动 SiliconFlow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openAiChatCompletions',
    endpoint: 'https://api.siliconflow.cn/v1',
    models: [
      { id: 'deepseek-ai/deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
      { id: 'deepseek-ai/DeepSeek-R1', label: 'DeepSeek R1' },
    ],
    defaultModel: 'deepseek-ai/deepseek-v4-pro',
    capabilities: {
      supportsTools: true,
      supportsVision: false,
      supportsReasoning: true,
      contextWindow: null,
      compat: {
        supportsDeveloperRole: false,
        maxTokensField: 'maxTokens',
      },
    },
  },
  {
    id: 'openrouter-preset',
    buttonLabel: 'OpenRouter 预设',
    name: 'OpenRouter',
    protocol: 'openAiChatCompletions',
    endpoint: 'https://openrouter.ai/api/v1',
    models: [
      { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { id: 'anthropic/claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    ],
    defaultModel: 'openai/gpt-6.2-sol',
  },
];

const CONTEXT_WINDOW_QUICK_PRESETS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: '默认' },
  { value: 65_536, label: '64K' },
  { value: 128_000, label: '128K' },
  { value: 200_000, label: '200K' },
  { value: 256_000, label: '256K' },
  { value: 400_000, label: '400K' },
  { value: 475_000, label: '475K' },
  { value: 1_000_000, label: '1M' },
];

function parseCustomContextWindowInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/[,_\s]+/g, '').toLowerCase();
  if (!cleaned || cleaned === 'auto' || cleaned === 'default' || cleaned === '默认') {
    return null;
  }
  const match = /^(\d+(?:\.\d+)?)(k|m|tok|tokens)?$/.exec(cleaned);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = match[2] ?? '';
  let tokens: number;
  if (unit === 'm') {
    tokens = Math.round(num * 1_000_000);
  } else if (unit === 'k') {
    if (num === 32) tokens = 32_768;
    else if (num === 64) tokens = 65_536;
    else tokens = Math.round(num * 1_000);
  } else if (num >= 4 && num <= 2048 && Number.isInteger(num)) {
    tokens = num === 32 ? 32_768 : num === 64 ? 65_536 : num * 1_000;
  } else {
    tokens = Math.round(num);
  }
  return Math.min(4_000_000, Math.max(4_096, tokens));
}

function formatEffortWireMapInput(map?: Record<string, string> | null): string {
  if (!map) return '';
  return Object.entries(map)
    .filter(([k, v]) => k.trim() && v.trim())
    .map(([k, v]) => `${k.trim()}=${v.trim()}`)
    .join(', ');
}

function hasNonDefaultCompat(compat?: ProviderCompatConfig | null): boolean {
  if (!compat) return false;
  return Boolean(
    compat.supportsDeveloperRole != null ||
      (compat.maxTokensField && compat.maxTokensField !== 'auto') ||
      (compat.thinkingFormat && compat.thinkingFormat !== 'auto') ||
      (compat.maxOutputTokens && compat.maxOutputTokens > 0) ||
      (compat.effortWireMap && Object.keys(compat.effortWireMap).length > 0) ||
      (compat.costMultiplier != null && compat.costMultiplier > 0 && compat.costMultiplier !== 1),
  );
}

function formatCompactTokenCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGES_PER_TURN = 4;
const MAX_TEXT_ATTACHMENTS_PER_TURN = 4;
const MAX_TEXT_ATTACHMENT_BYTES = 512 * 1024;
const MAX_REFERENCED_FILES = 6;
const TRANSCRIPT_WINDOW_SIZE = 60;

function isForbiddenTextAttachmentName(rawName: string): boolean {
  const base = (rawName.trim().replace(/\\/g, '/').split('/').pop() ?? '').trim().toLowerCase();
  if (!base) return true;
  if (
    base === '.env' ||
    base === '.envrc' ||
    base.startsWith('.env_') ||
    (base.startsWith('.env.') &&
      base !== '.env.example' &&
      base !== '.env.sample' &&
      base !== '.env.template')
  ) {
    return true;
  }
  return (
    base === 'id_rsa' ||
    base.startsWith('id_rsa.') ||
    base === 'id_ed25519' ||
    base.startsWith('id_ed25519.') ||
    base === 'id_ecdsa' ||
    base === 'credentials.json' ||
    base === 'auth.json' ||
    base === '.npmrc' ||
    base === '.pypirc' ||
    base === '.netrc' ||
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.pfx') ||
    base.endsWith('.p12')
  );
}

function formatByteSizeShort(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function buildThreadMarkdownDocument(snap: ThreadSnapshot): string {
  const lines: string[] = [`# ${snap.title || 'SuDex 会话'}`, ''];
  for (const it of snap.items) {
    if (it.kind === 'userMessage') {
      lines.push('## 用户', '');
      const metaParts: string[] = [];
      if (it.referencedFiles && it.referencedFiles.length > 0) {
        metaParts.push(`引用：${it.referencedFiles.map((r) => `\`@${r}\``).join(' ')}`);
      }
      if (it.textAttachments && it.textAttachments.length > 0) {
        metaParts.push(
          `文本附件：${it.textAttachments.map((a) => `\`${a.name}\` (${a.lineCount} 行)`).join('、')}`,
        );
      }
      if (metaParts.length > 0) {
        lines.push(`> ${metaParts.join(' · ')}`, '');
      }
      if (it.text.trim()) {
        lines.push(it.text, '');
      }
    } else if (it.kind === 'assistantMessage' && it.text.trim()) {
      lines.push(`## SuDex (${it.modelId})`, '', it.text, '');
    }
  }
  return lines.join('\n').trim();
}

interface SlashCommandDef {
  workspaceCommand?: boolean;
  command: string;
  description: string;
  presetId?: string;
  presetName?: string;
}

const SLASH_COMMANDS: ReadonlyArray<SlashCommandDef> = [
  { command: '/review', description: '结构化审查当前 Git 工作树变更（自动注入 Diff 快照）' },
  { command: '/init', description: '梳理工程结构并生成或更新根目录 AGENTS.md' },
  { command: '/compact', description: '压缩早期上下文并生成摘要（无损保留本地历史）' },
  { command: '/new', description: '在当前工作区新建对话' },
  { command: '/clear', description: '开始一段全新对话' },
];

interface PendingImageAttachment extends ImageAttachmentInput {
  id: string;
  previewDataUrl: string;
}

interface PendingTextAttachment extends TextAttachmentInput {
  id: string;
  byteLen: number;
  lineCount: number;
}

interface SessionDraftEntry {
  text: string;
  referencedFiles: string[];
  pinnedSkills: string[];
  pendingImages: PendingImageAttachment[];
  pendingTextFiles?: PendingTextAttachment[];
}

function buildSessionDraftKey(
  threadId: string | null | undefined,
  wsRoot: string | null | undefined,
): string {
  if (threadId && threadId.trim()) {
    return `thread:${threadId.trim()}`;
  }
  return `draft:${normalizeWorkspaceKey(wsRoot) ?? '__general__'}`;
}

type TranscriptRenderEntry =
  | {
      type: 'single';
      item: ConversationItem;
    }
  | {
      type: 'processGroup';
      id: string;
      turnId: string;
      items: ConversationItem[];
      summaryLabel: string;
      defaultOpen: boolean;
    };

function buildProcessGroupSummary(
  actionItems: ReadonlyArray<Extract<ConversationItem, { kind: 'action' }>>,
  turnDurationSec: number | null,
): string {
  let readCount = 0;
  let searchCount = 0;
  let editCount = 0;
  let cmdCount = 0;
  let planCount = 0;
  let subagentCount = 0;
  let otherCount = 0;
  for (const act of actionItems) {
    const tName = act.toolName ?? '';
    const verb = act.verb ?? '';
    if (tName === 'delegate_subagent' || tName.startsWith('subagent_')) {
      subagentCount += 1;
    } else if (tName === 'todo_write' || verb.includes('更新计划')) {
      planCount += 1;
    } else if (
      tName === 'workspace_search' ||
      tName.includes('search') ||
      verb.includes('检索') ||
      verb.includes('搜索')
    ) {
      searchCount += 1;
    } else if (
      tName === 'file_read' ||
      tName === 'web_fetch' ||
      tName === 'tool_output_read' ||
      tName === 'skill_read' ||
      tName === 'sukit_context' ||
      verb.includes('读取') ||
      verb.includes('抓取') ||
      verb.includes('查阅') ||
      verb.includes('检查配置')
    ) {
      readCount += 1;
    } else if (
      tName === 'file_edit' ||
      tName === 'apply_patch' ||
      tName === 'code_block_apply' ||
      tName === 'file_write' ||
      verb.includes('修改') ||
      verb.includes('补丁') ||
      verb.includes('应用代码块') ||
      verb.includes('写入')
    ) {
      editCount += 1;
    } else if (
      tName === 'command_run' ||
      tName === 'sukit_check' ||
      verb.includes('运行') ||
      verb.includes('门禁')
    ) {
      cmdCount += 1;
    } else {
      otherCount += 1;
    }
  }
  const parts: string[] = [];
  if (turnDurationSec && turnDurationSec > 0) {
    parts.push(`用时 ${turnDurationSec}s`);
  } else {
    parts.push(`已执行 ${actionItems.length} 步操作`);
  }
  if (subagentCount > 0) parts.push(`子智能体 ${subagentCount} 次`);
  if (searchCount > 0) parts.push(`检索 ${searchCount} 次`);
  if (readCount > 0) parts.push(`读取 ${readCount} 项`);
  if (planCount > 0) parts.push(`规划 ${planCount} 次`);
  if (editCount > 0) parts.push(`修改 ${editCount} 处`);
  if (cmdCount > 0) parts.push(`命令/检查 ${cmdCount} 次`);
  if (otherCount > 0) parts.push(`工具 ${otherCount} 次`);
  return parts.join(' · ');
}

function partitionTranscriptEntries(
  items: ReadonlyArray<ConversationItem>,
  turns: ReadonlyArray<TurnRecord>,
  runningTurnIds: ReadonlySet<string>,
  failedTurnIds: ReadonlySet<string>,
  turnDurationSecMap: ReadonlyMap<string, number>,
): TranscriptRenderEntry[] {
  const turnStatusMap = new Map<string, string>();
  for (const t of turns) {
    turnStatusMap.set(t.id, t.status);
  }
  const out: TranscriptRenderEntry[] = [];
  let i = 0;
  while (i < items.length) {
    const cur = items[i]!;
    const turnId = cur.turnId;
    if (
      turnId &&
      !runningTurnIds.has(turnId) &&
      !failedTurnIds.has(turnId) &&
      turnStatusMap.get(turnId) === 'completed' &&
      (cur.kind === 'assistantMessage' ||
        cur.kind === 'action' ||
        cur.kind === 'approval' ||
        cur.kind === 'userInputRequest')
    ) {
      let j = i + 1;
      while (j < items.length) {
        const next = items[j]!;
        if (
          next.turnId !== turnId ||
          (next.kind !== 'assistantMessage' &&
            next.kind !== 'action' &&
            next.kind !== 'approval' &&
            next.kind !== 'userInputRequest')
        ) {
          break;
        }
        j += 1;
      }
      const run = items.slice(i, j);
      const last = run[run.length - 1];
      if (
        last &&
        last.kind === 'assistantMessage' &&
        Boolean(last.text.trim()) &&
        !last.streaming &&
        !last.interrupted
      ) {
        const intermediate = run.slice(0, -1);
        const actionItems = intermediate.filter(
          (it): it is Extract<ConversationItem, { kind: 'action' }> => it.kind === 'action',
        );
        const hasLiveGate = intermediate.some(
          (it) =>
            (it.kind === 'approval' && it.decision === null && !it.cancelled) ||
            (it.kind === 'userInputRequest' &&
              !it.answers &&
              !it.skipped &&
              !it.cancelled) ||
            (it.kind === 'action' &&
              (it.state === 'running' ||
                it.state === 'awaitingApproval' ||
                it.state === 'queued')),
        );
        if (actionItems.length >= 2 && !hasLiveGate) {
          const hasAuditItem = intermediate.some(
            (it) =>
              it.kind === 'approval' ||
              it.kind === 'userInputRequest' ||
              (it.kind === 'action' &&
                (Boolean(it.undoToken) ||
                  (Boolean(it.diffPreview && it.diffPreview.trim()) &&
                    it.toolName !== 'command_run'))),
          );
          out.push({
            type: 'processGroup',
            id: `proc-${intermediate[0]!.id}`,
            turnId,
            items: intermediate,
            summaryLabel: buildProcessGroupSummary(
              actionItems,
              turnDurationSecMap.get(turnId) ?? null,
            ),
            defaultOpen: hasAuditItem,
          });
          out.push({ type: 'single', item: last });
          i = j;
          continue;
        }
      }
    }
    out.push({ type: 'single', item: cur });
    i += 1;
  }
  return out;
}

interface FailedTurnRetryInfo {
  promptText: string;
  contextLabel: string | null;
  referencedFiles: string[];
  attachments: ImageAttachmentInput[];
  missingAttachmentsCount: number;
  providerId: string;
  canShowRetry: boolean;
}

function reconstructImageInputFromMeta(att: ImageAttachmentMeta): ImageAttachmentInput | null {
  const url = att.previewDataUrl?.trim();
  if (!url) return null;
  const commaIdx = url.indexOf(',');
  const base64Data = commaIdx >= 0 ? url.slice(commaIdx + 1).trim() : '';
  if (!base64Data) return null;
  return {
    name: att.name,
    mimeType: att.mimeType,
    base64Data,
  };
}

function formatProjectBadge(
  workspaceRoot?: string | null,
  scopeLabel?: string | null,
): string {
  const root = workspaceRoot?.trim();
  if (root) {
    const parts = root.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? root;
  }
  const scope = scopeLabel?.trim();
  if (scope) {
    return scope;
  }
  return '通用对话';
}

function readBlobAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取图片数据'));
      }
    };
    reader.onerror = () => reject(new Error('读取剪贴板图片失败'));
    reader.readAsDataURL(file);
  });
}

function formatActionStateLabel(state: ActionState): string {
  switch (state) {
    case 'proposed':
      return '准备中';
    case 'awaitingApproval':
      return '待审批';
    case 'queued':
      return '排队中';
    case 'running':
      return '运行中';
    case 'succeeded':
      return '已完成';
    case 'failed':
      return '执行失败';
    case 'cancelled':
      return '已取消';
    case 'unknown':
      return '待核实';
  }
}

function actionBadgeTone(
  state: ActionState,
): 'neutral' | 'positive' | 'accent' | 'danger' {
  switch (state) {
    case 'succeeded':
      return 'positive';
    case 'running':
    case 'queued':
    case 'awaitingApproval':
      return 'accent';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

function formatTurnTimestamp(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return '';
  const d = new Date(epochMs);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isToday) {
    return `今天 ${hh}:${mm}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

function ContextRingIcon({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 5.75;
  const c = 2 * Math.PI * r;
  const dash = (clamped / 100) * c;
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="sudex-context-ring-svg"
    >
      <circle
        cx="8"
        cy="8"
        r={r}
        stroke="currentColor"
        strokeOpacity={0.34}
        strokeWidth="1.5"
        strokeDasharray="2.1 1.5"
      />
      {clamped > 0 ? (
        <circle
          cx="8"
          cy="8"
          r={r}
          stroke={clamped >= 80 ? 'var(--sk-warning)' : 'var(--sk-accent)'}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${c}`}
          transform="rotate(-90 8 8)"
        />
      ) : null}
      <circle
        cx="8"
        cy="8"
        r="1.45"
        fill={clamped >= 80 ? 'var(--sk-warning)' : clamped > 0 ? 'var(--sk-accent)' : 'currentColor'}
        fillOpacity={clamped > 0 ? 0.95 : 0.55}
      />
    </svg>
  );
}

type ModelCapabilityTagTone =
  | 'context'
  | 'input'
  | 'reasoning'
  | 'vision'
  | 'warning'
  | 'danger';

interface ModelCapabilityTagItem {
  key: string;
  label: string;
  tone: ModelCapabilityTagTone;
}

function getModelCapabilityTags(
  protocol: WireProtocol,
  modelId: string,
  caps?: ModelCapabilities | null,
): ModelCapabilityTagItem[] {
  const resolved = resolveModelCapabilities(protocol, modelId, caps);
  const tags: ModelCapabilityTagItem[] = [
    {
      key: 'context',
      label: formatContextWindowShort(resolved.contextWindow),
      tone: 'context',
    },
  ];
  if (resolved.maxInputTokens && resolved.maxInputTokens < resolved.contextWindow) {
    tags.push({
      key: 'input',
      label: `入 ${formatContextWindowShort(resolved.maxInputTokens)}`,
      tone: 'input',
    });
  }
  if (resolved.supportsReasoning) {
    let reasoningLabel = '思考 · 多档';
    if (resolved.reasoningMode === 'binaryToggle') {
      reasoningLabel = '思考开关';
    } else if (resolved.reasoningEfforts.includes('ultra')) {
      reasoningLabel = '思考 · Ultra';
    } else if (resolved.reasoningEfforts.includes('max')) {
      reasoningLabel = '思考 · Max';
    } else if (resolved.reasoningEfforts.includes('xhigh')) {
      reasoningLabel = '思考 · 极高';
    } else if (resolved.reasoningEfforts.length <= 1) {
      reasoningLabel = '内置思考';
    }
    tags.push({
      key: 'reasoning',
      label: reasoningLabel,
      tone: 'reasoning',
    });
  }
  if (resolved.supportsVision) {
    tags.push({
      key: 'vision',
      label: '视觉',
      tone: 'vision',
    });
  }
  if (resolved.lifecycle === 'shutdown') {
    tags.push({
      key: 'lifecycle',
      label: '已停用',
      tone: 'danger',
    });
  } else if (resolved.lifecycle === 'deprecated') {
    tags.push({
      key: 'lifecycle',
      label: '旧版',
      tone: 'warning',
    });
  }
  return tags;
}

function isProviderConfiguredForSelector(p: ProviderProfile): boolean {
  if (p.models.length === 0) return false;
  if (p.hasApiKey) return true;
  if (p.isLocalLoopback) {
    return p.verifiedAt !== null || p.id !== 'ollama';
  }
  return false;
}

function CodexBoltIcon({
  active,
  size = 14,
  className,
}: {
  active: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {active ? (
        <path
          d="M9.35 1.35a.34.34 0 0 1 .61.27L8.96 6.3h3.36a.36.36 0 0 1 .29.58l-5.96 7.77a.34.34 0 0 1-.61-.27L7.04 9.7H3.68a.36.36 0 0 1-.29-.58l5.96-7.77Z"
          fill="currentColor"
        />
      ) : (
        <path
          d="M9.35 1.85L3.85 9.1h3.65l-.85 5.05 5.5-7.25H8.5l.85-5.05Z"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

const CODEX_SLIDER_STAR_TILE = (
  <>
    <circle cx="14" cy="19.5" r="2.1" fill="#ffffff" fillOpacity="0.16" />
    <circle cx="14" cy="19.5" r="0.95" fill="#ffffff" fillOpacity="0.72" />
    <circle cx="36" cy="9.2" r="0.75" fill="#ffffff" fillOpacity="0.48" />
    <circle cx="56" cy="21" r="0.85" fill="#ffffff" fillOpacity="0.56" />
    <circle cx="74" cy="11.4" r="2.5" fill="#ffffff" fillOpacity="0.18" />
    <circle cx="74" cy="11.4" r="1.2" fill="#ffffff" fillOpacity="0.9" />
    <circle cx="86" cy="14.2" r="1.3" fill="#ffffff" fillOpacity="0.86" />
    <circle cx="88" cy="22" r="2.7" fill="#ffffff" fillOpacity="0.2" />
    <circle cx="88" cy="22" r="1.35" fill="#ffffff" fillOpacity="0.78" />
    <circle cx="108" cy="8.4" r="0.7" fill="#ffffff" fillOpacity="0.52" />
    <circle cx="128" cy="19.2" r="2.2" fill="#ffffff" fillOpacity="0.16" />
    <circle cx="128" cy="19.2" r="1.1" fill="#ffffff" fillOpacity="0.88" />
    <circle cx="148" cy="11.8" r="0.85" fill="#ffffff" fillOpacity="0.62" />
    <circle cx="166" cy="7.2" r="2.1" fill="#ffffff" fillOpacity="0.18" />
    <circle cx="166" cy="7.2" r="1.05" fill="#ffffff" fillOpacity="0.84" />
    <circle cx="186" cy="20.2" r="0.9" fill="#ffffff" fillOpacity="0.66" />
  </>
);

function CodexReasoningSlider({
  options,
  defaultSliderValue,
  effectiveValue,
  fastMode,
  modelDisplayLabel,
  onSelectEffort,
  onToggleFastMode,
  onSwitchToModelPicker,
}: {
  options: ReasoningMenuOptionMeta[];
  defaultSliderValue: ReasoningEffort;
  effectiveValue: ReasoningEffort;
  fastMode: boolean;
  modelDisplayLabel: string;
  onSelectEffort: (next: ReasoningEffort, opts?: { keepOpen?: boolean }) => void;
  onToggleFastMode: () => void;
  onSwitchToModelPicker: () => void;
}) {
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const draggingRef = React.useRef(false);

  const concreteStops = React.useMemo(
    () => options.filter((o) => o.value !== 'auto'),
    [options],
  );
  const hasAutoOption = React.useMemo(
    () => options.some((o) => o.value === 'auto'),
    [options],
  );

  const activeStopIndex = React.useMemo(() => {
    if (concreteStops.length === 0) return 0;
    const targetVal = effectiveValue === 'auto' ? defaultSliderValue : effectiveValue;
    const found = concreteStops.findIndex((s) => s.value === targetVal);
    if (found >= 0) return found;
    return Math.floor(concreteStops.length / 2);
  }, [concreteStops, defaultSliderValue, effectiveValue]);

  const activeStop = concreteStops[activeStopIndex] ?? options[0];
  const activeTier: Exclude<ReasoningEffort, 'auto'> =
    activeStop?.value && activeStop.value !== 'auto' ? activeStop.value : 'medium';
  const isAutoMode = effectiveValue === 'auto';
  const isOffMode = activeTier === 'none' && !isAutoMode;

  const ratio =
    concreteStops.length > 1 ? activeStopIndex / (concreteStops.length - 1) : 1;

  const commitClientX = React.useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el || concreteStops.length <= 1) return;
      const rect = el.getBoundingClientRect();
      const usableWidth = Math.max(1, rect.width - 28);
      const rawRatio = Math.min(1, Math.max(0, (clientX - rect.left - 14) / usableWidth));
      const nextIdx = Math.round(rawRatio * (concreteStops.length - 1));
      const target = concreteStops[nextIdx];
      if (target && target.value !== effectiveValue) {
        onSelectEffort(target.value, { keepOpen: true });
      }
    },
    [concreteStops, effectiveValue, onSelectEffort],
  );

  const handleTrackPointerDown = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('button')) {
        draggingRef.current = true;
        return;
      }
      e.preventDefault();
      draggingRef.current = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      commitClientX(e.clientX);
    },
    [commitClientX],
  );

  const handleTrackPointerMove = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current || (e.buttons & 1) === 0) {
        draggingRef.current = false;
        return;
      }
      commitClientX(e.clientX);
    },
    [commitClientX],
  );

  const handleTrackPointerUp = React.useCallback(() => {
    draggingRef.current = false;
  }, []);

  const handleSliderKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (concreteStops.length <= 1) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = concreteStops[Math.min(concreteStops.length - 1, activeStopIndex + 1)];
        if (next) onSelectEffort(next.value, { keepOpen: true });
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        const prev = concreteStops[Math.max(0, activeStopIndex - 1)];
        if (prev) onSelectEffort(prev.value, { keepOpen: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        const first = concreteStops[0];
        if (first) onSelectEffort(first.value, { keepOpen: true });
      } else if (e.key === 'End') {
        e.preventDefault();
        const last = concreteStops[concreteStops.length - 1];
        if (last) onSelectEffort(last.value, { keepOpen: true });
      }
    },
    [activeStopIndex, concreteStops, onSelectEffort],
  );

  const headerTitle = activeStop ? activeStop.sliderTitle : 'Auto';

  return (
    <div
      className="sudex-codex-effort-card"
      data-tier={activeTier}
      data-fast={fastMode ? 'true' : undefined}
      data-testid="sudex-reasoning-popover"
      onKeyDown={handleSliderKeyDown}
    >
      <div className="sudex-codex-effort-head">
        <Tooltip
          content={
            fastMode
              ? '快速模式：已开启（优先加速，点击关闭）'
              : '快速模式：已关闭（点击开启优先加速）'
          }
        >
          <button
            type="button"
            className="sudex-codex-effort-fast-btn"
            data-active={fastMode ? 'true' : undefined}
            aria-pressed={fastMode}
            aria-label={fastMode ? '关闭快速模式' : '开启快速模式'}
            onClick={onToggleFastMode}
            data-testid="sudex-reasoning-fast-toggle"
          >
            <CodexBoltIcon active={fastMode} size={15} />
          </button>
        </Tooltip>

        <div className="sudex-codex-effort-center">
          <div
            className="sudex-codex-effort-title"
            data-off={isOffMode ? 'true' : undefined}
            data-testid="sudex-reasoning-slider-title"
          >
            <span>{headerTitle}</span>
          </div>
          <button
            type="button"
            className="sudex-codex-effort-model-btn"
            onClick={onSwitchToModelPicker}
            data-testid="sudex-reasoning-switch-model"
          >
            <span>{modelDisplayLabel}</span>
            <ChevronRight size={11.5} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        {hasAutoOption ? (
          <Tooltip content="恢复模型默认思考强度">
            <button
              type="button"
              className="sudex-codex-effort-reset"
              data-active={!isAutoMode ? 'true' : undefined}
              aria-label="恢复默认思考强度"
              onClick={() => onSelectEffort('auto', { keepOpen: true })}
              data-testid="sudex-reasoning-opt-auto"
            >
              <RotateCcw size={13.5} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </Tooltip>
        ) : (
          <span className="sudex-codex-effort-spacer" aria-hidden="true" />
        )}
      </div>

      <div
        ref={trackRef}
        className="sudex-codex-slider-track"
        role="group"
        aria-label="思考强度档位滑块"
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
        onPointerUp={handleTrackPointerUp}
        onPointerCancel={handleTrackPointerUp}
      >
        <div className="sudex-codex-slider-rail" aria-hidden="true">
          <div
            className="sudex-codex-slider-fill"
            data-off={isOffMode ? 'true' : undefined}
            style={{
              width: isOffMode ? '0px' : `calc(14px + ${ratio} * (100% - 28px))`,
            }}
          >
            <span className="sudex-codex-slider-shimmer" aria-hidden="true" />
            <svg
              className="sudex-codex-slider-stars"
              viewBox="0 0 400 28"
              preserveAspectRatio="xMinYMid slice"
              aria-hidden="true"
            >
              <g>{CODEX_SLIDER_STAR_TILE}</g>
              <g transform="translate(200, 0)">{CODEX_SLIDER_STAR_TILE}</g>
            </svg>
          </div>
        </div>

        {concreteStops.map((stop, idx) => {
          const stopRatio =
            concreteStops.length > 1 ? idx / (concreteStops.length - 1) : 1;
          const isSelected = !isAutoMode
            ? effectiveValue === stop.value
            : idx === activeStopIndex;
          const isCoveredByFill = !isOffMode && idx <= activeStopIndex;
          return (
            <button
              key={stop.value}
              type="button"
              className="sudex-codex-slider-stop"
              aria-label={stop.label}
              aria-pressed={effectiveValue === stop.value}
              data-active={isSelected ? 'true' : undefined}
              style={{
                left: `calc(14px + ${stopRatio} * (100% - 28px))`,
              }}
              onClick={() => onSelectEffort(stop.value, { keepOpen: true })}
              data-testid={`sudex-reasoning-opt-${stop.value}`}
            >
              <span
                className="sudex-codex-slider-dot"
                data-covered={isCoveredByFill ? 'true' : undefined}
                data-thumb={idx === activeStopIndex ? 'true' : undefined}
                aria-hidden="true"
              />
            </button>
          );
        })}

        <div
          className="sudex-codex-slider-thumb"
          style={{
            left: `calc(${ratio} * (100% - 28px))`,
          }}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}

export function SuDexPanel({
  client,
  presentation = 'workspace',
  view: controlledView,
  onViewChange,
  settingsTab: controlledSettingsTab,
  onSettingsTabChange,
  customizeTab: controlledCustomizeTab,
  onCustomizeTabChange,
  externalSelectedMcpId = null,
  onExternalSelectMcpHandled,
  hideSubViewChrome = false,
  onExtensionsCatalogChange,
  onRequestWorkspacePicker,
  headerLeading,
  headerExtra,
  windowControls,
  onHeaderMouseDown,
  onHeaderDoubleClick,
  heroProjectSlot,
  hideHeaderNavigation = false,
  onExtensionsSummaryChange,
  allowApprovalModeToggle,
  activeThreadId: controlledThreadId,
  draftSessionSeq = 0,
  onActiveThreadChange,
  onSelectThreadWorkspace,
  onThreadsChanged,
  defaultScopeLabel = '',
  defaultWorkspaceRoot = null,
  onContextChipChange,
  onClose,
}: SuDexPanelProps) {
  const { toast } = useToast();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const [internalView, setInternalView] = React.useState<SuDexView>('chat');
  const view: SuDexView = controlledView ?? internalView;
  const viewRef = React.useRef<SuDexView>(view);
  viewRef.current = view;
  const controlledViewRef = React.useRef(controlledView);
  controlledViewRef.current = controlledView;
  const onViewChangeRef = React.useRef(onViewChange);
  onViewChangeRef.current = onViewChange;
  const setView = React.useCallback(
    (next: SuDexView | ((prev: SuDexView) => SuDexView)) => {
      const resolved = typeof next === 'function' ? next(viewRef.current) : next;
      if (controlledViewRef.current === undefined) {
        setInternalView(resolved);
      }
      onViewChangeRef.current?.(resolved);
    },
    [],
  );
  const settingsDraftEpochRef = React.useRef(0);
  const pendingSettingsProviderIdRef = React.useRef<string | null>(null);
  const [providers, setProviders] = React.useState<ProviderProfile[]>([]);
  const providersRef = React.useRef<ProviderProfile[]>(providers);
  providersRef.current = providers;
  const [snapshot, setSnapshot] = React.useState<ThreadSnapshot | null>(null);
  const [draftProviderId, setDraftProviderId] = React.useState<string | null>(null);
  const [draftModelId, setDraftModelId] = React.useState<string | null>(null);
  const bootstrappedRef = React.useRef(false);
  const prevDraftSessionSeqRef = React.useRef(draftSessionSeq);
  const [draft, setDraft] = React.useState('');
  const [composerCursor, setComposerCursor] = React.useState<number | null>(null);
  const [isDraggingImages, setIsDraggingImages] = React.useState(false);
  const [referencedFiles, setReferencedFiles] = React.useState<string[]>([]);
  const [pinnedSkills, setPinnedSkills] = React.useState<string[]>([]);
  const [pendingImages, setPendingImages] = React.useState<PendingImageAttachment[]>([]);
  const [pendingTextFiles, setPendingTextFiles] = React.useState<PendingTextAttachment[]>([]);
  const hiddenTextInputRef = React.useRef<HTMLInputElement | null>(null);
  const [editingHeaderTitle, setEditingHeaderTitle] = React.useState(false);
  const [headerTitleDraft, setHeaderTitleDraft] = React.useState('');
  const sessionDraftsRef = React.useRef<Map<string, SessionDraftEntry>>(new Map());
  const activeDraftKeyRef = React.useRef<string>(
    buildSessionDraftKey(controlledThreadId ?? null, defaultWorkspaceRoot),
  );
  const liveDraftEntryRef = React.useRef<SessionDraftEntry>({
    text: '',
    referencedFiles: [],
    pinnedSkills: [],
    pendingImages: [],
    pendingTextFiles: [],
  });
  liveDraftEntryRef.current = {
    text: draft,
    referencedFiles,
    pinnedSkills,
    pendingImages,
    pendingTextFiles,
  };
  sessionDraftsRef.current.set(activeDraftKeyRef.current, liveDraftEntryRef.current);

  const switchSessionDraftKey = React.useCallback(
    (nextKey: string, opts?: { resetTarget?: boolean; seed?: SessionDraftEntry }) => {
      sessionDraftsRef.current.set(activeDraftKeyRef.current, liveDraftEntryRef.current);
      if (opts?.resetTarget) {
        sessionDraftsRef.current.delete(nextKey);
      }
      if (opts?.seed) {
        sessionDraftsRef.current.set(nextKey, opts.seed);
      }
      activeDraftKeyRef.current = nextKey;
      const saved = sessionDraftsRef.current.get(nextKey);
      setDraft(saved?.text ?? '');
      setReferencedFiles(saved?.referencedFiles ? [...saved.referencedFiles] : []);
      setPinnedSkills(saved?.pinnedSkills ? [...saved.pinnedSkills] : []);
      setPendingImages(saved?.pendingImages ? [...saved.pendingImages] : []);
      setPendingTextFiles(saved?.pendingTextFiles ? [...saved.pendingTextFiles] : []);
      setComposerCursor(null);
      setMentionItems([]);
      setMentionDismissed(false);
      setSkillDismissed(false);
      setSlashDismissed(false);
    },
    [],
  );

  const [mentionItems, setMentionItems] = React.useState<string[]>([]);
  const [mentionActiveIdx, setMentionActiveIdx] = React.useState(0);
  const [mentionDismissed, setMentionDismissed] = React.useState(false);
  const [skillActiveIdx, setSkillActiveIdx] = React.useState(0);
  const [skillDismissed, setSkillDismissed] = React.useState(false);
  const [slashActiveIdx, setSlashActiveIdx] = React.useState(0);
  const [slashDismissed, setSlashDismissed] = React.useState(false);
  const [compacting, setCompacting] = React.useState(false);
  const [undoingItemId, setUndoingItemId] = React.useState<string | null>(null);
  const [revertingFilePath, setRevertingFilePath] = React.useState<string | null>(null);
  const [undoingTurnId, setUndoingTurnId] = React.useState<string | null>(null);
  const [forkingTurnId, setForkingTurnId] = React.useState<string | null>(null);
  const [planCardOpen, setPlanCardOpen] = React.useState(true);
  const [contextChipActive, setContextChipActive] = React.useState<boolean>(
    Boolean(defaultScopeLabel),
  );
  const userDismissedContextRef = React.useRef(false);
  const prevScopeLabelRef = React.useRef(defaultScopeLabel);
  const prevWorkspaceKeyRef = React.useRef<string | null>(
    normalizeWorkspaceKey(defaultWorkspaceRoot),
  );

  React.useEffect(() => {
    const nextWsKey = normalizeWorkspaceKey(defaultWorkspaceRoot);
    if (prevWorkspaceKeyRef.current !== nextWsKey) {
      prevWorkspaceKeyRef.current = nextWsKey;
      if (activeThreadIdRef.current === null) {
        switchSessionDraftKey(buildSessionDraftKey(null, defaultWorkspaceRoot));
      } else {
        setMentionItems([]);
      }
    }
  }, [defaultWorkspaceRoot, switchSessionDraftKey]);

  React.useEffect(() => {
    const prev = prevScopeLabelRef.current;
    prevScopeLabelRef.current = defaultScopeLabel;
    if (!prev && defaultScopeLabel && !userDismissedContextRef.current) {
      setContextChipActive(true);
    }
  }, [defaultScopeLabel]);

  React.useEffect(() => {
    onContextChipChange?.(Boolean(contextChipActive && defaultScopeLabel));
  }, [contextChipActive, defaultScopeLabel, onContextChipChange]);
  const [statusBanner, setStatusBanner] = React.useState<{
    tone: NoticeTone;
    text: string;
  } | null>(null);
  const [pendingConsent, setPendingConsent] = React.useState<{
    providerId: string;
    providerName: string;
    endpoint: string;
    queuedText: string;
    queuedCommandId: string;
    queuedContext: string | null;
    queuedReferencedFiles?: string[];
    queuedPinnedSkills?: string[];
    queuedAttachments?: ImageAttachmentInput[];
    queuedTextAttachments?: TextAttachmentInput[];
  } | null>(null);

  // Scroll & follow state
  const transcriptRef = React.useRef<HTMLDivElement | null>(null);
  const [userPausedFollow, setUserPausedFollow] = React.useState(false);
  const userPausedRef = React.useRef(false);
  const programmaticScrollRef = React.useRef(false);
  const [highlightedItemId, setHighlightedItemId] = React.useState<string | null>(null);

  // IME state
  const composingRef = React.useRef(false);
  const suppressNextNewlineRef = React.useRef(false);

  // History view state
  const [historyQuery, setHistoryQuery] = React.useState('');
  const [historyCurrentProjectOnly, setHistoryCurrentProjectOnly] = React.useState(false);
  const [historyOverview, setHistoryOverview] = React.useState<HistoryOverview>({
    groups: [],
  });
  const [searchResult, setSearchResult] = React.useState<HistorySearchResult | null>(null);

  // Settings & inspector state
  const [internalSettingsTab, setInternalSettingsTab] = React.useState<SettingsTabKey>('models');
  const settingsTab: SettingsTabKey = controlledSettingsTab ?? internalSettingsTab;
  const settingsTabRef = React.useRef<SettingsTabKey>(settingsTab);
  settingsTabRef.current = settingsTab;
  const controlledSettingsTabRef = React.useRef(controlledSettingsTab);
  controlledSettingsTabRef.current = controlledSettingsTab;
  const onSettingsTabChangeRef = React.useRef(onSettingsTabChange);
  onSettingsTabChangeRef.current = onSettingsTabChange;
  const setSettingsTab = React.useCallback(
    (next: SettingsTabKey | ((prev: SettingsTabKey) => SettingsTabKey)) => {
      const resolved = typeof next === 'function' ? next(settingsTabRef.current) : next;
      if (controlledSettingsTabRef.current === undefined) {
        setInternalSettingsTab(resolved);
      }
      onSettingsTabChangeRef.current?.(resolved);
    },
    [],
  );
  const [internalCustomizeTab, setInternalCustomizeTab] = React.useState<CustomizeTabKey>('mcp');
  const customizeTab: CustomizeTabKey = controlledCustomizeTab ?? internalCustomizeTab;
  const customizeTabRef = React.useRef<CustomizeTabKey>(customizeTab);
  customizeTabRef.current = customizeTab;
  const controlledCustomizeTabRef = React.useRef(controlledCustomizeTab);
  controlledCustomizeTabRef.current = controlledCustomizeTab;
  const onCustomizeTabChangeRef = React.useRef(onCustomizeTabChange);
  onCustomizeTabChangeRef.current = onCustomizeTabChange;
  const setCustomizeTab = React.useCallback(
    (next: CustomizeTabKey | ((prev: CustomizeTabKey) => CustomizeTabKey)) => {
      const resolved = typeof next === 'function' ? next(customizeTabRef.current) : next;
      if (controlledCustomizeTabRef.current === undefined) {
        setInternalCustomizeTab(resolved);
      }
      onCustomizeTabChangeRef.current?.(resolved);
    },
    [],
  );
  const [changesDrawerOpen, setChangesDrawerOpen] = React.useState(false);
  const [changesDrawerTab, setChangesDrawerTab] = React.useState<
    'net' | 'git' | 'steps' | 'preview' | 'artifact'
  >('net');
  const [diffRenderMode, setDiffRenderMode] = React.useState<DiffRenderMode>('unified');
  const [selectedArtifactId, setSelectedArtifactId] = React.useState<string | null>(null);
  const [selectedBgLogArtifact, setSelectedBgLogArtifact] =
    React.useState<ThreadArtifactItem | null>(null);
  const [gitOverview, setGitOverview] = React.useState<GitWorkingTreeOverview | null>(null);
  const [gitLoading, setGitLoading] = React.useState(false);
  const [gitCommitting, setGitCommitting] = React.useState(false);
  const [gitMerging, setGitMerging] = React.useState(false);
  const [gitError, setGitError] = React.useState<string | null>(null);
  const [bgProcesses, setBgProcesses] = React.useState<BackgroundProcessInfo[]>([]);
  const [stoppingBgHandleId, setStoppingBgHandleId] = React.useState<string | null>(null);
  const [draftIsolateWorktree, setDraftIsolateWorktree] = React.useState(false);
  const [isolatingWorktree, setIsolatingWorktree] = React.useState(false);
  const [showAllTranscript, setShowAllTranscript] = React.useState(false);
  const [filePreview, setFilePreview] = React.useState<FilePreviewResult | null>(null);
  const [filePreviewLoading, setFilePreviewLoading] = React.useState(false);
  const [filePreviewError, setFilePreviewError] = React.useState<string | null>(null);
  const [codeApplyDraft, setCodeApplyDraft] = React.useState<{
    path: string;
    content: string;
    preview: PreviewFileApplyResult | null;
    loading: boolean;
    applying: boolean;
    error: string | null;
  } | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = React.useState(false);
  const [threadFindOpen, setThreadFindOpen] = React.useState(false);
  const [threadFindQuery, setThreadFindQuery] = React.useState('');
  const [threadFindActiveIdx, setThreadFindActiveIdx] = React.useState(0);
  const threadFindInputRef = React.useRef<HTMLInputElement | null>(null);
  const previewContainerRef = React.useRef<HTMLDivElement | null>(null);
  const [inspectorCardOpen, setInspectorCardOpen] = React.useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > 900 : true,
  );
  const userToggledInspectorRef = React.useRef<boolean | null>(null);

  React.useEffect(() => {
    if (typeof window === 'undefined' || presentation !== 'workspace') return;
    const mq = window.matchMedia('(max-width: 900px)');
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        setInspectorCardOpen(false);
      } else if (userToggledInspectorRef.current !== false) {
        setInspectorCardOpen(true);
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [presentation]);
  const [skillsOverview, setSkillsOverview] = React.useState<SkillsOverview | null>(null);
  const [loadingSkills, setLoadingSkills] = React.useState(false);
  const [promptsOverview, setPromptsOverview] = React.useState<PromptsOverview | null>(null);
  const [mcpServers, setMcpServers] = React.useState<McpServerProfile[]>([]);
  const [selectedSettingsId, setSelectedSettingsId] = React.useState<string>('openai');
  const [isCreatingProvider, setIsCreatingProvider] = React.useState(false);
  const [formName, setFormName] = React.useState('');
  const [formProtocol, setFormProtocol] =
    React.useState<WireProtocol>('openAiResponses');
  const [formEndpoint, setFormEndpoint] = React.useState('');
  const [formApiKey, setFormApiKey] = React.useState('');
  const [formClearKey, setFormClearKey] = React.useState(false);
  const [formModels, setFormModels] = React.useState<
    Array<{ id: string; label: string }>
  >([]);
  const [formDefaultModel, setFormDefaultModel] = React.useState('');
  const [formCapabilities, setFormCapabilities] =
    React.useState<ModelCapabilities | null>(null);
  const [newModelId, setNewModelId] = React.useState('');
  const [newModelLabel, setNewModelLabel] = React.useState('');
  const [editingModelCapId, setEditingModelCapId] = React.useState<string | null>(null);
  const [compatSectionOpen, setCompatSectionOpen] = React.useState(false);
  const [effortWireMapDraft, setEffortWireMapDraft] = React.useState('');
  const [contextPopoverOpen, setContextPopoverOpen] = React.useState(false);
  const [approvalPopoverOpen, setApprovalPopoverOpen] = React.useState(false);
  const [modelPopoverOpen, setModelPopoverOpen] = React.useState(false);
  const [reasoningPopoverOpen, setReasoningPopoverOpen] = React.useState(false);
  const [draftContextWindowOverride, setDraftContextWindowOverride] = React.useState<number | null>(
    null,
  );
  const [customContextInput, setCustomContextInput] = React.useState('');
  const [settingsFeedback, setSettingsFeedback] = React.useState<{
    tone: NoticeTone;
    text: string;
  } | null>(null);
  const [savingProvider, setSavingProvider] = React.useState(false);
  const [testingProvider, setTestingProvider] = React.useState(false);
  const [fetchingModels, setFetchingModels] = React.useState(false);
  const [importingCodex, setImportingCodex] = React.useState(false);
  const [fetchedModels, setFetchedModels] = React.useState<ModelOption[] | null>(null);
  const [fetchedModelsUrl, setFetchedModelsUrl] = React.useState<string | null>(null);
  const [fetchedModelsFilter, setFetchedModelsFilter] = React.useState('');
  const [reasoningEffort, setReasoningEffort] = React.useState<ReasoningEffort>('auto');
  const [approvalMode, setApprovalMode] = React.useState<ApprovalMode>('confirmWrites');
  const [fastMode, setFastMode] = React.useState<boolean>(false);
  const [approvingId, setApprovingId] = React.useState<string | null>(null);
  const approvingLockRef = React.useRef<string | null>(null);

  const latestSeqRef = React.useRef<number>(0);
  const activeThreadIdRef = React.useRef<string | null>(null);
  const onThreadsChangedRef = React.useRef(onThreadsChanged);

  React.useEffect(() => {
    onThreadsChangedRef.current = onThreadsChanged;
  }, [onThreadsChanged]);

  React.useEffect(() => {
    setFilePreview(null);
    setFilePreviewError(null);
    setFilePreviewLoading(false);
    setCodeApplyDraft(null);
    setSelectedArtifactId(null);
    setSelectedBgLogArtifact(null);
    setShowAllTranscript(false);
    setEditingHeaderTitle(false);
    setThreadFindOpen(false);
    setThreadFindQuery('');
    setThreadFindActiveIdx(0);
    setChangesDrawerTab((cur) => (cur === 'preview' || cur === 'artifact' ? 'net' : cur));
  }, [snapshot?.id]);

  React.useEffect(() => {
    if (changesDrawerTab !== 'preview' || !filePreview?.focusLine) return;
    const container = previewContainerRef.current;
    if (!container) return;
    const frame = requestAnimationFrame(() => {
      const target = container.querySelector<HTMLElement>('[data-focus="true"]');
      target?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [changesDrawerTab, filePreview]);

  React.useEffect(() => {
    if (!snapshot) return;
    setReasoningEffort(snapshot.reasoningEffort ?? 'auto');
    setApprovalMode(snapshot.approvalMode ?? 'confirmWrites');
    setFastMode(Boolean(snapshot.fastMode));
  }, [snapshot?.id, snapshot?.reasoningEffort, snapshot?.approvalMode, snapshot?.fastMode]);

  const refreshProvidersFromHost = React.useCallback(async (): Promise<ProviderProfile[] | null> => {
    try {
      const fresh = await client.listProviders();
      setProviders(fresh);
      return fresh;
    } catch {
      return null;
    }
  }, [client]);

  const hasExtensionsTabs = Boolean(
    client.listSkills || client.listPrompts || client.listMcpServers,
  );

  const threadWorkspaceRoot = snapshot?.workspaceRoot?.trim() || defaultWorkspaceRoot?.trim() || '';
  const scope = React.useMemo(() => ({
    threadId: snapshot?.id,
    workspaceRoot: threadWorkspaceRoot || undefined,
  }), [snapshot?.id, threadWorkspaceRoot]);
  const currentScope = React.useRef(scope);
  currentScope.current = scope;
  const applySkillsOverview = React.useCallback((overview: SkillsOverview) => {
    if (currentScope.current === scope) setSkillsOverview(overview);
  }, [scope]);
  const applyPromptPresets = React.useCallback((next: PromptsOverview) => {
    setPromptsOverview((prev) => ({ ...next, projectRules: prev?.projectRules ?? [] }));
  }, []);

  const refreshSkills = React.useCallback(
    async (options?: { throwOnError?: boolean }) => {
      if (!client.listSkills) return;
      setLoadingSkills(true);
      try {
        applySkillsOverview(await client.listSkills(scope));
      } catch (err) {
        if (options?.throwOnError) {
          throw err;
        }
      } finally {
        if (currentScope.current === scope) setLoadingSkills(false);
      }
    },
    [client, scope, applySkillsOverview],
  );

  const refreshPrompts = React.useCallback(async () => {
    if (!client.listPrompts) return;
    try {
      const ov = await client.listPrompts(scope);
      if (currentScope.current === scope) setPromptsOverview(ov);
    } catch {
      // Non-fatal
    }
  }, [client, scope]);

  const refreshMcpServers = React.useCallback(async (): Promise<McpServerProfile[]> => {
    if (!client.listMcpServers) return [];
    try {
      const list = await client.listMcpServers();
      setMcpServers(list);
      return list;
    } catch {
      return [];
    }
  }, [client]);

  const refreshAllExtensions = React.useCallback(async () => {
    await Promise.all([refreshSkills(), refreshPrompts(), refreshMcpServers()]);
  }, [refreshMcpServers, refreshPrompts, refreshSkills]);

  const refreshGitAndBgRef = React.useRef<() => void>(() => {});
  const refreshWorkspaceExtensionsRef = React.useRef<() => void>(() => {});
  React.useEffect(() => {
    refreshWorkspaceExtensionsRef.current = () => {
      if (!hasExtensionsTabs) return;
      void refreshSkills();
      void refreshPrompts();
    };
  }, [hasExtensionsTabs, refreshPrompts, refreshSkills]);

  React.useEffect(() => {
    if (!hasExtensionsTabs) return;
    setSkillsOverview(null);
    setPromptsOverview(null);
    void refreshSkills();
    void refreshPrompts();
  }, [hasExtensionsTabs, refreshSkills, refreshPrompts]);

  React.useEffect(() => { void refreshMcpServers(); }, [refreshMcpServers]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFocus = () => {
      void refreshProvidersFromHost();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshProvidersFromHost]);

  const syncSettingsDraftFromProvider = React.useCallback((p: ProviderProfile) => {
    settingsDraftEpochRef.current += 1;
    setIsCreatingProvider(false);
    setSelectedSettingsId(p.id);
    setFormName(p.name);
    setFormProtocol(p.protocol);
    setFormEndpoint(p.endpoint);
    setFormApiKey('');
    setFormClearKey(false);
    setFormModels(p.models.map((m) => ({ ...m })));
    setFormDefaultModel(p.defaultModel);
    const clonedCaps = p.capabilities ? structuredClone(p.capabilities) : null;
    setFormCapabilities(clonedCaps);
    setEffortWireMapDraft(formatEffortWireMapInput(clonedCaps?.compat?.effortWireMap));
    setCompatSectionOpen(hasNonDefaultCompat(clonedCaps?.compat));
    setEditingModelCapId(null);
    setNewModelId('');
    setNewModelLabel('');
    setFetchedModels(null);
    setFetchedModelsUrl(null);
    setFetchedModelsFilter('');
    setSettingsFeedback(null);
  }, []);

  const enterDraftSession = React.useCallback(
    (options?: {
      focusInput?: boolean;
      notifyHost?: boolean;
      resetTargetDraft?: boolean;
    }) => {
      const nextKey = buildSessionDraftKey(null, defaultWorkspaceRoot);
      switchSessionDraftKey(nextKey, {
        resetTarget: Boolean(options?.resetTargetDraft),
      });
      if (options?.resetTargetDraft) {
        setDraftContextWindowOverride(null);
        setDraftIsolateWorktree(false);
        setFastMode(false);
      }
      setDraftProviderId((cur) => snapshot?.activeProviderId ?? cur);
      setDraftModelId((cur) => snapshot?.activeModelId ?? cur);
      activeThreadIdRef.current = null;
      setSnapshot(null);
      setPendingConsent(null);
      setStatusBanner(null);
      setUserPausedFollow(false);
      userPausedRef.current = false;
      setView('chat');
      if (options?.notifyHost) {
        onActiveThreadChange?.(null);
      }
      if (options?.focusInput && typeof document !== 'undefined') {
        requestAnimationFrame(() => {
          const input = document.querySelector<HTMLTextAreaElement>(
            '[data-testid="sudex-composer-input"]',
          );
          input?.focus();
        });
      }
    },
    [
      defaultWorkspaceRoot,
      onActiveThreadChange,
      setView,
      snapshot?.activeModelId,
      snapshot?.activeProviderId,
      switchSessionDraftKey,
    ],
  );

  // Initial bootstrap (never creates empty stub threads; cleans leftover 0-message stubs)
  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loadedProviders = await client.listProviders();
        if (cancelled) return;
        setProviders(loadedProviders);
        if (loadedProviders.length > 0) {
          syncSettingsDraftFromProvider(loadedProviders[0]);
          setDraftProviderId((cur) => cur ?? loadedProviders[0]!.id);
          setDraftModelId((cur) => cur ?? loadedProviders[0]!.defaultModel);
        }

        const threads = await client.listThreads();
        if (cancelled) return;

        const nonStubThreads: typeof threads = [];
        let deletedAnyStub = false;
        for (const th of threads) {
          if (th.title.trim() === '新对话' && !th.runningTurnId) {
            try {
              const checkSnap = await client.openThread(th.id);
              if (checkSnap.items.length === 0 && checkSnap.turns.length === 0) {
                await client.deleteThread(th.id).catch(() => {});
                deletedAnyStub = true;
                continue;
              }
            } catch {
              // Keep if check fails
            }
          }
          nonStubThreads.push(th);
        }
        if (cancelled) return;
        if (deletedAnyStub) {
          onThreadsChangedRef.current?.();
        }

        const preferredId =
          controlledThreadId && nonStubThreads.some((t) => t.id === controlledThreadId)
            ? controlledThreadId
            : nonStubThreads[0]?.id;

        if (preferredId) {
          const snap = await client.openThread(preferredId);
          if (cancelled) return;
          activeThreadIdRef.current = snap.id;
          activeDraftKeyRef.current = buildSessionDraftKey(
            snap.id,
            snap.workspaceRoot ?? defaultWorkspaceRoot,
          );
          latestSeqRef.current = snap.latestSeq;
          setSnapshot(snap);
          setDraftProviderId(snap.activeProviderId);
          setDraftModelId(snap.activeModelId);
          bootstrappedRef.current = true;
          onActiveThreadChange?.(snap.id);
        } else {
          activeThreadIdRef.current = null;
          activeDraftKeyRef.current = buildSessionDraftKey(null, defaultWorkspaceRoot);
          setSnapshot(null);
          bootstrappedRef.current = true;
          onActiveThreadChange?.(null);
        }
      } catch (err) {
        bootstrappedRef.current = true;
        if (!cancelled) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client]);

  // Respond to external controlledThreadId / draftSessionSeq switches (e.g. left rail in workspace mode)
  React.useEffect(() => {
    const seqChanged = prevDraftSessionSeqRef.current !== draftSessionSeq;
    prevDraftSessionSeqRef.current = draftSessionSeq;

    if (!controlledThreadId) {
      if (seqChanged || (bootstrappedRef.current && activeThreadIdRef.current !== null)) {
        const wasAlreadyDraft = activeThreadIdRef.current === null && seqChanged;
        enterDraftSession({
          focusInput: seqChanged,
          notifyHost: false,
          resetTargetDraft: wasAlreadyDraft,
        });
      }
      return;
    }

    if (controlledThreadId === activeThreadIdRef.current) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const snap = await client.openThread(controlledThreadId);
        if (cancelled) return;
        activeThreadIdRef.current = snap.id;
        latestSeqRef.current = Math.max(latestSeqRef.current, snap.latestSeq);
        switchSessionDraftKey(
          buildSessionDraftKey(snap.id, snap.workspaceRoot ?? defaultWorkspaceRoot),
        );
        setSnapshot(snap);
        setDraftProviderId(snap.activeProviderId);
        setDraftModelId(snap.activeModelId);
        setPendingConsent(null);
        setUserPausedFollow(false);
        userPausedRef.current = false;
        setView('chat');
      } catch (err) {
        if (!cancelled) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, controlledThreadId, draftSessionSeq, enterDraftSession]);

  const scrollToBottomImmediate = React.useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  // Coalesce high-frequency streaming deltas onto requestAnimationFrame (`publication: 'animation-frame'`)
  const pendingStreamRef = React.useRef<{
    threadId: string | null;
    latestSeq: number;
    assistantText: Map<string, { append: string; full: string | null }>;
    assistantReasoning: Map<string, { append: string; full: string | null }>;
    actionOutput: Map<string, { append: string; full: string | null }>;
  }>({
    threadId: null,
    latestSeq: 0,
    assistantText: new Map(),
    assistantReasoning: new Map(),
    actionOutput: new Map(),
  });
  const streamRafIdRef = React.useRef<number | null>(null);

  const clearPendingStreamBuffer = React.useCallback(() => {
    if (streamRafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(streamRafIdRef.current);
      streamRafIdRef.current = null;
    }
    pendingStreamRef.current.threadId = null;
    pendingStreamRef.current.latestSeq = 0;
    pendingStreamRef.current.assistantText.clear();
    pendingStreamRef.current.assistantReasoning.clear();
    pendingStreamRef.current.actionOutput.clear();
  }, []);

  const flushPendingStreamDeltas = React.useCallback(() => {
    if (streamRafIdRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(streamRafIdRef.current);
      streamRafIdRef.current = null;
    }
    const buf = pendingStreamRef.current;
    if (
      !buf.threadId ||
      buf.threadId !== activeThreadIdRef.current ||
      (buf.assistantText.size === 0 &&
        buf.assistantReasoning.size === 0 &&
        buf.actionOutput.size === 0)
    ) {
      buf.assistantText.clear();
      buf.assistantReasoning.clear();
      buf.actionOutput.clear();
      return;
    }

    const targetTid = buf.threadId;
    const targetSeq = buf.latestSeq;
    const textUpdates = new Map(buf.assistantText);
    const reasonUpdates = new Map(buf.assistantReasoning);
    const actionUpdates = new Map(buf.actionOutput);
    buf.assistantText.clear();
    buf.assistantReasoning.clear();
    buf.actionOutput.clear();

    setSnapshot((prev) => {
      if (!prev || prev.id !== targetTid) return prev;
      let mutated = false;
      const nextItems = prev.items.map((item) => {
        if (item.kind === 'assistantMessage') {
          const tPatch = textUpdates.get(item.id);
          const rPatch = reasonUpdates.get(item.id);
          if (!tPatch && !rPatch) return item;
          mutated = true;
          const nextText = tPatch
            ? tPatch.full !== null
              ? `${tPatch.full}${tPatch.append}`
              : `${item.text}${tPatch.append}`
            : item.text;
          const nextReasoning = rPatch
            ? rPatch.full !== null
              ? `${rPatch.full}${rPatch.append}`
              : `${item.reasoningText ?? ''}${rPatch.append}`
            : item.reasoningText;
          return {
            ...item,
            text: nextText,
            reasoningText: nextReasoning,
            streaming: true,
          };
        }
        if (item.kind === 'action' && item.state === 'running') {
          const aPatch = actionUpdates.get(item.id);
          if (!aPatch) return item;
          mutated = true;
          const nextOut =
            aPatch.full !== null
              ? `${aPatch.full}${aPatch.append}`
              : `${item.outputText ?? ''}${aPatch.append}`;
          return {
            ...item,
            outputText: nextOut,
          };
        }
        return item;
      });
      if (!mutated) return prev;
      return {
        ...prev,
        items: nextItems,
        latestSeq: Math.max(prev.latestSeq, targetSeq),
      };
    });

    if (!userPausedRef.current) {
      scrollToBottomImmediate();
    }
  }, [scrollToBottomImmediate]);

  const scheduleStreamDeltaFlush = React.useCallback(() => {
    if (streamRafIdRef.current !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      streamRafIdRef.current = requestAnimationFrame(() => {
        streamRafIdRef.current = null;
        flushPendingStreamDeltas();
      });
    } else {
      flushPendingStreamDeltas();
    }
  }, [flushPendingStreamDeltas]);

  // Subscribe to runtime streaming events
  React.useEffect(() => {
    const unsubscribe = client.subscribe({
      afterSeq: latestSeqRef.current,
      onEvent: (ev: RuntimeEvent) => {
        if (ev.seq > latestSeqRef.current) {
          latestSeqRef.current = ev.seq;
        }
        if (ev.payload.type === 'threadSummaryUpdated') {
          onThreadsChangedRef.current?.();
        }
        if (ev.payload.type === 'workspaceUpdated') {
          refreshWorkspaceExtensionsRef.current();
          refreshGitAndBgRef.current();
        }
        if (ev.threadId !== activeThreadIdRef.current) {
          return;
        }

        const payload = ev.payload;
        if (payload.type === 'assistantDelta') {
          const buf = pendingStreamRef.current;
          if (buf.threadId !== ev.threadId) {
            clearPendingStreamBuffer();
            buf.threadId = ev.threadId;
          }
          buf.latestSeq = Math.max(buf.latestSeq, ev.seq);
          const prevEntry = buf.assistantText.get(payload.itemId);
          if (typeof payload.text === 'string') {
            buf.assistantText.set(payload.itemId, { append: '', full: payload.text });
          } else if (prevEntry) {
            prevEntry.append += payload.delta;
          } else {
            buf.assistantText.set(payload.itemId, { append: payload.delta, full: null });
          }
          scheduleStreamDeltaFlush();
        } else if (payload.type === 'assistantReasoningDelta') {
          const buf = pendingStreamRef.current;
          if (buf.threadId !== ev.threadId) {
            clearPendingStreamBuffer();
            buf.threadId = ev.threadId;
          }
          buf.latestSeq = Math.max(buf.latestSeq, ev.seq);
          const prevEntry = buf.assistantReasoning.get(payload.itemId);
          if (typeof payload.text === 'string') {
            buf.assistantReasoning.set(payload.itemId, { append: '', full: payload.text });
          } else if (prevEntry) {
            prevEntry.append += payload.delta;
          } else {
            buf.assistantReasoning.set(payload.itemId, { append: payload.delta, full: null });
          }
          scheduleStreamDeltaFlush();
        } else if (payload.type === 'actionOutputDelta') {
          const buf = pendingStreamRef.current;
          if (buf.threadId !== ev.threadId) {
            clearPendingStreamBuffer();
            buf.threadId = ev.threadId;
          }
          buf.latestSeq = Math.max(buf.latestSeq, ev.seq);
          const prevEntry = buf.actionOutput.get(payload.itemId);
          if (typeof payload.outputText === 'string') {
            buf.actionOutput.set(payload.itemId, { append: '', full: payload.outputText });
          } else if (prevEntry) {
            prevEntry.append += payload.delta;
          } else {
            buf.actionOutput.set(payload.itemId, { append: payload.delta, full: null });
          }
          scheduleStreamDeltaFlush();
        } else if (payload.type === 'itemUpserted') {
          flushPendingStreamDeltas();
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            const idx = prev.items.findIndex((it) => it.id === payload.item.id);
            const nextItems =
              idx >= 0
                ? prev.items.map((it, i) => (i === idx ? payload.item : it))
                : [...prev.items, payload.item];
            return { ...prev, items: nextItems, latestSeq: ev.seq };
          });
          if (!userPausedRef.current) {
            requestAnimationFrame(() => {
              if (!userPausedRef.current) {
                scrollToBottomImmediate();
              }
            });
          }
        } else if (payload.type === 'turnUpdated') {
          flushPendingStreamDeltas();
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            const idx = prev.turns.findIndex((tr) => tr.id === payload.turn.id);
            const nextTurns =
              idx >= 0
                ? prev.turns.map((tr, i) => (i === idx ? payload.turn : tr))
                : [...prev.turns, payload.turn];
            return { ...prev, turns: nextTurns, latestSeq: ev.seq };
          });
          if (payload.turn.status !== 'running') {
            const tid = ev.threadId;
            refreshGitAndBgRef.current();
            void client
              .openThread(tid)
              .then((fresh) => {
                if (activeThreadIdRef.current === tid) {
                  setSnapshot((prev) =>
                    prev && prev.id === tid
                      ? {
                          ...prev,
                          contextUsage: fresh.contextUsage,
                          workspaceRoot: fresh.workspaceRoot,
                          worktreeBranch: fresh.worktreeBranch ?? prev.worktreeBranch,
                          worktreeBaseRoot: fresh.worktreeBaseRoot ?? prev.worktreeBaseRoot,
                          queuedPrompts: fresh.queuedPrompts ?? prev.queuedPrompts,
                          todos: fresh.todos ?? prev.todos,
                          netFileDiffs: fresh.netFileDiffs ?? prev.netFileDiffs,
                          latestSeq: Math.max(prev.latestSeq, fresh.latestSeq),
                        }
                      : prev,
                  );
                }
              })
              .catch(() => {});
          }
        } else if (payload.type === 'queueUpdated') {
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            return {
              ...prev,
              queuedPrompts: payload.queuedPrompts,
              latestSeq: Math.max(prev.latestSeq, ev.seq),
            };
          });
        } else if (payload.type === 'planUpdated') {
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            return {
              ...prev,
              todos: payload.todos,
              latestSeq: Math.max(prev.latestSeq, ev.seq),
            };
          });
        } else if (payload.type === 'threadSummaryUpdated') {
          flushPendingStreamDeltas();
          setSnapshot((prev) => {
            if (!prev || prev.id !== ev.threadId) return prev;
            return {
              ...prev,
              title: payload.summary.title,
              workspaceRoot: payload.summary.workspaceRoot ?? prev.workspaceRoot,
              worktreeBranch: payload.summary.worktreeBranch ?? prev.worktreeBranch,
              worktreeBaseRoot: payload.summary.worktreeBaseRoot ?? prev.worktreeBaseRoot,
              activeProviderId: payload.summary.activeProviderId,
              activeModelId: payload.summary.activeModelId,
              pendingModelSwitch: payload.summary.pendingModelSwitch,
              hasLocalHistory: payload.summary.hasLocalHistory,
              updatedAt: payload.summary.updatedAt,
              reasoningEffort: payload.summary.reasoningEffort ?? prev.reasoningEffort,
              approvalMode: payload.summary.approvalMode ?? prev.approvalMode,
              fastMode: payload.summary.fastMode ?? prev.fastMode,
            };
          });
        }
      },
    });
    return () => {
      clearPendingStreamBuffer();
      unsubscribe();
    };
  }, [
    clearPendingStreamBuffer,
    client,
    flushPendingStreamDeltas,
    scheduleStreamDeltaFlush,
    scrollToBottomImmediate,
  ]);

  // Jump & highlight item when opening from History Search
  React.useEffect(() => {
    if (view !== 'chat' || !highlightedItemId) return;
    const container = transcriptRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-sudex-item-id="${CSS.escape(highlightedItemId)}"]`,
    );
    if (!target && !showAllTranscript && (snapshot?.items.length ?? 0) > TRANSCRIPT_WINDOW_SIZE) {
      setShowAllTranscript(true);
      return;
    }
    if (target) {
      programmaticScrollRef.current = true;
      target.scrollIntoView({ block: 'center' });
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    }
    const timer = setTimeout(() => {
      setHighlightedItemId(null);
    }, 2600);
    return () => clearTimeout(timer);
  }, [view, highlightedItemId, showAllTranscript, snapshot?.id, snapshot?.items.length]);

  const activeWorkspaceFilter = React.useMemo(() => {
    const root =
      snapshot?.worktreeBaseRoot?.trim() ||
      snapshot?.workspaceRoot?.trim() ||
      defaultWorkspaceRoot?.trim() ||
      '';
    return historyCurrentProjectOnly && root ? root : null;
  }, [
    defaultWorkspaceRoot,
    historyCurrentProjectOnly,
    snapshot?.workspaceRoot,
    snapshot?.worktreeBaseRoot,
  ]);

  // Load history overview & debounced search when in history view
  React.useEffect(() => {
    if (view !== 'history') return;
    let cancelled = false;
    const trimmed = historyQuery.trim();

    if (!trimmed) {
      setSearchResult(null);
      void client.historyOverview().then((ov) => {
        if (!cancelled) setHistoryOverview(ov);
      });
      return () => {
        cancelled = true;
      };
    }

    const timer = setTimeout(() => {
      void client.searchHistory(trimmed, activeWorkspaceFilter).then((res) => {
        if (!cancelled) setSearchResult(res);
      });
    }, 60);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeWorkspaceFilter, client, view, historyQuery]);

  const openHistoryView = React.useCallback(() => {
    setHistoryQuery('');
    setSearchResult(null);
    setView((cur) => (cur === 'history' ? 'chat' : 'history'));
  }, []);

  const openThreadFindBar = React.useCallback(() => {
    setCommandPaletteOpen(false);
    setView('chat');
    setThreadFindOpen(true);
    if (typeof window !== 'undefined') {
      requestAnimationFrame(() => {
        threadFindInputRef.current?.focus();
        threadFindInputRef.current?.select();
      });
    }
  }, [setView]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const lower = e.key.toLowerCase();
      if (!e.shiftKey && lower === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((cur) => !cur);
        return;
      }
      if (!e.shiftKey && lower === 'f' && viewRef.current === 'chat') {
        e.preventDefault();
        openThreadFindBar();
        return;
      }
      if (!e.shiftKey && e.key === ',') {
        e.preventDefault();
        setCommandPaletteOpen(false);
        setView('settings');
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [openThreadFindBar, setView]);

  const handlePanelKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'h') {
          e.preventDefault();
          setHistoryQuery('');
          setSearchResult(null);
          setView('history');
        } else if (lower === 'k') {
          e.preventDefault();
          setCommandPaletteOpen((cur) => !cur);
        } else if (lower === 'f' && viewRef.current === 'chat') {
          e.preventDefault();
          openThreadFindBar();
        }
      }
    },
    [openThreadFindBar, setView],
  );

  const runningTurnIds = React.useMemo(() => {
    if (!snapshot) return new Set<string>();
    return new Set(
      snapshot.turns.filter((t) => t.status === 'running').map((t) => t.id),
    );
  }, [snapshot]);

  const isAwaitingApproval = React.useMemo(() => {
    if (!snapshot || runningTurnIds.size === 0) return false;
    return snapshot.items.some(
      (it) =>
        Boolean(it.turnId && runningTurnIds.has(it.turnId)) &&
        ((it.kind === 'approval' && it.decision === null && !it.cancelled) ||
          (it.kind === 'userInputRequest' &&
            !it.answers &&
            !it.skipped &&
            !it.cancelled) ||
          (it.kind === 'action' && it.state === 'awaitingApproval')),
    );
  }, [runningTurnIds, snapshot]);

  const isStreaming = React.useMemo(() => {
    if (!snapshot) return false;
    return (
      snapshot.turns.some((t) => t.status === 'running') ||
      snapshot.items.some((it) => it.kind === 'assistantMessage' && it.streaming)
    );
  }, [snapshot]);

  const effectiveProviderId = snapshot ? snapshot.activeProviderId : draftProviderId;
  const activeProvider = React.useMemo(() => {
    const exact = providers.find((p) => p.id === effectiveProviderId) ?? null;
    if (snapshot) {
      return exact ?? providers.find(isProviderConfiguredForSelector) ?? providers[0] ?? null;
    }
    if (exact && isProviderConfiguredForSelector(exact)) {
      return exact;
    }
    return providers.find(isProviderConfiguredForSelector) ?? exact ?? providers[0] ?? null;
  }, [effectiveProviderId, providers, snapshot]);

  const activeModelId = snapshot
    ? snapshot.activeModelId
    : draftModelId && activeProvider?.models.some((m) => m.id === draftModelId)
      ? draftModelId
      : activeProvider?.defaultModel ?? '';

  const activeModelCaps = React.useMemo(
    () =>
      activeProvider
        ? resolveModelCapabilities(
            activeProvider.protocol,
            activeModelId,
            activeProvider.capabilities,
          )
        : null,
    [activeModelId, activeProvider],
  );

  const reasoningMenuMeta = React.useMemo(
    () =>
      activeProvider && activeModelCaps
        ? getModelReasoningMenuMeta(
            activeProvider.protocol,
            activeModelId,
            activeModelCaps,
          )
        : null,
    [activeModelCaps, activeModelId, activeProvider],
  );

  const allowedReasoningOptions = React.useMemo(() => {
    if (!activeModelCaps || !activeModelCaps.supportsReasoning || !reasoningMenuMeta) {
      return [];
    }
    return reasoningMenuMeta.options;
  }, [activeModelCaps, reasoningMenuMeta]);

  const effectiveReasoningEffort = React.useMemo<ReasoningEffort>(() => {
    if (allowedReasoningOptions.some((o) => o.value === reasoningEffort)) {
      return reasoningEffort;
    }
    const compat = resolveCompatibleReasoningEffort(
      reasoningEffort,
      activeModelId,
      activeModelCaps,
    );
    if (allowedReasoningOptions.some((o) => o.value === compat)) {
      return compat;
    }
    return allowedReasoningOptions[0]?.value ?? 'auto';
  }, [activeModelCaps, activeModelId, allowedReasoningOptions, reasoningEffort]);

  const currentModelDisplay = React.useMemo(() => {
    if (!activeProvider) return '选择模型';
    const modelId = activeModelId;
    const found = activeProvider.models.find((m) => m.id === modelId);
    const label = formatModelDisplayLabel(modelId, found?.label);
    if (presentation === 'sidebar') {
      return label.length > 16 ? `${label.slice(0, 15)}…` : label;
    }
    return label.length > 26 ? `${label.slice(0, 25)}…` : label;
  }, [activeModelId, activeProvider, presentation]);

  const handleNewThread = React.useCallback(async () => {
    enterDraftSession({
      focusInput: true,
      notifyHost: true,
      resetTargetDraft: activeThreadIdRef.current === null,
    });
  }, [enterDraftSession]);

  const handleCompactThread = React.useCallback(
    async (focusNote?: string | null) => {
      if (compacting || !snapshot) return;
      if (!client.compactThread) {
        toast('当前宿主暂未启用上下文压缩', { tone: 'neutral' });
        return;
      }
      if (isStreaming || isAwaitingApproval) {
        toast('当前对话正在运行或等待审批，请完成后再压缩上下文', { tone: 'neutral' });
        return;
      }
      const targetThreadId = snapshot.id;
      setCompacting(true);
      setStatusBanner(null);
      try {
        const res = await client.compactThread({
          threadId: targetThreadId,
          focusNote: focusNote?.trim() || null,
        });
        if (activeThreadIdRef.current === targetThreadId) {
          latestSeqRef.current = Math.max(latestSeqRef.current, res.snapshot.latestSeq);
          setSnapshot(res.snapshot);
        }
        onThreadsChangedRef.current?.();
        toast(res.note, { tone: res.compactedCount > 0 ? 'positive' : 'neutral' });
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        setCompacting(false);
      }
    },
    [client, compacting, isAwaitingApproval, isStreaming, snapshot, toast],
  );

  const handleUndoAction = React.useCallback(
    async (itemId: string) => {
      if (!snapshot || !client.undoActionEdit) return;
      if (
        isStreaming ||
        isAwaitingApproval ||
        compacting ||
        undoingItemId ||
        revertingFilePath ||
        undoingTurnId
      ) {
        return;
      }
      const targetThreadId = snapshot.id;
      setUndoingItemId(itemId);
      setStatusBanner(null);
      try {
        const next = await client.undoActionEdit({
          threadId: targetThreadId,
          itemId,
        });
        if (activeThreadIdRef.current === targetThreadId) {
          latestSeqRef.current = Math.max(latestSeqRef.current, next.latestSeq);
          setSnapshot(next);
        }
        onThreadsChangedRef.current?.();
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        setUndoingItemId((cur) => (cur === itemId ? null : cur));
      }
    },
    [
      client,
      compacting,
      isAwaitingApproval,
      isStreaming,
      revertingFilePath,
      snapshot,
      undoingItemId,
      undoingTurnId,
    ],
  );

  const handleRevertFile = React.useCallback(
    async (filePath: string) => {
      if (!snapshot || !client.revertFile) return;
      if (
        isStreaming ||
        isAwaitingApproval ||
        compacting ||
        undoingItemId ||
        revertingFilePath ||
        undoingTurnId
      ) {
        return;
      }
      const targetThreadId = snapshot.id;
      setRevertingFilePath(filePath);
      setStatusBanner(null);
      try {
        const res = await client.revertFile({
          threadId: targetThreadId,
          filePath,
        });
        if (activeThreadIdRef.current === targetThreadId) {
          latestSeqRef.current = Math.max(latestSeqRef.current, res.snapshot.latestSeq);
          setSnapshot(res.snapshot);
        }
        onThreadsChangedRef.current?.();
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        setRevertingFilePath((cur) => (cur === filePath ? null : cur));
      }
    },
    [
      client,
      compacting,
      isAwaitingApproval,
      isStreaming,
      revertingFilePath,
      snapshot,
      undoingItemId,
      undoingTurnId,
    ],
  );

  const handleUndoTurnEdits = React.useCallback(
    async (turnId: string) => {
      if (!snapshot || !client.undoTurnEdits) return;
      if (
        isStreaming ||
        isAwaitingApproval ||
        compacting ||
        undoingItemId ||
        revertingFilePath ||
        undoingTurnId
      ) {
        return;
      }
      const targetThreadId = snapshot.id;
      setUndoingTurnId(turnId);
      setStatusBanner(null);
      try {
        const res = await client.undoTurnEdits({
          threadId: targetThreadId,
          turnId,
        });
        if (activeThreadIdRef.current === targetThreadId) {
          latestSeqRef.current = Math.max(latestSeqRef.current, res.snapshot.latestSeq);
          setSnapshot(res.snapshot);
        }
        onThreadsChangedRef.current?.();
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        setUndoingTurnId((cur) => (cur === turnId ? null : cur));
      }
    },
    [
      client,
      compacting,
      isAwaitingApproval,
      isStreaming,
      revertingFilePath,
      snapshot,
      undoingItemId,
      undoingTurnId,
    ],
  );

  const handleOpenFileRef = React.useCallback(
    async (relPath: string, line: number | null) => {
      if (!client.readFilePreview) return;
      const wsRoot = snapshot?.workspaceRoot?.trim() || defaultWorkspaceRoot?.trim() || null;
      setCodeApplyDraft(null);
      setChangesDrawerOpen(true);
      setChangesDrawerTab('preview');
      setFilePreviewLoading(true);
      setFilePreviewError(null);
      try {
        const res = await client.readFilePreview({
          workspaceRoot: wsRoot,
          path: relPath,
          line,
          contextLines: 22,
        });
        setFilePreview(res);
      } catch (err) {
        setFilePreview(null);
        setFilePreviewError(err instanceof Error ? err.message : String(err));
      } finally {
        setFilePreviewLoading(false);
      }
    },
    [client, defaultWorkspaceRoot, snapshot?.workspaceRoot],
  );

  const handleRequestApplyCodeBlock = React.useCallback(
    async (filePath: string, code: string) => {
      if (!client.previewFileApply) return;
      const wsRoot = snapshot?.workspaceRoot?.trim() || defaultWorkspaceRoot?.trim() || null;
      setChangesDrawerOpen(true);
      setChangesDrawerTab('preview');
      setCodeApplyDraft({
        path: filePath,
        content: code,
        preview: null,
        loading: true,
        applying: false,
        error: null,
      });
      try {
        const preview = await client.previewFileApply({
          threadId: snapshot?.id ?? null,
          workspaceRoot: wsRoot,
          path: filePath,
          content: code,
        });
        setCodeApplyDraft((cur) =>
          cur && cur.path === filePath && cur.content === code
            ? { ...cur, preview, loading: false, error: null }
            : cur,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCodeApplyDraft((cur) =>
          cur && cur.path === filePath ? { ...cur, loading: false, error: msg } : cur,
        );
      }
    },
    [client, defaultWorkspaceRoot, snapshot?.id, snapshot?.workspaceRoot],
  );

  const handleConfirmApplyCodeBlock = React.useCallback(async () => {
    if (!codeApplyDraft || !codeApplyDraft.preview || !client.applyFileContent || !snapshot) {
      return;
    }
    const targetThreadId = snapshot.id;
    const expectedSha = codeApplyDraft.preview.baseSha256;
    const targetPath = codeApplyDraft.path;
    const targetContent = codeApplyDraft.content;
    setCodeApplyDraft((cur) => (cur ? { ...cur, applying: true, error: null } : cur));
    try {
      const res = await client.applyFileContent({
        threadId: targetThreadId,
        path: targetPath,
        content: targetContent,
        expectedBaseSha256: expectedSha,
      });
      if (activeThreadIdRef.current === targetThreadId) {
        latestSeqRef.current = Math.max(latestSeqRef.current, res.snapshot.latestSeq);
        setSnapshot(res.snapshot);
      }
      setCodeApplyDraft(null);
      setChangesDrawerTab('net');
      onThreadsChangedRef.current?.();
      refreshGitAndBgRef.current();
      toast(res.detail, { tone: 'positive' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCodeApplyDraft((cur) => (cur ? { ...cur, applying: false, error: msg } : cur));
    }
  }, [client, codeApplyDraft, snapshot, toast]);

  const handlePickImages = React.useCallback(async () => {
    if (!client.pickImageFiles) return;
    if (pendingImages.length >= MAX_IMAGES_PER_TURN) {
      toast(`单轮最多附加 ${MAX_IMAGES_PER_TURN} 张图片`, { tone: 'neutral' });
      return;
    }
    try {
      const picked = await client.pickImageFiles();
      if (!picked || picked.length === 0) return;
      const remaining = MAX_IMAGES_PER_TURN - pendingImages.length;
      const accepted: PendingImageAttachment[] = [];
      for (const item of picked.slice(0, remaining)) {
        const mime = item.mimeType.trim().toLowerCase();
        if (!ALLOWED_IMAGE_MIMES.has(mime)) {
          toast(`不支持的图片格式：${item.mimeType}`, { tone: 'neutral' });
          continue;
        }
        accepted.push({
          ...item,
          mimeType: mime,
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          previewDataUrl: `data:${mime};base64,${item.base64Data}`,
        });
      }
      if (picked.length > remaining) {
        toast(`已达到单轮最多 ${MAX_IMAGES_PER_TURN} 张图片上限，超出部分已忽略`, {
          tone: 'neutral',
        });
      }
      if (accepted.length > 0) {
        setPendingImages((prev) => [...prev, ...accepted].slice(0, MAX_IMAGES_PER_TURN));
      }
    } catch (err) {
      setStatusBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [client, pendingImages.length, toast]);

  const ingestImageFiles = React.useCallback(
    async (files: File[], sourceLabel: string) => {
      if (files.length === 0) return;
      const remaining = MAX_IMAGES_PER_TURN - pendingImages.length;
      if (remaining <= 0) {
        toast(`单轮最多附加 ${MAX_IMAGES_PER_TURN} 张图片`, { tone: 'neutral' });
        return;
      }
      const added: PendingImageAttachment[] = [];
      for (const file of files.slice(0, remaining)) {
        const mime = file.type.trim().toLowerCase();
        if (!ALLOWED_IMAGE_MIMES.has(mime)) {
          toast(`不支持的图片格式：${mime || '未知'}（仅支持 PNG/JPEG/WebP/GIF）`, {
            tone: 'neutral',
          });
          continue;
        }
        if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
          toast(`图片「${file.name || sourceLabel}」超过 4 MiB 上限或为空`, {
            tone: 'neutral',
          });
          continue;
        }
        try {
          const dataUrl = await readBlobAsDataUrl(file);
          const commaIdx = dataUrl.indexOf(',');
          const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
          const ext = mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1] || 'png';
          added.push({
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: file.name || `image-${Date.now()}.${ext}`,
            mimeType: mime,
            base64Data,
            previewDataUrl: dataUrl,
          });
        } catch (err) {
          toast(err instanceof Error ? err.message : `读取${sourceLabel}失败`, {
            tone: 'neutral',
          });
        }
      }
      if (files.length > remaining) {
        toast(`已达到单轮最多 ${MAX_IMAGES_PER_TURN} 张图片上限`, { tone: 'neutral' });
      }
      if (added.length > 0) {
        setPendingImages((prev) => [...prev, ...added].slice(0, MAX_IMAGES_PER_TURN));
      }
    },
    [pendingImages.length, toast],
  );

  const appendValidatedTextInputs = React.useCallback(
    (items: TextAttachmentInput[]) => {
      if (items.length === 0) return;
      const remaining = MAX_TEXT_ATTACHMENTS_PER_TURN - pendingTextFiles.length;
      if (remaining <= 0) {
        toast(`单轮最多附加 ${MAX_TEXT_ATTACHMENTS_PER_TURN} 个文本或日志文件`, {
          tone: 'neutral',
        });
        return;
      }
      const accepted: PendingTextAttachment[] = [];
      for (const raw of items.slice(0, remaining)) {
        const cleanName = (raw.name.trim().replace(/\\/g, '/').split('/').pop() ?? '').trim();
        if (!cleanName) continue;
        if (isForbiddenTextAttachmentName(cleanName)) {
          toast(`安全拦截：禁止附加疑似密钥或敏感凭据文件「${cleanName}」`, {
            tone: 'danger',
          });
          continue;
        }
        if (raw.content.includes('\0')) {
          toast(`安全拒绝：文件「${cleanName}」包含二进制数据，仅支持纯文本与日志文件`, {
            tone: 'danger',
          });
          continue;
        }
        const normalized = raw.content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
        const byteLen = new TextEncoder().encode(normalized).length;
        if (byteLen <= 0 || byteLen > MAX_TEXT_ATTACHMENT_BYTES) {
          toast(`文本文件「${cleanName}」为空或超过 512 KiB 安全上限`, {
            tone: 'warning',
          });
          continue;
        }
        accepted.push({
          id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: cleanName,
          content: normalized,
          byteLen,
          lineCount: Math.max(1, normalized.split('\n').length),
        });
      }
      if (items.length > remaining) {
        toast(`单轮最多附加 ${MAX_TEXT_ATTACHMENTS_PER_TURN} 个文本或日志文件，超出部分已忽略`, {
          tone: 'neutral',
        });
      }
      if (accepted.length > 0) {
        setPendingTextFiles((prev) => [...prev, ...accepted].slice(0, MAX_TEXT_ATTACHMENTS_PER_TURN));
      }
    },
    [pendingTextFiles.length, toast],
  );

  const ingestTextFiles = React.useCallback(
    async (files: File[], sourceLabel: string) => {
      if (files.length === 0) return;
      const remaining = MAX_TEXT_ATTACHMENTS_PER_TURN - pendingTextFiles.length;
      if (remaining <= 0) {
        toast(`单轮最多附加 ${MAX_TEXT_ATTACHMENTS_PER_TURN} 个文本或日志文件`, {
          tone: 'neutral',
        });
        return;
      }
      const collected: TextAttachmentInput[] = [];
      for (const file of files.slice(0, remaining)) {
        const cleanName = (file.name || 'attachment.txt').trim();
        if (isForbiddenTextAttachmentName(cleanName)) {
          toast(`安全拦截：禁止附加疑似密钥或敏感凭据文件「${cleanName}」`, {
            tone: 'danger',
          });
          continue;
        }
        if (file.size <= 0 || file.size > MAX_TEXT_ATTACHMENT_BYTES) {
          toast(`文本文件「${cleanName}」为空或超过 512 KiB 上限`, {
            tone: 'warning',
          });
          continue;
        }
        try {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          if (bytes.includes(0)) {
            toast(`安全拒绝：文件「${cleanName}」包含二进制数据，仅支持纯文本与日志文件`, {
              tone: 'danger',
            });
            continue;
          }
          const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          collected.push({ name: cleanName, content: decoded });
        } catch {
          toast(`无法将「${cleanName}」按 UTF-8 纯文本读取（${sourceLabel}）`, {
            tone: 'warning',
          });
        }
      }
      if (files.length > remaining) {
        toast(`已达到单轮最多 ${MAX_TEXT_ATTACHMENTS_PER_TURN} 个文本文件上限`, {
          tone: 'neutral',
        });
      }
      appendValidatedTextInputs(collected);
    },
    [appendValidatedTextInputs, pendingTextFiles.length, toast],
  );

  const handlePickTextFiles = React.useCallback(async () => {
    if (pendingTextFiles.length >= MAX_TEXT_ATTACHMENTS_PER_TURN) {
      toast(`单轮最多附加 ${MAX_TEXT_ATTACHMENTS_PER_TURN} 个文本或日志文件`, {
        tone: 'neutral',
      });
      return;
    }
    if (client.pickTextFiles) {
      try {
        const picked = await client.pickTextFiles();
        if (picked && picked.length > 0) {
          appendValidatedTextInputs(picked);
        }
      } catch (err) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }
    hiddenTextInputRef.current?.click();
  }, [appendValidatedTextInputs, client, pendingTextFiles.length, toast]);

  const handleComposerPaste = React.useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const clipboard = e.clipboardData;
      if (!clipboard) return;
      const files: File[] = [];
      if (clipboard.items && clipboard.items.length > 0) {
        for (let i = 0; i < clipboard.items.length; i += 1) {
          const item = clipboard.items[i]!;
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) files.push(file);
          }
        }
      } else if (clipboard.files && clipboard.files.length > 0) {
        for (let i = 0; i < clipboard.files.length; i += 1) {
          const file = clipboard.files[i]!;
          if (file.type.startsWith('image/')) files.push(file);
        }
      }
      if (files.length === 0) return;
      e.preventDefault();
      void ingestImageFiles(files, '剪贴板图片');
    },
    [ingestImageFiles],
  );

  const handleComposerDragOver = React.useCallback((e: React.DragEvent<HTMLDivElement>) => {
    const dt = e.dataTransfer;
    if (!dt || !Array.from(dt.types).includes('Files')) return;
    e.preventDefault();
    dt.dropEffect = 'copy';
    setIsDraggingImages(true);
  }, []);

  const handleComposerDragLeave = React.useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDraggingImages(false);
  }, []);

  const handleComposerDrop = React.useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      setIsDraggingImages(false);
      const dt = e.dataTransfer;
      if (!dt || !dt.files || dt.files.length === 0) return;
      const allFiles = Array.from(dt.files);
      const imageFiles = allFiles.filter((f) => f.type.startsWith('image/'));
      const textFiles = allFiles.filter((f) => !f.type.startsWith('image/'));
      if (imageFiles.length === 0 && textFiles.length === 0) return;
      e.preventDefault();
      if (imageFiles.length > 0) {
        void ingestImageFiles(imageFiles, '拖拽图片');
      }
      if (textFiles.length > 0) {
        void ingestTextFiles(textFiles, '拖拽文本文件');
      }
    },
    [ingestImageFiles, ingestTextFiles],
  );

  // Slash command matching (single line starting with '/' before any space, including custom prompt presets)
  const slashMatches = React.useMemo<SlashCommandDef[]>(() => {
    if (
      view !== 'chat' ||
      slashDismissed ||
      isStreaming ||
      isAwaitingApproval ||
      compacting ||
      pendingImages.length > 0 ||
      pendingTextFiles.length > 0 ||
      !draft.startsWith('/') ||
      draft.includes('\n') ||
      draft.includes(' ')
    ) {
      return [];
    }
    const needle = draft.toLowerCase();
    const presetCommands: SlashCommandDef[] = (promptsOverview?.presets ?? []).map((p) => {
      const slug = p.isBuiltin
        ? p.id.replace(/^builtin-/, '')
        : p.name
            .trim()
            .toLowerCase()
            .replace(/\s+/g, '-');
      return {
        command: `/preset:${slug || p.id}`,
        description: `启用提示词预设「${p.name}」`,
        presetId: p.id,
        presetName: p.name,
      };
    });
    const workspaceCommands: SlashCommandDef[] = (skillsOverview?.commands ?? []).map(({ name, description }) => ({
      command: '/' + name,
      description,
      workspaceCommand: true,
    }));
    return [...SLASH_COMMANDS, ...presetCommands, ...workspaceCommands].filter((c) => {
      if (c.command === '/compact' && !client.compactThread) {
        return false;
      }
      return (
        c.command.toLowerCase().startsWith(needle) ||
        (c.presetName && needle.length > 1 && c.presetName.toLowerCase().includes(needle.slice(1)))
      );
    });
  }, [
    client.compactThread,
    compacting,
    draft,
    isAwaitingApproval,
    isStreaming,
    pendingImages.length,
    pendingTextFiles.length,
    promptsOverview?.presets,
    skillsOverview?.commands,
    slashDismissed,
    view,
  ]);

  const slashPopupOpen = slashMatches.length > 0;

  React.useEffect(() => {
    setSlashActiveIdx(0);
  }, [draft]);

  // $skill inline autocomplete matching at live cursor position
  const enabledSkillEntries = React.useMemo(
    () => (skillsOverview?.skills ?? []).filter((s) => s.enabled),
    [skillsOverview?.skills],
  );

  const skillMatch = React.useMemo(() => {
    if (
      view !== 'chat' ||
      enabledSkillEntries.length === 0 ||
      skillDismissed ||
      slashPopupOpen ||
      compacting ||
      ((isStreaming || isAwaitingApproval) && !client.enqueuePrompt)
    ) {
      return null;
    }
    const effectiveCursor =
      composerCursor !== null ? Math.max(0, Math.min(draft.length, composerCursor)) : draft.length;
    const beforeCursor = draft.slice(0, effectiveCursor);
    const match = /(?:^|\s)\$([^\s$]*)$/.exec(beforeCursor);
    if (!match) return null;
    const tokenStart = match.index + (match[0].startsWith('$') ? 0 : 1);
    const afterTail = /^[^\s$]*/.exec(draft.slice(effectiveCursor));
    const tokenEnd = effectiveCursor + (afterTail ? afterTail[0].length : 0);
    return {
      query: match[1] ?? '',
      tokenStart,
      tokenEnd,
    };
  }, [
    client.enqueuePrompt,
    compacting,
    composerCursor,
    draft,
    enabledSkillEntries.length,
    isAwaitingApproval,
    isStreaming,
    skillDismissed,
    slashPopupOpen,
    view,
  ]);

  const skillMatches = React.useMemo(() => {
    if (!skillMatch) return [];
    const q = skillMatch.query.trim().toLowerCase();
    return enabledSkillEntries
      .filter(
        (sk) =>
          !q ||
          sk.name.toLowerCase().includes(q) ||
          sk.id.toLowerCase().includes(q) ||
          sk.description.toLowerCase().includes(q),
      )
      .slice(0, 10);
  }, [enabledSkillEntries, skillMatch]);

  const skillPopupOpen = Boolean(skillMatch && skillMatches.length > 0);

  React.useEffect(() => {
    setSkillActiveIdx(0);
  }, [skillMatch?.query]);

  const selectSkillItem = React.useCallback(
    (skill: SkillEntry) => {
      if (!pinnedSkills.includes(skill.name)) {
        if (pinnedSkills.length >= 4) {
          toast('单轮最多显式直注 4 个技能规范', { tone: 'neutral' });
          return;
        }
        setPinnedSkills((prev) => [...prev, skill.name]);
      }
      if (skillMatch) {
        const nextCursor = skillMatch.tokenStart;
        setDraft((prev) => {
          const left = prev.slice(0, skillMatch.tokenStart);
          const right = prev.slice(skillMatch.tokenEnd);
          return left.endsWith(' ') && right.startsWith(' ')
            ? `${left}${right.slice(1)}`
            : `${left}${right}`;
        });
        setComposerCursor(nextCursor);
        if (typeof document !== 'undefined') {
          requestAnimationFrame(() => {
            const input = document.querySelector<HTMLTextAreaElement>(
              '[data-testid="sudex-composer-input"]',
            );
            if (input) {
              input.focus();
              input.setSelectionRange(nextCursor, nextCursor);
            }
          });
        }
      }
      setSkillDismissed(false);
    },
    [pinnedSkills, skillMatch, toast],
  );

  // @file mention matching at live cursor position (mid-sentence & in-flight Steer/FollowUp supported)
  const mentionMatch = React.useMemo(() => {
    if (
      view !== 'chat' ||
      !client.listWorkspaceFiles ||
      mentionDismissed ||
      slashPopupOpen ||
      compacting ||
      ((isStreaming || isAwaitingApproval) && !client.enqueuePrompt)
    ) {
      return null;
    }
    const effectiveCursor =
      composerCursor !== null ? Math.max(0, Math.min(draft.length, composerCursor)) : draft.length;
    const beforeCursor = draft.slice(0, effectiveCursor);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(beforeCursor);
    if (!match) return null;
    const tokenStart = match.index + (match[0].startsWith('@') ? 0 : 1);
    const afterTail = /^[^\s@]*/.exec(draft.slice(effectiveCursor));
    const tokenEnd = effectiveCursor + (afterTail ? afterTail[0].length : 0);
    return {
      query: match[1] ?? '',
      tokenStart,
      tokenEnd,
    };
  }, [
    client.enqueuePrompt,
    client.listWorkspaceFiles,
    compacting,
    composerCursor,
    draft,
    isAwaitingApproval,
    isStreaming,
    mentionDismissed,
    slashPopupOpen,
    view,
  ]);

  React.useEffect(() => {
    setMentionItems([]);
    if (!mentionMatch || !client.listWorkspaceFiles) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void client
        .listWorkspaceFiles!(mentionMatch.query, 12, scope)
        .then((files) => {
          if (!cancelled) {
            setMentionItems(files);
            setMentionActiveIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setMentionItems([]);
          }
        });
    }, 55);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, scope, mentionMatch?.query, Boolean(mentionMatch)]);

  const mentionPopupOpen = Boolean(mentionMatch && mentionItems.length > 0);

  const selectMentionFile = React.useCallback(
    (relPath: string) => {
      if (!referencedFiles.includes(relPath)) {
        if (referencedFiles.length >= MAX_REFERENCED_FILES) {
          toast(`单轮最多引用 ${MAX_REFERENCED_FILES} 个工作区文件`, { tone: 'neutral' });
          return;
        }
        setReferencedFiles((prev) => [...prev, relPath]);
      }
      if (mentionMatch) {
        const nextCursor = mentionMatch.tokenStart;
        setDraft((prev) => {
          const left = prev.slice(0, mentionMatch.tokenStart);
          const right = prev.slice(mentionMatch.tokenEnd);
          return left.endsWith(' ') && right.startsWith(' ')
            ? `${left}${right.slice(1)}`
            : `${left}${right}`;
        });
        setComposerCursor(nextCursor);
        if (typeof document !== 'undefined') {
          requestAnimationFrame(() => {
            const input = document.querySelector<HTMLTextAreaElement>(
              '[data-testid="sudex-composer-input"]',
            );
            if (input) {
              input.focus();
              input.setSelectionRange(nextCursor, nextCursor);
            }
          });
        }
      }
      setMentionItems([]);
      setMentionDismissed(false);
    },
    [mentionMatch, referencedFiles, toast],
  );

  const submitPromptRef = React.useRef<
    (
      textToSend: string,
      existingCommandId?: string,
      options?: {
        clearDraft?: boolean;
        contextLabelOverride?: string | null;
        referencedFilesOverride?: string[];
        pinnedSkillsOverride?: string[];
        attachmentsOverride?: ImageAttachmentInput[];
        textAttachmentsOverride?: TextAttachmentInput[];
        skipSlashCheck?: boolean;
        approvalModeOverride?: ApprovalMode;
      },
    ) => Promise<void>
  >(async () => {});

  const fillWorkspaceCommand = React.useCallback((command: string) => {
    setView('chat');
    setDraft(command + ' ');
    setComposerCursor(command.length + 1);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-testid="sudex-composer-input"]')?.focus());
  }, [setView]);

  const executeSlashCommand = React.useCallback(
    async (cmdOrDef: string | SlashCommandDef, argText?: string) => {
      const def: SlashCommandDef =
        typeof cmdOrDef === 'string'
          ? (slashMatches.find((m) => m.command.toLowerCase() === cmdOrDef.toLowerCase()) ?? {
              command: cmdOrDef,
              description: '',
            })
          : cmdOrDef;
      setSlashDismissed(false);
      if (def.workspaceCommand) {
        fillWorkspaceCommand(def.command);
        return;
      }
      if (def.presetId && client.setActivePromptPreset) {
        setDraft('');
        try {
          const ov = await client.setActivePromptPreset(def.presetId);
          applyPromptPresets(ov);
          toast(`已启用系统提示词预设「${def.presetName ?? def.presetId}」`, {
            tone: 'positive',
          });
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), { tone: 'danger' });
        }
        return;
      }
      if (def.command === '/review' || def.command === '/init') {
        const fullText = argText?.trim() ? `${def.command} ${argText.trim()}` : def.command;
        await submitPromptRef.current(fullText, undefined, { skipSlashCheck: true });
        return;
      }
      setDraft('');
      if (def.command === '/compact') {
        await handleCompactThread(argText ?? null);
      } else {
        await handleNewThread();
      }
    },
    [client, applyPromptPresets, fillWorkspaceCommand, handleCompactThread, handleNewThread, slashMatches, toast],
  );

  const submitPrompt = React.useCallback(
    async (
      textToSend: string,
      existingCommandId?: string,
      options?: {
        clearDraft?: boolean;
        contextLabelOverride?: string | null;
        referencedFilesOverride?: string[];
        pinnedSkillsOverride?: string[];
        attachmentsOverride?: ImageAttachmentInput[];
        textAttachmentsOverride?: TextAttachmentInput[];
        skipSlashCheck?: boolean;
        approvalModeOverride?: ApprovalMode;
      },
    ) => {
      const trimmed = textToSend.trim();
      const effectiveApprovalMode = options?.approvalModeOverride ?? approvalMode;
      const refsToSend = options?.referencedFilesOverride ?? referencedFiles;
      const skillsToSend = options?.pinnedSkillsOverride ?? pinnedSkills;
      const attachmentsToSend: ImageAttachmentInput[] =
        options?.attachmentsOverride ??
        pendingImages.map(({ name, mimeType, base64Data }) => ({
          name,
          mimeType,
          base64Data,
        }));
      const textAttachmentsToSend: TextAttachmentInput[] =
        options?.textAttachmentsOverride ??
        pendingTextFiles.map(({ name, content }) => ({ name, content }));

      if (
        !options?.skipSlashCheck &&
        attachmentsToSend.length === 0 &&
        textAttachmentsToSend.length === 0 &&
        trimmed.startsWith('/')
      ) {
        const lower = trimmed.toLowerCase();
        if (lower === '/new' || lower === '/clear') {
          await executeSlashCommand(lower);
          return;
        }
        if (lower === '/compact' || lower.startsWith('/compact ')) {
          const focusNote = trimmed.slice('/compact'.length).trim();
          await executeSlashCommand('/compact', focusNote);
          return;
        }
        if (lower.startsWith('/preset:')) {
          const matchedPreset = slashMatches.find((m) => m.command.toLowerCase() === lower);
          if (matchedPreset) {
            await executeSlashCommand(matchedPreset);
            return;
          }
        }
      }

      if (!trimmed && attachmentsToSend.length === 0 && textAttachmentsToSend.length === 0) return;
      setStatusBanner(null);

      const commandId =
        existingCommandId ??
        `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const contextLabel =
        options && 'contextLabelOverride' in options
          ? (options.contextLabelOverride ?? null)
          : contextChipActive && defaultScopeLabel
            ? defaultScopeLabel
            : null;
      const shouldClearDraft = options?.clearDraft ?? true;

      let targetThreadId = snapshot?.id ?? null;
      try {
        if (!targetThreadId) {
          const prevDraftKey = activeDraftKeyRef.current;
          let created = await client.createThread({
            scopeLabel: defaultScopeLabel || null,
            workspaceRoot: defaultWorkspaceRoot ?? undefined,
            providerId: activeProvider?.id ?? null,
            modelId: activeModelId || null,
            reasoningEffort: effectiveReasoningEffort,
            approvalMode: effectiveApprovalMode,
            fastMode,
            contextWindowOverride: draftContextWindowOverride,
            isolateWorktree: draftIsolateWorktree,
          });
          if (fastMode && !created.fastMode && client.updateThreadSettings) {
            created = await client.updateThreadSettings({
              threadId: created.id,
              fastMode: true,
            });
          }
          setDraftContextWindowOverride(null);
          setDraftIsolateWorktree(false);
          targetThreadId = created.id;
          sessionDraftsRef.current.delete(prevDraftKey);
          activeThreadIdRef.current = created.id;
          activeDraftKeyRef.current = buildSessionDraftKey(
            created.id,
            created.workspaceRoot ?? defaultWorkspaceRoot,
          );
          latestSeqRef.current = Math.max(latestSeqRef.current, created.latestSeq);
          setSnapshot(created);
          onActiveThreadChange?.(created.id);
        }

        const outcome = await client.startTurn({
          threadId: targetThreadId,
          clientCommandId: commandId,
          text: trimmed,
          contextLabel,
          reasoningEffort: effectiveReasoningEffort,
          approvalMode: effectiveApprovalMode,
          referencedFiles: refsToSend.length > 0 ? refsToSend : undefined,
          pinnedSkills: skillsToSend.length > 0 ? skillsToSend : undefined,
          attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
          textAttachments:
            textAttachmentsToSend.length > 0 ? textAttachmentsToSend : undefined,
        });

        onThreadsChangedRef.current?.();
        if (activeThreadIdRef.current !== targetThreadId) {
          return;
        }

        if (outcome.status === 'destinationConsentRequired') {
          setPendingConsent({
            providerId: outcome.providerId,
            providerName: outcome.providerName,
            endpoint: outcome.endpoint,
            queuedText: trimmed,
            queuedCommandId: commandId,
            queuedContext: contextLabel,
            queuedReferencedFiles: refsToSend,
            queuedPinnedSkills: skillsToSend,
            queuedAttachments: attachmentsToSend,
            queuedTextAttachments: textAttachmentsToSend,
          });
          return;
        }

        setPendingConsent(null);
        if (shouldClearDraft) {
          sessionDraftsRef.current.delete(activeDraftKeyRef.current);
          setDraft('');
          setComposerCursor(null);
          setReferencedFiles([]);
          setPinnedSkills([]);
          setPendingImages([]);
          setPendingTextFiles([]);
          setMentionItems([]);
        }
        setUserPausedFollow(false);
        userPausedRef.current = false;
        latestSeqRef.current = Math.max(latestSeqRef.current, outcome.snapshot.latestSeq);
        setSnapshot(outcome.snapshot);
        requestAnimationFrame(() => {
          if (activeThreadIdRef.current === targetThreadId) {
            scrollToBottomImmediate();
          }
        });
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [
      activeModelId,
      activeProvider?.id,
      approvalMode,
      client,
      contextChipActive,
      defaultScopeLabel,
      defaultWorkspaceRoot,
      draftContextWindowOverride,
      draftIsolateWorktree,
      effectiveReasoningEffort,
      executeSlashCommand,
      fastMode,
      onActiveThreadChange,
      pendingImages,
      pendingTextFiles,
      pinnedSkills,
      referencedFiles,
      scrollToBottomImmediate,
      slashMatches,
      snapshot,
    ],
  );
  submitPromptRef.current = submitPrompt;

  const handleConfirmExternalConsent = React.useCallback(async () => {
    if (!pendingConsent) return;
    try {
      const updatedProvider = await client.grantExternalDestination(
        pendingConsent.providerId,
      );
      setProviders((prev) =>
        prev.map((p) => (p.id === updatedProvider.id ? updatedProvider : p)),
      );
      const queued = pendingConsent;
      setPendingConsent(null);
      await submitPrompt(queued.queuedText, queued.queuedCommandId, {
        clearDraft: true,
        contextLabelOverride: queued.queuedContext,
        referencedFilesOverride: queued.queuedReferencedFiles,
        pinnedSkillsOverride: queued.queuedPinnedSkills,
        attachmentsOverride: queued.queuedAttachments,
        textAttachmentsOverride: queued.queuedTextAttachments,
        skipSlashCheck: true,
      });
    } catch (err) {
      setStatusBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [client, pendingConsent, submitPrompt]);

  const canInFlightEnqueue = Boolean(
    snapshot && client.enqueuePrompt && (isStreaming || isAwaitingApproval),
  );

  const handleEnqueueInFlightPrompt = React.useCallback(
    async (mode: InboxDeliveryMode) => {
      if (!snapshot || !client.enqueuePrompt) return;
      const trimmed = draft.trim();
      const attachmentsToSend: ImageAttachmentInput[] = pendingImages.map(
        ({ name, mimeType, base64Data }) => ({
          name,
          mimeType,
          base64Data,
        }),
      );
      const textAttachmentsToSend: TextAttachmentInput[] = pendingTextFiles.map(
        ({ name, content }) => ({ name, content }),
      );
      if (!trimmed && attachmentsToSend.length === 0 && textAttachmentsToSend.length === 0) return;
      const targetThreadId = snapshot.id;
      const commandId = `qcmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const refsToSend = [...referencedFiles];
      const skillsToSend = [...pinnedSkills];
      setStatusBanner(null);
      try {
        const nextSnap = await client.enqueuePrompt({
          threadId: targetThreadId,
          clientCommandId: commandId,
          mode,
          text: trimmed,
          referencedFiles: refsToSend.length > 0 ? refsToSend : undefined,
          pinnedSkills: skillsToSend.length > 0 ? skillsToSend : undefined,
          attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
          textAttachments:
            textAttachmentsToSend.length > 0 ? textAttachmentsToSend : undefined,
        });
        onThreadsChangedRef.current?.();
        if (activeThreadIdRef.current === targetThreadId) {
          sessionDraftsRef.current.delete(activeDraftKeyRef.current);
          setDraft('');
          setComposerCursor(null);
          setReferencedFiles([]);
          setPinnedSkills([]);
          setPendingImages([]);
          setPendingTextFiles([]);
          setMentionItems([]);
          latestSeqRef.current = Math.max(latestSeqRef.current, nextSnap.latestSeq);
          setSnapshot(nextSnap);
        }
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [client, draft, pendingImages, pendingTextFiles, pinnedSkills, referencedFiles, snapshot, toast],
  );

  const handleCancelQueuedItem = React.useCallback(
    async (queuedItem: QueuedPromptItem, recallToDraft: boolean) => {
      if (!snapshot || !client.cancelQueuedPrompt) return;
      const targetThreadId = snapshot.id;
      try {
        const nextSnap = await client.cancelQueuedPrompt({
          threadId: targetThreadId,
          queueId: queuedItem.id,
        });
        onThreadsChangedRef.current?.();
        if (activeThreadIdRef.current === targetThreadId) {
          latestSeqRef.current = Math.max(latestSeqRef.current, nextSnap.latestSeq);
          setSnapshot(nextSnap);
          if (recallToDraft) {
            if (queuedItem.text.trim()) {
              setDraft((prev) =>
                prev.trim() ? `${prev}\n${queuedItem.text}` : queuedItem.text,
              );
            }
            if (queuedItem.referencedFiles && queuedItem.referencedFiles.length > 0) {
              setReferencedFiles((prev) => {
                const merged = [...prev];
                for (const rf of queuedItem.referencedFiles ?? []) {
                  if (!merged.includes(rf) && merged.length < MAX_REFERENCED_FILES) {
                    merged.push(rf);
                  }
                }
                return merged;
              });
            }
            if (queuedItem.pinnedSkills && queuedItem.pinnedSkills.length > 0) {
              setPinnedSkills((prev) => {
                const merged = [...prev];
                for (const sk of queuedItem.pinnedSkills ?? []) {
                  if (!merged.includes(sk) && merged.length < 4) {
                    merged.push(sk);
                  }
                }
                return merged;
              });
            }
            if (queuedItem.attachments && queuedItem.attachments.length > 0) {
              const recovered: PendingImageAttachment[] = [];
              for (const att of queuedItem.attachments) {
                const rebuilt = reconstructImageInputFromMeta(att);
                if (rebuilt && att.previewDataUrl) {
                  recovered.push({
                    ...rebuilt,
                    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    previewDataUrl: att.previewDataUrl,
                  });
                }
              }
              if (recovered.length > 0) {
                setPendingImages((prev) =>
                  [...prev, ...recovered].slice(0, MAX_IMAGES_PER_TURN),
                );
              }
            }
            if (typeof document !== 'undefined') {
              requestAnimationFrame(() => {
                document
                  .querySelector<HTMLTextAreaElement>('[data-testid="sudex-composer-input"]')
                  ?.focus();
              });
            }
          }
        }
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [client, snapshot],
  );

  const handleForkFromTurn = React.useCallback(
    async (
      turnId: string,
      mode: ForkMode,
      seedUserMsg?: Extract<ConversationItem, { kind: 'userMessage' }> | null,
    ) => {
      if (!snapshot || !client.forkThread || forkingTurnId) return;
      setForkingTurnId(turnId);
      setStatusBanner(null);
      try {
        const beforeTurn = mode === 'retryEdit';
        const resolvedSeedUserMsg =
          seedUserMsg ??
          (beforeTurn
            ? (snapshot.items.find(
                (it): it is Extract<ConversationItem, { kind: 'userMessage' }> =>
                  it.kind === 'userMessage' && it.turnId === turnId,
              ) ?? null)
            : null);
        const forkedSnap = await client.forkThread({
          sourceThreadId: snapshot.id,
          upToTurnId: turnId,
          beforeTurn,
          mode,
        });
        let seedEntry: SessionDraftEntry | undefined;
        if (resolvedSeedUserMsg) {
          const recoveredImgs: PendingImageAttachment[] = [];
          for (const att of resolvedSeedUserMsg.attachments ?? []) {
            const rebuilt = reconstructImageInputFromMeta(att);
            if (rebuilt && att.previewDataUrl) {
              recoveredImgs.push({
                ...rebuilt,
                id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                previewDataUrl: att.previewDataUrl,
              });
            }
          }
          seedEntry = {
            text: resolvedSeedUserMsg.text,
            referencedFiles: [...(resolvedSeedUserMsg.referencedFiles ?? [])],
            pinnedSkills: [],
            pendingImages: recoveredImgs,
          };
        }
        activeThreadIdRef.current = forkedSnap.id;
        latestSeqRef.current = Math.max(latestSeqRef.current, forkedSnap.latestSeq);
        switchSessionDraftKey(
          buildSessionDraftKey(
            forkedSnap.id,
            forkedSnap.workspaceRoot ?? defaultWorkspaceRoot,
          ),
          seedEntry ? { seed: seedEntry } : undefined,
        );
        setSnapshot(forkedSnap);
        setDraftProviderId(forkedSnap.activeProviderId);
        setDraftModelId(forkedSnap.activeModelId);
        setPendingConsent(null);
        setUserPausedFollow(false);
        userPausedRef.current = false;
        onThreadsChangedRef.current?.();
        onActiveThreadChange?.(forkedSnap.id);
        if (typeof document !== 'undefined') {
          requestAnimationFrame(() => {
            document
              .querySelector<HTMLTextAreaElement>('[data-testid="sudex-composer-input"]')
              ?.focus();
          });
        }
      } catch (err) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setForkingTurnId(null);
      }
    },
    [
      client,
      defaultWorkspaceRoot,
      forkingTurnId,
      onActiveThreadChange,
      snapshot,
      switchSessionDraftKey,
    ],
  );

  const handleInterrupt = React.useCallback(async () => {
    if (!snapshot) return;
    const targetThreadId = snapshot.id;
    try {
      const next = await client.interruptTurn(targetThreadId);
      if (activeThreadIdRef.current !== targetThreadId) {
        return;
      }
      latestSeqRef.current = Math.max(latestSeqRef.current, next.latestSeq);
      setSnapshot(next);
    } catch (err) {
      if (activeThreadIdRef.current === targetThreadId) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }, [client, snapshot]);

  const handleRespondApproval = React.useCallback(
    async (approvalId: string, decision: ApprovalChoice, planDigest: string) => {
      if (!snapshot || approvingLockRef.current !== null) return;
      approvingLockRef.current = approvalId;
      const targetThreadId = snapshot.id;
      setApprovingId(approvalId);
      setStatusBanner(null);
      try {
        if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        const next = await client.respondApproval({
          threadId: targetThreadId,
          approvalId,
          decision,
          expectedPlanDigest: planDigest,
        });
        if (activeThreadIdRef.current === targetThreadId) {
          if (next.latestSeq >= latestSeqRef.current) {
            latestSeqRef.current = next.latestSeq;
            setSnapshot(next);
          }
        }
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        approvingLockRef.current = null;
        setApprovingId((cur) => (cur === approvalId ? null : cur));
      }
    },
    [client, snapshot],
  );

  const handleRespondUserInput = React.useCallback(
    async (requestId: string, answers: UserQuestionAnswer[], skipped: boolean) => {
      if (!snapshot || !client.respondUserInput || approvingLockRef.current !== null) return;
      approvingLockRef.current = requestId;
      const targetThreadId = snapshot.id;
      setApprovingId(requestId);
      setStatusBanner(null);
      try {
        if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        const next = await client.respondUserInput({
          threadId: targetThreadId,
          requestId,
          answers,
          skipped,
        });
        if (activeThreadIdRef.current === targetThreadId) {
          if (next.latestSeq >= latestSeqRef.current) {
            latestSeqRef.current = next.latestSeq;
            setSnapshot(next);
          }
        }
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        approvingLockRef.current = null;
        setApprovingId((cur) => (cur === requestId ? null : cur));
      }
    },
    [client, snapshot],
  );

  const handleSelectModel = React.useCallback(
    async (providerId: string, modelId: string) => {
      setModelPopoverOpen(false);
      const nextProv = providers.find((p) => p.id === providerId) ?? null;
      const nextCaps = nextProv
        ? resolveModelCapabilities(nextProv.protocol, modelId, nextProv.capabilities)
        : null;
      const reconciledEffort =
        reasoningEffort !== 'auto'
          ? resolveCompatibleReasoningEffort(reasoningEffort, modelId, nextCaps)
          : 'auto';
      if (reconciledEffort !== reasoningEffort) {
        setReasoningEffort(reconciledEffort);
      }

      if (!snapshot) {
        setDraftProviderId(providerId);
        setDraftModelId(modelId);
        setPendingConsent(null);
        return;
      }
      const targetThreadId = snapshot.id;
      try {
        const res = await client.selectModel({
          threadId: targetThreadId,
          providerId,
          modelId,
        });
        let latestSnap = res.snapshot;
        if (reconciledEffort !== reasoningEffort && client.updateThreadSettings) {
          latestSnap = await client.updateThreadSettings({
            threadId: targetThreadId,
            reasoningEffort: reconciledEffort,
          });
        }
        onThreadsChangedRef.current?.();
        if (activeThreadIdRef.current !== targetThreadId) {
          return;
        }
        latestSeqRef.current = Math.max(latestSeqRef.current, latestSnap.latestSeq);
        setSnapshot(latestSnap);
        setPendingConsent(null);
      } catch (err) {
        if (activeThreadIdRef.current === targetThreadId) {
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [client, providers, reasoningEffort, snapshot],
  );

  const handleSelectReasoningEffort = React.useCallback(
    async (nextEffort: ReasoningEffort, opts?: { keepOpen?: boolean }) => {
      if (!opts?.keepOpen) {
        setReasoningPopoverOpen(false);
      }
      const prevEffort = reasoningEffort;
      setReasoningEffort(nextEffort);
      if (snapshot && client.updateThreadSettings) {
        try {
          const updated = await client.updateThreadSettings({
            threadId: snapshot.id,
            reasoningEffort: nextEffort,
          });
          if (activeThreadIdRef.current === snapshot.id) {
            latestSeqRef.current = Math.max(latestSeqRef.current, updated.latestSeq);
            setSnapshot(updated);
          }
        } catch (err) {
          setReasoningEffort(prevEffort);
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [client, reasoningEffort, snapshot],
  );

  const handleToggleFastMode = React.useCallback(async () => {
    const prevFast = fastMode;
    const nextFast = !prevFast;
    setFastMode(nextFast);
    if (snapshot && client.updateThreadSettings) {
      try {
        const updated = await client.updateThreadSettings({
          threadId: snapshot.id,
          fastMode: nextFast,
        });
        if (activeThreadIdRef.current === snapshot.id) {
          latestSeqRef.current = Math.max(latestSeqRef.current, updated.latestSeq);
          setSnapshot(updated);
        }
      } catch (err) {
        setFastMode(prevFast);
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }, [client, fastMode, snapshot]);

  const handleSelectApprovalMode = React.useCallback(
    async (nextMode: ApprovalMode, _options?: { silentToast?: boolean }) => {
      setApprovalPopoverOpen(false);
      const prevMode = approvalMode;
      setApprovalMode(nextMode);
      if (snapshot && client.updateThreadSettings) {
        try {
          const updated = await client.updateThreadSettings({
            threadId: snapshot.id,
            approvalMode: nextMode,
          });
          if (activeThreadIdRef.current === snapshot.id) {
            latestSeqRef.current = Math.max(latestSeqRef.current, updated.latestSeq);
            setSnapshot(updated);
          }
        } catch (err) {
          setApprovalMode(prevMode);
          setStatusBanner({
            tone: 'danger',
            text: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    [approvalMode, client, snapshot],
  );

  const canConfigureThreadContextWindow =
    !snapshot || (snapshot.items.length === 0 && snapshot.turns.length === 0);

  const effectiveContextWindowOverride = snapshot
    ? (snapshot.contextWindowOverride ?? null)
    : draftContextWindowOverride;

  const handleChangeThreadContextWindow = React.useCallback(
    async (nextOverride: number | null) => {
      const clamped =
        nextOverride && Number.isFinite(nextOverride) && nextOverride > 0
          ? Math.min(4_000_000, Math.max(4_096, Math.round(nextOverride)))
          : null;
      setCustomContextInput(clamped ? formatContextWindowShort(clamped) : '');
      if (!snapshot) {
        setDraftContextWindowOverride(clamped);
        return;
      }
      if (!canConfigureThreadContextWindow || !client.updateThreadSettings) {
        return;
      }
      try {
        const updated = await client.updateThreadSettings({
          threadId: snapshot.id,
          contextWindowOverride: clamped,
          clearContextWindowOverride: clamped === null,
        });
        if (activeThreadIdRef.current === snapshot.id) {
          latestSeqRef.current = Math.max(latestSeqRef.current, updated.latestSeq);
          setSnapshot(updated);
        }
      } catch (err) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [canConfigureThreadContextWindow, client, snapshot],
  );

  React.useEffect(() => {
    setCustomContextInput(
      effectiveContextWindowOverride
        ? formatContextWindowShort(effectiveContextWindowOverride)
        : '',
    );
  }, [effectiveContextWindowOverride, snapshot?.id]);

  const supportsApprovalModeToggle =
    allowApprovalModeToggle ?? presentation === 'workspace';

  const effectiveSliderTier = React.useMemo<Exclude<ReasoningEffort, 'auto'>>(() => {
    const candidate =
      effectiveReasoningEffort === 'auto'
        ? (reasoningMenuMeta?.defaultSliderValue ?? 'medium')
        : effectiveReasoningEffort;
    return candidate === 'auto' ? 'medium' : candidate;
  }, [effectiveReasoningEffort, reasoningMenuMeta?.defaultSliderValue]);

  const reasoningButtonLabel = React.useMemo(() => {
    const fromMeta = allowedReasoningOptions.find((o) => o.value === effectiveReasoningEffort);
    if (fromMeta) {
      return presentation === 'sidebar' ? fromMeta.shortLabel : fromMeta.shortLabel;
    }
    const found = REASONING_EFFORT_OPTIONS.find((o) => o.value === effectiveReasoningEffort);
    if (!found) return '自动';
    return presentation === 'sidebar' ? found.shortLabel : found.label;
  }, [allowedReasoningOptions, effectiveReasoningEffort, presentation]);

  const approvalButtonLabel = React.useMemo(() => {
    const found = APPROVAL_MODE_OPTIONS.find((o) => o.value === approvalMode);
    if (!found) return '请求批准';
    return presentation === 'sidebar' ? found.shortLabel : found.buttonLabel;
  }, [approvalMode, presentation]);

  const turnDurationSecMap = React.useMemo(() => {
    const map = new Map<string, number>();
    if (!snapshot) return map;
    for (const t of snapshot.turns) {
      if (t.startedAt && t.finishedAt && t.finishedAt >= t.startedAt) {
        map.set(t.id, Math.max(1, Math.round((t.finishedAt - t.startedAt) / 1000)));
      }
    }
    return map;
  }, [snapshot]);

  const failedTurnIds = React.useMemo(() => {
    const set = new Set<string>();
    if (!snapshot) return set;
    for (const turn of snapshot.turns) {
      if (turn.status === 'failed') {
        set.add(turn.id);
      }
    }
    return set;
  }, [snapshot]);

  const failedTurnRetryMap = React.useMemo(() => {
    const map = new Map<string, FailedTurnRetryInfo>();
    if (!snapshot) return map;
    for (let idx = 0; idx < snapshot.turns.length; idx += 1) {
      const turn = snapshot.turns[idx]!;
      if (turn.status !== 'failed') continue;
      const hasNewerNonFailedTurn = snapshot.turns
        .slice(idx + 1)
        .some((later) => later.status !== 'failed');
      let matchedUserMsg: Extract<ConversationItem, { kind: 'userMessage' }> | null = null;
      for (const it of snapshot.items) {
        if (
          it.kind === 'userMessage' &&
          it.turnId === turn.id &&
          (it.text.trim().length > 0 || (it.attachments?.length ?? 0) > 0)
        ) {
          matchedUserMsg = it;
        }
      }
      if (matchedUserMsg) {
        const recoveredAttachments: ImageAttachmentInput[] = [];
        let missingAttachmentsCount = 0;
        for (const att of matchedUserMsg.attachments ?? []) {
          const rebuilt = reconstructImageInputFromMeta(att);
          if (rebuilt) {
            recoveredAttachments.push(rebuilt);
          } else {
            missingAttachmentsCount += 1;
          }
        }
        map.set(turn.id, {
          promptText: matchedUserMsg.text,
          contextLabel: matchedUserMsg.contextLabel ?? null,
          referencedFiles: matchedUserMsg.referencedFiles ?? [],
          attachments: recoveredAttachments,
          missingAttachmentsCount,
          providerId: turn.providerId,
          canShowRetry: !hasNewerNonFailedTurn,
        });
      }
    }
    return map;
  }, [snapshot]);

  const handleOpenSettingsForProvider = React.useCallback(
    async (providerId?: string | null, initialTab: SettingsTabKey = 'models') => {
      pendingSettingsProviderIdRef.current = providerId ?? null;
    setSettingsTab(
      initialTab === 'models' ||
        initialTab === 'general' ||
        initialTab === 'appearance' ||
        initialTab === 'shortcuts' ||
        hasExtensionsTabs
        ? initialTab
        : 'models',
    );
      if (viewRef.current === 'settings') {
        const capturedEpoch = ++settingsDraftEpochRef.current;
        const fresh = (await refreshProvidersFromHost()) ?? providersRef.current;
        if (settingsDraftEpochRef.current !== capturedEpoch) {
          return;
        }
        const target =
          (providerId ? fresh.find((p) => p.id === providerId) : null) ??
          fresh.find((p) => p.id === snapshot?.activeProviderId) ??
          fresh[0] ??
          null;
        if (target) {
          syncSettingsDraftFromProvider(target);
        }
        if (hasExtensionsTabs) {
          void refreshAllExtensions();
        }
        return;
      }
      setView('settings');
    },
    [
      hasExtensionsTabs,
      refreshAllExtensions,
      refreshProvidersFromHost,
      setView,
      snapshot?.activeProviderId,
      syncSettingsDraftFromProvider,
    ],
  );

  const handleConfirmPlanAndExecute = React.useCallback(async () => {
    if (isStreaming || isAwaitingApproval || compacting) return;
    const nextMode: ApprovalMode = 'confirmWrites';
    setApprovalMode(nextMode);
    if (snapshot && client.updateThreadSettings) {
      try {
        const updated = await client.updateThreadSettings({
          threadId: snapshot.id,
          approvalMode: nextMode,
        });
        if (activeThreadIdRef.current === snapshot.id) {
          latestSeqRef.current = Math.max(latestSeqRef.current, updated.latestSeq);
          setSnapshot(updated);
        }
      } catch (err) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }
    const customPrompt = draft.trim();
    await submitPrompt(
      customPrompt || '请按上述规划方案开始逐步执行。',
      undefined,
      {
        clearDraft: Boolean(customPrompt),
        skipSlashCheck: true,
        approvalModeOverride: nextMode,
      },
    );
  }, [
    client,
    compacting,
    draft,
    isAwaitingApproval,
    isStreaming,
    snapshot,
    submitPrompt,
  ]);

  const handleContinueBudgetTurn = React.useCallback(async () => {
    if (isStreaming || isAwaitingApproval || compacting) return;
    await submitPrompt('请继续执行剩余步骤。', undefined, {
      clearDraft: false,
      skipSlashCheck: true,
    });
  }, [compacting, isAwaitingApproval, isStreaming, submitPrompt]);
  const handleRetryFailedTurn = React.useCallback(
    async (retryInfo: FailedTurnRetryInfo) => {
      if (isStreaming || isAwaitingApproval || compacting) return;
      if (retryInfo.missingAttachmentsCount > 0) {
        if (!retryInfo.promptText.trim() && retryInfo.attachments.length === 0) {
          toast('原失败轮次的图片附件已从本地缺失，请重新附加图片后再发送', {
            tone: 'neutral',
          });
          return;
        }
        toast(
          `原轮次有 ${retryInfo.missingAttachmentsCount} 张图片附件已缺失，已使用其余内容重试`,
          { tone: 'neutral' },
        );
      }
      await submitPrompt(retryInfo.promptText, undefined, {
        clearDraft: false,
        contextLabelOverride: retryInfo.contextLabel,
        referencedFilesOverride: retryInfo.referencedFiles,
        attachmentsOverride: retryInfo.attachments,
        skipSlashCheck: true,
      });
    },
    [compacting, isAwaitingApproval, isStreaming, submitPrompt, toast],
  );

  const groupedModelSections = React.useMemo(() => {
    return providers
      .filter((p) => isProviderConfiguredForSelector(p))
      .map((p) => ({
        providerId: p.id,
        groupTitle: formatProviderGroupHeader(p.name),
        providerName: p.name,
        protocol: p.protocol,
        capabilities: p.capabilities,
        models: p.models.map((m) => ({
          id: m.id,
          displayLabel: formatModelDisplayLabel(m.id, m.label),
          isCurrent: activeProvider?.id === p.id && activeModelId === m.id,
        })),
      }));
  }, [activeModelId, activeProvider?.id, providers]);

  const handleTranscriptScroll = React.useCallback(() => {
    if (programmaticScrollRef.current) return;
    const el = transcriptRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 24) {
      if (userPausedRef.current) {
        userPausedRef.current = false;
        setUserPausedFollow(false);
      }
      return;
    }
    const distanceFromBottom = maxScroll - el.scrollTop;
    if (distanceFromBottom > 40) {
      if (!userPausedRef.current) {
        userPausedRef.current = true;
        setUserPausedFollow(true);
      }
    } else if (distanceFromBottom <= 8 && userPausedRef.current) {
      userPausedRef.current = false;
      setUserPausedFollow(false);
    }
  }, []);

  React.useEffect(() => {
    if (!userPausedFollow || view !== 'chat') return;
    const el = transcriptRef.current;
    if (!el) return;
    const checkOverflow = () => {
      if (el.scrollHeight - el.clientHeight <= 24 && userPausedRef.current) {
        userPausedRef.current = false;
        setUserPausedFollow(false);
      }
    };
    const frame = requestAnimationFrame(checkOverflow);
    return () => cancelAnimationFrame(frame);
  }, [snapshot?.id, snapshot?.items.length, userPausedFollow, view]);

  const handleResumeFollow = React.useCallback(() => {
    userPausedRef.current = false;
    setUserPausedFollow(false);
    scrollToBottomImmediate();
  }, [scrollToBottomImmediate]);

  const canSendDraft = Boolean(
    draft.trim() || pendingImages.length > 0 || pendingTextFiles.length > 0,
  );

  const handleComposerKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const legacyKeyCode = (e.nativeEvent as KeyboardEvent & { keyCode?: number }).keyCode;
      if (
        isImeComposing({
          isComposing: e.nativeEvent.isComposing,
          keyCode: legacyKeyCode,
          composingTracked: composingRef.current,
        })
      ) {
        return;
      }

      if (slashPopupOpen) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSlashActiveIdx((idx) => (idx + 1) % slashMatches.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSlashActiveIdx((idx) => (idx - 1 + slashMatches.length) % slashMatches.length);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setSlashDismissed(true);
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          const chosen = slashMatches[Math.min(slashActiveIdx, slashMatches.length - 1)];
          if (chosen) {
            if (
              chosen.command === '/compact' ||
              chosen.command === '/review' ||
              chosen.command === '/init'
            ) {
              setDraft(`${chosen.command} `);
              setComposerCursor(chosen.command.length + 1);
            } else {
              void executeSlashCommand(chosen);
            }
          }
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault();
          e.stopPropagation();
          suppressNextNewlineRef.current = true;
          window.setTimeout(() => {
            suppressNextNewlineRef.current = false;
          }, 120);
          const chosen = slashMatches[Math.min(slashActiveIdx, slashMatches.length - 1)];
          if (chosen) {
            void executeSlashCommand(chosen);
          }
          return;
        }
      }

      if (skillPopupOpen) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSkillActiveIdx((idx) => (idx + 1) % skillMatches.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSkillActiveIdx((idx) => (idx - 1 + skillMatches.length) % skillMatches.length);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setSkillDismissed(true);
          return;
        }
        if (
          (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) ||
          e.key === 'Tab'
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Enter') {
            suppressNextNewlineRef.current = true;
            window.setTimeout(() => {
              suppressNextNewlineRef.current = false;
            }, 120);
          }
          const chosen = skillMatches[Math.min(skillActiveIdx, skillMatches.length - 1)];
          if (chosen) {
            selectSkillItem(chosen);
          }
          return;
        }
      }

      if (mentionPopupOpen) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setMentionActiveIdx((idx) => (idx + 1) % mentionItems.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setMentionActiveIdx((idx) => (idx - 1 + mentionItems.length) % mentionItems.length);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setMentionDismissed(true);
          return;
        }
        if (
          (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) ||
          e.key === 'Tab'
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Enter') {
            suppressNextNewlineRef.current = true;
            window.setTimeout(() => {
              suppressNextNewlineRef.current = false;
            }, 120);
          }
          const chosen = mentionItems[Math.min(mentionActiveIdx, mentionItems.length - 1)];
          if (chosen) {
            selectMentionFile(chosen);
          }
          return;
        }
      }

      if (
        e.key === 'Tab' &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.nativeEvent.isComposing &&
        supportsApprovalModeToggle
      ) {
        e.preventDefault();
        const curIdx = APPROVAL_MODE_OPTIONS.findIndex((o) => o.value === approvalMode);
        const nextOpt =
          APPROVAL_MODE_OPTIONS[(curIdx + 1 + APPROVAL_MODE_OPTIONS.length) % APPROVAL_MODE_OPTIONS.length]!;
        void handleSelectApprovalMode(nextOpt.value, { silentToast: true });
        return;
      }

      if (
        e.key === 'Enter' &&
        e.altKey &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.nativeEvent.isComposing
      ) {
        e.preventDefault();
        if (canInFlightEnqueue && !compacting && canSendDraft) {
          void handleEnqueueInFlightPrompt('followUp');
        }
        return;
      }

      if (
        shouldSubmitComposerKey({
          key: e.key,
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          isComposing: e.nativeEvent.isComposing,
          keyCode: legacyKeyCode,
          composingTracked: composingRef.current,
        })
      ) {
        e.preventDefault();
        if (!isStreaming && !isAwaitingApproval && !compacting && canSendDraft) {
          void submitPrompt(draft);
        } else if (isStreaming && !isAwaitingApproval && canInFlightEnqueue && !compacting && canSendDraft) {
          void handleEnqueueInFlightPrompt('steer');
        }
      }
    },
    [
      approvalMode,
      canInFlightEnqueue,
      canSendDraft,
      compacting,
      draft,
      executeSlashCommand,
      handleEnqueueInFlightPrompt,
      handleSelectApprovalMode,
      isAwaitingApproval,
      isStreaming,
      mentionActiveIdx,
      mentionItems,
      mentionPopupOpen,
      selectMentionFile,
      selectSkillItem,
      skillActiveIdx,
      skillMatches,
      skillPopupOpen,
      slashActiveIdx,
      slashMatches,
      slashPopupOpen,
      submitPrompt,
      supportsApprovalModeToggle,
    ],
  );

  const handleOpenHistoryHit = React.useCallback(
    async (threadId: string, itemId: string | null) => {
      try {
        const opened = await client.openThread(threadId);
        activeThreadIdRef.current = opened.id;
        latestSeqRef.current = Math.max(latestSeqRef.current, opened.latestSeq);
        switchSessionDraftKey(
          buildSessionDraftKey(opened.id, opened.workspaceRoot ?? defaultWorkspaceRoot),
        );
        setSnapshot(opened);
        setPendingConsent(null);
        setHighlightedItemId(itemId);
        setUserPausedFollow(Boolean(itemId));
        userPausedRef.current = Boolean(itemId);
        setView('chat');
        onActiveThreadChange?.(opened.id);
        void onSelectThreadWorkspace?.(opened.workspaceRoot ?? null);
      } catch (err) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [client, onActiveThreadChange, onSelectThreadWorkspace],
  );

  const handleDeleteHistoryThread = React.useCallback(
    async (threadId: string) => {
      try {
        await client.deleteThread(threadId);
        sessionDraftsRef.current.delete(`thread:${threadId}`);
        onThreadsChanged?.();
        const ov = await client.historyOverview();
        setHistoryOverview(ov);
        if (historyQuery.trim()) {
          const sr = await client.searchHistory(historyQuery.trim(), activeWorkspaceFilter);
          setSearchResult(sr);
        }
        if (activeThreadIdRef.current === threadId) {
          const remaining = await client.listThreads();
          if (remaining.length > 0) {
            const next = await client.openThread(remaining[0].id);
            activeThreadIdRef.current = next.id;
            latestSeqRef.current = Math.max(latestSeqRef.current, next.latestSeq);
            setSnapshot(next);
            onActiveThreadChange?.(next.id);
          } else {
            activeThreadIdRef.current = null;
            setSnapshot(null);
            onActiveThreadChange?.(null);
          }
        }
      } catch (err) {
        setStatusBanner({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [
      activeWorkspaceFilter,
      client,
      defaultScopeLabel,
      historyQuery,
      onActiveThreadChange,
      onThreadsChanged,
      snapshot?.id,
    ],
  );

  const handleCopyCode = React.useCallback(
    (code: string) => {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(code);
      }
      toast('代码已复制到剪贴板', { tone: 'positive' });
    },
    [toast],
  );

  const handleCopyPlainText = React.useCallback((content: string, _label: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(content);
    }
  }, []);

  // Settings view handlers
  const selectedSavedProvider = React.useMemo(
    () =>
      isCreatingProvider
        ? null
        : providers.find((p) => p.id === selectedSettingsId) ?? null,
    [isCreatingProvider, providers, selectedSettingsId],
  );

  const handleStartCreateProvider = React.useCallback(
    (preset?: ProviderPreset) => {
      settingsDraftEpochRef.current += 1;
      const chosen = preset ?? PROVIDER_PRESETS[0]!;
      const presetCaps = chosen.capabilities ? structuredClone(chosen.capabilities) : null;
      setIsCreatingProvider(true);
      setFormName(chosen.name);
      setFormProtocol(chosen.protocol);
      setFormEndpoint(chosen.endpoint);
      setFormApiKey('');
      setFormClearKey(false);
      setFormModels(chosen.models.map((m) => ({ ...m })));
      setFormDefaultModel(chosen.defaultModel);
      setFormCapabilities(presetCaps);
      setEffortWireMapDraft(formatEffortWireMapInput(presetCaps?.compat?.effortWireMap));
      setCompatSectionOpen(hasNonDefaultCompat(presetCaps?.compat));
      setEditingModelCapId(null);
      setNewModelId('');
      setNewModelLabel('');
      setFetchedModels(null);
      setFetchedModelsUrl(null);
      setFetchedModelsFilter('');
      setSettingsFeedback(null);
    },
    [],
  );

  const ensureFormCapabilitiesBase = React.useCallback(
    (prev: ModelCapabilities | null): ModelCapabilities => ({
      supportsTools: prev?.supportsTools ?? true,
      supportsVision: prev?.supportsVision ?? false,
      supportsReasoning: prev?.supportsReasoning ?? false,
      contextWindow: prev?.contextWindow ?? 128_000,
      perModel: prev?.perModel ? { ...prev.perModel } : undefined,
      compat: prev?.compat ? { ...prev.compat } : undefined,
    }),
    [],
  );

  const updateFormCompat = React.useCallback(
    (updater: (cur: ProviderCompatConfig) => ProviderCompatConfig) => {
      settingsDraftEpochRef.current += 1;
      setFormCapabilities((prev) => {
        const base = ensureFormCapabilitiesBase(prev);
        const nextCompat = updater(base.compat ?? {});
        return {
          ...base,
          compat: hasNonDefaultCompat(nextCompat) ? nextCompat : undefined,
        };
      });
    },
    [ensureFormCapabilitiesBase],
  );

  const updatePerModelCapability = React.useCallback(
    (modelId: string, patch: Partial<PerModelCapability> | null) => {
      settingsDraftEpochRef.current += 1;
      setFormCapabilities((prev) => {
        const base = ensureFormCapabilitiesBase(prev);
        const nextMap: Record<string, PerModelCapability> = { ...(base.perModel ?? {}) };
        if (patch === null) {
          delete nextMap[modelId];
        } else {
          nextMap[modelId] = {
            ...(nextMap[modelId] ?? {}),
            ...patch,
          };
        }
        return {
          ...base,
          perModel: Object.keys(nextMap).length > 0 ? nextMap : undefined,
        };
      });
    },
    [ensureFormCapabilitiesBase],
  );

  const endpointPreview = React.useMemo(
    () => resolveEndpointPreview(formEndpoint, formProtocol),
    [formEndpoint, formProtocol],
  );

  const filteredFetchedModels = React.useMemo(() => {
    if (!fetchedModels) return [];
    const needle = fetchedModelsFilter.trim().toLowerCase();
    if (!needle) return fetchedModels;
    return fetchedModels.filter(
      (m) =>
        m.id.toLowerCase().includes(needle) ||
        m.label.toLowerCase().includes(needle),
    );
  }, [fetchedModels, fetchedModelsFilter]);

  const handleToggleFetchedModel = React.useCallback(
    (model: ModelOption, checked: boolean) => {
      if (checked) {
        if (formModels.some((m) => m.id === model.id)) return;
        const next = [...formModels, { id: model.id, label: model.label }];
        setFormModels(next);
        if (!formDefaultModel) {
          setFormDefaultModel(model.id);
        }
      } else {
        if (formModels.length <= 1) {
          setSettingsFeedback({ tone: 'warning', text: '至少保留一个模型条目' });
          return;
        }
        const next = formModels.filter((m) => m.id !== model.id);
        setFormModels(next);
        if (formDefaultModel === model.id) {
          setFormDefaultModel(next[0]?.id ?? '');
        }
      }
    },
    [formDefaultModel, formModels],
  );

  const handleFetchProviderModels = React.useCallback(async () => {
    if (!client.fetchProviderModels) return;
    setFetchingModels(true);
    setSettingsFeedback(null);
    try {
      const res = await client.fetchProviderModels({
        providerId: isCreatingProvider ? null : selectedSettingsId,
        protocol: formProtocol,
        endpoint: formEndpoint,
        apiKey: formApiKey.trim() ? formApiKey.trim() : null,
        clearApiKey: formClearKey,
      });
      setFetchedModels(res.models);
      setFetchedModelsUrl(res.resolvedUrl);
      setFetchedModelsFilter('');
      if (res.modelCapabilities && Object.keys(res.modelCapabilities).length > 0) {
        const fetchedCapsMap: Record<string, PerModelCapability> = res.modelCapabilities;
        setFormCapabilities((prev) => ({
          supportsTools: prev?.supportsTools ?? true,
          supportsVision: prev?.supportsVision ?? false,
          supportsReasoning:
            prev?.supportsReasoning ??
            Object.values(fetchedCapsMap).some((c) => Boolean(c.supportsReasoning)),
          contextWindow: prev?.contextWindow ?? 128_000,
          perModel: {
            ...(prev?.perModel ?? {}),
            ...fetchedCapsMap,
          },
        }));
      }
      setSettingsFeedback({
        tone: 'positive',
        text: res.message ?? `已拉取 ${res.models.length} 个模型`,
      });
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFetchingModels(false);
    }
  }, [
    client,
    formApiKey,
    formClearKey,
    formEndpoint,
    formProtocol,
    isCreatingProvider,
    selectedSettingsId,
  ]);

  const handleImportCodexConfig = React.useCallback(async () => {
    if (!client.importCodexConfig) return;
    setImportingCodex(true);
    setSettingsFeedback(null);
    try {
      const res = await client.importCodexConfig();
      const nextList = await client.listProviders();
      setProviders(nextList);
      const preferred =
        (res.activeProviderId
          ? nextList.find((p) => p.id === res.activeProviderId)
          : null) ??
        (res.importedProviderIds[0]
          ? nextList.find((p) => p.id === res.importedProviderIds[0])
          : null);
      if (preferred) {
        syncSettingsDraftFromProvider(preferred);
        if (snapshot && !isStreaming && !isAwaitingApproval) {
          const targetModelId =
            res.activeModelId && preferred.models.some((m) => m.id === res.activeModelId)
              ? res.activeModelId
              : preferred.defaultModel;
          const nextEffort = res.reasoningEffort ?? undefined;
          if (nextEffort) {
            setReasoningEffort(nextEffort);
          }
          try {
            const switched = await client.selectModel({
              threadId: snapshot.id,
              providerId: preferred.id,
              modelId: targetModelId,
              reasoningEffort: nextEffort,
            });
            if (activeThreadIdRef.current === snapshot.id) {
              latestSeqRef.current = Math.max(
                latestSeqRef.current,
                switched.snapshot.latestSeq,
              );
              setSnapshot(switched.snapshot);
            }
            onThreadsChangedRef.current?.();
          } catch {
            // Keep imported provider ready in list even if thread switch is busy
          }
        }
      } else if (res.reasoningEffort && snapshot && client.updateThreadSettings) {
        setReasoningEffort(res.reasoningEffort);
        void client.updateThreadSettings({
          threadId: snapshot.id,
          reasoningEffort: res.reasoningEffort,
        });
      }
      setSettingsFeedback({
        tone: 'positive',
        text: res.message,
      });
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImportingCodex(false);
    }
  }, [client, isAwaitingApproval, isStreaming, snapshot, syncSettingsDraftFromProvider]);

  const handleAddModelOption = React.useCallback(() => {
    const id = newModelId.trim();
    if (!id) return;
    const label = newModelLabel.trim() || id;
    if (formModels.some((m) => m.id === id)) {
      setSettingsFeedback({ tone: 'warning', text: `模型 ${id} 已存在` });
      return;
    }
    const next = [...formModels, { id, label }];
    setFormModels(next);
    if (!formDefaultModel) {
      setFormDefaultModel(id);
    }
    setNewModelId('');
    setNewModelLabel('');
  }, [formDefaultModel, formModels, newModelId, newModelLabel]);

  const handleRemoveModelOption = React.useCallback(
    (id: string) => {
      if (formModels.length <= 1) {
        setSettingsFeedback({ tone: 'warning', text: '至少保留一个模型条目' });
        return;
      }
      const next = formModels.filter((m) => m.id !== id);
      setFormModels(next);
      if (formDefaultModel === id) {
        setFormDefaultModel(next[0]?.id ?? '');
      }
    },
    [formDefaultModel, formModels],
  );

  const handleSaveProvider = React.useCallback(async () => {
    setSavingProvider(true);
    setSettingsFeedback(null);
    const activeWasUnconfigured = Boolean(
      activeProvider && !activeProvider.isLocalLoopback && !activeProvider.hasApiKey,
    );
    try {
      const saved = await client.saveProvider({
        id: isCreatingProvider ? null : selectedSettingsId,
        name: formName,
        protocol: formProtocol,
        endpoint: formEndpoint,
        apiKey: formApiKey.trim() ? formApiKey.trim() : null,
        clearApiKey: formClearKey,
        models: formModels,
        defaultModel: formDefaultModel,
        capabilities: formCapabilities,
      });
      const nextList = await client.listProviders();
      setProviders(nextList);
      syncSettingsDraftFromProvider(saved);
      if (!snapshot && (saved.hasApiKey || saved.isLocalLoopback)) {
        if (activeWasUnconfigured || draftProviderId === saved.id) {
          setDraftProviderId(saved.id);
          setDraftModelId(saved.defaultModel);
        }
      }
      if (
        snapshot &&
        !isStreaming &&
        !isAwaitingApproval &&
        (saved.hasApiKey || saved.isLocalLoopback) &&
        (activeWasUnconfigured || snapshot.activeProviderId === saved.id)
      ) {
        const nextModelId =
          snapshot.activeProviderId === saved.id &&
          saved.models.some((m) => m.id === snapshot.activeModelId)
            ? snapshot.activeModelId
            : saved.defaultModel;
        if (
          snapshot.activeProviderId !== saved.id ||
          snapshot.activeModelId !== nextModelId
        ) {
          try {
            const switched = await client.selectModel({
              threadId: snapshot.id,
              providerId: saved.id,
              modelId: nextModelId,
            });
            if (activeThreadIdRef.current === snapshot.id) {
              latestSeqRef.current = Math.max(
                latestSeqRef.current,
                switched.snapshot.latestSeq,
              );
              setSnapshot(switched.snapshot);
            }
            onThreadsChangedRef.current?.();
          } catch {
            // Non-fatal
          }
        }
      }
      setSettingsFeedback({
        tone: 'positive',
        text: `已保存服务商「${saved.name}」配置`,
      });
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSavingProvider(false);
    }
  }, [
    activeProvider,
    client,
    draftProviderId,
    formApiKey,
    formCapabilities,
    formClearKey,
    formDefaultModel,
    formEndpoint,
    formModels,
    formName,
    formProtocol,
    isAwaitingApproval,
    isCreatingProvider,
    isStreaming,
    selectedSettingsId,
    snapshot,
    syncSettingsDraftFromProvider,
  ]);

  const handleTestProvider = React.useCallback(async () => {
    setTestingProvider(true);
    setSettingsFeedback(null);
    try {
      let res;
      if (client.testProviderDraft) {
        res = await client.testProviderDraft({
          providerId: isCreatingProvider ? null : selectedSettingsId,
          protocol: formProtocol,
          endpoint: formEndpoint,
          apiKey: formApiKey.trim() ? formApiKey.trim() : null,
          clearApiKey: formClearKey,
          modelId: formDefaultModel || formModels[0]?.id || null,
        });
      } else {
        if (isCreatingProvider) {
          const msg = '当前宿主未启用草稿直测，请先保存新增服务商后再执行连接测试';
          setSettingsFeedback({
            tone: 'info',
            text: msg,
          });
          return;
        }
        res = await client.testProvider(selectedSettingsId);
      }
      const nextList = await client.listProviders();
      setProviders(nextList);
      setSettingsFeedback({
        tone: res.ok ? 'positive' : 'danger',
        text: res.message,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setSettingsFeedback({
        tone: 'danger',
        text: errMsg,
      });
    } finally {
      setTestingProvider(false);
    }
  }, [
    client,
    formApiKey,
    formClearKey,
    formDefaultModel,
    formEndpoint,
    formModels,
    formProtocol,
    isCreatingProvider,
    selectedSettingsId,
  ]);

  const handleDeleteCurrentProvider = React.useCallback(async () => {
    if (isCreatingProvider || providers.length <= 1) return;
    const removedId = selectedSettingsId;
    try {
      await client.deleteProvider(removedId);
      const nextList = await client.listProviders();
      setProviders(nextList);
      if (nextList.length > 0) {
        syncSettingsDraftFromProvider(nextList[0]);
      }
      if (
        snapshot &&
        (snapshot.activeProviderId === removedId ||
          snapshot.pendingModelSwitch?.providerId === removedId)
      ) {
        const refreshedSnap = await client.openThread(snapshot.id);
        if (activeThreadIdRef.current === snapshot.id) {
          latestSeqRef.current = Math.max(latestSeqRef.current, refreshedSnap.latestSeq);
          setSnapshot(refreshedSnap);
        }
      }
      onThreadsChangedRef.current?.();
    } catch (err) {
      setSettingsFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [
    client,
    isCreatingProvider,
    providers.length,
    selectedSettingsId,
    snapshot,
    syncSettingsDraftFromProvider,
  ]);

  const needsApiKeySetup = Boolean(
    activeProvider && !activeProvider.isLocalLoopback && !activeProvider.hasApiKey,
  );

  const enabledSkillsCount = React.useMemo(
    () => (skillsOverview?.skills ?? []).filter((s) => s.enabled).length,
    [skillsOverview],
  );
  const enabledMcpCount = React.useMemo(
    () => mcpServers.filter((s) => s.enabled).length,
    [mcpServers],
  );

  React.useEffect(() => {
    onExtensionsSummaryChange?.({
      enabledSkillsCount,
      enabledMcpCount,
    });
  }, [enabledMcpCount, enabledSkillsCount, onExtensionsSummaryChange]);

  React.useEffect(() => {
    onExtensionsCatalogChange?.({
      mcpServers: mcpServers.map((s) => ({
        id: s.id,
        name: s.name,
        enabled: s.enabled,
      })),
      skills: (skillsOverview?.skills ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        enabled: s.enabled,
      })),
    });
  }, [mcpServers, onExtensionsCatalogChange, skillsOverview]);

  const prevViewRef = React.useRef<SuDexView>(view);
  React.useEffect(() => {
    const prev = prevViewRef.current;
    prevViewRef.current = view;
    if (view === 'customize' && prev !== 'customize') {
      if (hasExtensionsTabs) {
        void refreshAllExtensions();
      }
      return undefined;
    }
    if (view === 'settings' && prev !== 'settings') {
      let cancelled = false;
      const explicitProviderId = pendingSettingsProviderIdRef.current;
      pendingSettingsProviderIdRef.current = null;
      const capturedEpoch = settingsDraftEpochRef.current;
      void (async () => {
        const fresh = (await refreshProvidersFromHost()) ?? providersRef.current;
        if (cancelled || settingsDraftEpochRef.current !== capturedEpoch) {
          return;
        }
        const target =
          (explicitProviderId ? fresh.find((p) => p.id === explicitProviderId) : null) ??
          fresh.find((p) => p.id === snapshot?.activeProviderId) ??
          fresh[0] ??
          null;
        if (target) {
          syncSettingsDraftFromProvider(target);
        }
      })();
      if (hasExtensionsTabs) {
        void refreshAllExtensions();
      }
      return () => {
        cancelled = true;
      };
    }
    if (view === 'history' && prev !== 'history') {
      setHistoryQuery('');
      setSearchResult(null);
    }
    return undefined;
  }, [
    hasExtensionsTabs,
    refreshAllExtensions,
    refreshProvidersFromHost,
    snapshot?.activeProviderId,
    syncSettingsDraftFromProvider,
    view,
  ]);
  const activePromptName = React.useMemo(() => {
    const id = promptsOverview?.activePresetId;
    if (!id) return null;
    return promptsOverview?.presets.find((p) => p.id === id)?.name ?? null;
  }, [promptsOverview]);

  const settingsTooltip = React.useMemo(() => {
    if (!hasExtensionsTabs) return '模型与 API 设置';
    const parts: string[] = [];
    if (enabledSkillsCount > 0) parts.push(`${enabledSkillsCount} Skills`);
    if (activePromptName) parts.push(`预设: ${activePromptName}`);
    if (enabledMcpCount > 0) parts.push(`${enabledMcpCount} MCP`);
    return parts.length > 0
      ? `设置（模型 / Skills / 提示词 / MCP · ${parts.join(' · ')}）`
      : '设置（模型 / Skills / 提示词 / MCP）';
  }, [activePromptName, enabledMcpCount, enabledSkillsCount, hasExtensionsTabs]);

  const settingsMainTabItems = React.useMemo(() => {
    const items: Array<{ value: SettingsTabKey; label: string; count?: number }> = [
      { value: 'models', label: '模型与 API' },
      { value: 'appearance', label: '外观与主题' },
    ];
    if (client.listSkills) {
      items.push({
        value: 'skills',
        label: 'Skills',
        count: enabledSkillsCount > 0 ? enabledSkillsCount : undefined,
      });
    }
    if (client.listPrompts) {
      items.push({ value: 'prompts', label: '提示词' });
    }
    if (client.listMcpServers) {
      items.push({
        value: 'mcp',
        label: 'MCP 工具',
        count: enabledMcpCount > 0 ? enabledMcpCount : undefined,
      });
    }
    return items;
  }, [
    client.listMcpServers,
    client.listPrompts,
    client.listSkills,
    enabledMcpCount,
    enabledSkillsCount,
  ]);

  const netFileDiffs = snapshot?.netFileDiffs ?? [];

  const threadDiffActions = React.useMemo(
    () =>
      (snapshot?.items ?? []).filter(
        (it): it is Extract<ConversationItem, { kind: 'action' }> =>
          it.kind === 'action' &&
          it.state === 'succeeded' &&
          !it.undone &&
          it.toolName !== 'command_run' &&
          Boolean(it.diffPreview && it.diffPreview.trim()) &&
          !it.diffPreview!.trimStart().startsWith('# cwd:'),
      ),
    [snapshot?.items],
  );

  const changesCount = netFileDiffs.length > 0 ? netFileDiffs.length : threadDiffActions.length;

  const reversibleTurnIds = React.useMemo(() => {
    const set = new Set<string>();
    for (const entry of netFileDiffs) {
      if (entry.source === 'fileEdit' && entry.canRevertFile) {
        for (const tid of entry.turnIds) {
          set.add(tid);
        }
      }
    }
    return set;
  }, [netFileDiffs]);

  const lastAssistantItemIds = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const it of snapshot?.items ?? []) {
      if (it.kind === 'assistantMessage' && it.turnId && it.text.trim()) {
        map.set(it.turnId, it.id);
      }
    }
    return new Set(map.values());
  }, [snapshot?.items]);

  const showPlanExecuteBanner = React.useMemo(() => {
    if (
      approvalMode !== 'planOnly' ||
      isStreaming ||
      isAwaitingApproval ||
      compacting ||
      !snapshot ||
      snapshot.turns.length === 0
    ) {
      return false;
    }
    const lastTurn = snapshot.turns[snapshot.turns.length - 1]!;
    if (lastTurn.status !== 'completed') return false;
    return snapshot.items.some(
      (it) =>
        it.kind === 'assistantMessage' &&
        it.turnId === lastTurn.id &&
        Boolean(it.text.trim()),
    );
  }, [approvalMode, compacting, isAwaitingApproval, isStreaming, snapshot]);

  const filteredHistoryGroups = React.useMemo(() => {
    if (!activeWorkspaceFilter) return historyOverview.groups;
    const filterKey = normalizeWorkspaceKey(activeWorkspaceFilter);
    return historyOverview.groups
      .map((g) => ({
        ...g,
        threads: g.threads.filter(
          (th) => normalizeWorkspaceKey(th.worktreeBaseRoot ?? th.workspaceRoot) === filterKey,
        ),
      }))
      .filter((g) => g.threads.length > 0);
  }, [activeWorkspaceFilter, historyOverview.groups]);

  const threadArtifacts = React.useMemo<ThreadArtifactItem[]>(() => {
    const out: ThreadArtifactItem[] = [];
    for (const it of snapshot?.items ?? []) {
      if (
        it.kind === 'action' &&
        it.state === 'succeeded' &&
        !it.undone &&
        it.toolName !== 'command_run' &&
        it.diffPreview &&
        it.diffPreview.trim() &&
        !it.diffPreview.trimStart().startsWith('# cwd:')
      ) {
        const shortFile =
          it.targetLabel.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || it.targetLabel;
        out.push({
          id: `diff-${it.id}`,
          itemId: it.id,
          label: `${shortFile} 变更`,
          kind: 'diff',
          content: it.diffPreview,
        });
      } else if (it.kind === 'assistantMessage' && it.text.trim()) {
        const blocks = parseMarkdownBlocks(it.text);
        let codeIdx = 0;
        let htmlIdx = 0;
        let svgIdx = 0;
        let tableIdx = 0;
        for (const blk of blocks) {
          if (blk.type === 'code' && blk.code.trim()) {
            const detected = detectCodeArtifactKind(blk.language, blk.code);
            if (detected.kind === 'html') {
              htmlIdx += 1;
              out.push({
                id: `html-${it.id}-${htmlIdx}`,
                itemId: it.id,
                label: `${detected.labelPrefix} #${htmlIdx}`,
                kind: 'html',
                language: blk.language || 'html',
                content: blk.code,
              });
            } else if (detected.kind === 'svg') {
              svgIdx += 1;
              out.push({
                id: `svg-${it.id}-${svgIdx}`,
                itemId: it.id,
                label: `${detected.labelPrefix} #${svgIdx}`,
                kind: 'svg',
                language: blk.language || 'svg',
                content: blk.code,
              });
            } else {
              codeIdx += 1;
              out.push({
                id: `code-${it.id}-${codeIdx}`,
                itemId: it.id,
                label: blk.language
                  ? `${detected.labelPrefix} (${blk.language})`
                  : `${detected.labelPrefix} #${codeIdx}`,
                kind: detected.kind,
                language: blk.language,
                content: blk.code,
              });
            }
          } else if (blk.type === 'table' && blk.rows.length > 0) {
            tableIdx += 1;
            out.push({
              id: `tbl-${it.id}-${tableIdx}`,
              itemId: it.id,
              label: `数据表格 (${blk.rows.length} 行)`,
              kind: 'table',
              language: 'markdown',
              content: serializeMarkdownTable(blk),
            });
          }
        }
      }
    }
    return out.slice(-6).reverse();
  }, [snapshot?.items]);

  const selectedArtifact = React.useMemo<ThreadArtifactItem | null>(() => {
    if (selectedBgLogArtifact) {
      return selectedBgLogArtifact;
    }
    if (selectedArtifactId) {
      const exact = threadArtifacts.find((a) => a.id === selectedArtifactId);
      if (exact) return exact;
    }
    return threadArtifacts.find((a) => a.kind !== 'diff') ?? null;
  }, [selectedArtifactId, selectedBgLogArtifact, threadArtifacts]);

  const subagentExecutionSummary = React.useMemo(() => {
    const items: Array<{
      id: string;
      role: 'explore' | 'review';
      title: string;
      state: ActionState;
      detail: string | null;
    }> = [];
    if (!snapshot) {
      return {
        completedCount: 0,
        runningCount: 0,
        latestJumpItemId: null as string | null,
        items,
      };
    }
    let completedCount = 0;
    let runningCount = 0;
    let latestJumpItemId: string | null = null;
    for (const it of snapshot.items) {
      if (
        it.kind === 'action' &&
        it.toolName &&
        (it.toolName === 'delegate_subagent' || it.toolName.startsWith('subagent_'))
      ) {
        let role: 'explore' | 'review' =
          it.artifactRef === 'subagent:review' || it.verb.includes('审查')
            ? 'review'
            : 'explore';
        if (it.argumentsJson) {
          try {
            const parsed = JSON.parse(it.argumentsJson) as { role?: string };
            if (parsed.role && parsed.role.toLowerCase().includes('review')) {
              role = 'review';
            }
          } catch {
            // Ignore malformed JSON preview
          }
        }
        items.push({
          id: it.id,
          role,
          title: it.targetLabel || (role === 'review' ? '独立代码审查' : '代码检索分析'),
          state: it.state,
          detail: it.detail,
        });
        if (it.state === 'succeeded') {
          completedCount += 1;
          latestJumpItemId = it.id;
        } else if (it.state === 'running' || it.state === 'queued') {
          runningCount += 1;
          latestJumpItemId = it.id;
        }
      }
    }
    return {
      completedCount,
      runningCount,
      latestJumpItemId,
      items: items.slice(-6).reverse(),
    };
  }, [snapshot]);

  const jumpToTranscriptItem = React.useCallback((itemId: string) => {
    setHighlightedItemId(itemId);
    const container = transcriptRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-sudex-item-id="${CSS.escape(itemId)}"]`,
    );
    if (!target) {
      setShowAllTranscript(true);
      return;
    }
    programmaticScrollRef.current = true;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, []);

  const headerRenameOpenedAtRef = React.useRef(0);
  const headerTitleInputRef = React.useRef<HTMLInputElement | null>(null);

  const startEditingHeaderTitle = React.useCallback(() => {
    if (!snapshot || !client.renameThread) return;
    headerRenameOpenedAtRef.current = performance.now();
    setCommandPaletteOpen(false);
    setView('chat');
    setHeaderTitleDraft(snapshot.title || '');
    setEditingHeaderTitle(true);
    window.setTimeout(() => {
      const el = headerTitleInputRef.current;
      if (el && document.activeElement !== el) {
        el.focus();
      }
    }, 35);
  }, [client.renameThread, setView, snapshot]);

  const commitHeaderTitleRename = React.useCallback(
    async (rawDraft: string) => {
      setEditingHeaderTitle(false);
      if (!snapshot || !client.renameThread) return;
      const clean = rawDraft.trim().replace(/\s+/g, ' ');
      if (!clean || clean === snapshot.title) return;
      const targetId = snapshot.id;
      try {
        const updated = await client.renameThread({
          threadId: targetId,
          title: clean,
        });
        if (activeThreadIdRef.current === targetId) {
          setSnapshot((prev) =>
            prev && prev.id === targetId
              ? { ...prev, title: updated.title, updatedAt: updated.updatedAt }
              : prev,
          );
        }
        onThreadsChangedRef.current?.();
        toast('已更新会话标题', { tone: 'positive' });
      } catch (err) {
        toast(`重命名失败：${err instanceof Error ? err.message : String(err)}`, {
          tone: 'danger',
        });
      }
    },
    [client, snapshot, toast],
  );

  const handleExportThreadMarkdown = React.useCallback(() => {
    if (!snapshot || snapshot.items.length === 0) {
      toast('当前会话暂无可导出内容', { tone: 'neutral' });
      return;
    }
    const md = buildThreadMarkdownDocument(snapshot);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(md)
        .then(() => {
          toast('已导出会话 Markdown 到剪贴板', { tone: 'positive' });
        })
        .catch(() => {
          toast('复制会话内容失败', { tone: 'danger' });
        });
    }
  }, [snapshot, toast]);

  const handleExportMarkdownFile = React.useCallback(async () => {
    if (!snapshot || snapshot.items.length === 0) {
      toast('当前会话暂无可导出内容', { tone: 'neutral' });
      return;
    }
    const md = buildThreadMarkdownDocument(snapshot);
    const rawTitle = (snapshot.title || 'sudex-session')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
      .trim()
      .slice(0, 48);
    const suggestedFilename = `${rawTitle || 'sudex-session'}.md`;
    if (client.exportMarkdownFile) {
      try {
        const res = await client.exportMarkdownFile({
          suggestedFilename,
          content: md,
        });
        if (res.saved) {
          toast(
            res.savedPath
              ? `已导出 Markdown 文件至 ${res.savedPath}`
              : `已导出 Markdown 文件 ${suggestedFilename}`,
            { tone: 'positive' },
          );
        }
      } catch (err) {
        toast(`导出文件失败：${err instanceof Error ? err.message : String(err)}`, {
          tone: 'danger',
        });
      }
      return;
    }
    if (typeof document !== 'undefined' && typeof Blob !== 'undefined') {
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = suggestedFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast(`已下载会话文件 ${suggestedFilename}`, { tone: 'positive' });
    }
  }, [client, snapshot, toast]);

  const handleQuickCreateOutput = React.useCallback(() => {
    const latest = threadArtifacts[0];
    if (latest && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(latest.content)
        .then(() => {
          toast(`已复制「${latest.label}」内容`, { tone: 'positive' });
        })
        .catch(() => {
          toast(`复制「${latest.label}」失败，请检查剪贴板权限`, { tone: 'danger' });
        });
      return;
    }
    setDraft((prev) =>
      prev.trim() ? prev : '请将当前分析结论整理为结构化报告与可复用代码产物：',
    );
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="sudex-composer-input"]',
      );
      input?.focus();
    });
  }, [threadArtifacts, toast]);

  const isEmptyThread = !snapshot || snapshot.items.length === 0;
  const isEmptyHero = presentation === 'workspace' && isEmptyThread && !pendingConsent;
  const threadProjectRoot =
    snapshot?.worktreeBaseRoot?.trim() || threadWorkspaceRoot;
  const threadWorkspaceTag = React.useMemo(() => {
    if (!threadProjectRoot) return null;
    return formatProjectBadge(threadProjectRoot, null);
  }, [threadProjectRoot]);

  const canToggleWorktreeIsolation = Boolean(
    presentation === 'workspace' &&
      client.isolateThreadWorktree &&
      threadProjectRoot &&
      (!snapshot || (snapshot.turns.length === 0 && !snapshot.worktreeBranch)),
  );

  const handleToggleOrIsolateWorktree = React.useCallback(async () => {
    if (!snapshot) {
      setDraftIsolateWorktree((prev) => !prev);
      return;
    }
    if (snapshot.worktreeBranch || snapshot.turns.length > 0 || !client.isolateThreadWorktree) {
      return;
    }
    setIsolatingWorktree(true);
    setStatusBanner(null);
    try {
      const next = await client.isolateThreadWorktree({ threadId: snapshot.id });
      if (activeThreadIdRef.current === snapshot.id) {
        latestSeqRef.current = Math.max(latestSeqRef.current, next.latestSeq);
        setSnapshot(next);
      }
      onThreadsChangedRef.current?.();
      if (next.worktreeBranch) {
        toast(`已切换至独立 Worktree 分支 ${next.worktreeBranch}`, { tone: 'positive' });
      }
    } catch (err) {
      setStatusBanner({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsolatingWorktree(false);
    }
  }, [client, snapshot, toast]);

  const refreshGitWorkingTree = React.useCallback(async () => {
    if (!client.inspectGitWorkingTree) return;
    if (!threadWorkspaceRoot && !snapshot?.id) {
      setGitOverview(null);
      return;
    }
    setGitLoading(true);
    try {
      const ov = await client.inspectGitWorkingTree({
        threadId: snapshot?.id ?? null,
        workspaceRoot: threadWorkspaceRoot || null,
      });
      setGitOverview(ov);
      setGitError(null);
    } catch (err) {
      setGitError(err instanceof Error ? err.message : String(err));
    } finally {
      setGitLoading(false);
    }
  }, [client, snapshot?.id, threadWorkspaceRoot]);

  const refreshBgProcesses = React.useCallback(async () => {
    if (!client.listBackgroundProcesses) return;
    if (!threadWorkspaceRoot && !snapshot?.id) {
      setBgProcesses([]);
      return;
    }
    try {
      const list = await client.listBackgroundProcesses({
        threadId: snapshot?.id ?? null,
        workspaceRoot: threadWorkspaceRoot || null,
      });
      setBgProcesses(list);
      setSelectedBgLogArtifact((prev) => {
        if (!prev || !prev.id.startsWith('bg-log-')) return prev;
        const handleId = prev.id.slice('bg-log-'.length);
        const updated = list.find((p) => p.handleId === handleId);
        if (!updated) return prev;
        return {
          ...prev,
          content: updated.recentOutput || '（暂无终端输出）',
        };
      });
    } catch {
      // Non-fatal
    }
  }, [client, snapshot?.id, threadWorkspaceRoot]);

  React.useEffect(() => {
    refreshGitAndBgRef.current = () => {
      void refreshGitWorkingTree();
      void refreshBgProcesses();
    };
  }, [refreshBgProcesses, refreshGitWorkingTree]);

  React.useEffect(() => {
    if (view !== 'chat') return;
    void refreshGitWorkingTree();
    void refreshBgProcesses();
  }, [
    refreshBgProcesses,
    refreshGitWorkingTree,
    snapshot?.id,
    snapshot?.worktreeBranch,
    threadWorkspaceRoot,
    view,
  ]);

  React.useEffect(() => {
    if (!changesDrawerOpen) return;
    void refreshGitWorkingTree();
  }, [changesDrawerOpen, refreshGitWorkingTree]);

  const hasRunningBgProcess = React.useMemo(
    () => bgProcesses.some((p) => p.status === 'running'),
    [bgProcesses],
  );

  React.useEffect(() => {
    if (view !== 'chat' || !hasRunningBgProcess || !client.listBackgroundProcesses) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshBgProcesses();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [client.listBackgroundProcesses, hasRunningBgProcess, refreshBgProcesses, view]);

  const handleCommitGitChanges = React.useCallback(
    async (paths: string[], message: string) => {
      if (!client.commitGitChanges) return;
      setGitCommitting(true);
      setGitError(null);
      try {
        const res = await client.commitGitChanges({
          threadId: snapshot?.id ?? null,
          workspaceRoot: threadWorkspaceRoot || null,
          paths,
          message,
        });
        setGitOverview(res.overview);
        onThreadsChangedRef.current?.();
        if (snapshot?.id) {
          const refreshedSnap = await client.openThread(snapshot.id);
          if (activeThreadIdRef.current === snapshot.id) {
            latestSeqRef.current = Math.max(latestSeqRef.current, refreshedSnap.latestSeq);
            setSnapshot(refreshedSnap);
          }
        }
        toast(res.summary, { tone: 'positive' });
      } catch (err) {
        setGitError(err instanceof Error ? err.message : String(err));
      } finally {
        setGitCommitting(false);
      }
    },
    [client, snapshot?.id, threadWorkspaceRoot, toast],
  );

  const handleMergeThreadWorktree = React.useCallback(
    async (commitMessage?: string | null) => {
      if (!snapshot?.id || !client.mergeThreadWorktree) return;
      const targetThreadId = snapshot.id;
      setGitMerging(true);
      setGitError(null);
      try {
        const res = await client.mergeThreadWorktree({
          threadId: targetThreadId,
          commitMessage: commitMessage ?? null,
        });
        if (activeThreadIdRef.current === targetThreadId) {
          latestSeqRef.current = Math.max(latestSeqRef.current, res.snapshot.latestSeq);
          setSnapshot(res.snapshot);
        }
        onThreadsChangedRef.current?.();
        void onSelectThreadWorkspace?.(res.snapshot.workspaceRoot ?? null);
        await refreshGitWorkingTree();
        toast(res.detail, { tone: 'positive' });
      } catch (err) {
        setGitError(err instanceof Error ? err.message : String(err));
      } finally {
        setGitMerging(false);
      }
    },
    [client, onSelectThreadWorkspace, refreshGitWorkingTree, snapshot?.id, toast],
  );

  const handleStopBgProcess = React.useCallback(
    async (handleId: string) => {
      if (!client.stopBackgroundProcess) return;
      setStoppingBgHandleId(handleId);
      try {
        const stopped = await client.stopBackgroundProcess({
          threadId: snapshot?.id ?? null,
          workspaceRoot: threadWorkspaceRoot || null,
          handleId,
        });
        await refreshBgProcesses();
        toast(
          `已终止后台进程「${stopped.label || stopped.handleId}」(PID ${stopped.pid})`,
          { tone: 'positive' },
        );
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err), { tone: 'danger' });
      } finally {
        setStoppingBgHandleId(null);
      }
    },
    [client, refreshBgProcesses, snapshot?.id, threadWorkspaceRoot, toast],
  );

  const handleOpenBgProcess = React.useCallback((proc: BackgroundProcessInfo) => {
    setSelectedBgLogArtifact({
      id: `bg-log-${proc.handleId}`,
      itemId: '',
      label: `后台进程 · ${proc.label || proc.handleId} (PID ${proc.pid})`,
      kind: 'code',
      language: 'log',
      content: proc.recentOutput || '（进程已启动，暂无标准输出日志）',
    });
    setChangesDrawerOpen(true);
    setChangesDrawerTab('artifact');
  }, []);

  const gitFileCount = gitOverview?.files.length ?? 0;
  const totalChangesBadgeCount = Math.max(changesCount, gitFileCount);

  const headerTitle =
    view === 'history'
      ? '历史对话与搜索'
      : view === 'customize'
        ? customizeTab === 'skills'
          ? '技能'
          : '插件'
        : view === 'settings'
          ? hasExtensionsTabs
            ? '设置'
            : '模型与 API 设置'
          : snapshot?.title || '新对话';

  const isSubViewChromeless =
    hideSubViewChrome && (view === 'settings' || view === 'customize');

  const displayContextUsage = React.useMemo(() => {
    if (snapshot?.contextUsage) return snapshot.contextUsage;
    if (!activeModelCaps) return null;
    const effectiveWin = draftContextWindowOverride ?? activeModelCaps.contextWindow;
    return {
      estimatedTokens: 0,
      contextWindow: effectiveWin,
      usagePercent: 0,
      activeMessageCount: 0,
      hasCompactionSummary: false,
    };
  }, [activeModelCaps, draftContextWindowOverride, snapshot?.contextUsage]);

  const providerById = React.useMemo(() => {
    const map = new Map<string, ProviderProfile>();
    for (const p of providers) {
      map.set(p.id, p);
    }
    return map;
  }, [providers]);

  const sessionCostSummary = React.useMemo(() => {
    const usageItems = (snapshot?.items ?? []).filter(
      (it): it is Extract<ConversationItem, { kind: 'assistantMessage' }> =>
        it.kind === 'assistantMessage' && Boolean(it.usage),
    );
    if (usageItems.length > 0) {
      let estimatedCostUsd = 0;
      let uncachedEquivalentUsd = 0;
      let cacheSavedUsd = 0;
      let totalInputTokens = 0;
      let cacheReadTokens = 0;
      let outputTokens = 0;
      let allLocalFree = true;
      for (const it of usageItems) {
        const u = it.usage!;
        const prov = providerById.get(it.providerId) ?? activeProvider;
        const step = estimateUsageCostBreakdown({
          protocol: prov?.protocol ?? 'openAiResponses',
          modelId: it.modelId || activeModelId,
          isLocalLoopback: prov?.isLocalLoopback,
          costMultiplier: prov?.capabilities?.compat?.costMultiplier,
          uncachedInputTokens: u.inputTokens,
          cacheReadTokens: u.cacheReadTokens ?? 0,
          cacheWriteTokens: u.cacheWriteTokens ?? 0,
          outputTokens: u.outputTokens,
        });
        if (!step.isLocalFree) {
          allLocalFree = false;
        }
        estimatedCostUsd += step.estimatedCostUsd;
        uncachedEquivalentUsd += step.uncachedEquivalentUsd;
        cacheSavedUsd += step.cacheSavedUsd;
        totalInputTokens += step.totalInputTokens;
        cacheReadTokens += step.cacheReadTokens;
        outputTokens += step.outputTokens;
      }
      const cacheHitPercent =
        totalInputTokens > 0 ? Math.min(100, Math.round((cacheReadTokens / totalInputTokens) * 100)) : 0;
      const activeMult = activeProvider?.capabilities?.compat?.costMultiplier;
      return {
        isLocalFree: allLocalFree,
        hasUsage: totalInputTokens > 0 || outputTokens > 0,
        multiplier:
          typeof activeMult === 'number' && Number.isFinite(activeMult) && activeMult >= 0
            ? activeMult
            : 1,
        estimatedCostUsd,
        uncachedEquivalentUsd,
        cacheSavedUsd,
        cacheHitPercent,
      };
    }

    const totalIn = displayContextUsage?.sessionInputTokens ?? 0;
    const cacheRead = displayContextUsage?.sessionCacheReadTokens ?? 0;
    const uncached = Math.max(0, totalIn - cacheRead);
    const outTok = displayContextUsage?.sessionOutputTokens ?? 0;
    return estimateUsageCostBreakdown({
      protocol: activeProvider?.protocol ?? 'openAiResponses',
      modelId: activeModelId,
      isLocalLoopback: activeProvider?.isLocalLoopback,
      costMultiplier: activeProvider?.capabilities?.compat?.costMultiplier,
      uncachedInputTokens: uncached,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: 0,
      outputTokens: outTok,
    });
  }, [activeModelId, activeProvider, displayContextUsage, providerById, snapshot?.items]);

  const threadFindMatches = React.useMemo(() => {
    const needle = threadFindQuery.trim().toLowerCase();
    if (!threadFindOpen || !needle || !snapshot) {
      return [] as Array<{ itemId: string; hasReasoningMatch: boolean }>;
    }
    const hits: Array<{ itemId: string; hasReasoningMatch: boolean }> = [];
    for (const item of snapshot.items) {
      let matched = false;
      let hasReasoningMatch = false;
      if (item.kind === 'userMessage') {
        const textAttHay = (item.textAttachments ?? [])
          .map((a) => `${a.name}\n${a.previewSnippet}`)
          .join('\n');
        const hay = `${item.text}\n${item.contextLabel ?? ''}\n${(item.referencedFiles ?? []).join(' ')}\n${textAttHay}`.toLowerCase();
        matched = hay.includes(needle);
      } else if (item.kind === 'assistantMessage') {
        if (item.reasoningText && item.reasoningText.toLowerCase().includes(needle)) {
          matched = true;
          hasReasoningMatch = true;
        }
        if (item.text && item.text.toLowerCase().includes(needle)) {
          matched = true;
        }
      } else if (item.kind === 'action') {
        const hay = `${item.verb} ${item.targetLabel}\n${item.detail ?? ''}\n${item.outputText ?? ''}\n${item.diffPreview ?? ''}`.toLowerCase();
        matched = hay.includes(needle);
      } else if (item.kind === 'approval') {
        const hay = `${item.title}\n${item.scopeLabel}\n${item.steps.join('\n')}`.toLowerCase();
        matched = hay.includes(needle);
      } else if (item.kind === 'userInputRequest') {
        const hay = `${item.title}\n${item.questions.map((q) => q.question).join('\n')}`.toLowerCase();
        matched = hay.includes(needle);
      } else if (item.kind === 'systemNotice') {
        matched = item.text.toLowerCase().includes(needle);
      } else if (item.kind === 'modelSwitch') {
        matched = item.toLabel.toLowerCase().includes(needle);
      }
      if (matched) {
        hits.push({ itemId: item.id, hasReasoningMatch });
      }
    }
    return hits;
  }, [snapshot, threadFindOpen, threadFindQuery]);

  React.useEffect(() => {
    setThreadFindActiveIdx(0);
  }, [threadFindQuery]);

  const safeFindIdx =
    threadFindMatches.length > 0
      ? Math.min(threadFindActiveIdx, threadFindMatches.length - 1)
      : 0;
  const activeFindHit = threadFindMatches[safeFindIdx] ?? null;

  React.useEffect(() => {
    if (!threadFindOpen || !activeFindHit) return;
    const container = transcriptRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-sudex-item-id="${CSS.escape(activeFindHit.itemId)}"]`,
    );
    if (!target && !showAllTranscript && (snapshot?.items.length ?? 0) > TRANSCRIPT_WINDOW_SIZE) {
      setShowAllTranscript(true);
      return;
    }
    if (target) {
      programmaticScrollRef.current = true;
      target.scrollIntoView({ block: 'center' });
      requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    }
  }, [activeFindHit, showAllTranscript, snapshot?.items.length, threadFindOpen]);

  const commandPaletteActions = React.useMemo<CommandPaletteAction[]>(() => {
    if (!commandPaletteOpen) return [];
    const list: CommandPaletteAction[] = [
      {
        id: 'new-thread',
        group: '会话与工作流',
        label: '新建对话',
        hint: '开启一段全新的工作区会话',
        keywords: 'new clear 新建 清空 对话',
        shortcut: ['/', 'new'],
        icon: <Plus size={14} strokeWidth={1.85} />,
        onSelect: () => handleNewThread(),
      },
    ];
    for (const command of skillsOverview?.commands ?? []) {
      list.push({
        id: 'workflow-' + command.name,
        group: '工作流与斜杠命令',
        label: '/' + command.name,
        hint: command.description,
        keywords: command.sourceLabel,
        icon: <Sparkles size={14} strokeWidth={1.8} />,
        onSelect: () => fillWorkspaceCommand('/' + command.name),
      });
    }
    if (client.isolateThreadWorktree && threadProjectRoot) {
      list.push({
        id: 'new-worktree-thread',
        group: '会话与工作流',
        label: '开启独立 Git Worktree 隔离对话',
        hint: '在独立工作树分支并行改码，不污染主目录',
        keywords: 'worktree branch 隔离 分支 并行',
        icon: <GitBranch size={14} strokeWidth={1.8} />,
        onSelect: async () => {
          if (snapshot && snapshot.turns.length === 0 && !snapshot.worktreeBranch) {
            await handleToggleOrIsolateWorktree();
          } else {
            enterDraftSession({ focusInput: true, notifyHost: true, resetTargetDraft: true });
            setDraftIsolateWorktree(true);
          }
        },
      });
    }
    list.push({
      id: 'find-in-thread',
      group: '会话与工作流',
      label: '在当前会话中查找',
      hint: '搜索对话内容并自动展开匹配的折叠步骤',
      keywords: 'find search 查找 搜索 页内',
      shortcut: ['Ctrl', 'F'],
      icon: <Search size={14} strokeWidth={1.8} />,
      onSelect: openThreadFindBar,
    });
    if (client.inspectGitWorkingTree) {
      list.push({
        id: 'open-git-drawer',
        group: '会话与工作流',
        label: '打开 Git 工作树与提交面板',
        hint: gitFileCount > 0 ? `当前有 ${gitFileCount} 个未提交文件` : '查看工作树变更与本地提交',
        keywords: 'git status diff commit 工作树 提交 变更',
        icon: <GitBranch size={14} strokeWidth={1.8} />,
        onSelect: () => {
          setView('chat');
          setChangesDrawerOpen(true);
          setChangesDrawerTab('git');
        },
      });
    }
    list.push({
      id: 'open-net-diff',
      group: '会话与工作流',
      label: '查看本会话文件净变更',
      hint: changesCount > 0 ? `共 ${changesCount} 个受管变更文件` : '按文件聚合查看 Unified / 并排对比',
      keywords: 'diff changes 变更 对比 回退',
      icon: <FileDiff size={14} strokeWidth={1.8} />,
      onSelect: () => {
        setView('chat');
        setChangesDrawerOpen(true);
        setChangesDrawerTab('net');
      },
    });
    if (client.compactThread && snapshot) {
      list.push({
        id: 'compact-context',
        group: '会话与工作流',
        label: '压缩历史上下文 (/compact)',
        hint: '提炼历史摘要释放上下文窗口，原记录本地无损保留',
        keywords: 'compact context 压缩 上下文 摘要',
        disabled: isStreaming || isAwaitingApproval || compacting,
        icon: <Layers size={14} strokeWidth={1.8} />,
        onSelect: () => handleCompactThread(),
      });
    }
    if (snapshot && client.renameThread) {
      list.push({
        id: 'rename-thread',
        group: '会话与工作流',
        label: '重命名当前会话',
        hint: '修改当前对话标题并同步更新历史全文检索索引',
        keywords: 'rename title 重命名 标题 修改',
        icon: <SquarePen size={14} strokeWidth={1.8} />,
        onSelect: startEditingHeaderTitle,
      });
    }
    if (snapshot && snapshot.items.length > 0) {
      list.push({
        id: 'export-markdown-file',
        group: '会话与工作流',
        label: '导出当前会话为 Markdown 文件…',
        hint: '将整段问答与引用摘要保存为本地 .md 文件',
        keywords: 'export save file markdown 导出 保存 文件 md',
        icon: <Download size={14} strokeWidth={1.8} />,
        onSelect: () => handleExportMarkdownFile(),
      });
      list.push({
        id: 'export-markdown',
        group: '会话与工作流',
        label: '复制当前会话 Markdown',
        hint: '复制整段问答记录至系统剪贴板',
        keywords: 'export markdown copy 导出 复制',
        icon: <Share size={14} strokeWidth={1.8} />,
        onSelect: handleExportThreadMarkdown,
      });
    }
    list.push({
      id: 'open-history',
      group: '会话与工作流',
      label: '历史对话与全文检索',
      hint: '按中文短词或代码片段秒搜全部历史会话',
      keywords: 'history search 历史 搜索 记录',
      shortcut: ['Ctrl', 'H'],
      icon: <Clock size={14} strokeWidth={1.8} />,
      onSelect: openHistoryView,
    });

    if (supportsApprovalModeToggle) {
      for (const opt of APPROVAL_MODE_OPTIONS) {
        list.push({
          id: `approval-${opt.value}`,
          group: '审批与思考控制',
          label: `切换审批策略 · ${opt.label}`,
          hint: opt.description,
          keywords: `approval mode 审批 权限 ${opt.value} ${opt.label}`,
          active: approvalMode === opt.value,
          icon:
            opt.value === 'planOnly' ? (
              <ListTodo size={14} strokeWidth={1.8} />
            ) : opt.value === 'fullAccess' ? (
              <ShieldAlert size={14} strokeWidth={1.8} />
            ) : opt.value === 'workspaceAuto' ? (
              <Terminal size={14} strokeWidth={1.8} />
            ) : (
              <Hand size={14} strokeWidth={1.8} />
            ),
          onSelect: () => handleSelectApprovalMode(opt.value),
        });
      }
    }

    if (activeModelCaps?.supportsReasoning) {
      list.push({
        id: 'toggle-fast-mode',
        group: '审批与思考控制',
        label: fastMode ? '关闭快速模式 (Fast Mode)' : '开启快速模式 (Fast Mode)',
        hint: '优先低延迟服务档位加速流式输出',
        keywords: 'fast speed 闪电 快速 加速',
        active: fastMode,
        icon: <CodexBoltIcon active={fastMode} size={14} />,
        onSelect: () => handleToggleFastMode(),
      });
      for (const opt of allowedReasoningOptions) {
        list.push({
          id: `effort-${opt.value}`,
          group: '审批与思考控制',
          label: `思考强度 · ${opt.label}`,
          hint: opt.hint,
          keywords: `reasoning effort thinking 思考 推理 ${opt.value} ${opt.sliderTitle}`,
          active: effectiveReasoningEffort === opt.value,
          icon: <Sparkles size={14} strokeWidth={1.8} />,
          onSelect: () => handleSelectReasoningEffort(opt.value),
        });
      }
    }

    for (const sec of groupedModelSections) {
      for (const m of sec.models) {
        list.push({
          id: `model-${sec.providerId}-${m.id}`,
          group: '切换模型',
          label: m.displayLabel,
          hint: sec.providerName,
          keywords: `model switch 模型 切换 ${sec.providerName} ${m.id} ${m.displayLabel}`,
          active: m.isCurrent,
          icon: <Code2 size={14} strokeWidth={1.8} />,
          onSelect: () => handleSelectModel(sec.providerId, m.id),
        });
      }
    }

    list.push(
      {
        id: 'theme-light',
        group: '外观与设置',
        label: '切换为浅色主题 (Light)',
        keywords: 'theme light 浅色 亮色 明亮 主题 外观',
        active: themeMode === 'light',
        icon: <Sun size={14} strokeWidth={1.8} />,
        onSelect: () => setThemeMode('light'),
      },
      {
        id: 'theme-dark',
        group: '外观与设置',
        label: '切换为深色主题 (Dark)',
        keywords: 'theme dark 深色 暗黑 夜间 主题 外观',
        active: themeMode === 'dark',
        icon: <Moon size={14} strokeWidth={1.8} />,
        onSelect: () => setThemeMode('dark'),
      },
      {
        id: 'open-settings-models',
        group: '外观与设置',
        label: '模型与 API 设置',
        hint: '配置服务商接口、凭据箱密钥、兼容网关与计费倍率',
        keywords: 'settings api key provider 设置 模型 密钥',
        shortcut: ['Ctrl', ','],
        icon: <Settings size={14} strokeWidth={1.8} />,
        onSelect: () => handleOpenSettingsForProvider(activeProvider?.id, 'models'),
      },
    );

    return list;
  }, [
    activeModelCaps?.supportsReasoning,
    activeProvider?.id,
    allowedReasoningOptions,
    approvalMode,
    changesCount,
    client.compactThread,
    client.inspectGitWorkingTree,
    client.isolateThreadWorktree,
    client.renameThread,
    commandPaletteOpen,
    fillWorkspaceCommand,
    skillsOverview?.commands,
    compacting,
    effectiveReasoningEffort,
    enterDraftSession,
    fastMode,
    gitFileCount,
    groupedModelSections,
    handleCompactThread,
    handleExportMarkdownFile,
    handleExportThreadMarkdown,
    handleNewThread,
    handleOpenSettingsForProvider,
    handleSelectApprovalMode,
    handleSelectModel,
    handleSelectReasoningEffort,
    handleToggleFastMode,
    handleToggleOrIsolateWorktree,
    isAwaitingApproval,
    isStreaming,
    openHistoryView,
    openThreadFindBar,
    setThemeMode,
    setView,
    snapshot,
    startEditingHeaderTitle,
    supportsApprovalModeToggle,
    themeMode,
    threadProjectRoot,
  ]);

  const composerPopupPlacement = isEmptyHero ? 'bottom' : 'top';

  const renderComposerFrame = () => (
    <div className="sudex-composer-frame">
      <input
        ref={hiddenTextInputRef}
        type="file"
        multiple
        hidden
        accept=".log,.txt,.md,.json,.jsonl,.diff,.patch,.csv,.toml,.yaml,.yml,.xml,.ini,.conf,.rs,.ts,.tsx,.js,.py,.ps1,.sh,.sql,.html,.css"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0) {
            void ingestTextFiles(files, '选择文本文件');
          }
        }}
        data-testid="sudex-hidden-text-file-input"
      />
      {userPausedFollow && !isEmptyHero ? (
        <div className="sudex-follow-pill" data-testid="sudex-JumpToLatest">
          <Tooltip content="回到最新" side="top">
            <IconButton
              icon={<ArrowDown size={15} strokeWidth={1.9} />}
              label="回到最新"
              variant="secondary"
              size="sm"
              onClick={handleResumeFollow}
            />
          </Tooltip>
        </div>
      ) : null}

      {slashPopupOpen ? (
        <div
          className="sudex-composer-popup sk-scroll"
          data-placement={composerPopupPlacement}
          role="listbox"
          aria-label="快捷斜杠命令"
          data-testid="sudex-slash-popup"
        >
          {slashMatches.map((cmd, idx) => {
            const isActive = idx === Math.min(slashActiveIdx, slashMatches.length - 1);
            const testSlug = cmd.command.slice(1).replace(/[^a-zA-Z0-9_-]/g, '-');
            return (
              <div
                key={cmd.command}
                className="sudex-composer-popup-row"
                data-active={isActive ? 'true' : undefined}
                role="option"
                aria-selected={isActive}
              >
                <NavItem
                  compact
                  active={isActive}
                  label={`${cmd.command} · ${cmd.description}`}
                  onClick={() => void executeSlashCommand(cmd)}
                  data-testid={`sudex-slash-item-${testSlug}`}
                />
              </div>
            );
          })}
        </div>
      ) : skillPopupOpen ? (
        <div
          className="sudex-composer-popup sk-scroll"
          data-placement={composerPopupPlacement}
          role="listbox"
          aria-label="显式直注技能规范"
          data-testid="sudex-skill-popup"
        >
          {skillMatches.map((sk, idx) => {
            const isActive = idx === Math.min(skillActiveIdx, skillMatches.length - 1);
            return (
              <div
                key={sk.id}
                className="sudex-composer-popup-row"
                data-active={isActive ? 'true' : undefined}
                role="option"
                aria-selected={isActive}
              >
                <NavItem
                  compact
                  active={isActive}
                  leading={<Sparkles size={13} strokeWidth={1.75} />}
                  label={`$${sk.name}${sk.description ? ` · ${sk.description}` : ''}`}
                  onClick={() => selectSkillItem(sk)}
                  data-testid={`sudex-skill-item-${sk.name}`}
                />
              </div>
            );
          })}
        </div>
      ) : mentionPopupOpen ? (
        <div
          className="sudex-composer-popup sk-scroll"
          data-placement={composerPopupPlacement}
          role="listbox"
          aria-label="引用工作区文件"
          data-testid="sudex-mention-popup"
        >
          {mentionItems.map((relPath, idx) => {
            const isActive = idx === Math.min(mentionActiveIdx, mentionItems.length - 1);
            const isDirEntry = relPath.endsWith('/');
            return (
              <div
                key={relPath}
                className="sudex-composer-popup-row"
                data-active={isActive ? 'true' : undefined}
                role="option"
                aria-selected={isActive}
              >
                <NavItem
                  compact
                  active={isActive}
                  leading={
                    isDirEntry ? (
                      <Folder size={13} strokeWidth={1.75} />
                    ) : (
                      <FileCode2 size={13} strokeWidth={1.7} />
                    )
                  }
                  label={relPath}
                  onClick={() => selectMentionFile(relPath)}
                  data-testid={`sudex-mention-item-${idx}`}
                />
              </div>
            );
          })}
        </div>
      ) : null}

      {(snapshot?.todos?.length ?? 0) > 0 ? (() => {
        const todos = snapshot?.todos ?? [];
        const completedCount = todos.filter((t) => t.status === 'completed').length;
        const activeStep =
          todos.find((t) => t.status === 'inProgress') ??
          todos.find((t) => t.status === 'pending') ??
          null;
        const formatTodoBadge = (status: TodoStatus): string => {
          switch (status) {
            case 'completed':
              return '已完成';
            case 'inProgress':
              return '进行中';
            case 'blocked':
              return '受阻';
            default:
              return '待办';
          }
        };
        return (
          <div className="sudex-plan-card" data-testid="sudex-plan-card">
            <button
              type="button"
              className="sudex-plan-card-head"
              aria-expanded={planCardOpen}
              onClick={() => setPlanCardOpen((v) => !v)}
              data-testid="sudex-plan-card-toggle"
            >
              <span className="sudex-plan-card-title-group">
                <ListTodo size={13.5} strokeWidth={1.85} />
                <span className="sudex-plan-card-title">
                  {`任务计划 · ${completedCount}/${todos.length}`}
                </span>
                {!planCardOpen && activeStep ? (
                  <span className="sudex-plan-card-current">{activeStep.content}</span>
                ) : null}
              </span>
              <ChevronRight
                size={13}
                strokeWidth={1.85}
                className="sudex-plan-card-chevron"
                data-open={planCardOpen ? 'true' : undefined}
                aria-hidden="true"
              />
            </button>
            {planCardOpen ? (
              <div className="sudex-plan-card-list" data-testid="sudex-plan-card-list">
                {todos.map((td) => (
                  <div
                    key={td.id}
                    className="sudex-plan-todo-row"
                    data-status={td.status}
                    data-testid="sudex-plan-todo-item"
                  >
                    <span className="sudex-plan-todo-status" data-status={td.status}>
                      {td.status === 'completed' ? (
                        <Check size={11} strokeWidth={2.3} />
                      ) : (
                        formatTodoBadge(td.status)
                      )}
                    </span>
                    <span className="sudex-plan-todo-text">{td.content}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        );
      })() : null}

      {showPlanExecuteBanner ? (
        <div
          className="sudex-plan-execute-banner"
          data-testid="sudex-plan-execute-banner"
        >
          <div className="sudex-plan-execute-copy">
            <span className="sudex-plan-execute-title">规划方案已就绪（当前为只读模式）</span>
            <span className="sudex-plan-execute-sub">
              可在输入框补充调整意见后一键切换至写确认模式并开始执行
            </span>
          </div>
          <div className="sudex-plan-execute-actions">
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void handleSelectApprovalMode('confirmWrites')}
              data-testid="sudex-plan-switch-only-btn"
            >
              仅切回写确认
            </Button>
            <Button
              variant="primary"
              size="xs"
              icon={<CornerDownRight size={12} strokeWidth={2} />}
              onClick={() => void handleConfirmPlanAndExecute()}
              data-testid="sudex-plan-execute-btn"
            >
              确认方案并切换执行
            </Button>
          </div>
        </div>
      ) : null}

      {(snapshot?.queuedPrompts?.length ?? 0) > 0 ? (
        <div className="sudex-queue-bar" data-testid="sudex-queue-bar">
          {(snapshot?.queuedPrompts ?? []).map((qItem) => {
            const extraMeta = [
              (qItem.pinnedSkills?.length ?? 0) > 0
                ? `$${qItem.pinnedSkills!.length}`
                : '',
              (qItem.referencedFiles?.length ?? 0) > 0
                ? `@${qItem.referencedFiles!.length}`
                : '',
              (qItem.attachments?.length ?? 0) > 0
                ? `${qItem.attachments!.length} 图`
                : '',
              (qItem.textAttachments?.length ?? 0) > 0
                ? `${qItem.textAttachments!.length} 文`
                : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <div
                key={qItem.id}
                className="sudex-queue-row"
                data-mode={qItem.mode}
                data-testid="sudex-queue-item"
              >
                <span className="sudex-queue-badge" data-mode={qItem.mode}>
                  {qItem.mode === 'steer' ? '下一步纠偏' : '排队下一轮'}
                </span>
                <span className="sudex-queue-text">
                  {qItem.text ||
                    ((qItem.attachments?.length ?? 0) > 0 ? '（图片附件）' : '（文本附件）')}
                </span>
                {extraMeta ? <span className="sudex-queue-meta">{extraMeta}</span> : null}
                <div className="sudex-queue-actions">
                  {client.cancelQueuedPrompt ? (
                    <>
                      <button
                        type="button"
                        className="sudex-queue-action-btn"
                        onClick={() => void handleCancelQueuedItem(qItem, true)}
                        data-testid="sudex-queue-recall-btn"
                      >
                        编辑
                      </button>
                      <Tooltip content="撤回该条排队消息">
                        <button
                          type="button"
                          className="sudex-queue-action-btn"
                          aria-label="撤回排队消息"
                          onClick={() => void handleCancelQueuedItem(qItem, false)}
                          data-testid="sudex-queue-cancel-btn"
                        >
                          <X size={12} strokeWidth={1.9} />
                        </button>
                      </Tooltip>
                    </>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      <div
        className="sudex-composer-card-wrap"
        data-drop-active={isDraggingImages ? 'true' : undefined}
        onDragOver={handleComposerDragOver}
        onDragLeave={handleComposerDragLeave}
        onDrop={handleComposerDrop}
        data-testid="sudex-composer-dropzone"
      >
        <ComposerCard
          className="sudex-composer-card"
          header={
            referencedFiles.length > 0 ||
            pinnedSkills.length > 0 ||
            pendingImages.length > 0 ||
            pendingTextFiles.length > 0 ? (
              <Stack gap={2} style={{ width: '100%' }}>
                {pendingImages.length > 0 &&
                activeModelCaps &&
                activeModelCaps.supportsVision === false ? (
                  <div data-testid="sudex-vision-hint">
                    <Notice tone="info">
                      当前模型标注不支持识图，可切换支持视觉的模型，或继续尝试发送给兼容中转。
                    </Notice>
                  </div>
                ) : null}

                {referencedFiles.length > 0 || pinnedSkills.length > 0 ? (
                  <div className="sudex-composer-context">
                    <Inline gap={1} wrap>
                      {pinnedSkills.map((skName) => (
                        <span
                          key={`sk:${skName}`}
                          className="sudex-ref-chip sudex-skill-chip"
                          data-testid="sudex-pinned-skill-chip"
                        >
                          <Sparkles size={11.5} strokeWidth={1.85} aria-hidden="true" />
                          <span className="sudex-ref-chip-label">{`$${skName}`}</span>
                          <Tooltip content={`移除技能 $${skName}`}>
                            <IconButton
                              icon={<X size={12} strokeWidth={1.8} />}
                              label={`移除技能 $${skName}`}
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                setPinnedSkills((prev) => prev.filter((s) => s !== skName))
                              }
                            />
                          </Tooltip>
                        </span>
                      ))}
                      {referencedFiles.map((relPath) => (
                        <span
                          key={relPath}
                          className="sudex-ref-chip"
                          data-dir={relPath.endsWith('/') ? 'true' : undefined}
                          data-testid="sudex-ref-file-chip"
                        >
                          {relPath.endsWith('/') ? (
                            <Folder size={11.5} strokeWidth={1.8} aria-hidden="true" />
                          ) : null}
                          <span className="sudex-ref-chip-label">{`@${relPath}`}</span>
                          <Tooltip content={`移除引用 ${relPath}`}>
                            <IconButton
                              icon={<X size={12} strokeWidth={1.8} />}
                              label={`移除引用 ${relPath}`}
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                setReferencedFiles((prev) => prev.filter((f) => f !== relPath))
                              }
                            />
                          </Tooltip>
                        </span>
                      ))}
                    </Inline>
                  </div>
                ) : null}

                {pendingTextFiles.length > 0 ? (
                  <div
                    className="sudex-pending-text-files"
                    data-testid="sudex-pending-text-files"
                  >
                    {pendingTextFiles.map((tf) => (
                      <div
                        key={tf.id}
                        className="sudex-text-file-chip"
                        data-testid="sudex-text-file-chip"
                      >
                        <FileText size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span className="sudex-text-file-chip-name">{tf.name}</span>
                        <span className="sudex-text-file-chip-meta">
                          {`${tf.lineCount} 行 · ${formatByteSizeShort(tf.byteLen)}`}
                        </span>
                        <Tooltip content={`移除文件 ${tf.name}`}>
                          <IconButton
                            icon={<X size={12} strokeWidth={1.8} />}
                            label={`移除文件 ${tf.name}`}
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              setPendingTextFiles((prev) => prev.filter((item) => item.id !== tf.id))
                            }
                          />
                        </Tooltip>
                      </div>
                    ))}
                  </div>
                ) : null}

                {pendingImages.length > 0 ? (
                  <div
                    className="sudex-pending-images"
                    data-testid="sudex-pending-images"
                  >
                    {pendingImages.map((img) => (
                      <div key={img.id} className="sudex-image-chip">
                        <img
                          src={img.previewDataUrl}
                          alt={img.name}
                          className="sudex-image-thumb"
                        />
                        <span className="sudex-image-chip-name">
                          {img.name}
                        </span>
                        <Tooltip content={`移除图片 ${img.name}`}>
                          <IconButton
                            icon={<X size={12} strokeWidth={1.8} />}
                            label={`移除图片 ${img.name}`}
                            variant="ghost"
                            size="xs"
                            onClick={() =>
                              setPendingImages((prev) => prev.filter((item) => item.id !== img.id))
                            }
                          />
                        </Tooltip>
                      </div>
                    ))}
                  </div>
                ) : null}
              </Stack>
            ) : undefined
          }
          footerLeft={
            <div className="sudex-composer-left-bar">
              <DropdownMenu
                side="top"
                align="start"
                tooltip="附加图片/日志、引用文件目录或直注技能"
                trigger={
                  <IconButton
                    icon={<Plus size={15} strokeWidth={1.85} />}
                    label="附加图片/日志、引用文件目录或直注技能"
                    variant="ghost"
                    size="xs"
                    className="sudex-composer-attach-btn"
                    disabled={
                      compacting ||
                      ((isStreaming || isAwaitingApproval) && !client.enqueuePrompt)
                    }
                    data-testid="sudex-attach-menu"
                  />
                }
                items={[
                  ...(client.pickImageFiles
                    ? [
                        {
                          id: 'attach-pick-image',
                          label: '附加图片…（PNG / JPEG / WebP / GIF）',
                          icon: <FileCode2 size={14} strokeWidth={1.7} />,
                          onSelect: () => {
                            void handlePickImages();
                          },
                        },
                      ]
                    : []),
                  {
                    id: 'attach-pick-text',
                    label: '附加文本或日志文件…（.log / .txt / 源码）',
                    icon: <FileText size={14} strokeWidth={1.7} />,
                    onSelect: () => {
                      void handlePickTextFiles();
                    },
                  },
                  ...(client.listWorkspaceFiles
                    ? [
                        {
                          id: 'attach-mention-file',
                          label: '引用工作区文件或目录 (@)',
                          icon: <Code2 size={14} strokeWidth={1.7} />,
                          onSelect: () => {
                            setMentionDismissed(false);
                            setDraft((prev) => {
                              const next =
                                !prev || prev.endsWith(' ') || prev.endsWith('\n')
                                  ? `${prev}@`
                                  : `${prev} @`;
                              setComposerCursor(next.length);
                              return next;
                            });
                          },
                        },
                      ]
                    : []),
                  ...(enabledSkillEntries.length > 0
                    ? [
                        {
                          id: 'attach-pin-skill',
                          label: '直注技能规范 ($)',
                          icon: <Sparkles size={14} strokeWidth={1.75} />,
                          onSelect: () => {
                            setSkillDismissed(false);
                            setDraft((prev) => {
                              const next =
                                !prev || prev.endsWith(' ') || prev.endsWith('\n')
                                  ? `${prev}$`
                                  : `${prev} $`;
                              setComposerCursor(next.length);
                              return next;
                            });
                          },
                        },
                      ]
                    : []),
                ]}
              />
              {supportsApprovalModeToggle ? (
                <Popover
                  open={approvalPopoverOpen}
                  onOpenChange={setApprovalPopoverOpen}
                  side="top"
                  align="start"
                  className="sudex-picker-popover sudex-approval-popover"
                  trigger={
                    <Button
                      variant="ghost"
                      size="xs"
                      className="sudex-composer-approval-btn"
                      data-mode={approvalMode}
                      icon={
                        approvalMode === 'planOnly' ? (
                          <ListTodo size={13.5} strokeWidth={1.85} />
                        ) : approvalMode === 'fullAccess' ? (
                          <ShieldAlert size={13.5} strokeWidth={1.85} />
                        ) : approvalMode === 'workspaceAuto' ? (
                          <Terminal size={13.5} strokeWidth={1.8} />
                        ) : (
                          <Hand size={13.5} strokeWidth={1.75} />
                        )
                      }
                      data-testid="sudex-approval-mode-selector"
                    >
                      <span className="sudex-footer-btn-text">{approvalButtonLabel}</span>
                    </Button>
                  }
                >
                  <div
                    className="sudex-approval-popover-body"
                    role="menu"
                    aria-label="审批策略切换"
                    data-testid="sudex-approval-popover"
                  >
                    <div className="sudex-approval-popover-head">
                      <span>应如何批准 SuDex 操作？</span>
                      <span className="sudex-approval-popover-kbd">Shift+Tab</span>
                    </div>
                    <div className="sudex-approval-options-list">
                      {APPROVAL_MODE_OPTIONS.filter((o) => o.isPrimary).map((opt) => {
                        const isSelected = approvalMode === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="menuitem"
                            className="sudex-approval-option-card"
                            data-mode={opt.value}
                            data-active={isSelected ? 'true' : undefined}
                            onClick={() => void handleSelectApprovalMode(opt.value)}
                            data-testid={`sudex-approval-opt-${opt.value}`}
                          >
                            <span className="sudex-approval-option-icon" aria-hidden="true">
                              {opt.value === 'confirmWrites' ? (
                                <Hand size={14} strokeWidth={1.75} />
                              ) : opt.value === 'workspaceAuto' ? (
                                <Terminal size={14} strokeWidth={1.75} />
                              ) : (
                                <ShieldAlert size={14} strokeWidth={1.8} />
                              )}
                            </span>
                            <span className="sudex-approval-option-copy">
                              <span className="sudex-approval-option-title">{opt.label}</span>
                              <span className="sudex-approval-option-desc">{opt.description}</span>
                            </span>
                            <span className="sudex-approval-option-check" aria-hidden="true">
                              {isSelected ? <Check size={13.5} strokeWidth={2} /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="sudex-picker-divider" role="separator" />
                    {APPROVAL_MODE_OPTIONS.filter((o) => !o.isPrimary).map((opt) => {
                      const isSelected = approvalMode === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitem"
                          className="sudex-approval-option-card sudex-approval-option-secondary"
                          data-mode={opt.value}
                          data-active={isSelected ? 'true' : undefined}
                          onClick={() => void handleSelectApprovalMode(opt.value)}
                          data-testid={`sudex-approval-opt-${opt.value}`}
                        >
                          <span className="sudex-approval-option-icon" aria-hidden="true">
                            <ListTodo size={13.5} strokeWidth={1.8} />
                          </span>
                          <span className="sudex-approval-option-copy">
                            <span className="sudex-approval-option-title">{opt.label}</span>
                            <span className="sudex-approval-option-desc">{opt.description}</span>
                          </span>
                          <span className="sudex-approval-option-check" aria-hidden="true">
                            {isSelected ? <Check size={13.5} strokeWidth={2} /> : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </Popover>
              ) : null}
              {canToggleWorktreeIsolation ? (
                <Tooltip
                  content={
                    draftIsolateWorktree
                      ? '已开启独立 Git Worktree 隔离（首轮自动新建分支与工作树，点击关闭）'
                      : '为本会话创建独立 Git Worktree 分支，与主目录互不干扰并行改码'
                  }
                >
                  <Button
                    variant="ghost"
                    size="xs"
                    className="sudex-composer-worktree-btn"
                    data-active={draftIsolateWorktree ? 'true' : undefined}
                    loading={isolatingWorktree}
                    icon={<GitBranch size={13} strokeWidth={1.85} />}
                    onClick={() => void handleToggleOrIsolateWorktree()}
                    data-testid="sudex-isolate-worktree-btn"
                  >
                    <span className="sudex-footer-btn-text">
                      {draftIsolateWorktree ? 'Worktree 隔离' : '独立分支'}
                    </span>
                  </Button>
                </Tooltip>
              ) : null}
              {isAwaitingApproval ? (
                <Badge tone="accent">等待审批确认</Badge>
              ) : snapshot?.pendingModelSwitch ? (
                <Badge tone="accent">下轮生效</Badge>
              ) : null}
            </div>
          }
          footerRight={
            <div className="sudex-composer-right-bar">
              {displayContextUsage ? (
                <Popover
                  open={contextPopoverOpen}
                  onOpenChange={setContextPopoverOpen}
                  side="top"
                  align="end"
                  className="sudex-usage-popover"
                  trigger={
                    <Button
                      variant={displayContextUsage.usagePercent >= 75 ? 'secondary' : 'ghost'}
                      size="xs"
                      className="sudex-composer-context-btn"
                      loading={compacting}
                      aria-label={`上下文 ${displayContextUsage.usagePercent}%（上限 ${formatContextWindowShort(displayContextUsage.contextWindow)}）`}
                      data-testid="sudex-context-usage"
                    >
                      <span className="sudex-context-ring-inner">
                        <ContextRingIcon percent={displayContextUsage.usagePercent} />
                        {displayContextUsage.usagePercent > 0 ? (
                          <span className="sudex-footer-btn-text sudex-context-pct-text">
                            {`${displayContextUsage.usagePercent}%`}
                          </span>
                        ) : presentation === 'workspace' ? (
                          <span className="sudex-footer-btn-text sudex-context-pct-text sudex-context-cap-text">
                            {formatContextWindowShort(displayContextUsage.contextWindow)}
                          </span>
                        ) : null}
                        <span className="sudex-sr-only">
                          {`上下文 ${displayContextUsage.usagePercent}%`}
                        </span>
                      </span>
                    </Button>
                  }
                >
                  <div
                    className="sudex-usage-popover-body"
                    data-testid="sudex-usage-popover"
                  >
                    <div className="sudex-usage-head">
                      <span className="sudex-usage-title">上下文与 Token 计量</span>
                      {displayContextUsage.anchoredToProviderUsage ? (
                        <Badge tone="positive">API 真值锚定</Badge>
                      ) : (
                        <Badge tone="neutral">本地估算</Badge>
                      )}
                    </div>

                    <div className="sudex-usage-window-block">
                      <div className="sudex-usage-window-numbers">
                        <span>
                          {`${displayContextUsage.estimatedTokens.toLocaleString()} / ${displayContextUsage.contextWindow.toLocaleString()} tok`}
                        </span>
                        <span>{`${displayContextUsage.usagePercent}%`}</span>
                      </div>
                      <div className="sudex-usage-meter" aria-hidden="true">
                        <div
                          className="sudex-usage-meter-fill"
                          data-warn={displayContextUsage.usagePercent >= 80 ? 'true' : undefined}
                          style={{
                            width: `${Math.min(100, Math.max(0, displayContextUsage.usagePercent))}%`,
                          }}
                        />
                      </div>
                    </div>

                    <div
                      className="sudex-usage-window-setting"
                      data-locked={!canConfigureThreadContextWindow ? 'true' : undefined}
                      data-testid="sudex-usage-window-setting"
                    >
                      <div className="sudex-usage-setting-head">
                        <span className="sudex-usage-setting-label">上下文上限</span>
                        <span className="sudex-usage-setting-status">
                          {!canConfigureThreadContextWindow ? (
                            <>
                              <Lock size={10} strokeWidth={2} aria-hidden="true" />
                              <span>
                                {effectiveContextWindowOverride
                                  ? `${formatContextWindowShort(effectiveContextWindowOverride)} · 对话开启后已锁定`
                                  : `默认 ${formatContextWindowShort(displayContextUsage.contextWindow)} · 对话开启后已锁定`}
                              </span>
                            </>
                          ) : (
                            <span>
                              {`默认 ${formatContextWindowShort(
                                activeModelCaps?.contextWindow ?? 128_000,
                              )} · 未开聊可设`}
                            </span>
                          )}
                        </span>
                      </div>
                      {canConfigureThreadContextWindow ? (
                        <>
                          <div className="sudex-usage-preset-pills">
                            {CONTEXT_WINDOW_QUICK_PRESETS.map((preset) => {
                              const isActive =
                                preset.value === null
                                  ? effectiveContextWindowOverride === null
                                  : effectiveContextWindowOverride === preset.value;
                              return (
                                <button
                                  key={preset.label}
                                  type="button"
                                  className="sudex-usage-preset-pill"
                                  data-active={isActive ? 'true' : undefined}
                                  disabled={isStreaming}
                                  onClick={() =>
                                    void handleChangeThreadContextWindow(preset.value)
                                  }
                                  data-testid={`sudex-context-preset-${preset.label}`}
                                >
                                  {preset.label}
                                </button>
                              );
                            })}
                          </div>
                          <div className="sudex-usage-custom-row">
                            <input
                              type="text"
                              className="sudex-usage-custom-input"
                              aria-label="自定义上下文窗口长度"
                              placeholder="自定义，如 272K 或 160000"
                              disabled={isStreaming}
                              value={customContextInput}
                              onChange={(e) => setCustomContextInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  const parsed = parseCustomContextWindowInput(customContextInput);
                                  if (parsed !== null || !customContextInput.trim()) {
                                    void handleChangeThreadContextWindow(parsed);
                                  }
                                }
                              }}
                              data-testid="sudex-thread-context-window-input"
                            />
                            <button
                              type="button"
                              className="sudex-usage-custom-apply"
                              disabled={isStreaming}
                              onClick={() => {
                                const parsed = parseCustomContextWindowInput(customContextInput);
                                if (parsed !== null || !customContextInput.trim()) {
                                  void handleChangeThreadContextWindow(parsed);
                                }
                              }}
                              data-testid="sudex-thread-context-window-apply"
                            >
                              应用
                            </button>
                          </div>
                        </>
                      ) : null}
                    </div>

                    {(displayContextUsage.cacheStatusNote || displayContextUsage.lastStepCacheHitPercent != null) && (
                      <div className="sudex-usage-note" data-testid="sudex-step-cache">
                        {['最近一步', displayContextUsage.cacheStatusNote,
                          displayContextUsage.lastStepCacheHitPercent != null && `命中率 ${displayContextUsage.lastStepCacheHitPercent}%`,
                        ].filter(Boolean).join(' · ')}
                      </div>
                    )}
                    <div
                      className="sudex-usage-grid"
                      data-testid="sudex-usage-telemetry-grid"
                    >
                      <div className="sudex-usage-stat">
                        <span className="sudex-usage-stat-label">累计输入</span>
                        <span className="sudex-usage-stat-value">
                          {`${formatCompactTokenCount(displayContextUsage.sessionInputTokens ?? 0)} tok`}
                        </span>
                      </div>
                      <div className="sudex-usage-stat">
                        <span className="sudex-usage-stat-label">KV 缓存命中</span>
                        <span className="sudex-usage-stat-value">
                          {(displayContextUsage.sessionInputTokens ?? 0) > 0
                            ? `${Math.round(((displayContextUsage.sessionCacheReadTokens ?? 0) / (displayContextUsage.sessionInputTokens ?? 1)) * 100)}% (${formatCompactTokenCount(displayContextUsage.sessionCacheReadTokens ?? 0)})`
                            : '—'}
                        </span>
                      </div>
                      <div className="sudex-usage-stat">
                        <span className="sudex-usage-stat-label">累计输出</span>
                        <span className="sudex-usage-stat-value">
                          {`${formatCompactTokenCount(displayContextUsage.sessionOutputTokens ?? 0)} tok`}
                        </span>
                      </div>
                      <div className="sudex-usage-stat">
                        <span className="sudex-usage-stat-label">最近响应性能</span>
                        <span className="sudex-usage-stat-value">
                          {displayContextUsage.lastOutputTokens &&
                          displayContextUsage.lastDurationMs &&
                          displayContextUsage.lastDurationMs > 0
                            ? `${((displayContextUsage.lastOutputTokens * 1000) / displayContextUsage.lastDurationMs).toFixed(1)} tok/s${displayContextUsage.lastTtftMs != null ? ` · ${displayContextUsage.lastTtftMs}ms` : ''}`
                            : displayContextUsage.lastTtftMs != null
                              ? `TTFT ${displayContextUsage.lastTtftMs}ms`
                              : '—'}
                        </span>
                      </div>
                    </div>

                    <div
                      className="sudex-usage-cost-card"
                      data-testid="sudex-usage-cost-card"
                    >
                      <div className="sudex-usage-cost-head">
                        <span className="sudex-usage-setting-label">预估费用与缓存节省</span>
                        <Badge tone={sessionCostSummary.isLocalFree ? 'positive' : 'neutral'}>
                          {sessionCostSummary.isLocalFree
                            ? '本地免计费'
                            : sessionCostSummary.multiplier !== 1
                              ? `倍率 ${sessionCostSummary.multiplier}x`
                              : '参考单价'}
                        </Badge>
                      </div>
                      <div className="sudex-usage-cost-grid">
                        <div className="sudex-usage-stat">
                          <span className="sudex-usage-stat-label">本会话预估开销</span>
                          <span
                            className="sudex-usage-stat-value"
                            data-testid="sudex-usage-estimated-cost"
                          >
                            {sessionCostSummary.isLocalFree
                              ? '本地免计费 ($0.00)'
                              : formatUsdCost(sessionCostSummary.estimatedCostUsd)}
                          </span>
                        </div>
                        <div className="sudex-usage-stat">
                          <span className="sudex-usage-stat-label">KV 缓存已省</span>
                          <span
                            className="sudex-usage-stat-value sudex-usage-cache-saved"
                            data-positive={
                              !sessionCostSummary.isLocalFree && sessionCostSummary.cacheSavedUsd > 0
                                ? 'true'
                                : undefined
                            }
                            data-testid="sudex-usage-cache-saved"
                          >
                            {sessionCostSummary.isLocalFree
                              ? '—'
                              : sessionCostSummary.cacheSavedUsd > 0
                                ? `省 ${formatUsdCost(sessionCostSummary.cacheSavedUsd)} (${sessionCostSummary.cacheHitPercent}%)`
                                : '$0.0000'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div
                      className="sudex-usage-autocompact-row"
                      data-testid="sudex-usage-autocompact-note"
                    >
                      {`自动阈值压缩 · 达 ${activeModelCaps?.autoCompactPercent ?? 90}% 水位线或窗口超限时自动无损收敛`}
                    </div>

                    {displayContextUsage.hasCompactionSummary ? (
                      <div className="sudex-usage-note">
                        已启用历史摘要压缩（原对话记录在本地无损保留）
                      </div>
                    ) : null}

                    {client.compactThread && snapshot ? (
                      <div className="sudex-usage-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<Layers size={13.5} strokeWidth={1.7} />}
                          disabled={isStreaming || isAwaitingApproval || compacting}
                          loading={compacting}
                          onClick={() => {
                            setContextPopoverOpen(false);
                            void handleCompactThread();
                          }}
                          data-testid="sudex-compact-now-btn"
                        >
                          压缩历史上下文 (/compact)
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </Popover>
              ) : null}
              <div className="sudex-model-selector-wrap">
                <Popover
                  open={modelPopoverOpen}
                  onOpenChange={(open) => {
                    setModelPopoverOpen(open);
                    if (open) {
                      void refreshProvidersFromHost();
                    }
                  }}
                  side="top"
                  align="end"
                  className="sudex-picker-popover sudex-model-popover"
                  trigger={
                    <Button
                      variant="ghost"
                      size="xs"
                      className="sudex-composer-model-btn"
                      data-testid="sudex-model-selector"
                    >
                      <span className="sudex-footer-btn-text">{currentModelDisplay}</span>
                    </Button>
                  }
                >
                  <div
                    className="sudex-model-popover-body"
                    role="menu"
                    aria-label="选择模型"
                    data-testid="sudex-model-popover"
                  >
                    <div className="sudex-picker-popover-head">选择模型</div>
                    {groupedModelSections.length > 0 ? (
                      <div className="sudex-model-popover-scroll sk-scroll">
                        {groupedModelSections.map((sec) => (
                          <div key={sec.providerId} className="sudex-picker-group">
                            <div className="sudex-picker-group-label">{sec.groupTitle}</div>
                            <div className="sudex-picker-group-items">
                              {sec.models.map((m) => (
                                <button
                                  key={`${sec.providerId}:${m.id}`}
                                  type="button"
                                  role="menuitem"
                                  className="sudex-picker-option-row"
                                  data-active={m.isCurrent ? 'true' : undefined}
                                  onClick={() => void handleSelectModel(sec.providerId, m.id)}
                                  data-testid={`sudex-model-opt-${sec.providerId}-${m.id}`}
                                >
                                  <span className="sudex-picker-option-label">
                                    {m.displayLabel}
                                  </span>
                                  <span className="sudex-picker-option-check" aria-hidden="true">
                                    {m.isCurrent ? <Check size={13.5} strokeWidth={2} /> : null}
                                  </span>
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div
                        className="sudex-model-popover-empty"
                        data-testid="sudex-model-popover-empty"
                      >
                        尚未配置可用模型
                      </div>
                    )}
                    <div className="sudex-picker-divider" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      className="sudex-picker-footer-btn"
                      onClick={() => {
                        setModelPopoverOpen(false);
                        void handleOpenSettingsForProvider(activeProvider?.id);
                      }}
                      data-testid="sudex-model-open-settings"
                    >
                      <Settings size={13} strokeWidth={1.75} aria-hidden="true" />
                      <span>API 与模型设置…</span>
                    </button>
                  </div>
                </Popover>
              </div>
              {activeModelCaps?.supportsReasoning ? (
                allowedReasoningOptions.length > 1 ? (
                  <Popover
                    open={reasoningPopoverOpen}
                    onOpenChange={setReasoningPopoverOpen}
                    side="top"
                    align="end"
                    className="sudex-picker-popover sudex-reasoning-popover"
                    trigger={
                      <Button
                        variant="ghost"
                        size="xs"
                        className="sudex-composer-effort-btn"
                        data-elevated={
                          effectiveReasoningEffort !== 'auto' || fastMode ? 'true' : 'false'
                        }
                        data-tier={effectiveSliderTier}
                        data-fast={fastMode ? 'true' : undefined}
                        data-testid="sudex-reasoning-selector"
                      >
                        <span className="sudex-composer-effort-inner">
                          {fastMode ? (
                            <CodexBoltIcon
                              active
                              size={11.5}
                              className="sudex-composer-effort-fast-icon"
                            />
                          ) : null}
                          <span className="sudex-composer-effort-label">
                            {reasoningButtonLabel}
                          </span>
                        </span>
                      </Button>
                    }
                  >
                    <CodexReasoningSlider
                      options={allowedReasoningOptions}
                      defaultSliderValue={reasoningMenuMeta?.defaultSliderValue ?? 'medium'}
                      effectiveValue={effectiveReasoningEffort}
                      fastMode={fastMode}
                      modelDisplayLabel={currentModelDisplay}
                      onSelectEffort={(next, opts) => void handleSelectReasoningEffort(next, opts)}
                      onToggleFastMode={() => void handleToggleFastMode()}
                      onSwitchToModelPicker={() => {
                        setReasoningPopoverOpen(false);
                        void refreshProvidersFromHost();
                        setModelPopoverOpen(true);
                      }}
                    />
                  </Popover>
                ) : (
                  <Tooltip content="当前模型固定启用深度思考推理">
                    <span
                      className="sudex-composer-reasoning-tag"
                      data-testid="sudex-reasoning-fixed"
                    >
                      思考
                    </span>
                  </Tooltip>
                )
              ) : null}
              {isStreaming || isAwaitingApproval ? (
                <>
                  {canInFlightEnqueue && canSendDraft ? (
                    <>
                      <Tooltip content="加入下一轮排队，当前轮次完成后自动发送 (Alt+Enter)">
                        <Button
                          variant="secondary"
                          size="xs"
                          className="sudex-composer-queue-btn"
                          disabled={compacting}
                          onClick={() => void handleEnqueueInFlightPrompt('followUp')}
                          data-testid="sudex-followup-btn"
                        >
                          排队
                        </Button>
                      </Tooltip>
                      <Tooltip content="在当前步骤结束后立即注入本轮纠偏 (Enter)">
                        <Button
                          variant="primary"
                          size="xs"
                          icon={<CornerDownRight size={12} strokeWidth={2} />}
                          className="sudex-composer-steer-btn"
                          disabled={compacting}
                          onClick={() => void handleEnqueueInFlightPrompt('steer')}
                          data-testid="sudex-steer-btn"
                        >
                          插话
                        </Button>
                      </Tooltip>
                    </>
                  ) : null}
                  <Tooltip content="停止生成">
                    <IconButton
                      icon={<Square size={10} fill="currentColor" strokeWidth={2} />}
                      label="停止生成"
                      variant="primary"
                      size="sm"
                      className="sudex-composer-submit-btn sudex-composer-stop-btn"
                      onClick={() => void handleInterrupt()}
                      data-testid="sudex-stop-btn"
                    />
                  </Tooltip>
                </>
              ) : (
                <Tooltip content={canSendDraft ? '发送消息 (Enter)' : '输入内容后发送'}>
                  <IconButton
                    icon={<ArrowUp size={15} strokeWidth={2.25} />}
                    label="发送消息"
                    variant="primary"
                    size="sm"
                    className="sudex-composer-submit-btn"
                    disabled={!canSendDraft || isAwaitingApproval || compacting}
                    onClick={() => void submitPrompt(draft)}
                    data-testid="sudex-send-btn"
                  />
                </Tooltip>
              )}
            </div>
          }
        >
          <TextArea
            variant="bare"
            autoResize
            maxAutoHeight={200}
            aria-label="输入对话消息"
            placeholder={
              canInFlightEnqueue
                ? isAwaitingApproval
                  ? '可先输入插话纠偏或按 Alt+Enter 排队下一轮…'
                  : '补充插话纠偏 (Enter)，或按 Alt+Enter 排队下一轮…'
                : approvalMode === 'planOnly'
                  ? '先只读分析代码并制定计划（禁写与运行命令，Shift+Tab 切换模式）…'
                  : '和 SuDex 一起工作…'
            }
            rows={1}
            value={draft}
            onBeforeInput={(e) => {
              const inputType = (e.nativeEvent as InputEvent).inputType;
              if (
                suppressNextNewlineRef.current &&
                (inputType === 'insertLineBreak' || (e.nativeEvent as InputEvent).data === '\n')
              ) {
                e.preventDefault();
                suppressNextNewlineRef.current = false;
              }
            }}
            onChange={(e) => {
              let nextValue = e.target.value;
              let nextCursor = e.target.selectionStart ?? nextValue.length;
              if (suppressNextNewlineRef.current && nextValue.endsWith('\n')) {
                nextValue = nextValue.slice(0, -1);
                nextCursor = Math.min(nextCursor, nextValue.length);
                suppressNextNewlineRef.current = false;
              }
              setDraft(nextValue);
              setComposerCursor(nextCursor);
              setMentionDismissed(false);
              setSkillDismissed(false);
              setSlashDismissed(false);
            }}
            onSelect={(e) => {
              const target = e.currentTarget;
              setComposerCursor(target.selectionStart ?? target.value.length);
            }}
            onClick={(e) => {
              const target = e.currentTarget;
              setComposerCursor(target.selectionStart ?? target.value.length);
            }}
            onPaste={handleComposerPaste}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onBlur={() => {
              composingRef.current = false;
            }}
            onKeyDown={handleComposerKeyDown}
            data-testid="sudex-composer-input"
          />
        </ComposerCard>
      </div>
    </div>
  );

  return (
    <section
      className="sudex-panel"
      data-presentation={presentation}
      aria-label="SuDex 智能助手面板"
      onKeyDown={handlePanelKeyDown}
    >
      {!isSubViewChromeless || headerLeading || headerExtra || windowControls ? (
        <header
          className="sudex-panel-header"
          data-view={view}
          data-chromeless={isSubViewChromeless ? 'true' : undefined}
          data-empty-hero={view === 'chat' && isEmptyHero ? 'true' : undefined}
          data-has-window-controls={windowControls ? 'true' : undefined}
          onMouseDown={onHeaderMouseDown}
          onDoubleClick={onHeaderDoubleClick}
        >
          <div className="sudex-panel-header-main">
            {headerLeading ? (
              <div className="sudex-panel-header-leading">{headerLeading}</div>
            ) : null}
            {isSubViewChromeless ? null : view !== 'chat' ? (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setView('chat')}
                data-testid="sudex-back-to-chat"
              >
                返回对话
              </Button>
            ) : onRequestWorkspacePicker ? (
              <Tooltip
                content={
                  threadWorkspaceRoot
                    ? `工作区：${threadWorkspaceRoot}（点击切换）`
                    : '关联本地项目文件夹'
                }
                side="bottom"
              >
                <button
                  type="button"
                  className="sudex-header-folder-btn"
                  aria-label={
                    threadWorkspaceRoot
                      ? `当前项目 ${threadWorkspaceTag ?? ''}，点击切换`
                      : '关联本地项目文件夹'
                  }
                  onClick={onRequestWorkspacePicker}
                  data-testid="sudex-header-folder-btn"
                >
                  {threadWorkspaceTag ? (
                    <FolderOpen size={16} strokeWidth={1.75} />
                  ) : (
                    <Folder size={16} strokeWidth={1.75} />
                  )}
                </button>
              </Tooltip>
            ) : (
              <span
                className="sudex-header-folder-icon"
                aria-hidden="true"
              >
                {threadWorkspaceTag ? (
                  <FolderOpen size={16} strokeWidth={1.75} />
                ) : (
                  <Folder size={16} strokeWidth={1.75} />
                )}
              </span>
            )}
            {isSubViewChromeless ? null : (
              <>
                {view === 'chat' && presentation === 'workspace' && threadWorkspaceTag ? (
                  <>
                    <span className="sudex-header-breadcrumb-ws">{threadWorkspaceTag}</span>
                    <span className="sudex-header-breadcrumb-sep" aria-hidden="true">
                      /
                    </span>
                  </>
                ) : null}
                {view === 'chat' && snapshot && editingHeaderTitle ? (
                  <input
                    ref={headerTitleInputRef}
                    type="text"
                    className="sudex-header-title-input"
                    aria-label="编辑当前会话标题"
                    value={headerTitleDraft}
                    autoFocus
                    maxLength={80}
                    onMouseDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onChange={(e) => setHeaderTitleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        void commitHeaderTitleRename(headerTitleDraft);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setEditingHeaderTitle(false);
                      }
                    }}
                    onBlur={() => {
                      if (performance.now() - headerRenameOpenedAtRef.current < 220) {
                        requestAnimationFrame(() => {
                          headerTitleInputRef.current?.focus();
                        });
                        return;
                      }
                      void commitHeaderTitleRename(headerTitleDraft);
                    }}
                    data-testid="sudex-header-title-input"
                  />
                ) : (
                  <div
                    className="sudex-header-title"
                    data-muted={view === 'chat' && isEmptyHero ? 'true' : undefined}
                    data-editable={
                      view === 'chat' && snapshot && client.renameThread ? 'true' : undefined
                    }
                    title={
                      view === 'chat' && snapshot && client.renameThread
                        ? '双击重命名当前会话'
                        : undefined
                    }
                    onDoubleClick={
                      view === 'chat' && snapshot && client.renameThread
                        ? (e) => {
                            e.stopPropagation();
                            startEditingHeaderTitle();
                          }
                        : undefined
                    }
                    data-testid="sudex-header-title"
                  >
                    {headerTitle}
                  </div>
                )}
                {view === 'chat' && snapshot?.worktreeBranch ? (
                  <Tooltip
                    content={`独立 Git Worktree 分支：${snapshot.worktreeBranch}（点击审阅与合入主分支）`}
                    side="bottom"
                  >
                    <button
                      type="button"
                      className="sudex-header-wt-badge sudex-header-wt-btn"
                      onClick={() => {
                        setChangesDrawerOpen(true);
                        setChangesDrawerTab('git');
                      }}
                      data-testid="sudex-worktree-badge"
                    >
                      <GitBranch size={11.5} strokeWidth={1.85} aria-hidden="true" />
                      <span>{snapshot.worktreeBranch}</span>
                    </button>
                  </Tooltip>
                ) : null}
              </>
            )}
            {view === 'chat' && isAwaitingApproval ? (
              <Badge tone="accent">等待审批确认</Badge>
            ) : view === 'chat' && isStreaming ? (
              <Spinner size={14} />
            ) : null}
          </div>
          <div className="sudex-panel-header-actions">
            {view === 'chat' &&
            presentation === 'workspace' &&
            (!isEmptyThread || gitFileCount > 0 || Boolean(snapshot?.worktreeBranch)) ? (
              <div className="sudex-header-tool-strip">
                <DropdownMenu
                  side="bottom"
                  align="end"
                  tooltip="更多会话操作"
                  trigger={
                    <IconButton
                      icon={<MoreHorizontal size={16} strokeWidth={1.75} />}
                      label="更多会话操作"
                      variant="ghost"
                      size="sm"
                      data-testid="sudex-header-more-btn"
                    />
                  }
                  items={[
                    {
                      id: 'header-cmd-palette',
                      label: '全局命令面板 (Ctrl+K)',
                      icon: <Command size={14} strokeWidth={1.7} />,
                      onSelect: () => {
                        setCommandPaletteOpen(true);
                      },
                    },
                    {
                      id: 'header-find-in-thread',
                      label: '在当前会话中查找 (Ctrl+F)',
                      icon: <Search size={14} strokeWidth={1.7} />,
                      onSelect: openThreadFindBar,
                    },
                    ...(snapshot && client.renameThread
                      ? [
                          {
                            id: 'header-rename-thread',
                            label: '重命名当前会话…',
                            icon: <SquarePen size={14} strokeWidth={1.7} />,
                            onSelect: startEditingHeaderTitle,
                          },
                        ]
                      : []),
                    ...(client.compactThread
                      ? [
                          {
                            id: 'header-compact',
                            label: '压缩历史上下文 (/compact)',
                            icon: <Layers size={14} strokeWidth={1.7} />,
                            disabled: isStreaming || isAwaitingApproval || compacting,
                            onSelect: () => {
                              void handleCompactThread();
                            },
                          },
                        ]
                      : []),
                    {
                      id: 'header-export-md-file',
                      label: '导出会话为 Markdown 文件…',
                      icon: <Download size={14} strokeWidth={1.7} />,
                      onSelect: () => {
                        void handleExportMarkdownFile();
                      },
                    },
                    {
                      id: 'header-export-md',
                      label: '复制会话 Markdown',
                      icon: <Share size={14} strokeWidth={1.7} />,
                      onSelect: handleExportThreadMarkdown,
                    },
                    {
                      id: 'header-api-settings',
                      label: '模型与 API 设置…',
                      icon: <Settings size={14} strokeWidth={1.7} />,
                      onSelect: () => {
                        void handleOpenSettingsForProvider(activeProvider?.id, 'models');
                      },
                    },
                  ]}
                />
                <Tooltip content="导出会话 Markdown" side="bottom">
                  <IconButton
                    icon={<Share size={15} strokeWidth={1.75} />}
                    label="导出会话 Markdown"
                    variant="ghost"
                    size="sm"
                    onClick={handleExportThreadMarkdown}
                    data-testid="sudex-header-export-btn"
                  />
                </Tooltip>
                <Tooltip content="切换输出内容、后台进程与子智能体概览" side="bottom">
                  <IconButton
                    icon={<ListTodo size={16} strokeWidth={1.75} />}
                    label="输出内容与后台进程概览"
                    variant="ghost"
                    size="sm"
                    active={inspectorCardOpen && !changesDrawerOpen}
                    className="sudex-header-pill-toggle"
                    onClick={() => {
                      if (changesDrawerOpen) {
                        setChangesDrawerOpen(false);
                        userToggledInspectorRef.current = true;
                        setInspectorCardOpen(true);
                      } else {
                        setInspectorCardOpen((v) => {
                          const next = !v;
                          userToggledInspectorRef.current = next;
                          return next;
                        });
                      }
                    }}
                    data-testid="sudex-inspector-card-toggle"
                  />
                </Tooltip>
                <Tooltip
                  content={
                    totalChangesBadgeCount > 0
                      ? `变更与 Git 工作树 (${totalChangesBadgeCount})`
                      : '展开/收起变更与 Git 侧栏'
                  }
                  side="bottom"
                >
                  <IconButton
                    icon={<PanelRight size={16} strokeWidth={1.75} />}
                    label={
                      totalChangesBadgeCount > 0
                        ? `本会话变更与工作树 (${totalChangesBadgeCount})`
                        : '展开变更与 Git 侧栏'
                    }
                    variant="ghost"
                    size="sm"
                    active={changesDrawerOpen}
                    className="sudex-header-pill-toggle"
                    onClick={() => {
                      setChangesDrawerOpen((v) => {
                        const next = !v;
                        if (next) {
                          if (
                            changesCount === 0 &&
                            (gitFileCount > 0 || Boolean(snapshot?.worktreeBranch)) &&
                            client.inspectGitWorkingTree
                          ) {
                            setChangesDrawerTab('git');
                          } else if (changesCount > 0 && changesDrawerTab === 'preview') {
                            setChangesDrawerTab('net');
                          }
                        }
                        return next;
                      });
                    }}
                    data-testid="sudex-changes-drawer-toggle"
                  />
                </Tooltip>
              </div>
            ) : view === 'chat' && presentation === 'sidebar' && totalChangesBadgeCount > 0 ? (
              <Button
                variant={changesDrawerOpen ? 'secondary' : 'ghost'}
                size="xs"
                icon={<FileDiff size={13} strokeWidth={1.7} />}
                aria-label={`本会话变更 (${totalChangesBadgeCount})`}
                onClick={() => setChangesDrawerOpen((v) => !v)}
                data-testid="sudex-changes-drawer-toggle"
              >
                {`${totalChangesBadgeCount}`}
              </Button>
            ) : null}
            {headerExtra ? (
              <div className="sudex-panel-header-extra">{headerExtra}</div>
            ) : null}
            {!isSubViewChromeless ? (
              <Tooltip content="全局命令面板 (Ctrl+K)" side="bottom">
                <IconButton
                  icon={<Command size={14.5} strokeWidth={1.8} />}
                  label="全局命令面板 (Ctrl+K)"
                  variant={commandPaletteOpen ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={() => setCommandPaletteOpen((v) => !v)}
                  data-testid="sudex-command-palette-trigger"
                />
              </Tooltip>
            ) : null}
            {hideHeaderNavigation ? null : (
              <>
                <Tooltip content="新建对话">
                  <IconButton
                    icon={<Plus size={15} strokeWidth={1.8} />}
                    label="新建对话"
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleNewThread()}
                    data-testid="sudex-new-thread-btn"
                  />
                </Tooltip>
                <Tooltip content="历史对话与搜索 (Ctrl+H)">
                  <IconButton
                    icon={<Clock size={15} strokeWidth={1.7} />}
                    label="历史对话与搜索"
                    variant={view === 'history' ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={openHistoryView}
                    data-testid="sudex-history-btn"
                  />
                </Tooltip>
                <Tooltip content={settingsTooltip}>
                  <IconButton
                    icon={<Settings size={15} strokeWidth={1.7} />}
                    label={hasExtensionsTabs ? '设置' : '模型与 API 设置'}
                    variant={view === 'settings' ? 'secondary' : 'ghost'}
                    size="sm"
                    onClick={() =>
                      setView((cur) => (cur === 'settings' ? 'chat' : 'settings'))
                    }
                    data-testid="sudex-settings-btn"
                  />
                </Tooltip>
              </>
            )}
            {onClose ? (
              <Tooltip content="收起 SuDex 助手 (Ctrl+Shift+I)">
                <IconButton
                  icon={<X size={15} strokeWidth={1.8} />}
                  label="收起 SuDex 助手"
                  variant="ghost"
                  size="sm"
                  onClick={onClose}
                  data-testid="sudex-close-btn"
                />
              </Tooltip>
            ) : null}
            {windowControls}
          </div>
        </header>
      ) : null}

      {view === 'chat' ? (
        <div className="sudex-chat-body-split">
          <div
            className="sudex-chat-stage sk-scroll"
            data-empty-hero={isEmptyHero ? 'true' : undefined}
          >
            {threadFindOpen ? (
              <div
                className="sudex-thread-find-bar"
                role="search"
                aria-label="当前会话内查找"
                data-testid="sudex-thread-find-bar"
              >
                <Search
                  size={13.5}
                  strokeWidth={1.85}
                  className="sudex-thread-find-icon"
                  aria-hidden="true"
                />
                <input
                  ref={threadFindInputRef}
                  type="text"
                  className="sudex-thread-find-input"
                  aria-label="查找会话关键词"
                  placeholder="在当前会话与执行记录中查找…"
                  value={threadFindQuery}
                  onChange={(e) => setThreadFindQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setThreadFindOpen(false);
                      return;
                    }
                    if (e.key === 'Enter' && threadFindMatches.length > 0) {
                      e.preventDefault();
                      if (e.shiftKey) {
                        setThreadFindActiveIdx(
                          (idx) =>
                            (idx - 1 + threadFindMatches.length) % threadFindMatches.length,
                        );
                      } else {
                        setThreadFindActiveIdx((idx) => (idx + 1) % threadFindMatches.length);
                      }
                    }
                  }}
                  data-testid="sudex-thread-find-input"
                />
                <span
                  className="sudex-thread-find-count"
                  data-empty={
                    threadFindQuery.trim() && threadFindMatches.length === 0 ? 'true' : undefined
                  }
                  data-testid="sudex-thread-find-count"
                >
                  {threadFindQuery.trim()
                    ? threadFindMatches.length > 0
                      ? `${safeFindIdx + 1} / ${threadFindMatches.length}`
                      : '无匹配'
                    : '输入关键词'}
                </span>
                <Inline gap={1}>
                  <IconButton
                    icon={<ChevronUp size={13.5} strokeWidth={1.9} />}
                    label="上一个匹配 (Shift+Enter)"
                    variant="ghost"
                    size="xs"
                    disabled={threadFindMatches.length === 0}
                    onClick={() =>
                      setThreadFindActiveIdx(
                        (idx) =>
                          (idx - 1 + threadFindMatches.length) % threadFindMatches.length,
                      )
                    }
                    data-testid="sudex-thread-find-prev"
                  />
                  <IconButton
                    icon={<ChevronDown size={13.5} strokeWidth={1.9} />}
                    label="下一个匹配 (Enter)"
                    variant="ghost"
                    size="xs"
                    disabled={threadFindMatches.length === 0}
                    onClick={() =>
                      setThreadFindActiveIdx((idx) => (idx + 1) % threadFindMatches.length)
                    }
                    data-testid="sudex-thread-find-next"
                  />
                  <IconButton
                    icon={<X size={13.5} strokeWidth={1.9} />}
                    label="关闭会话内查找 (Esc)"
                    variant="ghost"
                    size="xs"
                    onClick={() => setThreadFindOpen(false)}
                    data-testid="sudex-thread-find-close"
                  />
                </Inline>
              </div>
            ) : null}
            <div
              ref={transcriptRef}
              className="sudex-transcript sk-scroll"
              onScroll={handleTranscriptScroll}
              data-testid="sudex-transcript"
            >
              <div className="sudex-transcript-inner">
                {statusBanner ? (
                  <div className={isEmptyHero ? 'sudex-hero-notice' : undefined}>
                    <Notice
                      tone={statusBanner.tone}
                      onDismiss={() => setStatusBanner(null)}
                    >
                      {statusBanner.text}
                    </Notice>
                  </div>
                ) : null}

                {isEmptyThread ? (
                  isEmptyHero ? (
                    <div className="sudex-empty-hero">
                      <div className="sudex-hero-mark" aria-hidden="true">
                        <Layers size={20} strokeWidth={1.7} />
                      </div>
                      <h1 className="sudex-hero-title">今天想推进什么？</h1>
                      {heroProjectSlot ? (
                        <div className="sudex-hero-project-slot">{heroProjectSlot}</div>
                      ) : (
                        <div className="sudex-hero-sub">
                          {threadWorkspaceTag ? (
                            <>
                              <span>{`项目 · ${threadWorkspaceTag}`}</span>
                              <span aria-hidden="true">·</span>
                              <span>支持 @ 引用文件与受控原子改码</span>
                            </>
                          ) : (
                            <span>选择项目目录即可直接检索代码与受控改码</span>
                          )}
                        </div>
                      )}
                      {needsApiKeySetup ? (
                        <div className="sudex-hero-notice">
                          <Notice tone="info" title="当前服务商尚未填写 API 密钥">
                            <Stack gap={2}>
                              <Text size="small" tone="secondary">
                                前往设置填入密钥存入凭据箱，或直接切换至本地免密钥 Ollama 模型。
                              </Text>
                              <Inline gap={2} wrap>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  icon={<Settings size={13} strokeWidth={1.7} />}
                                  onClick={() => void handleOpenSettingsForProvider(activeProvider?.id)}
                                >
                                  配置 API 密钥
                                </Button>
                              </Inline>
                            </Stack>
                          </Notice>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="sudex-empty-welcome">
                      <Stack gap={4}>
                        <div className="sudex-sidebar-hero">
                          <div className="sudex-hero-mark sudex-hero-mark-sm" aria-hidden="true">
                            <Layers size={16} strokeWidth={1.7} />
                          </div>
                          <div className="sudex-sidebar-hero-copy">
                            <Text size="label">今天想推进什么？</Text>
                            <Text size="small" tone="muted">
                              {threadWorkspaceTag
                                ? `已关联 ${threadWorkspaceTag} · 支持 @ 引用文件`
                                : '支持上下文检索与受控文件修改'}
                            </Text>
                          </div>
                        </div>

                        {needsApiKeySetup ? (
                          <Notice tone="info" title="当前服务商尚未填写 API 密钥">
                            <Stack gap={2}>
                              <Text size="small" tone="secondary">
                                前往设置填入密钥，或切换至本地免密钥 Ollama 模型。
                              </Text>
                              <Inline gap={2} wrap>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  icon={<Settings size={13} strokeWidth={1.7} />}
                                  onClick={() => void handleOpenSettingsForProvider(activeProvider?.id)}
                                >
                                  配置 API 密钥
                                </Button>
                              </Inline>
                            </Stack>
                          </Notice>
                        ) : null}

                        <div className="sudex-starter-grid">
                          {STARTER_PROMPTS.map((prompt) => (
                            <Button
                              key={prompt}
                              variant="secondary"
                              size="sm"
                              onClick={() => setDraft(prompt)}
                            >
                              {prompt}
                            </Button>
                          ))}
                        </div>
                      </Stack>
                    </div>
                  )
                ) : (
                  <div className="sudex-message-list">
                    {(() => {
                      const entries = partitionTranscriptEntries(
                        snapshot.items,
                        snapshot.turns,
                        runningTurnIds,
                        failedTurnIds,
                        turnDurationSecMap,
                      );
                      let lastShownUserTs = 0;
                      const renderSingleItem = (item: ConversationItem) => {
                        let userTimestampLabel: string | null = null;
                        if (item.kind === 'userMessage' && item.createdAt > 0) {
                          if (
                            lastShownUserTs === 0 ||
                            Math.abs(item.createdAt - lastShownUserTs) >= 10 * 60 * 1000
                          ) {
                            userTimestampLabel = formatTurnTimestamp(item.createdAt);
                            lastShownUserTs = item.createdAt;
                          }
                        }
                        const failedRetryInfo =
                          item.kind === 'systemNotice' &&
                          item.tone === 'danger' &&
                          item.turnId
                            ? failedTurnRetryMap.get(item.turnId) ?? null
                            : null;
                        const lastTurnId =
                          snapshot.turns.length > 0
                            ? snapshot.turns[snapshot.turns.length - 1]!.id
                            : null;
                        const showBudgetContinue = Boolean(
                          item.kind === 'systemNotice' &&
                            item.tone === 'warning' &&
                            item.turnId &&
                            item.turnId === lastTurnId &&
                            (item.text.includes('工具调用安全上限') ||
                              item.text.includes('工具调用上限')),
                        );
                        const canUndoTurn = Boolean(
                          client.undoTurnEdits &&
                            item.kind === 'assistantMessage' &&
                            item.turnId &&
                            lastAssistantItemIds.has(item.id) &&
                            reversibleTurnIds.has(item.turnId) &&
                            !runningTurnIds.has(item.turnId),
                        );
                        return (
                          <ConversationItemRow
                            key={item.id}
                            item={item}
                            userTimestampLabel={userTimestampLabel}
                            turnDurationSec={
                              item.turnId ? (turnDurationSecMap.get(item.turnId) ?? null) : null
                            }
                            highlighted={
                              highlightedItemId === item.id || activeFindHit?.itemId === item.id
                            }
                            forceOpenReasoning={Boolean(
                              activeFindHit?.itemId === item.id && activeFindHit.hasReasoningMatch,
                            )}
                            providerById={providerById}
                            isTurnRunning={Boolean(item.turnId && runningTurnIds.has(item.turnId))}
                            isFailedTurn={Boolean(item.turnId && failedTurnIds.has(item.turnId))}
                            approvingId={approvingId}
                            undoingItemId={undoingItemId}
                            undoingTurnId={undoingTurnId}
                            canUndo={Boolean(client.undoActionEdit)}
                            canUndoTurn={canUndoTurn}
                            canFork={Boolean(client.forkThread) && !forkingTurnId}
                            isBusy={
                              isStreaming ||
                              isAwaitingApproval ||
                              compacting ||
                              Boolean(revertingFilePath) ||
                              Boolean(undoingTurnId)
                            }
                            canRetry={
                              !isStreaming &&
                              !isAwaitingApproval &&
                              !compacting &&
                              !revertingFilePath &&
                              !undoingTurnId
                            }
                            failedRetryInfo={failedRetryInfo}
                            showBudgetContinue={showBudgetContinue}
                            onCopyCode={handleCopyCode}
                            onCopyMessage={handleCopyPlainText}
                            onOpenFileRef={
                              client.readFilePreview ? handleOpenFileRef : undefined
                            }
                            onRequestApplyCode={
                              client.previewFileApply && client.applyFileContent && snapshot
                                ? handleRequestApplyCodeBlock
                                : undefined
                            }
                            onForkFromTurn={handleForkFromTurn}
                            onRespondApproval={handleRespondApproval}
                            onRespondUserInput={handleRespondUserInput}
                            onUndoAction={handleUndoAction}
                            onUndoTurn={handleUndoTurnEdits}
                            onContinueBudgetTurn={handleContinueBudgetTurn}
                            onRetryTurn={handleRetryFailedTurn}
                            onOpenProviderSettings={(pid) => void handleOpenSettingsForProvider(pid)}
                          />
                        );
                      };

                      const shouldWindow =
                        !showAllTranscript && entries.length > TRANSCRIPT_WINDOW_SIZE;
                      const visibleEntries = shouldWindow
                        ? entries.slice(entries.length - TRANSCRIPT_WINDOW_SIZE)
                        : entries;
                      const hiddenEntryCount = entries.length - visibleEntries.length;

                      return (
                        <>
                          {hiddenEntryCount > 0 ? (
                            <button
                              type="button"
                              className="sudex-transcript-older-btn"
                              onClick={() => setShowAllTranscript(true)}
                              data-testid="sudex-transcript-load-older"
                            >
                              {`展开更早的 ${hiddenEntryCount} 组对话记录`}
                            </button>
                          ) : null}
                          {visibleEntries.map((entry) => {
                            if (entry.type === 'single') {
                              return renderSingleItem(entry.item);
                            }
                            const containsHighlighted = Boolean(
                              (highlightedItemId &&
                                entry.items.some((inner) => inner.id === highlightedItemId)) ||
                                (activeFindHit &&
                                  entry.items.some((inner) => inner.id === activeFindHit.itemId)),
                            );
                            return (
                              <TurnProcessGroup
                                key={entry.id}
                                summaryLabel={entry.summaryLabel}
                                defaultOpen={entry.defaultOpen}
                                forceOpen={containsHighlighted}
                              >
                                {entry.items.map((inner) => renderSingleItem(inner))}
                              </TurnProcessGroup>
                            );
                          })}
                        </>
                      );
                    })()}
                  </div>
                )}

                {pendingConsent ? (
                  <div
                    className="sudex-consent-box"
                    data-testid="sudex-destination-consent"
                  >
                    <Notice
                      tone="warning"
                      title={`确认向公网服务商「${pendingConsent.providerName}」发送本地历史上下文？`}
                    >
                      <Stack gap={3}>
                        <Text size="small" tone="secondary">
                          当前会话包含本地回环模型对话记录。确认后将向目标接口{' '}
                          {sanitizeUrlForDisplay(pendingConsent.endpoint)} 发送可移植上下文，并记住该服务商授权。
                        </Text>
                        <Inline gap={2} wrap>
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => void handleConfirmExternalConsent()}
                            data-testid="sudex-consent-confirm"
                          >
                            确认并继续发送
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setPendingConsent(null)}
                          >
                            取消
                          </Button>
                        </Inline>
                      </Stack>
                    </Notice>
                  </div>
                ) : null}
              </div>
            </div>

            <footer className="sudex-composer-dock">
              {renderComposerFrame()}
              {isEmptyHero ? (
                <div
                  className="sudex-hero-starters"
                  data-obscured={
                    slashPopupOpen || skillPopupOpen || mentionPopupOpen ? 'true' : undefined
                  }
                  data-testid="sudex-starter-grid"
                >
                  {STARTER_PROMPTS.map((prompt) => (
                    <Button
                      key={prompt}
                      variant="secondary"
                      size="sm"
                      onClick={() => setDraft(prompt)}
                    >
                      {prompt}
                    </Button>
                  ))}
                </div>
              ) : null}
            </footer>
          </div>

          {presentation === 'workspace' &&
          (!isEmptyThread || bgProcesses.length > 0) &&
          inspectorCardOpen &&
          !changesDrawerOpen ? (
            <InspectorRail
              artifacts={threadArtifacts}
              subagents={subagentExecutionSummary.items}
              runningSubagentCount={subagentExecutionSummary.runningCount}
              completedSubagentCount={subagentExecutionSummary.completedCount}
              bgProcesses={client.listBackgroundProcesses ? bgProcesses : undefined}
              stoppingBgHandleId={stoppingBgHandleId}
              onQuickCreateOutput={handleQuickCreateOutput}
              onOpenArtifact={(art) => {
                setSelectedBgLogArtifact(null);
                if (art.kind === 'diff') {
                  setChangesDrawerOpen(true);
                  setChangesDrawerTab('net');
                } else {
                  setSelectedArtifactId(art.id);
                  setChangesDrawerOpen(true);
                  setChangesDrawerTab('artifact');
                }
              }}
              onJumpToSubagent={jumpToTranscriptItem}
              onOpenBgProcess={handleOpenBgProcess}
              onStopBgProcess={client.stopBackgroundProcess ? handleStopBgProcess : undefined}
            />
          ) : null}

          {changesDrawerOpen ? (
            <aside
              className="sudex-changes-drawer"
              data-wide={
                diffRenderMode === 'split' ||
                changesDrawerTab === 'artifact' ||
                changesDrawerTab === 'git' ||
                Boolean(codeApplyDraft)
                  ? 'true'
                  : undefined
              }
              data-testid="sudex-changes-drawer"
              aria-label="本会话代码变更与源码预览"
            >
              <div className="sudex-changes-drawer-head">
                <Inline gap={2}>
                  {changesDrawerTab === 'artifact' ? (
                    <Eye size={14} strokeWidth={1.75} />
                  ) : changesDrawerTab === 'preview' ? (
                    codeApplyDraft ? (
                      <FileDiff size={14} strokeWidth={1.75} />
                    ) : (
                      <FileCode2 size={14} strokeWidth={1.75} />
                    )
                  ) : changesDrawerTab === 'git' ? (
                    <GitBranch size={14} strokeWidth={1.75} />
                  ) : (
                    <FileDiff size={14} strokeWidth={1.7} />
                  )}
                  <Text size="label">
                    {changesDrawerTab === 'artifact'
                      ? '产物预览与源码'
                      : changesDrawerTab === 'preview'
                        ? codeApplyDraft
                          ? '代码块受控应用预览'
                          : '源码证据预览'
                        : changesDrawerTab === 'git'
                          ? `Git 工作树 (${gitFileCount})`
                          : `本会话变更 (${changesCount})`}
                  </Text>
                </Inline>
                <Inline gap={1}>
                  {((changesDrawerTab === 'net' ||
                    changesDrawerTab === 'git' ||
                    changesDrawerTab === 'steps') &&
                    (changesCount > 0 || gitFileCount > 0 || threadDiffActions.length > 0)) ||
                  (changesDrawerTab === 'preview' && Boolean(codeApplyDraft?.preview)) ? (
                    <SegmentedControl
                      size="sm"
                      aria-label="差异排版切换"
                      value={diffRenderMode}
                      onValueChange={(next) => setDiffRenderMode(next as DiffRenderMode)}
                      options={[
                        { value: 'unified', label: '统一' },
                        { value: 'split', label: '并排' },
                      ]}
                    />
                  ) : null}
                  <IconButton
                    icon={<X size={13} strokeWidth={1.8} />}
                    size="xs"
                    variant="ghost"
                    label="关闭变更抽屉"
                    onClick={() => setChangesDrawerOpen(false)}
                  />
                </Inline>
              </div>

              {Boolean(client.inspectGitWorkingTree) ||
              changesCount > 0 ||
              selectedArtifact !== null ||
              changesDrawerTab === 'artifact' ||
              codeApplyDraft !== null ||
              filePreview !== null ||
              filePreviewLoading ||
              filePreviewError !== null ? (
                <div className="sudex-changes-drawer-tabs">
                  <SegmentedControl
                    size="sm"
                    aria-label="变更审阅视图切换"
                    value={changesDrawerTab}
                    onValueChange={(next) =>
                      setChangesDrawerTab(
                        next as 'net' | 'git' | 'steps' | 'preview' | 'artifact',
                      )
                    }
                    options={[
                      { value: 'net', label: `按文件净变更 (${changesCount})` },
                      ...(client.inspectGitWorkingTree
                        ? [{ value: 'git', label: `Git 工作树 (${gitFileCount})` }]
                        : []),
                      { value: 'steps', label: `逐次记录 (${threadDiffActions.length})` },
                      ...(codeApplyDraft || filePreview || filePreviewLoading || filePreviewError
                        ? [{ value: 'preview', label: codeApplyDraft ? '应用预览' : '源码预览' }]
                        : []),
                      ...(selectedArtifact || changesDrawerTab === 'artifact'
                        ? [{ value: 'artifact', label: '产物预览' }]
                        : []),
                    ]}
                  />
                </div>
              ) : null}

              <div
                ref={previewContainerRef}
                className="sudex-changes-drawer-body sk-scroll"
              >
                {changesDrawerTab === 'git' ? (
                  <GitWorkingTreePane
                    overview={gitOverview}
                    loading={gitLoading}
                    committing={gitCommitting}
                    mergingWorktree={gitMerging}
                    error={gitError}
                    diffMode={diffRenderMode}
                    isBusy={isStreaming || isAwaitingApproval || compacting}
                    onRefresh={() => void refreshGitWorkingTree()}
                    onOpenFileRef={client.readFilePreview ? handleOpenFileRef : undefined}
                    onCommit={handleCommitGitChanges}
                    onMergeWorktree={
                      client.mergeThreadWorktree ? handleMergeThreadWorktree : undefined
                    }
                  />
                ) : changesDrawerTab === 'artifact' ? (
                  selectedArtifact ? (
                    <ArtifactPreviewPane
                      artifact={selectedArtifact}
                      onJumpToItem={jumpToTranscriptItem}
                      onCopySuccess={(lbl) => toast(`已复制「${lbl}」`, { tone: 'positive' })}
                    />
                  ) : (
                    <EmptyState
                      icon={<Eye size={16} strokeWidth={1.7} />}
                      title="暂无可预览产物"
                      description="当模型输出 HTML、SVG、表格或代码块后，可从右侧输出内容一键打开预览。"
                    />
                  )
                ) : changesDrawerTab === 'preview' ? (
                  codeApplyDraft ? (
                    <div
                      className="sudex-code-apply-preview-card"
                      data-testid="sudex-code-apply-preview-card"
                    >
                      <div className="sudex-code-apply-head">
                        <div className="sudex-code-apply-meta">
                          <span className="sudex-file-preview-path">{codeApplyDraft.path}</span>
                          {codeApplyDraft.preview ? (
                            <Inline gap={1} wrap>
                              <Badge tone={codeApplyDraft.preview.existedBefore ? 'accent' : 'positive'}>
                                {codeApplyDraft.preview.existedBefore ? '覆盖更新' : '新建文件'}
                              </Badge>
                              <span className="sudex-net-diff-stats">
                                <span className="sudex-diff-stat-add">{`+${codeApplyDraft.preview.addedLines}`}</span>
                                <span className="sudex-diff-stat-del">{`-${codeApplyDraft.preview.removedLines}`}</span>
                              </span>
                            </Inline>
                          ) : null}
                        </div>
                        <Inline gap={1}>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={codeApplyDraft.applying}
                            onClick={() => {
                              setCodeApplyDraft(null);
                              setChangesDrawerTab('net');
                            }}
                            data-testid="sudex-cancel-code-apply-btn"
                          >
                            取消
                          </Button>
                          <Button
                            variant="primary"
                            size="xs"
                            icon={<Check size={12} strokeWidth={2} />}
                            loading={codeApplyDraft.applying}
                            disabled={
                              codeApplyDraft.loading ||
                              !codeApplyDraft.preview ||
                              codeApplyDraft.preview.unchanged ||
                              approvalMode === 'planOnly' ||
                              isStreaming ||
                              isAwaitingApproval ||
                              compacting
                            }
                            onClick={() => void handleConfirmApplyCodeBlock()}
                            data-testid="sudex-confirm-code-apply-btn"
                          >
                            {codeApplyDraft.preview?.unchanged ? '内容一致无需写入' : '确认写入文件'}
                          </Button>
                        </Inline>
                      </div>
                      {approvalMode === 'planOnly' ? (
                        <Notice tone="warning">
                          当前为规划只读模式（PlanOnly），请先切换至请求批准或自动改码模式后再确认写入。
                        </Notice>
                      ) : null}
                      {codeApplyDraft.error ? (
                        <Notice tone="danger">{codeApplyDraft.error}</Notice>
                      ) : null}
                      {codeApplyDraft.loading ? (
                        <div className="sudex-thinking-placeholder">
                          <Spinner size={14} />
                          <Text size="small" tone="muted">
                            正在对比工作区文件并生成差异预览…
                          </Text>
                        </div>
                      ) : codeApplyDraft.preview ? (
                        <DiffViewerCard
                          filename={codeApplyDraft.path}
                          diff={codeApplyDraft.preview.unifiedDiff}
                          mode={diffRenderMode}
                        />
                      ) : null}
                    </div>
                  ) : filePreviewLoading ? (
                    <div className="sudex-thinking-placeholder">
                      <Spinner size={14} />
                      <Text size="small" tone="muted">
                        正在读取源码片段…
                      </Text>
                    </div>
                  ) : filePreviewError ? (
                    <Notice tone="danger">{filePreviewError}</Notice>
                  ) : filePreview ? (
                    <div
                      className="sudex-file-preview-pane"
                      data-testid="sudex-file-preview-pane"
                    >
                      <div className="sudex-file-preview-head">
                        <span className="sudex-file-preview-path">
                          {filePreview.path}
                        </span>
                        <Inline gap={1} wrap>
                          {filePreview.focusLine ? (
                            <Badge tone="accent">{`定位第 ${filePreview.focusLine} 行`}</Badge>
                          ) : null}
                          <span className="sudex-file-preview-range">
                            {`L${filePreview.startLine}–L${filePreview.endLine} / 共 ${filePreview.totalLines} 行`}
                          </span>
                        </Inline>
                      </div>
                      <div className="sudex-file-preview-lines sk-scroll">
                        {filePreview.lines.map((ln) => {
                          const isFocus = filePreview.focusLine === ln.lineNumber;
                          return (
                            <div
                              key={ln.lineNumber}
                              className="sudex-file-preview-row"
                              data-line={ln.lineNumber}
                              data-focus={isFocus ? 'true' : undefined}
                              data-testid={
                                isFocus ? 'sudex-preview-focus-line' : undefined
                              }
                            >
                              <span className="sudex-file-preview-ln">{ln.lineNumber}</span>
                              <span className="sudex-file-preview-code">{ln.text || ' '}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <EmptyState
                      icon={<FileCode2 size={16} strokeWidth={1.7} />}
                      title="暂无源码预览"
                      description="点击回复中的代码路径引用（如 file.ts:42）即可在此处定位源码上下文。"
                    />
                  )
                ) : changesDrawerTab === 'steps' ? (
                  threadDiffActions.length > 0 ? (
                    threadDiffActions.map((act) => (
                      <DiffViewerCard
                        key={act.id}
                        filename={act.targetLabel}
                        diff={act.diffPreview!}
                        mode={diffRenderMode}
                      />
                    ))
                  ) : (
                    <EmptyState
                      icon={<FileDiff size={16} strokeWidth={1.7} />}
                      title="暂无分步变更记录"
                      description="模型每次执行受控文件编辑后，此处可回看单步操作对应的差异快照。"
                    />
                  )
                ) : netFileDiffs.length > 0 ? (
                  netFileDiffs.map((entry) => (
                    <div
                      key={entry.filePath}
                      className="sudex-net-diff-card"
                      data-filepath={entry.filePath}
                      data-source={entry.source}
                      data-testid="sudex-net-diff-card"
                    >
                      <div className="sudex-net-diff-head">
                        <div className="sudex-net-diff-meta">
                          {client.readFilePreview ? (
                            <button
                              type="button"
                              className="sudex-net-diff-path-btn"
                              onClick={() => void handleOpenFileRef(entry.filePath, null)}
                            >
                              {entry.filePath}
                            </button>
                          ) : (
                            <span className="sudex-net-diff-path">
                              {entry.filePath}
                            </span>
                          )}
                          <Inline gap={1} wrap>
                            {entry.source === 'shellDetected' ? (
                              <Badge tone="neutral">命令行改动</Badge>
                            ) : entry.editCount > 1 ? (
                              <Badge tone="accent">{`合并 ${entry.editCount} 次修改`}</Badge>
                            ) : null}
                            {entry.source === 'fileEdit' ? (
                              <span className="sudex-net-diff-stats">
                                <span className="sudex-diff-stat-add">{`+${entry.addedLines}`}</span>
                                <span className="sudex-diff-stat-del">{`-${entry.removedLines}`}</span>
                              </span>
                            ) : null}
                          </Inline>
                        </div>
                        {client.revertFile && entry.source === 'fileEdit' ? (
                          <Button
                            variant="secondary"
                            size="xs"
                            icon={<RefreshCw size={12} strokeWidth={1.75} />}
                            disabled={
                              !entry.canRevertFile ||
                              isStreaming ||
                              isAwaitingApproval ||
                              compacting ||
                              Boolean(undoingItemId) ||
                              Boolean(revertingFilePath) ||
                              Boolean(undoingTurnId)
                            }
                            loading={revertingFilePath === entry.filePath}
                            onClick={() => void handleRevertFile(entry.filePath)}
                            data-testid="sudex-revert-file-btn"
                          >
                            回退此文件
                          </Button>
                        ) : null}
                      </div>

                      {entry.conflictReason ? (
                        <div
                          className="sudex-net-diff-conflict"
                          data-testid="sudex-net-diff-conflict"
                        >
                          {entry.conflictReason}
                        </div>
                      ) : null}

                      {entry.unifiedDiff ? (
                        <DiffViewerCard diff={entry.unifiedDiff} mode={diffRenderMode} />
                      ) : null}
                    </div>
                  ))
                ) : threadDiffActions.length > 0 ? (
                  threadDiffActions.map((act) => (
                    <DiffViewerCard
                      key={act.id}
                      filename={act.targetLabel}
                      diff={act.diffPreview!}
                      mode={diffRenderMode}
                    />
                  ))
                ) : (
                  <EmptyState
                    icon={<FileDiff size={16} strokeWidth={1.7} />}
                    title="暂无文件变更"
                    description="执行受控改码后，此处将按文件聚合展示净 Unified Diff 并支持按文件回退。"
                  />
                )}
              </div>
            </aside>
          ) : null}
        </div>
      ) : null}

      {view === 'history' ? (
        <React.Suspense
          fallback={
            <div className="sudex-subview" data-testid="sudex-history-view">
              <div className="sudex-thinking-placeholder">
                <Spinner size={14} />
                <Text size="small" tone="muted">
                  正在加载历史搜索…
                </Text>
              </div>
            </div>
          }
        >
          <LazyHistorySubView
            historyQuery={historyQuery}
            onHistoryQueryChange={setHistoryQuery}
            historyCurrentProjectOnly={historyCurrentProjectOnly}
            onHistoryCurrentProjectOnlyChange={setHistoryCurrentProjectOnly}
            threadWorkspaceRoot={threadWorkspaceRoot}
            threadWorkspaceTag={threadWorkspaceTag}
            searchResult={searchResult}
            filteredHistoryGroups={filteredHistoryGroups}
            onOpenHistoryHit={handleOpenHistoryHit}
            onDeleteHistoryThread={handleDeleteHistoryThread}
            onExitHistory={() => setView('chat')}
          />
        </React.Suspense>
      ) : null}

      {view === 'customize' ? (
        <div className="sudex-subview" data-testid="sudex-customize-view">
          <div className="sudex-settings-body sk-scroll" data-flat-stage="true">
            <div className="sudex-settings-inner" data-flat-stage="true">
              <Stack gap={5}>
                {!hideSubViewChrome ? (
                  <div
                    className="sudex-settings-main-tabs"
                    data-testid="sudex-customize-tabs"
                    role="tablist"
                    aria-label="自定义扩展分类"
                  >
                    <button
                      type="button"
                      role="tab"
                      className="sudex-settings-tab-btn"
                      data-active={customizeTab === 'mcp' ? 'true' : undefined}
                      aria-selected={customizeTab === 'mcp'}
                      onClick={() => {
                        setCustomizeTab('mcp');
                        void refreshMcpServers();
                      }}
                      data-testid="sudex-customize-tab-mcp"
                    >
                      <span>插件</span>
                      {enabledMcpCount > 0 ? <Badge tone="neutral">{enabledMcpCount}</Badge> : null}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className="sudex-settings-tab-btn"
                      data-active={customizeTab === 'skills' ? 'true' : undefined}
                      aria-selected={customizeTab === 'skills'}
                      onClick={() => {
                        setCustomizeTab('skills');
                        void refreshSkills();
                      }}
                      data-testid="sudex-customize-tab-skills"
                    >
                      <span>技能</span>
                      {enabledSkillsCount > 0 ? (
                        <Badge tone="neutral">{enabledSkillsCount}</Badge>
                      ) : null}
                    </button>
                  </div>
                ) : null}

                <React.Suspense
                  fallback={
                    <div className="sudex-thinking-placeholder">
                      <Spinner size={14} />
                      <Text size="small" tone="muted">
                        正在加载扩展模块…
                      </Text>
                    </div>
                  }
                >
                  {customizeTab === 'mcp' && client.listMcpServers ? (
                    <LazyMcpSettingsTab
                      scope={scope}
                      client={client}
                      servers={mcpServers}
                      onReload={refreshMcpServers}
                      flatStage
                      externalSelectedServerId={externalSelectedMcpId}
                      onExternalSelectHandled={onExternalSelectMcpHandled}
                    />
                  ) : null}

                  {customizeTab === 'skills' && client.listSkills ? (
                    <LazySkillsSettingsTab
                      scope={scope}
                      client={client}
                      overview={skillsOverview}
                      loading={loadingSkills}
                      onReload={() => refreshSkills({ throwOnError: true })}
                      onOverviewChange={applySkillsOverview}
                      flatStage
                    />
                  ) : null}
                </React.Suspense>
              </Stack>
            </div>
          </div>
        </div>
      ) : null}

      {view === 'settings' ? (
        <React.Suspense
          fallback={
            <div className="sudex-subview" data-testid="sudex-settings-view">
              <div className="sudex-thinking-placeholder">
                <Spinner size={14} />
                <Text size="small" tone="muted">
                  正在加载设置面板…
                </Text>
              </div>
            </div>
          }
        >
          <LazySettingsSubView
            client={client}
            hideSubViewChrome={hideSubViewChrome}
            settingsTab={settingsTab}
            onSelectSettingsTab={setSettingsTab}
            settingsMainTabItems={settingsMainTabItems}
            supportsApprovalModeToggle={supportsApprovalModeToggle}
            approvalMode={approvalMode}
            approvalModeOptions={APPROVAL_MODE_OPTIONS}
            onSelectApprovalMode={handleSelectApprovalMode}
            effectiveReasoningEffort={effectiveReasoningEffort}
            allowedReasoningOptions={allowedReasoningOptions}
            onSelectReasoningEffort={handleSelectReasoningEffort}
            scope={scope}
            onRequestWorkspacePicker={onRequestWorkspacePicker}
            activeProvider={activeProvider}
            currentModelDisplay={currentModelDisplay}
            themeMode={themeMode}
            onSetThemeMode={setThemeMode}
            skillsOverview={skillsOverview}
            loadingSkills={loadingSkills}
            onReloadSkills={refreshSkills}
            onSkillsOverviewChange={applySkillsOverview}
            promptsOverview={promptsOverview}
            onReloadPrompts={refreshPrompts}
            onPromptsOverviewChange={applyPromptPresets}
            mcpServers={mcpServers}
            onReloadMcpServers={refreshMcpServers}
            providers={providers}
            providerPresets={PROVIDER_PRESETS}
            isCreatingProvider={isCreatingProvider}
            selectedSettingsId={selectedSettingsId}
            selectedSavedProvider={selectedSavedProvider}
            onStartCreateProvider={handleStartCreateProvider}
            onSyncSettingsDraftFromProvider={syncSettingsDraftFromProvider}
            importingCodex={importingCodex}
            onImportCodexConfig={handleImportCodexConfig}
            settingsFeedback={settingsFeedback}
            onClearSettingsFeedback={() => setSettingsFeedback(null)}
            onBumpDraftEpoch={() => {
              settingsDraftEpochRef.current += 1;
            }}
            formName={formName}
            onFormNameChange={setFormName}
            formProtocol={formProtocol}
            onFormProtocolChange={(val) => {
              setFormProtocol(val);
              setFetchedModels(null);
              setFetchedModelsUrl(null);
              setFetchedModelsFilter('');
            }}
            formEndpoint={formEndpoint}
            onFormEndpointChange={(val) => {
              setFormEndpoint(val);
              setFetchedModels(null);
              setFetchedModelsUrl(null);
              setFetchedModelsFilter('');
            }}
            endpointPreview={endpointPreview}
            formApiKey={formApiKey}
            onFormApiKeyChange={setFormApiKey}
            formClearKey={formClearKey}
            onFormClearKeyChange={setFormClearKey}
            fetchingModels={fetchingModels}
            onFetchProviderModels={handleFetchProviderModels}
            fetchedModels={fetchedModels}
            fetchedModelsUrl={fetchedModelsUrl}
            onCloseFetchedModels={() => setFetchedModels(null)}
            fetchedModelsFilter={fetchedModelsFilter}
            onFetchedModelsFilterChange={setFetchedModelsFilter}
            filteredFetchedModels={filteredFetchedModels}
            formModels={formModels}
            onToggleFetchedModel={handleToggleFetchedModel}
            formCapabilities={formCapabilities}
            getModelCapabilityTags={getModelCapabilityTags}
            editingModelCapId={editingModelCapId}
            onSetEditingModelCapId={setEditingModelCapId}
            onRemoveModelOption={handleRemoveModelOption}
            onUpdatePerModelCapability={updatePerModelCapability}
            newModelId={newModelId}
            onNewModelIdChange={setNewModelId}
            newModelLabel={newModelLabel}
            onNewModelLabelChange={setNewModelLabel}
            onAddModelOption={handleAddModelOption}
            formDefaultModel={formDefaultModel}
            onFormDefaultModelChange={setFormDefaultModel}
            compatSectionOpen={compatSectionOpen}
            onCompatSectionOpenChange={setCompatSectionOpen}
            onUpdateFormCompat={updateFormCompat}
            effortWireMapDraft={effortWireMapDraft}
            onEffortWireMapDraftChange={setEffortWireMapDraft}
            savingProvider={savingProvider}
            onSaveProvider={handleSaveProvider}
            testingProvider={testingProvider}
            onTestProvider={handleTestProvider}
            onDeleteCurrentProvider={handleDeleteCurrentProvider}
          />
        </React.Suspense>
      ) : null}

      {commandPaletteOpen ? (
        <React.Suspense fallback={null}>
          <LazyCommandPalette
            open={commandPaletteOpen}
            onClose={() => setCommandPaletteOpen(false)}
            actions={commandPaletteActions}
          />
        </React.Suspense>
      ) : null}
    </section>
  );
}

function DiffPreviewView({ diff }: { diff: string }) {
  return (
    <div data-testid="sudex-diff-preview">
      <DiffView diff={diff} />
    </div>
  );
}

function formatApprovalDecisionMeta(decision: ApprovalChoice): {
  label: string;
  tone: 'neutral' | 'positive' | 'accent' | 'danger';
} {
  switch (decision) {
    case 'approveOnce':
      return { label: '已允许执行', tone: 'positive' };
    case 'approveForThread':
      return { label: '本会话已授权', tone: 'positive' };
    case 'approvePrefix':
      return { label: '已加入前缀白名单', tone: 'positive' };
    case 'reject':
      return { label: '已拒绝', tone: 'neutral' };
  }
}

function ActionItemRow({
  item,
  highlighted,
  undoingItemId,
  canUndo,
  isBusy,
  onUndoAction,
}: {
  item: Extract<ConversationItem, { kind: 'action' }>;
  highlighted: boolean;
  undoingItemId: string | null;
  canUndo: boolean;
  isBusy: boolean;
  onUndoAction: (itemId: string) => Promise<void>;
}) {
  const isStreamingCommand =
    (item.toolName === 'command_run' || item.toolName === 'delegate_subagent') &&
    item.state === 'running' &&
    Boolean(item.outputText);
  const [userOpenOverride, setUserOpenOverride] = React.useState<boolean | null>(null);
  const wasStreamingRef = React.useRef(isStreamingCommand);
  const outputRef = React.useRef<HTMLPreElement | null>(null);
  const stickyBottomRef = React.useRef(true);
  const programmaticOutputScrollRef = React.useRef(false);

  React.useEffect(() => {
    if (highlighted) {
      setUserOpenOverride(true);
    }
  }, [highlighted]);

  React.useEffect(() => {
    if (!wasStreamingRef.current && isStreamingCommand) {
      stickyBottomRef.current = true;
    }
    if (wasStreamingRef.current && !isStreamingCommand) {
      // Preserve explicit user-open (`true`) while collapsing auto-opened (`null`) or user-closed (`false`).
      setUserOpenOverride((cur) => (cur === true ? true : null));
    }
    wasStreamingRef.current = isStreamingCommand;
  }, [isStreamingCommand]);

  const handleOutputScroll = React.useCallback(() => {
    if (programmaticOutputScrollRef.current) return;
    const el = outputRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickyBottomRef.current = distanceFromBottom <= 24;
  }, []);

  React.useEffect(() => {
    const el = outputRef.current;
    if (isStreamingCommand && el && stickyBottomRef.current) {
      programmaticOutputScrollRef.current = true;
      el.scrollTop = el.scrollHeight;
      requestAnimationFrame(() => {
        programmaticOutputScrollRef.current = false;
      });
    }
  }, [isStreamingCommand, item.outputText]);

  const effectiveOpen = userOpenOverride ?? isStreamingCommand;
  const stateLabel = formatActionStateLabel(item.state);
  const checkSuffix =
    item.toolName === 'sukit_check' &&
    typeof item.exitCode === 'number' &&
    !item.targetLabel.includes('违例')
      ? item.exitCode === 0
        ? ' (0 违例)'
        : ' (检出违例)'
      : '';
  const undoneSuffix = item.undone ? ' · 已撤销' : '';
  const actionTitle = `${stateLabel} · ${item.verb} ${item.targetLabel}${checkSuffix}${undoneSuffix}`;
  const showOutputPre = Boolean(
    item.outputText &&
      (!item.diffPreview ||
        item.toolName === 'command_run' ||
        item.toolName === 'delegate_subagent'),
  );
  const showUndoButton = Boolean(
    canUndo && item.undoToken && !item.undone && item.state === 'succeeded',
  );

  return (
    <div
      className="sudex-item-wrap sudex-item-action"
      data-sudex-item-id={item.id}
      data-highlighted={highlighted ? 'true' : undefined}
      data-testid="sudex-action-row"
    >
      <Collapsible
        flush
        title={actionTitle}
        open={effectiveOpen}
        onOpenChange={(nextOpen) => setUserOpenOverride(nextOpen)}
      >
        <Stack gap={2}>
          <Inline gap={2} wrap>
            <Badge tone={actionBadgeTone(item.state)}>{stateLabel}</Badge>
            {item.undone ? (
              <span data-testid="sudex-action-undone-badge">
                <Badge tone="neutral">已撤销</Badge>
              </span>
            ) : null}
            {typeof item.exitCode === 'number' ? (
              <Badge tone={item.exitCode === 0 ? 'positive' : 'danger'}>
                {`退出码 ${item.exitCode}`}
              </Badge>
            ) : null}
            {item.operationId ? (
              <Text size="xs" mono tone="muted">
                ID: {item.operationId}
              </Text>
            ) : null}
            {showUndoButton ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={13} strokeWidth={1.7} />}
                disabled={isBusy || (undoingItemId !== null && undoingItemId !== item.id)}
                loading={undoingItemId === item.id}
                onClick={() => void onUndoAction(item.id)}
                data-testid="sudex-undo-edit-btn"
              >
                撤销修改
              </Button>
            ) : null}
          </Inline>
          {item.detail ? (
            <Text size="small" tone="secondary">
              {item.detail}
            </Text>
          ) : null}
          {item.diffPreview ? <DiffPreviewView diff={item.diffPreview} /> : null}
          {showOutputPre ? (
            <pre
              ref={outputRef}
              className="sudex-cmd-output sk-scroll"
              data-wrap={item.toolName === 'delegate_subagent' ? 'true' : undefined}
              onScroll={handleOutputScroll}
              data-testid="sudex-action-output"
            >
              <code>{item.outputText}</code>
            </pre>
          ) : null}
        </Stack>
      </Collapsible>
    </div>
  );
}

function ReasoningDisclosure({
  title,
  text,
  forceOpen = false,
}: {
  title: string;
  text: string;
  forceOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    if (forceOpen) {
      setOpen(true);
    }
  }, [forceOpen]);
  const effectiveOpen = forceOpen || open;
  return (
    <div className="sudex-reasoning-wrap" data-testid="sudex-reasoning-block">
      <button
        type="button"
        className="sudex-reasoning-trigger"
        aria-expanded={effectiveOpen}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>{title}</span>
        <ChevronRight
          size={13}
          strokeWidth={1.8}
          className="sudex-reasoning-chevron"
          data-open={effectiveOpen ? 'true' : undefined}
          aria-hidden="true"
        />
      </button>
      {effectiveOpen ? <div className="sudex-reasoning-text">{text}</div> : null}
    </div>
  );
}

function TurnProcessGroup({
  summaryLabel,
  defaultOpen,
  forceOpen,
  children,
}: {
  summaryLabel: string;
  defaultOpen: boolean;
  forceOpen: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  React.useEffect(() => {
    if (forceOpen) {
      setOpen(true);
    }
  }, [forceOpen]);
  const effectiveOpen = forceOpen || open;
  return (
    <div
      className="sudex-turn-process-group"
      data-open={effectiveOpen ? 'true' : 'false'}
      data-testid="sudex-turn-process-group"
    >
      <button
        type="button"
        className="sudex-turn-process-trigger"
        aria-expanded={effectiveOpen}
        onClick={() => setOpen((prev) => !prev)}
        data-testid="sudex-turn-process-toggle"
      >
        <span className="sudex-turn-process-label">{summaryLabel}</span>
        <ChevronRight
          size={13}
          strokeWidth={1.85}
          className="sudex-turn-process-chevron"
          data-open={effectiveOpen ? 'true' : undefined}
          aria-hidden="true"
        />
      </button>
      {effectiveOpen ? (
        <div className="sudex-turn-process-body" data-testid="sudex-turn-process-body">
          {children}
        </div>
      ) : null}
    </div>
  );
}

function ConversationItemRow({
  item,
  userTimestampLabel,
  turnDurationSec,
  highlighted,
  forceOpenReasoning,
  providerById,
  isTurnRunning,
  isFailedTurn,
  approvingId,
  undoingItemId,
  undoingTurnId,
  canUndo,
  canUndoTurn,
  canFork,
  isBusy,
  canRetry,
  failedRetryInfo,
  showBudgetContinue,
  onCopyCode,
  onCopyMessage,
  onOpenFileRef,
  onRequestApplyCode,
  onForkFromTurn,
  onRespondApproval,
  onRespondUserInput,
  onUndoAction,
  onUndoTurn,
  onContinueBudgetTurn,
  onRetryTurn,
  onOpenProviderSettings,
}: {
  item: ConversationItem;
  userTimestampLabel?: string | null;
  turnDurationSec: number | null;
  highlighted: boolean;
  forceOpenReasoning?: boolean;
  providerById: ReadonlyMap<string, ProviderProfile>;
  isTurnRunning: boolean;
  isFailedTurn: boolean;
  approvingId: string | null;
  undoingItemId: string | null;
  undoingTurnId: string | null;
  canUndo: boolean;
  canUndoTurn: boolean;
  canFork: boolean;
  isBusy: boolean;
  canRetry: boolean;
  failedRetryInfo: FailedTurnRetryInfo | null;
  showBudgetContinue: boolean;
  onCopyCode: (code: string) => void;
  onCopyMessage: (content: string, label: string) => void;
  onOpenFileRef?: (path: string, line: number | null) => void;
  onRequestApplyCode?: (filePath: string, code: string) => void;
  onForkFromTurn: (
    turnId: string,
    mode: ForkMode,
    seedUserMsg?: Extract<ConversationItem, { kind: 'userMessage' }> | null,
  ) => Promise<void>;
  onRespondApproval: (
    approvalId: string,
    decision: ApprovalChoice,
    planDigest: string,
  ) => Promise<void>;
  onRespondUserInput: (
    requestId: string,
    answers: UserQuestionAnswer[],
    skipped: boolean,
  ) => Promise<void>;
  onUndoAction: (itemId: string) => Promise<void>;
  onUndoTurn: (turnId: string) => Promise<void>;
  onContinueBudgetTurn: () => Promise<void>;
  onRetryTurn: (retryInfo: FailedTurnRetryInfo) => Promise<void>;
  onOpenProviderSettings: (providerId?: string | null) => void;
}) {
  const [copiedInline, setCopiedInline] = React.useState(false);
  const [forkMenuOpen, setForkMenuOpen] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const triggerInlineCopy = (text: string, label: string) => {
    onCopyMessage(text, label);
    setCopiedInline(true);
    if (copyTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(copyTimerRef.current);
    }
    if (typeof window !== 'undefined') {
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedInline(false);
        copyTimerRef.current = null;
      }, 1400);
    }
  };
  if (item.kind === 'userMessage') {
    const refs = item.referencedFiles ?? [];
    const attachments = item.attachments ?? [];
    const textAttachments = item.textAttachments ?? [];
    return (
      <div
        className="sudex-item-wrap sudex-item-user"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
      >
        {userTimestampLabel ? (
          <div className="sudex-turn-timestamp" aria-hidden="true">
            {userTimestampLabel}
          </div>
        ) : null}
        <div className="sudex-user-bubble">
          {item.contextLabel ? (
            <div className="sudex-user-context">
              <Inline gap={1} wrap>
                <span className="sudex-user-ref-pill" data-testid="sudex-user-context-pill">
                  {item.contextLabel}
                </span>
              </Inline>
            </div>
          ) : null}
          {refs.length > 0 ? (
            <div className="sudex-user-context" data-testid="sudex-user-ref-files">
              <Inline gap={1} wrap>
                {refs.map((rel) => (
                  <span key={rel} className="sudex-user-ref-pill">{`@${rel}`}</span>
                ))}
              </Inline>
            </div>
          ) : null}
          {textAttachments.length > 0 ? (
            <div
              className="sudex-user-text-attachments"
              data-testid="sudex-user-text-attachments"
            >
              {textAttachments.map((tatt) => (
                <div key={tatt.id} className="sudex-user-text-attachment-card">
                  <FileText size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span className="sudex-user-text-attachment-name">{tatt.name}</span>
                  <span className="sudex-user-text-attachment-meta">
                    {`${tatt.lineCount} 行 · ${formatByteSizeShort(tatt.byteLen)}${tatt.byteLen > 12 * 1024 ? ' · 大日志折叠' : ''}`}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {attachments.length > 0 ? (
            <div
              className="sudex-user-attachments"
              data-testid="sudex-user-attachments"
            >
              {attachments.map((att) => (
                <div key={att.id} className="sudex-user-attachment-card">
                  {att.previewDataUrl ? (
                    <img
                      src={att.previewDataUrl}
                      alt={att.name}
                      className="sudex-user-attachment-img"
                    />
                  ) : null}
                  <Text size="small" tone="muted">
                    {att.name}
                  </Text>
                </div>
              ))}
            </div>
          ) : null}
          {item.text ? (
            <div className="sudex-user-text">
              {item.text.split(/((?:^|\s)[@$][A-Za-z0-9_./\\-]+)/g).map((seg, sIdx) => {
                if (!seg) return null;
                const match = seg.match(/^(\s*)([@$][A-Za-z0-9_./\\-]+)$/);
                if (match) {
                  return (
                    <React.Fragment key={sIdx}>
                      {match[1]}
                      <span className="sudex-user-token">{match[2]}</span>
                    </React.Fragment>
                  );
                }
                return <React.Fragment key={sIdx}>{seg}</React.Fragment>;
              })}
            </div>
          ) : null}
        </div>
        {item.text || (canFork && item.turnId && !isTurnRunning) ? (
          <div className="sudex-msg-action-bar sudex-user-action-bar">
            {item.text ? (
              <button
                type="button"
                className="sudex-msg-action-btn"
                aria-label="复制提问"
                onClick={() => triggerInlineCopy(item.text, '提问内容')}
                data-testid="sudex-copy-user-msg"
              >
                {copiedInline ? (
                  <>
                    <Check size={12} strokeWidth={2} />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy size={12} strokeWidth={1.8} />
                    <span>复制</span>
                  </>
                )}
              </button>
            ) : null}
            {canFork && item.turnId && !isTurnRunning ? (
              <button
                type="button"
                className="sudex-msg-action-btn"
                aria-label="编辑并分叉"
                onClick={() => void onForkFromTurn(item.turnId, 'retryEdit', item)}
                data-testid="sudex-edit-fork-btn"
              >
                <SquarePen size={12} strokeWidth={1.8} />
                <span>编辑分叉</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (item.kind === 'assistantMessage') {
    const hasReasoning = Boolean(item.reasoningText && item.reasoningText.trim());
    if (!item.text.trim() && !hasReasoning && !item.streaming) {
      if (!item.interrupted || isFailedTurn) {
        return null;
      }
    }
    const reasoningTitle =
      item.streaming && !item.text.trim()
        ? '正在思考…'
        : turnDurationSec
          ? `思考过程 · ${turnDurationSec}s`
          : '思考过程';
    return (
      <div
        className="sudex-item-wrap sudex-item-assistant"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
      >
        {hasReasoning ? (
          <ReasoningDisclosure
            title={reasoningTitle}
            text={item.reasoningText ?? ''}
            forceOpen={forceOpenReasoning}
          />
        ) : null}
        {item.text ? (
          <MarkdownContent
            text={item.text}
            onCopyCode={onCopyCode}
            onOpenFileRef={onOpenFileRef}
            onRequestApplyCode={onRequestApplyCode}
          />
        ) : item.streaming ? (
          <div className="sudex-thinking-placeholder">
            <Spinner size={14} />
            <Text size="small" tone="muted">
              {hasReasoning ? '正在整理最终回复…' : '正在生成…'}
            </Text>
          </div>
        ) : null}
        {item.interrupted ? (
          <div className="sudex-assistant-meta">
            <Badge tone="neutral">已中断</Badge>
          </div>
        ) : !item.streaming && (Boolean(item.text.trim()) || (item.usage && item.usage.outputTokens > 0)) ? (
          <div className="sudex-assistant-footer-row">
            {item.text.trim() ? (
              <div className="sudex-msg-action-bar sudex-assistant-action-bar">
                <button
                  type="button"
                  className="sudex-msg-action-btn"
                  aria-label="复制回复"
                  onClick={() => triggerInlineCopy(item.text, '回复内容')}
                  data-testid="sudex-copy-assistant-msg"
                >
                  {copiedInline ? (
                    <>
                      <Check size={12} strokeWidth={2} />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy size={12} strokeWidth={1.8} />
                      <span>复制</span>
                    </>
                  )}
                </button>
                {canFork && item.turnId && !isTurnRunning ? (
                  <Popover
                    open={forkMenuOpen}
                    onOpenChange={setForkMenuOpen}
                    side="top"
                    align="start"
                    className="sudex-picker-popover sudex-fork-popover"
                    trigger={
                      <button
                        type="button"
                        className="sudex-msg-action-btn"
                        aria-label="对话分叉菜单"
                        data-testid="sudex-fork-turn-btn"
                      >
                        <GitBranch size={12} strokeWidth={1.8} />
                        <span>分叉</span>
                      </button>
                    }
                  >
                    <div
                      className="sudex-fork-popover-body"
                      role="menu"
                      aria-label="选择分叉方式"
                      data-testid="sudex-fork-popover"
                    >
                      <div className="sudex-picker-popover-head">选择对话分叉方式</div>
                      <div className="sudex-approval-options-list">
                        <button
                          type="button"
                          role="menuitem"
                          className="sudex-approval-option-card"
                          onClick={() => {
                            setForkMenuOpen(false);
                            if (item.turnId) void onForkFromTurn(item.turnId, 'inclusive');
                          }}
                          data-testid="sudex-fork-mode-inclusive"
                        >
                          <span className="sudex-approval-option-icon" aria-hidden="true">
                            <GitBranch size={13.5} strokeWidth={1.8} />
                          </span>
                          <span className="sudex-approval-option-copy">
                            <span className="sudex-approval-option-title">从此处继续分叉</span>
                            <span className="sudex-approval-option-desc">
                              完整保留截至本轮上下文继续探索
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="sudex-approval-option-card"
                          onClick={() => {
                            setForkMenuOpen(false);
                            if (item.turnId) void onForkFromTurn(item.turnId, 'retryEdit');
                          }}
                          data-testid="sudex-fork-mode-retry"
                        >
                          <span className="sudex-approval-option-icon" aria-hidden="true">
                            <SquarePen size={13.5} strokeWidth={1.8} />
                          </span>
                          <span className="sudex-approval-option-copy">
                            <span className="sudex-approval-option-title">重改此轮提问并分叉</span>
                            <span className="sudex-approval-option-desc">
                              回退至本轮前并自动填回原提问
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="sudex-approval-option-card"
                          onClick={() => {
                            setForkMenuOpen(false);
                            if (item.turnId) void onForkFromTurn(item.turnId, 'summarySeed');
                          }}
                          data-testid="sudex-fork-mode-summary"
                        >
                          <span className="sudex-approval-option-icon" aria-hidden="true">
                            <Layers size={13.5} strokeWidth={1.8} />
                          </span>
                          <span className="sudex-approval-option-copy">
                            <span className="sudex-approval-option-title">
                              仅携本轮结论净空分叉
                            </span>
                            <span className="sudex-approval-option-desc">
                              剥离冗长日志，仅带结论开新会话
                            </span>
                          </span>
                        </button>
                      </div>
                    </div>
                  </Popover>
                ) : null}
                {canUndoTurn && item.turnId ? (
                  <button
                    type="button"
                    className="sudex-msg-action-btn"
                    aria-label="回退本轮修改"
                    disabled={isBusy}
                    onClick={() => void onUndoTurn(item.turnId)}
                    data-testid="sudex-undo-turn-btn"
                  >
                    <RefreshCw size={12} strokeWidth={1.8} />
                    <span>{undoingTurnId === item.turnId ? '回退中…' : '回退本轮修改'}</span>
                  </button>
                ) : null}
              </div>
            ) : null}
            {item.usage && item.usage.outputTokens > 0 ? (() => {
              const itemProv = providerById.get(item.providerId);
              const stepCost = estimateUsageCostBreakdown({
                protocol: itemProv?.protocol ?? 'openAiResponses',
                modelId: item.modelId,
                isLocalLoopback: itemProv?.isLocalLoopback,
                costMultiplier: itemProv?.capabilities?.compat?.costMultiplier,
                uncachedInputTokens: item.usage.inputTokens,
                cacheReadTokens: item.usage.cacheReadTokens ?? 0,
                cacheWriteTokens: item.usage.cacheWriteTokens ?? 0,
                outputTokens: item.usage.outputTokens,
              });
              return (
                <div className="sudex-assistant-telemetry" data-testid="sudex-assistant-telemetry">
                  <span>{`输入 ${formatCompactTokenCount(item.usage.inputTokens + (item.usage.cacheReadTokens ?? 0) + (item.usage.cacheWriteTokens ?? 0))}`}</span>
                  {(item.usage.cacheReadTokens ?? 0) > 0 ? (
                    <span>{`缓存命中 ${formatCompactTokenCount(item.usage.cacheReadTokens ?? 0)}`}</span>
                  ) : null}
                  <span>{`输出 ${formatCompactTokenCount(item.usage.outputTokens)}`}</span>
                  <span data-testid="sudex-turn-cost-pill">
                    {stepCost.isLocalFree
                      ? '本地免计费'
                      : `约 ${formatUsdCost(stepCost.estimatedCostUsd)}`}
                  </span>
                  {item.usage.durationMs && item.usage.durationMs > 0 ? (
                    <span>{`${((item.usage.outputTokens * 1000) / item.usage.durationMs).toFixed(1)} tok/s`}</span>
                  ) : null}
                  {item.usage.ttftMs != null ? <span>{`首字 ${item.usage.ttftMs}ms`}</span> : null}
                </div>
              );
            })() : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (item.kind === 'action') {
    return (
      <ActionItemRow
        item={item}
        highlighted={highlighted}
        undoingItemId={undoingItemId}
        canUndo={canUndo}
        isBusy={isBusy}
        onUndoAction={onUndoAction}
      />
    );
  }

  if (item.kind === 'approval') {
    if (item.decision !== null) {
      const meta = formatApprovalDecisionMeta(item.decision);
      return (
        <div
          className="sudex-item-wrap sudex-approval-receipt"
          data-sudex-item-id={item.id}
          data-highlighted={highlighted ? 'true' : undefined}
          data-testid="sudex-approval-receipt"
        >
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <span className="sudex-approval-receipt-text">
            {item.title}
          </span>
        </div>
      );
    }

    if (item.cancelled || !isTurnRunning) {
      return (
        <div
          className="sudex-item-wrap sudex-approval-receipt"
          data-sudex-item-id={item.id}
          data-highlighted={highlighted ? 'true' : undefined}
          data-testid="sudex-approval-receipt"
        >
          <Badge tone="neutral">已取消</Badge>
          <span className="sudex-approval-receipt-text">
            {item.title}
          </span>
        </div>
      );
    }

    const busy = approvingId === item.approvalId;

    return (
      <div
        className="sudex-item-wrap"
        data-sudex-item-id={item.id}
        data-highlighted={highlighted ? 'true' : undefined}
        data-testid="sudex-approval-card"
      >
        <PanelSectionCard title={item.title} description={`影响范围：${item.scopeLabel}`}>
          <Stack gap={3}>
            {item.steps.length > 0 ? (
              <ul className="sudex-md-list">
                {item.steps.map((step, idx) => (
                  <li key={idx}>
                    {step.split(/(`[^`]+`)/g).map((seg, sIdx) =>
                      seg.startsWith('`') && seg.endsWith('`') && seg.length > 2 ? (
                        <code key={sIdx} className="sudex-md-inline-code">
                          {seg.slice(1, -1)}
                        </code>
                      ) : (
                        <React.Fragment key={sIdx}>{seg}</React.Fragment>
                      ),
                    )}
                  </li>
                ))}
              </ul>
            ) : null}

            {item.diffPreview ? (
              <Collapsible title="查看精确变更预览 / 待执行命令" defaultOpen>
                <DiffPreviewView diff={item.diffPreview} />
              </Collapsible>
            ) : null}

            <Inline gap={2} wrap>
              <Button
                variant="primary"
                size="sm"
                loading={busy}
                onClick={() =>
                  void onRespondApproval(item.approvalId, 'approveOnce', item.planDigest)
                }
                data-testid="sudex-approve-once-btn"
              >
                允许一次
              </Button>
              {item.suggestedPrefix ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void onRespondApproval(
                      item.approvalId,
                      'approvePrefix',
                      item.planDigest,
                    )
                  }
                  data-testid="sudex-approve-prefix-btn"
                >
                  {`允许 \`${item.suggestedPrefix}\` 前缀`}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void onRespondApproval(
                    item.approvalId,
                    'approveForThread',
                    item.planDigest,
                  )
                }
                data-testid="sudex-approve-thread-btn"
              >
                本会话允许
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void onRespondApproval(item.approvalId, 'reject', item.planDigest)
                }
                data-testid="sudex-approve-reject-btn"
              >
                拒绝
              </Button>
            </Inline>
          </Stack>
        </PanelSectionCard>
      </div>
    );
  }

  if (item.kind === 'userInputRequest') {
    return (
      <UserInputRequestCard
        item={item}
        highlighted={highlighted}
        isTurnRunning={isTurnRunning}
        busy={approvingId === item.requestId}
        onSubmit={onRespondUserInput}
      />
    );
  }

  if (item.kind === 'modelSwitch') {
    return (
      <div
        className="sudex-model-switch-line"
        data-sudex-item-id={item.id}
        data-testid="sudex-model-switch-notice"
      >
        <span className="sudex-model-switch-rule" aria-hidden="true" />
        <span className="sudex-model-switch-text">
          已切换至 {item.toLabel}
        </span>
        <span className="sudex-model-switch-rule" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="sudex-item-wrap" data-sudex-item-id={item.id}>
      <Notice
        tone={item.tone}
        className={failedRetryInfo ? 'sudex-turn-error-notice' : undefined}
        action={
          failedRetryInfo ? (
            <div className="sudex-failed-actions-inline" data-testid="sudex-failed-turn-actions">
              {failedRetryInfo.canShowRetry ? (
                <Button
                  variant="secondary"
                  size="xs"
                  icon={<RefreshCw size={12} strokeWidth={1.7} />}
                  disabled={!canRetry}
                  onClick={() => void onRetryTurn(failedRetryInfo)}
                  data-testid="sudex-retry-turn-btn"
                >
                  重试
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="xs"
                icon={<Settings size={12} strokeWidth={1.7} />}
                onClick={() => onOpenProviderSettings(failedRetryInfo.providerId)}
                data-testid="sudex-check-api-settings-btn"
              >
                检查 API 设置
              </Button>
            </div>
          ) : showBudgetContinue ? (
            <Button
              variant="primary"
              size="xs"
              icon={<CornerDownRight size={12} strokeWidth={1.9} />}
              disabled={!canRetry}
              onClick={() => void onContinueBudgetTurn()}
              data-testid="sudex-budget-continue-btn"
            >
              继续执行
            </Button>
          ) : undefined
        }
      >
        <div className="sudex-notice-text">{item.text}</div>
      </Notice>
    </div>
  );
}

