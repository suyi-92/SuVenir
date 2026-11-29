import React from 'react';
import { ChevronRight, RotateCcw } from 'lucide-react';
import { Tooltip } from '@sukit/primitives';
import {
  formatContextWindowShort,
  resolveModelCapabilities,
  type ReasoningMenuOptionMeta,
} from '../modelCapabilities.ts';
import { normalizeWorkspaceKey } from '../workspacePath.ts';
import type {
  ConversationItem,
  ImageAttachmentInput,
  ImageAttachmentMeta,
  ModelCapabilities,
  ModelOption,
  ProviderCompatConfig,
  ProviderProfile,
  ReasoningEffort,
  ThreadSnapshot,
  TurnRecord,
  WireProtocol,
} from '../types.ts';

export const REASONING_EFFORT_OPTIONS: ReadonlyArray<{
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

export interface ProviderPreset {
  id: string;
  buttonLabel: string;
  name: string;
  protocol: WireProtocol;
  endpoint: string;
  models: ModelOption[];
  defaultModel: string;
  capabilities?: ModelCapabilities;
}

export const PROVIDER_PRESETS: ReadonlyArray<ProviderPreset> = [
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

export const CONTEXT_WINDOW_QUICK_PRESETS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: '默认' },
  { value: 65_536, label: '64K' },
  { value: 128_000, label: '128K' },
  { value: 200_000, label: '200K' },
  { value: 256_000, label: '256K' },
  { value: 400_000, label: '400K' },
  { value: 475_000, label: '475K' },
  { value: 1_000_000, label: '1M' },
];

export function parseCustomContextWindowInput(raw: string): number | null {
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

export function formatEffortWireMapInput(map?: Record<string, string> | null): string {
  if (!map) return '';
  return Object.entries(map)
    .filter(([k, v]) => k.trim() && v.trim())
    .map(([k, v]) => `${k.trim()}=${v.trim()}`)
    .join(', ');
}

export function hasNonDefaultCompat(compat?: ProviderCompatConfig | null): boolean {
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

export function isForbiddenTextAttachmentName(rawName: string): boolean {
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

export function buildThreadMarkdownDocument(snap: ThreadSnapshot): string {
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

export function buildSessionDraftKey(
  threadId: string | null | undefined,
  wsRoot: string | null | undefined,
): string {
  if (threadId && threadId.trim()) {
    return `thread:${threadId.trim()}`;
  }
  return `draft:${normalizeWorkspaceKey(wsRoot) ?? '__general__'}`;
}

type CommandAction = Extract<ConversationItem, { kind: 'action' }>;
export type TimelineEntry =
  | { type: 'single'; item: ConversationItem }
  | { type: 'commandCluster'; items: CommandAction[] };

const commandTools = new Set(['command_run', 'command_bg_start', 'command_bg_poll', 'command_bg_stop']);

function isCommand(item: ConversationItem): item is CommandAction {
  return item.kind === 'action' && commandTools.has(item.toolName ?? '');
}

export function groupCommandRuns(items: ReadonlyArray<ConversationItem>): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (const item of items) {
    // A completed tool-only step has an assistant placeholder with no visible row.
    if (item.kind === 'assistantMessage' && !item.streaming && !item.interrupted &&
        !item.text.trim() && !item.reasoningText?.trim()) continue;
    if (isCommand(item)) {
      const prev = entries.at(-1);
      if (prev?.type === 'commandCluster' && prev.items[0]!.turnId === item.turnId) {
        prev.items.push(item);
        continue;
      }
      if (prev?.type === 'single' && isCommand(prev.item) && prev.item.turnId === item.turnId) {
        entries[entries.length - 1] = { type: 'commandCluster', items: [prev.item, item] };
        continue;
      }
    }
    entries.push({ type: 'single', item });
  }
  return entries;
}

type TranscriptRenderEntry =
  | TimelineEntry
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
      commandTools.has(tName) ||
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
    const minutes = Math.floor(turnDurationSec / 60);
    parts.push(`用时 ${minutes ? `${minutes}分` : ''}${turnDurationSec % 60}秒`);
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

export function partitionTranscriptEntries(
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
  let start = 0;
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
          for (const entry of groupCommandRuns(items.slice(start, i))) out.push(entry);
          out.push({
            type: 'processGroup',
            id: `proc-${intermediate[0]!.id}`,
            turnId,
            items: intermediate,
            summaryLabel: buildProcessGroupSummary(
              actionItems,
              turnDurationSecMap.get(turnId) ?? null,
            ),
            defaultOpen: false,
          });
          start = j - 1;
          i = j;
          continue;
        }
      }
    }
    i += 1;
  }
  return out.concat(groupCommandRuns(items.slice(start)));
}

export function reconstructImageInputFromMeta(att: ImageAttachmentMeta): ImageAttachmentInput | null {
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

export function formatProjectBadge(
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

export function readBlobAsDataUrl(file: Blob): Promise<string> {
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

export function formatTurnTimestamp(epochMs: number): string {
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

export function ContextRingIcon({ percent }: { percent: number }) {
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

export function getModelCapabilityTags(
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

export function isProviderConfiguredForSelector(p: ProviderProfile): boolean {
  if (p.models.length === 0) return false;
  if (p.hasApiKey) return true;
  if (p.isLocalLoopback) {
    return p.verifiedAt !== null || p.id !== 'ollama';
  }
  return false;
}

export function CodexBoltIcon({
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

export function CodexReasoningSlider({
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
