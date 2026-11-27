import type {
  ModelCapabilities,
  PerModelCapability,
  ReasoningEffort,
  ResolvedModelCapabilities,
  WireProtocol,
} from './types.ts';

const EFFORT_AUTO_ONLY: ReasoningEffort[] = ['auto'];
const EFFORT_BINARY_TOGGLE: ReasoningEffort[] = ['auto', 'none', 'high'];
const EFFORT_GROK3_MINI: ReasoningEffort[] = ['auto', 'low', 'high'];
const EFFORT_O_SERIES: ReasoningEffort[] = ['auto', 'low', 'medium', 'high'];
const EFFORT_GPT5_BASE: ReasoningEffort[] = ['auto', 'minimal', 'low', 'medium', 'high'];
const EFFORT_CODEX: ReasoningEffort[] = ['auto', 'low', 'medium', 'high', 'xhigh'];
const EFFORT_GPT5_PLUS: ReasoningEffort[] = ['auto', 'none', 'low', 'medium', 'high', 'xhigh'];
const EFFORT_WITH_OFF: ReasoningEffort[] = ['auto', 'none', 'low', 'medium', 'high'];
const EFFORT_CLAUDE_OPUS4: ReasoningEffort[] = ['auto', 'none', 'low', 'medium', 'high', 'xhigh'];

function normalizeEfforts(efforts?: ReasoningEffort[] | null): ReasoningEffort[] {
  if (!efforts || efforts.length === 0) return [];
  const out: ReasoningEffort[] = ['auto'];
  for (const item of efforts) {
    if (!out.includes(item)) {
      out.push(item);
    }
  }
  return out;
}

/**
 * Automatically infer reasoning support, allowed effort levels, vision support,
 * and context window for a specific `(protocol, modelId)` pair, honoring any
 * per-model metadata discovered from `/v1/models` or Codex config.
 */
export function resolveModelCapabilities(
  protocol: WireProtocol,
  modelId: string,
  providerCaps?: ModelCapabilities | null,
): ResolvedModelCapabilities {
  const trimmed = modelId.trim();
  const lower = trimmed.toLowerCase();
  const bare = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;

  const perModelMap = providerCaps?.perModel;
  let explicit: PerModelCapability | undefined;
  if (perModelMap) {
    explicit =
      perModelMap[trimmed] ??
      Object.entries(perModelMap).find(([k]) => k.toLowerCase() === lower)?.[1];
  }

  let inferredTools = providerCaps?.supportsTools ?? true;
  let inferredVision = providerCaps?.supportsVision ?? false;
  let inferredReasoning: boolean;
  let inferredEfforts: ReasoningEffort[];

  // 1. Default Context Window per researched official model specs
  let inferredWindow: number | null = null;
  if (
    bare.startsWith('gemini-1.5') ||
    bare.startsWith('gemini-2') ||
    bare.startsWith('gemini-3') ||
    bare.startsWith('gpt-4.1') ||
    bare.startsWith('qwen-long')
  ) {
    inferredWindow = 1_000_000;
  } else if (bare.includes('codex-mini')) {
    inferredWindow = 200_000;
  } else if (
    bare.startsWith('gpt-5') ||
    bare.startsWith('gpt-6') ||
    bare.includes('codex')
  ) {
    inferredWindow = 400_000;
  } else if (
    bare.startsWith('grok-4') ||
    bare.startsWith('kimi-k2') ||
    bare.startsWith('qwen3-coder') ||
    bare.startsWith('qwen3-max')
  ) {
    inferredWindow = 256_000;
  } else if (
    bare.startsWith('o1') ||
    bare.startsWith('o3') ||
    bare.startsWith('o4') ||
    bare.startsWith('claude-')
  ) {
    inferredWindow = 200_000;
  } else if (
    bare.includes(':7b') ||
    bare.includes(':8b') ||
    bare.includes(':14b') ||
    bare.includes(':32b') ||
    bare.endsWith('-32k')
  ) {
    inferredWindow = 32_768;
  } else if (bare.endsWith('-64k')) {
    inferredWindow = 65_536;
  } else if (bare.endsWith('-8k')) {
    inferredWindow = 8_192;
  } else if (
    bare.startsWith('deepseek') ||
    bare.startsWith('gpt-4o') ||
    bare.startsWith('qwen') ||
    bare.startsWith('qwq') ||
    bare.startsWith('glm-') ||
    bare.startsWith('grok-3') ||
    bare.includes('128k')
  ) {
    inferredWindow = 128_000;
  }

  let contextWindow =
    inferredWindow ?? providerCaps?.contextWindow ?? 128_000;

  // 2. Per-family Reasoning Effort Matrix
  const isHybridDeepSeekV32 =
    bare.startsWith('deepseek-v3.2') || bare.startsWith('deepseek-v3-2');
  const isCodexModel = bare.startsWith('codex') || bare.includes('-codex');
  const isGpt5Base =
    bare === 'gpt-5' ||
    bare.startsWith('gpt-5-mini') ||
    bare.startsWith('gpt-5-nano') ||
    bare.startsWith('gpt-5-2025');

  if (
    bare.startsWith('gpt-4o') ||
    bare.startsWith('gpt-4.1') ||
    bare.startsWith('gpt-4-turbo') ||
    bare.startsWith('gpt-3.5') ||
    bare.endsWith('-chat-latest')
  ) {
    inferredReasoning = false;
    inferredEfforts = [];
    inferredVision = !bare.startsWith('gpt-3.5');
  } else if (isCodexModel) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_CODEX];
    inferredVision = true;
  } else if (isGpt5Base) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_GPT5_BASE];
    inferredVision = true;
  } else if (bare.startsWith('gpt-5') || bare.startsWith('gpt-6')) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_GPT5_PLUS];
    inferredVision = true;
  } else if (bare.startsWith('o1') || bare.startsWith('o3') || bare.startsWith('o4')) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_O_SERIES];
    inferredVision = !bare.startsWith('o1-mini') && !bare.startsWith('o3-mini');
  } else if (bare.startsWith('claude-opus-4')) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_CLAUDE_OPUS4];
    inferredVision = true;
  } else if (
    bare.startsWith('claude-3-7') ||
    bare.startsWith('claude-3.7') ||
    bare.startsWith('claude-sonnet-4') ||
    bare.startsWith('claude-haiku-4') ||
    bare.startsWith('claude-4')
  ) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_WITH_OFF];
    inferredVision = true;
  } else if (bare.startsWith('claude-3-5') || bare.startsWith('claude-3.5') || bare.startsWith('claude-3-')) {
    inferredReasoning = false;
    inferredEfforts = [];
    inferredVision = true;
  } else if (
    bare.includes('deepseek-reasoner') ||
    bare.startsWith('deepseek-r1') ||
    bare.endsWith('-r1') ||
    bare.includes('-r1:') ||
    bare === 'r1' ||
    bare.startsWith('qwq') ||
    bare.startsWith('glm-z1') ||
    bare.startsWith('grok-4') ||
    bare.includes('kimi-k2-thinking')
  ) {
    inferredReasoning = true;
    inferredEfforts =
      protocol === 'openAiResponses' ? [...EFFORT_O_SERIES] : [...EFFORT_AUTO_ONLY];
    inferredVision = bare.startsWith('grok-4') || bare.includes('-vl');
  } else if (isHybridDeepSeekV32) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_BINARY_TOGGLE];
    inferredVision = false;
  } else if (
    bare.includes('deepseek-chat') ||
    bare.startsWith('deepseek-v3') ||
    bare.startsWith('deepseek-coder') ||
    (bare.startsWith('kimi-k2') && !bare.includes('thinking')) ||
    bare.startsWith('moonshot-v1')
  ) {
    inferredReasoning = false;
    inferredEfforts = [];
    inferredVision = false;
  } else if (bare.startsWith('gemini-2.5-pro')) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_O_SERIES];
    inferredVision = true;
  } else if (bare.startsWith('gemini-2.5') || bare.startsWith('gemini-3')) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_WITH_OFF];
    inferredVision = true;
  } else if (bare.startsWith('grok-3-mini')) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_GROK3_MINI];
    inferredVision = false;
  } else if (
    bare.startsWith('qwen3') ||
    bare.startsWith('glm-4.5') ||
    bare.startsWith('glm-5')
  ) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_BINARY_TOGGLE];
    inferredVision = bare.includes('-vl') || bare.includes('vision');
  } else if (bare.includes('thinking')) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_O_SERIES];
    inferredVision = bare.includes('-vl') || bare.includes('vision');
  } else if (
    bare.startsWith('qwen2.5') ||
    bare.startsWith('qwen2-') ||
    bare.startsWith('qwen-plus') ||
    bare.startsWith('qwen-max') ||
    bare.startsWith('qwen-turbo') ||
    bare.startsWith('llama-3') ||
    bare.startsWith('mistral') ||
    bare.startsWith('codestral')
  ) {
    inferredReasoning = false;
    inferredEfforts = [];
    inferredVision = bare.includes('-vl') || bare.includes('vision');
  } else if (protocol === 'openAiResponses') {
    inferredReasoning = providerCaps?.supportsReasoning ?? true;
    inferredEfforts = inferredReasoning ? [...EFFORT_CODEX] : [];
  } else {
    inferredReasoning = providerCaps?.supportsReasoning ?? false;
    inferredEfforts = inferredReasoning ? [...EFFORT_O_SERIES] : [];
  }

  if (explicit?.supportsTools !== undefined && explicit.supportsTools !== null) {
    inferredTools = explicit.supportsTools;
  }
  if (explicit?.supportsVision !== undefined && explicit.supportsVision !== null) {
    inferredVision = explicit.supportsVision;
  }
  if (explicit?.contextWindow && explicit.contextWindow >= 1024) {
    contextWindow = explicit.contextWindow;
  }
  if (explicit?.supportsReasoning !== undefined && explicit.supportsReasoning !== null) {
    inferredReasoning = explicit.supportsReasoning;
    if (!inferredReasoning) {
      inferredEfforts = [];
    } else if (inferredEfforts.length === 0) {
      inferredEfforts =
        protocol === 'openAiResponses' ? [...EFFORT_CODEX] : [...EFFORT_O_SERIES];
    }
  }
  const explicitEfforts = normalizeEfforts(explicit?.reasoningEfforts);
  if (inferredReasoning && explicitEfforts.length > 0) {
    inferredEfforts = explicitEfforts;
  }

  return {
    supportsTools: inferredTools,
    supportsVision: inferredVision,
    supportsReasoning: inferredReasoning,
    reasoningEfforts: inferredReasoning ? inferredEfforts : [],
    contextWindow: Math.max(1024, contextWindow),
  };
}

export function formatContextWindowShort(contextWindow: number): string {
  if (contextWindow >= 1_000_000) {
    const m = contextWindow / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  const k = Math.round(contextWindow / 1000);
  return `${Math.max(1, k)}K`;
}

const TOKEN_CASE_MAP: Record<string, string> = {
  gpt: 'GPT',
  glm: 'GLM',
  qwq: 'QwQ',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  qwen2: 'Qwen2',
  qwen3: 'Qwen3',
  claude: 'Claude',
  gemini: 'Gemini',
  kimi: 'Kimi',
  grok: 'Grok',
  llama: 'Llama',
  mistral: 'Mistral',
  codestral: 'Codestral',
  codex: 'Codex',
  sonnet: 'Sonnet',
  opus: 'Opus',
  haiku: 'Haiku',
  mini: 'Mini',
  nano: 'Nano',
  pro: 'Pro',
  max: 'Max',
  plus: 'Plus',
  turbo: 'Turbo',
  flash: 'Flash',
  air: 'Air',
  coder: 'Coder',
  thinking: 'Thinking',
  reasoner: 'Reasoner',
  preview: 'Preview',
  vl: 'VL',
  r1: 'R1',
  v3: 'V3',
};

function capitalizeModelToken(token: string): string {
  const lower = token.toLowerCase();
  if (TOKEN_CASE_MAP[lower]) {
    return TOKEN_CASE_MAP[lower]!;
  }
  if (/^\d+[bmk]$/i.test(token)) {
    return token.toUpperCase();
  }
  if (/^[vkrz]\d+(\.\d+)?$/i.test(token)) {
    return `${token[0]!.toUpperCase()}${token.slice(1)}`;
  }
  if (/^\d/.test(token)) {
    return token;
  }
  return `${token[0]!.toUpperCase()}${token.slice(1)}`;
}

/**
 * Formats raw model identifiers (e.g. `gpt-6.2-sol`, `gpt-5.4-codex`,
 * `claude-sonnet-4-5-20250929`, `deepseek-chat`) into crisp, human-friendly
 * capitalized display names matching Codex (`GPT-6.2 Sol`, `Claude Sonnet 4.5`),
 * while preserving custom user-authored display labels.
 */
export function formatModelDisplayLabel(
  modelId: string,
  rawLabel?: string | null,
): string {
  const cleanId = modelId.trim();
  const cleanLabel = rawLabel?.trim() ?? '';
  const bareId = cleanId.includes('/')
    ? cleanId.slice(cleanId.lastIndexOf('/') + 1)
    : cleanId;

  // Keep user/preset custom labels when they already contain uppercase, spaces, or CJK
  // and aren't just a raw lowercase copy of the model ID.
  if (
    cleanLabel &&
    cleanLabel.toLowerCase() !== cleanId.toLowerCase() &&
    cleanLabel.toLowerCase() !== bareId.toLowerCase() &&
    (/[A-Z\u4e00-\u9fa5\s]/.test(cleanLabel) || cleanLabel.startsWith('o'))
  ) {
    return cleanLabel;
  }
  if (
    cleanLabel &&
    (cleanLabel.toLowerCase() === cleanId.toLowerCase() ||
      cleanLabel.toLowerCase() === bareId.toLowerCase()) &&
    (/[A-Z\u4e00-\u9fa5]/.test(cleanLabel) && !cleanLabel.includes('/'))
  ) {
    return cleanLabel;
  }

  const bareLower = bareId.toLowerCase();
  if (bareLower === 'deepseek-chat') return 'DeepSeek V3';
  if (bareLower === 'deepseek-reasoner') return 'DeepSeek R1';

  // Canonical OpenAI o-series lowercase prefix (`o1`, `o3`, `o3-mini`, `o4-mini`)
  if (/^o[134](?:-[a-z0-9]+)?$/.test(bareLower)) {
    return bareLower.replace(/-202\d{5}$/, '');
  }

  // Handle `:14b` / `:7b` local Ollama tag suffix cleanly
  let tagSuffix = '';
  let core = bareId;
  const colonIdx = bareId.indexOf(':');
  if (colonIdx > 0) {
    const rawTag = bareId.slice(colonIdx + 1);
    core = bareId.slice(0, colonIdx);
    if (rawTag && rawTag.toLowerCase() !== 'latest') {
      tagSuffix = ` ${rawTag.toUpperCase()}`;
    }
  }

  // Strip trailing 8-digit snapshot dates (e.g. `-20250929`, `-0905-preview`)
  core = core.replace(/-202\d{5}$/i, '');

  const coreLower = core.toLowerCase();

  // GPT family: keep `GPT-<version>` hyphenated, space-separate variant tokens (`GPT-6.2 Sol`)
  const gptMatch = /^gpt-([0-9]+(?:\.[0-9]+)?o?)(?:-(.+))?$/i.exec(core);
  if (gptMatch) {
    const ver = gptMatch[1]!.toLowerCase();
    const rest = gptMatch[2];
    if (!rest) {
      return `GPT-${ver}${tagSuffix}`;
    }
    const formattedRest = rest
      .split(/[-_]+/)
      .filter(Boolean)
      .map(capitalizeModelToken)
      .join(' ');
    return `GPT-${ver} ${formattedRest}${tagSuffix}`;
  }

  // GLM family: keep `GLM-<version>` hyphenated (`GLM-4.5 Air`, `GLM-Z1`)
  const glmMatch = /^glm-([a-z0-9.]+)(?:-(.+))?$/i.exec(core);
  if (glmMatch) {
    const ver = glmMatch[1]!.toUpperCase();
    const rest = glmMatch[2];
    if (!rest) return `GLM-${ver}${tagSuffix}`;
    const formattedRest = rest
      .split(/[-_]+/)
      .filter(Boolean)
      .map(capitalizeModelToken)
      .join(' ');
    return `GLM-${ver} ${formattedRest}${tagSuffix}`;
  }

  // Claude family: collapse `-4-5` -> `4.5`, `-3-7` -> `3.7`
  if (coreLower.startsWith('claude-')) {
    const normalizedClaude = core.replace(/-([34])-([0-9])(?=-|$)/g, '-$1.$2');
    const tokens = normalizedClaude
      .split(/[-_]+/)
      .filter((t) => Boolean(t) && t.toLowerCase() !== 'latest');
    return `${tokens.map(capitalizeModelToken).join(' ')}${tagSuffix}`;
  }

  const parts = core
    .split(/[-_]+/)
    .filter((t) => Boolean(t) && t.toLowerCase() !== 'latest');
  if (parts.length === 0) return cleanLabel || cleanId;
  return `${parts.map(capitalizeModelToken).join(' ')}${tagSuffix}`;
}

export function formatProviderGroupHeader(providerName: string): string {
  const trimmed = providerName.trim();
  if (!trimmed) return '默认服务商';
  if (trimmed === 'DeepSeek / OpenAI 兼容') return 'DeepSeek';
  if (trimmed === 'Anthropic Claude') return 'Anthropic';
  return trimmed;
}

export interface ReasoningMenuOptionMeta {
  value: ReasoningEffort;
  label: string;
  shortLabel: string;
  hint: string;
}

export function getModelReasoningMenuMeta(
  protocol: WireProtocol,
  modelId: string,
  caps: ResolvedModelCapabilities | null,
): {
  heading: string;
  options: ReasoningMenuOptionMeta[];
} {
  if (!caps || !caps.supportsReasoning || caps.reasoningEfforts.length === 0) {
    return { heading: '思考强度', options: [] };
  }

  const lower = modelId.trim().toLowerCase();
  const bare = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
  const efforts = caps.reasoningEfforts;

  // Binary toggle models (DeepSeek V3.2 / Qwen3 / GLM-4.5): `['auto', 'none', 'high']`
  const isBinaryToggle =
    efforts.length === 3 &&
    efforts.includes('auto') &&
    efforts.includes('none') &&
    efforts.includes('high') &&
    !efforts.includes('low') &&
    !efforts.includes('medium');

  if (isBinaryToggle) {
    return {
      heading: '深度思考模式',
      options: [
        {
          value: 'auto',
          label: '自动',
          shortLabel: '自动',
          hint: '跟随服务端默认思考策略',
        },
        {
          value: 'none',
          label: '关闭思考',
          shortLabel: '关闭',
          hint: '跳过思维链，直接快速输出回复',
        },
        {
          value: 'high',
          label: '开启深度思考',
          shortLabel: '深思',
          hint: '启用完整思维链推理复杂代码问题',
        },
      ],
    };
  }

  const isClaude = protocol === 'anthropicMessages' || bare.startsWith('claude-');
  const allDefs: Record<ReasoningEffort, ReasoningMenuOptionMeta> = isClaude
    ? {
        auto: {
          value: 'auto',
          label: '自动',
          shortLabel: '自动',
          hint: '按默认策略平衡响应速度与质量',
        },
        none: {
          value: 'none',
          label: '关闭思考',
          shortLabel: '关闭',
          hint: '禁用扩展思考预算，立即输出回复',
        },
        minimal: {
          value: 'minimal',
          label: '极速',
          shortLabel: '极速',
          hint: '最小思考预算 (2K tokens)',
        },
        low: {
          value: 'low',
          label: '低',
          shortLabel: '低',
          hint: '轻量扩展思考 (2K 预算)',
        },
        medium: {
          value: 'medium',
          label: '中',
          shortLabel: '中',
          hint: '均衡扩展思考 (8K 预算)',
        },
        high: {
          value: 'high',
          label: '高',
          shortLabel: '高',
          hint: '深度多步推理 (16K 预算)',
        },
        xhigh: {
          value: 'xhigh',
          label: '最高 (Max)',
          shortLabel: '最高',
          hint: '极限思考预算 (32K 预算，适合疑难架构)',
        },
      }
    : {
        auto: {
          value: 'auto',
          label: '自动',
          shortLabel: '自动',
          hint: '跟随模型默认自适应推理深度',
        },
        none: {
          value: 'none',
          label: '关闭思考',
          shortLabel: '关闭',
          hint: '不执行额外推理链，最低延迟响应',
        },
        minimal: {
          value: 'minimal',
          label: '极速',
          shortLabel: '极速',
          hint: '最少推理 Token，兼顾速度与基础校验',
        },
        low: {
          value: 'low',
          label: '低',
          shortLabel: '低',
          hint: '轻量推理，适合快速问答与小改动',
        },
        medium: {
          value: 'medium',
          label: '中',
          shortLabel: '中',
          hint: '标准均衡推理深度',
        },
        high: {
          value: 'high',
          label: '高',
          shortLabel: '高',
          hint: '深入分析复杂调用链与边界条件',
        },
        xhigh: {
          value: 'xhigh',
          label: '极高',
          shortLabel: '极高',
          hint: '投入最高推理算力处理大规模重构',
        },
      };

  const ordered: ReasoningEffort[] = [
    'auto',
    'none',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
  ];
  return {
    heading: '思考强度',
    options: ordered.filter((eff) => efforts.includes(eff)).map((eff) => allDefs[eff]),
  };
}
