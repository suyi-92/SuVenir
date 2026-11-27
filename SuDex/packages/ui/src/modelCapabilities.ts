import type {
  ModelCapabilities,
  PerModelCapability,
  ReasoningEffort,
  ResolvedModelCapabilities,
  WireProtocol,
} from './types.ts';

const EFFORT_AUTO_ONLY: ReasoningEffort[] = ['auto'];
const EFFORT_STANDARD: ReasoningEffort[] = ['auto', 'low', 'medium', 'high'];
const EFFORT_EXTENDED: ReasoningEffort[] = ['auto', 'low', 'medium', 'high', 'xhigh'];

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
  let inferredWindow = providerCaps?.contextWindow ?? 128_000;

  if (
    bare.startsWith('gpt-5') ||
    bare.startsWith('gpt-6') ||
    bare.startsWith('codex') ||
    bare.includes('-codex')
  ) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_EXTENDED];
    inferredVision = true;
    inferredWindow = bare.includes('codex-mini') ? 200_000 : 400_000;
  } else if (bare.startsWith('o1') || bare.startsWith('o3') || bare.startsWith('o4')) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_STANDARD];
    inferredVision = !bare.includes('mini') || bare.startsWith('o4-mini');
    inferredWindow = 200_000;
  } else if (
    bare.startsWith('gpt-4o') ||
    bare.startsWith('gpt-4.1') ||
    bare.startsWith('gpt-4-turbo') ||
    bare.startsWith('gpt-3.5')
  ) {
    inferredReasoning = false;
    inferredEfforts = [];
    inferredVision = !bare.startsWith('gpt-3.5');
    inferredWindow = bare.startsWith('gpt-4.1') ? 1_000_000 : 128_000;
  } else if (
    bare.startsWith('claude-3-7') ||
    bare.startsWith('claude-sonnet-4') ||
    bare.startsWith('claude-opus-4') ||
    bare.startsWith('claude-haiku-4') ||
    bare.startsWith('claude-4')
  ) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_STANDARD];
    inferredVision = true;
    inferredWindow = 200_000;
  } else if (bare.startsWith('claude-3-5') || bare.startsWith('claude-3-')) {
    inferredReasoning = false;
    inferredEfforts = [];
    inferredVision = true;
    inferredWindow = 200_000;
  } else if (
    bare.includes('deepseek-reasoner') ||
    bare.startsWith('deepseek-r1') ||
    bare.endsWith('-r1') ||
    bare.includes('-r1:') ||
    bare === 'r1'
  ) {
    inferredReasoning = true;
    inferredEfforts =
      protocol === 'openAiResponses' ? [...EFFORT_STANDARD] : [...EFFORT_AUTO_ONLY];
    inferredVision = false;
    inferredWindow = bare.includes(':14b') || bare.includes(':7b') || bare.includes(':8b')
      ? 32_768
      : 128_000;
  } else if (
    bare.includes('deepseek-chat') ||
    bare.startsWith('deepseek-v3') ||
    bare.startsWith('deepseek-coder')
  ) {
    inferredReasoning = false;
    inferredEfforts = [];
    inferredVision = false;
    inferredWindow = 128_000;
  } else if (
    bare.startsWith('qwen3') ||
    bare.startsWith('qwq') ||
    bare.includes('thinking') ||
    bare.startsWith('gemini-2.5') ||
    bare.startsWith('gemini-3') ||
    bare.startsWith('grok-3-mini') ||
    bare.startsWith('grok-4') ||
    bare.startsWith('glm-4.5') ||
    bare.startsWith('glm-z1') ||
    bare.startsWith('kimi-k2-thinking')
  ) {
    inferredReasoning = true;
    inferredEfforts = [...EFFORT_STANDARD];
    inferredVision = bare.startsWith('gemini-') || bare.includes('-vl');
    inferredWindow = bare.startsWith('gemini-') ? 1_000_000 : 128_000;
  } else if (
    bare.startsWith('qwen2.5') ||
    bare.startsWith('qwen2-') ||
    bare.startsWith('llama-3') ||
    bare.startsWith('mistral') ||
    bare.startsWith('codestral')
  ) {
    inferredReasoning = false;
    inferredEfforts = [];
    inferredVision = bare.includes('-vl');
    inferredWindow =
      providerCaps?.contextWindow ?? (bare.includes(':14b') ? 32_768 : 128_000);
  } else if (protocol === 'openAiResponses') {
    inferredReasoning = providerCaps?.supportsReasoning ?? true;
    inferredEfforts = inferredReasoning ? [...EFFORT_EXTENDED] : [];
  } else {
    inferredReasoning = providerCaps?.supportsReasoning ?? false;
    inferredEfforts = inferredReasoning ? [...EFFORT_STANDARD] : [];
  }

  if (explicit?.supportsTools !== undefined && explicit.supportsTools !== null) {
    inferredTools = explicit.supportsTools;
  }
  if (explicit?.supportsVision !== undefined && explicit.supportsVision !== null) {
    inferredVision = explicit.supportsVision;
  }
  if (explicit?.contextWindow && explicit.contextWindow >= 1024) {
    inferredWindow = explicit.contextWindow;
  }
  if (explicit?.supportsReasoning !== undefined && explicit.supportsReasoning !== null) {
    inferredReasoning = explicit.supportsReasoning;
    if (!inferredReasoning) {
      inferredEfforts = [];
    } else if (inferredEfforts.length === 0) {
      inferredEfforts =
        protocol === 'openAiResponses' ? [...EFFORT_EXTENDED] : [...EFFORT_STANDARD];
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
    contextWindow: Math.max(1024, inferredWindow),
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
