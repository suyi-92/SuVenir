import type {
  ModelCapabilities,
  ModelLifecycle,
  PerModelCapability,
  ReasoningEffort,
  ReasoningMode,
  ResolvedModelCapabilities,
  WireProtocol,
} from './types.ts';

export const UNKNOWN_MODEL_FALLBACK_CONTEXT_WINDOW = 272_000;
export const DEFAULT_AUTO_COMPACT_PERCENT = 90;
export const DEFAULT_EFFECTIVE_CONTEXT_PERCENT = 95;

interface StaticModelRegistrySpec {
  providerFamily: string;
  lifecycle: ModelLifecycle;
  contextWindow: number | null;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  reasoningMode: ReasoningMode;
  supportedEfforts: readonly ReasoningEffort[];
  defaultEffort: ReasoningEffort | null;
  supportsThinkingToggle: boolean;
  verified: boolean;
  supportsVision: boolean | null;
}

function matchModelPrefix(bare: string, prefix: string): boolean {
  if (bare === prefix) return true;
  if (!bare.startsWith(prefix)) return false;
  const next = bare[prefix.length];
  return next === '-' || next === ':';
}

function lookupStaticRegistrySpec(bare: string): StaticModelRegistrySpec | null {
  // 1. OpenAI (exact aliases first; never extrapolate sol/astra across GPT versions)
  if (matchModelPrefix(bare, 'gpt-6.2-astra')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 1_050_000,
      maxInputTokens: 922_000,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultEffort: 'high',
      supportsThinkingToggle: false,
      verified: true,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'gpt-6.2-sol')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 1_050_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: true,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'gpt-6.1-terra')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 1_050_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultEffort: 'medium',
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'gpt-6.1-sol')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 1_050_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'gpt-5.5-astra') || matchModelPrefix(bare, 'gpt-5.5-sol')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'unknown',
      contextWindow: 400_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'gpt-5.5')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 1_050_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'gpt-5-codex')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'shutdown',
      contextWindow: 400_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (bare.startsWith('codex-mini')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'shutdown',
      contextWindow: 200_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (bare.startsWith('codex-') || bare.includes('-codex')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 400_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'gpt-5.2')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 400_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: true,
    };
  }
  if (bare.startsWith('gpt-5.3') || bare.startsWith('gpt-5.4')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 400_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'gpt-5.1')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'deprecated',
      contextWindow: 400_000,
      maxInputTokens: 272_000,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium', 'high'],
      defaultEffort: 'medium',
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: true,
    };
  }
  if (
    bare === 'gpt-5' ||
    bare.startsWith('gpt-5-mini') ||
    bare.startsWith('gpt-5-nano') ||
    bare.startsWith('gpt-5-2025')
  ) {
    return {
      providerFamily: 'openai',
      lifecycle: 'deprecated',
      contextWindow: 400_000,
      maxInputTokens: 272_000,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['minimal', 'low', 'medium', 'high'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'o3-mini') || matchModelPrefix(bare, 'o4-mini')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'shutdown',
      contextWindow: 200_000,
      maxInputTokens: null,
      maxOutputTokens: 100_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: !bare.startsWith('o3-mini'),
    };
  }
  if (
    matchModelPrefix(bare, 'o3') ||
    matchModelPrefix(bare, 'o3-pro') ||
    matchModelPrefix(bare, 'o1') ||
    matchModelPrefix(bare, 'o1-pro') ||
    matchModelPrefix(bare, 'o1-mini')
  ) {
    return {
      providerFamily: 'openai',
      lifecycle: 'deprecated',
      contextWindow: 200_000,
      maxInputTokens: null,
      maxOutputTokens: 100_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: !bare.startsWith('o1-mini'),
    };
  }
  if (matchModelPrefix(bare, 'gpt-4.1-nano')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'shutdown',
      contextWindow: 1_047_576,
      maxInputTokens: 1_047_576,
      maxOutputTokens: 32_768,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (bare.startsWith('gpt-4.1')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 1_047_576,
      maxInputTokens: 1_047_576,
      maxOutputTokens: 32_768,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: true,
      supportsVision: true,
    };
  }
  if (bare.startsWith('gpt-4o') || bare.startsWith('gpt-4-turbo') || bare.startsWith('gpt-3.5')) {
    return {
      providerFamily: 'openai',
      lifecycle: 'active',
      contextWindow: 128_000,
      maxInputTokens: null,
      maxOutputTokens: 16_384,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: bare.startsWith('gpt-4o'),
      supportsVision: !bare.startsWith('gpt-3.5'),
    };
  }

  // 2. Anthropic Claude (5.5 & 4.6+ Adaptive Thinking vs 4.5/4.1/4.0/3.7 Extended Thinking)
  if (matchModelPrefix(bare, 'claude-opus-5-5') || matchModelPrefix(bare, 'claude-opus-5.5')) {
    return {
      providerFamily: 'anthropic',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'fixedAlwaysOn',
      supportedEfforts: ['low', 'medium', 'high', 'max'],
      defaultEffort: 'medium',
      supportsThinkingToggle: false,
      verified: true,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'claude-sonnet-5-5') || matchModelPrefix(bare, 'claude-sonnet-5.5')) {
    return {
      providerFamily: 'anthropic',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'max'],
      defaultEffort: 'high',
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'claude-haiku-5-5') || matchModelPrefix(bare, 'claude-haiku-5.5')) {
    return {
      providerFamily: 'anthropic',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'max'],
      defaultEffort: 'medium',
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: true,
    };
  }
  if (/^claude-(?:opus|sonnet|haiku)-4[-.][6-9](?:-|$)/.test(bare)) {
    const isThinkingAlias = bare.endsWith('-thinking');
    return {
      providerFamily: 'anthropic',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: 128_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'max'],
      defaultEffort: 'high',
      supportsThinkingToggle: true,
      verified:
        !isThinkingAlias &&
        (matchModelPrefix(bare, 'claude-opus-4-6') ||
          matchModelPrefix(bare, 'claude-sonnet-4-6')),
      supportsVision: true,
    };
  }
  if (
    bare.startsWith('claude-opus-4-5') ||
    bare.startsWith('claude-opus-4.5') ||
    bare.startsWith('claude-opus-4-1') ||
    bare.startsWith('claude-opus-4.1') ||
    bare.startsWith('claude-opus-4-0') ||
    bare.startsWith('claude-opus-4-2025') ||
    bare === 'claude-opus-4'
  ) {
    return {
      providerFamily: 'anthropic',
      lifecycle: 'active',
      contextWindow: 200_000,
      maxInputTokens: null,
      maxOutputTokens:
        bare.startsWith('claude-opus-4-1') || bare.startsWith('claude-opus-4.1')
          ? 32_000
          : 64_000,
      reasoningMode: 'tokenBudget',
      supportedEfforts: ['none', 'low', 'medium', 'high', 'max'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: true,
    };
  }
  if (
    bare.startsWith('claude-sonnet-4-5') ||
    bare.startsWith('claude-sonnet-4.5') ||
    bare.startsWith('claude-haiku-4-5') ||
    bare.startsWith('claude-haiku-4.5') ||
    bare.startsWith('claude-sonnet-4-0') ||
    bare.startsWith('claude-sonnet-4-2025') ||
    bare === 'claude-sonnet-4' ||
    bare.startsWith('claude-3-7-sonnet') ||
    bare.startsWith('claude-3.7-sonnet')
  ) {
    return {
      providerFamily: 'anthropic',
      lifecycle: 'active',
      contextWindow: 200_000,
      maxInputTokens: null,
      maxOutputTokens: 64_000,
      reasoningMode: 'tokenBudget',
      supportedEfforts: ['none', 'low', 'medium', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified:
        bare.startsWith('claude-sonnet-4-5') || bare.startsWith('claude-3-7-sonnet'),
      supportsVision: true,
    };
  }
  if (
    bare.startsWith('claude-3-5') ||
    bare.startsWith('claude-3.5') ||
    bare.startsWith('claude-3-opus') ||
    bare.startsWith('claude-3-sonnet') ||
    bare.startsWith('claude-3-haiku')
  ) {
    return {
      providerFamily: 'anthropic',
      lifecycle: 'deprecated',
      contextWindow: 200_000,
      maxInputTokens: null,
      maxOutputTokens: 8_192,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }

  // 3. DeepSeek (V4 / V4.1 1M + 384K output + none/low/high/max vs V3.2 legacy)
  if (
    matchModelPrefix(bare, 'deepseek-v4-pro') ||
    matchModelPrefix(bare, 'deepseek-v4-flash') ||
    matchModelPrefix(bare, 'deepseek-flash')
  ) {
    const isLegacyFlash = bare.startsWith('deepseek-v4-flash');
    const isThinkingAlias = bare.endsWith('-thinking');
    return {
      providerFamily: 'deepseek',
      lifecycle: isLegacyFlash ? 'deprecated' : 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: 384_000,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'high', 'max'],
      defaultEffort: 'high',
      supportsThinkingToggle: true,
      verified: !isThinkingAlias && !isLegacyFlash,
      supportsVision: false,
    };
  }
  if (bare.startsWith('deepseek-v3.2') || bare.startsWith('deepseek-v3-2')) {
    return {
      providerFamily: 'deepseek',
      lifecycle: 'deprecated',
      contextWindow: 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'binaryToggle',
      supportedEfforts: ['none', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: false,
    };
  }
  if (matchModelPrefix(bare, 'deepseek-chat')) {
    return {
      providerFamily: 'deepseek',
      lifecycle: 'deprecated',
      contextWindow: 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }
  if (
    matchModelPrefix(bare, 'deepseek-reasoner') ||
    bare.startsWith('deepseek-r1') ||
    bare.endsWith('-r1') ||
    bare.includes('-r1:')
  ) {
    const local32k =
      bare.includes(':7b') ||
      bare.includes(':8b') ||
      bare.includes(':14b') ||
      bare.includes(':32b');
    return {
      providerFamily: 'deepseek',
      lifecycle: 'deprecated',
      contextWindow: local32k ? 32_768 : 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'fixedAlwaysOn',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }
  if (bare.startsWith('deepseek-v3') || bare.startsWith('deepseek-coder')) {
    return {
      providerFamily: 'deepseek',
      lifecycle: 'deprecated',
      contextWindow: 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }

  // 4. Google Gemini
  if (bare.startsWith('gemini-3.1-pro') || bare.startsWith('gemini-3-pro')) {
    return {
      providerFamily: 'google',
      lifecycle: 'active',
      contextWindow: 1_048_576,
      maxInputTokens: 1_048_576,
      maxOutputTokens: 65_536,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      supportsThinkingToggle: false,
      verified: bare === 'gemini-3.1-pro-preview',
      supportsVision: true,
    };
  }
  if (bare.startsWith('gemini-3') && bare.includes('flash')) {
    return {
      providerFamily: 'google',
      lifecycle: 'active',
      contextWindow: 1_048_576,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['minimal', 'low', 'medium', 'high'],
      defaultEffort: bare.startsWith('gemini-3-flash') ? 'high' : 'medium',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (bare.startsWith('gemini-2.5-pro')) {
    return {
      providerFamily: 'google',
      lifecycle: 'active',
      contextWindow: 1_048_576,
      maxInputTokens: null,
      maxOutputTokens: 65_536,
      reasoningMode: 'tokenBudget',
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (bare.startsWith('gemini-2.5-flash')) {
    return {
      providerFamily: 'google',
      lifecycle: 'active',
      contextWindow: 1_048_576,
      maxInputTokens: null,
      maxOutputTokens: 65_536,
      reasoningMode: 'tokenBudget',
      supportedEfforts: ['none', 'low', 'medium', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: true,
    };
  }

  // 5. xAI Grok (4.7/4.6/4.5 forbid `none`)
  if (matchModelPrefix(bare, 'grok-4.7')) {
    return {
      providerFamily: 'xai',
      lifecycle: 'active',
      contextWindow: 500_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
      supportsThinkingToggle: false,
      verified: true,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'grok-4.6')) {
    return {
      providerFamily: 'xai',
      lifecycle: 'active',
      contextWindow: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'grok-4.5')) {
    return {
      providerFamily: 'xai',
      lifecycle: 'active',
      contextWindow: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'grok-4.3')) {
    return {
      providerFamily: 'xai',
      lifecycle: 'active',
      contextWindow: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['none', 'low', 'medium'],
      defaultEffort: 'low',
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: true,
    };
  }
  if (matchModelPrefix(bare, 'grok-3-mini')) {
    return {
      providerFamily: 'xai',
      lifecycle: 'deprecated',
      contextWindow: 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'effortLevels',
      supportedEfforts: ['low', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }
  if (matchModelPrefix(bare, 'grok-4') || matchModelPrefix(bare, 'grok-3')) {
    return {
      providerFamily: 'xai',
      lifecycle: 'deprecated',
      contextWindow: bare.startsWith('grok-4') ? 256_000 : 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: bare.startsWith('grok-4'),
    };
  }

  // 6. Alibaba Qwen
  if (matchModelPrefix(bare, 'qwen4-max')) {
    return {
      providerFamily: 'qwen',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: 991_808,
      maxOutputTokens: 262_144,
      reasoningMode: 'binaryToggle',
      supportedEfforts: ['none', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: bare.includes('vl'),
    };
  }
  if (matchModelPrefix(bare, 'qwen3.8-max') || matchModelPrefix(bare, 'qwen3.8-flash')) {
    return {
      providerFamily: 'qwen',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: 131_072,
      reasoningMode: 'binaryToggle',
      supportedEfforts: ['none', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: bare.includes('vl'),
    };
  }
  if (matchModelPrefix(bare, 'qwen3.7-plus')) {
    return {
      providerFamily: 'qwen',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'binaryToggle',
      supportedEfforts: ['none', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: bare.includes('vl'),
    };
  }
  if (matchModelPrefix(bare, 'qwen3-coder-flash')) {
    return {
      providerFamily: 'qwen',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: 65_536,
      reasoningMode: 'binaryToggle',
      supportedEfforts: ['none', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: false,
    };
  }
  if (matchModelPrefix(bare, 'qwen-plus')) {
    return {
      providerFamily: 'qwen',
      lifecycle: 'active',
      contextWindow: 1_000_000,
      maxInputTokens: null,
      maxOutputTokens: 32_768,
      reasoningMode: 'binaryToggle',
      supportedEfforts: ['none', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: true,
      supportsVision: false,
    };
  }
  if (bare.startsWith('qwen3')) {
    return {
      providerFamily: 'qwen',
      lifecycle: 'active',
      contextWindow: 256_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'binaryToggle',
      supportedEfforts: ['none', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: bare.includes('-vl') || bare.includes('vision'),
    };
  }
  if (bare.startsWith('qwq')) {
    return {
      providerFamily: 'qwen',
      lifecycle: 'active',
      contextWindow: 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'fixedAlwaysOn',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }
  if (matchModelPrefix(bare, 'qwen-max')) {
    return {
      providerFamily: 'qwen',
      lifecycle: 'deprecated',
      contextWindow: 32_768,
      maxInputTokens: null,
      maxOutputTokens: 8_192,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }
  if (bare.startsWith('qwen2') || bare.startsWith('qwen-turbo') || bare.startsWith('qwen-long')) {
    const win = bare.startsWith('qwen-long')
      ? 1_000_000
      : bare.includes(':7b') ||
          bare.includes(':8b') ||
          bare.includes(':14b') ||
          bare.includes(':32b')
        ? 32_768
        : 128_000;
    return {
      providerFamily: 'qwen',
      lifecycle: 'active',
      contextWindow: win,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: bare.includes('-vl') || bare.includes('vision'),
    };
  }

  // 7. Moonshot Kimi
  if (matchModelPrefix(bare, 'kimi-k3')) {
    return {
      providerFamily: 'moonshot',
      lifecycle: 'active',
      contextWindow: 1_048_576,
      maxInputTokens: null,
      maxOutputTokens: 1_048_576,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }
  if (matchModelPrefix(bare, 'kimi-k2.6') || matchModelPrefix(bare, 'kimi-k2.5')) {
    return {
      providerFamily: 'moonshot',
      lifecycle: 'active',
      contextWindow: 262_144,
      maxInputTokens: null,
      maxOutputTokens: 262_144,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }
  if (bare.startsWith('kimi-k2-thinking')) {
    return {
      providerFamily: 'moonshot',
      lifecycle: 'active',
      contextWindow: 262_144,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'fixedAlwaysOn',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }
  if (bare.startsWith('kimi-k2') || bare.startsWith('moonshot-v1')) {
    const win = bare.includes('128k')
      ? 128_000
      : bare.includes('32k')
        ? 32_768
        : bare.includes('8k')
          ? 8_192
          : 262_144;
    return {
      providerFamily: 'moonshot',
      lifecycle: 'deprecated',
      contextWindow: win,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }

  // 8. Zhipu GLM
  if (matchModelPrefix(bare, 'glm-4.6')) {
    return {
      providerFamily: 'zhipu',
      lifecycle: 'active',
      contextWindow: 200_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'none',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: bare.includes('v') || bare.includes('vision'),
    };
  }
  if (bare.startsWith('glm-4.5')) {
    return {
      providerFamily: 'zhipu',
      lifecycle: 'active',
      contextWindow: 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'binaryToggle',
      supportedEfforts: ['none', 'high'],
      defaultEffort: null,
      supportsThinkingToggle: true,
      verified: false,
      supportsVision: bare.includes('v') || bare.includes('vision'),
    };
  }
  if (bare.startsWith('glm-z1')) {
    return {
      providerFamily: 'zhipu',
      lifecycle: 'deprecated',
      contextWindow: 128_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      reasoningMode: 'fixedAlwaysOn',
      supportedEfforts: [],
      defaultEffort: null,
      supportsThinkingToggle: false,
      verified: false,
      supportsVision: false,
    };
  }

  return null;
}

function normalizeEfforts(efforts?: readonly ReasoningEffort[] | null): ReasoningEffort[] {
  if (!efforts || efforts.length === 0) return [];
  const out: ReasoningEffort[] = ['auto'];
  for (const item of efforts) {
    if (item !== 'auto' && !out.includes(item)) {
      out.push(item);
    }
  }
  return out;
}

/**
 * Layer 1 Model Registry resolver:
 * Static researched baseline + Codex 272K conservative unknown fallback +
 * user/provider `perModel` highest-priority overrides.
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

  const staticSpec = lookupStaticRegistrySpec(bare);
  const sizeTagWindow =
    !staticSpec
      ? bare.includes(':7b') ||
        bare.includes(':8b') ||
        bare.includes(':14b') ||
        bare.includes(':32b') ||
        bare.endsWith('-32k')
        ? 32_768
        : bare.endsWith('-64k')
          ? 65_536
          : bare.endsWith('-8k')
            ? 8_192
            : bare.endsWith('-128k')
              ? 128_000
              : null
      : null;

  const contextWindow = Math.max(
    4_096,
    explicit?.contextWindow ??
      staticSpec?.contextWindow ??
      sizeTagWindow ??
      providerCaps?.contextWindow ??
      UNKNOWN_MODEL_FALLBACK_CONTEXT_WINDOW,
  );

  const maxInputTokens = explicit?.maxInputTokens ?? staticSpec?.maxInputTokens ?? null;
  const maxOutputTokens = explicit?.maxOutputTokens ?? staticSpec?.maxOutputTokens ?? null;
  const providerFamily = staticSpec?.providerFamily ?? 'unknown';
  const lifecycle = staticSpec?.lifecycle ?? 'unknown';
  let verified = staticSpec?.verified ?? false;
  let defaultEffort = explicit?.defaultEffort ?? staticSpec?.defaultEffort ?? null;
  let supportsThinkingToggle = staticSpec?.supportsThinkingToggle ?? false;

  let reasoningMode: ReasoningMode = 'none';
  let supportsReasoning = false;
  let reasoningEfforts: ReasoningEffort[] = [];

  const explicitEfforts = normalizeEfforts(explicit?.reasoningEfforts);
  if (explicitEfforts.length > 1) {
    verified = true;
    reasoningMode = explicit?.reasoningMode ?? 'effortLevels';
    supportsReasoning = true;
    reasoningEfforts = explicitEfforts;
    supportsThinkingToggle = explicitEfforts.includes('none');
  } else if (explicit?.supportsReasoning === false) {
    defaultEffort = null;
    supportsThinkingToggle = false;
    reasoningMode = 'none';
    supportsReasoning = false;
    reasoningEfforts = [];
  } else if (explicit?.supportsReasoning === true) {
    verified = true;
    if (staticSpec && staticSpec.reasoningMode !== 'none') {
      reasoningMode = staticSpec.reasoningMode;
      supportsReasoning = true;
      reasoningEfforts = ['auto', ...staticSpec.supportedEfforts.filter((e) => e !== 'auto')];
    } else {
      reasoningMode =
        explicit?.reasoningMode ??
        (protocol === 'anthropicMessages' ? 'tokenBudget' : 'effortLevels');
      supportsReasoning = true;
      reasoningEfforts =
        protocol === 'anthropicMessages'
          ? ['auto', 'none', 'low', 'medium', 'high']
          : ['auto', 'low', 'medium', 'high'];
    }
  } else if (staticSpec) {
    if (staticSpec.reasoningMode !== 'none') {
      reasoningMode = staticSpec.reasoningMode;
      supportsReasoning = true;
      reasoningEfforts = ['auto', ...staticSpec.supportedEfforts.filter((e) => e !== 'auto')];
    }
  }

  const inferredVision =
    staticSpec?.supportsVision ??
    (bare.includes('-vl') || bare.includes('vision') || bare.startsWith('pixtral')
      ? true
      : null);

  const supportsVision =
    explicit?.supportsVision ?? inferredVision ?? providerCaps?.supportsVision ?? false;
  const supportsTools =
    explicit?.supportsTools ?? providerCaps?.supportsTools ?? true;

  return {
    providerFamily,
    lifecycle,
    supportsTools,
    supportsVision,
    reasoningMode,
    supportsReasoning,
    supportsThinkingToggle,
    reasoningEfforts,
    defaultEffort,
    contextWindow,
    maxInputTokens,
    maxOutputTokens,
    autoCompactPercent: DEFAULT_AUTO_COMPACT_PERCENT,
    effectiveContextPercent: DEFAULT_EFFECTIVE_CONTEXT_PERCENT,
    verified,
  };
}

export function getAutoCompactThreshold(
  contextWindow: number,
  caps?: Pick<ResolvedModelCapabilities, 'autoCompactPercent' | 'maxInputTokens'> | null,
  hasOverride = false,
  configuredThreshold?: number | null,
): number {
  const pct = Math.min(99, Math.max(50, caps?.autoCompactPercent ?? DEFAULT_AUTO_COMPACT_PERCENT));
  let limit = Math.floor((Math.max(1024, contextWindow) * pct) / 100);
  if (!hasOverride && caps?.maxInputTokens && caps.maxInputTokens >= 1024) {
    limit = Math.min(limit, Math.floor((caps.maxInputTokens * pct) / 100));
  }
  if (configuredThreshold != null && configuredThreshold >= 1024) {
    limit = Math.min(limit, configuredThreshold);
  }
  return Math.max(1024, limit);
}

/**
 * Layer 2 UI/Model-Switch Reasoning Policy (Codex Section 10.2 & Section 11.1):
 * Never carry an unsupported effort (especially `none` on GPT-6.2 Astra/Sol or Grok 4.7)
 * across model switches; apply documented vendor mappings or fall back to default/middle effort.
 */
export function resolveCompatibleReasoningEffort(
  requested: ReasoningEffort,
  modelId: string,
  caps: ResolvedModelCapabilities | null,
): ReasoningEffort {
  if (!caps || !caps.supportsReasoning || caps.reasoningEfforts.length === 0) {
    return 'auto';
  }
  const allowed = caps.reasoningEfforts;
  if (allowed.includes(requested)) {
    return requested;
  }
  if (requested === 'auto') {
    return 'auto';
  }

  const lower = modelId.trim().toLowerCase();
  const bare = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;

  // Documented vendor mappings (Section 5.4 & 11.1)
  if (requested === 'xhigh') {
    if (bare.startsWith('grok-4.5') && allowed.includes('high')) return 'high';
    if (allowed.includes('max')) return 'max';
    if (allowed.includes('high')) return 'high';
  }
  if (requested === 'max') {
    if (allowed.includes('xhigh')) return 'xhigh';
    if (allowed.includes('high')) return 'high';
  }
  if (requested === 'ultra') {
    if (allowed.includes('max')) return 'max';
    if (allowed.includes('xhigh')) return 'xhigh';
    if (allowed.includes('high')) return 'high';
  }
  if (requested === 'minimal' && allowed.includes('low')) {
    return 'low';
  }

  // Codex fallback: model's defaultEffort if supported, otherwise middle concrete effort, else 'auto'
  if (caps.defaultEffort && allowed.includes(caps.defaultEffort)) {
    return caps.defaultEffort;
  }
  const concrete = allowed.filter((e) => e !== 'auto' && e !== 'none');
  if (concrete.length > 0) {
    return concrete[Math.floor(concrete.length / 2)]!;
  }
  return 'auto';
}

export function formatContextWindowShort(contextWindow: number): string {
  if (
    contextWindow === 1_000_000 ||
    contextWindow === 1_048_576 ||
    contextWindow === 1_047_576
  ) {
    return '1M';
  }
  if (contextWindow >= 1_000_000) {
    const m = contextWindow / 1_000_000;
    if (Number.isInteger(m)) return `${m}M`;
    const twoDec = m.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return `${twoDec}M`;
  }
  if (contextWindow >= 8_192 && contextWindow % 1_024 === 0 && contextWindow % 1_000 !== 0) {
    return `${Math.round(contextWindow / 1_024)}K`;
  }
  const k = Math.round(contextWindow / 1_000);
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
  qwen4: 'Qwen4',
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
  terra: 'Terra',
  sol: 'Sol',
  astra: 'Astra',
  vl: 'VL',
  r1: 'R1',
  v3: 'V3',
  v4: 'V4',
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
 * Formats raw model identifiers (`gpt-6.2-sol`, `claude-sonnet-4-6`, `deepseek-v4-pro`)
 * into crisp capitalized display names while preserving custom user-authored labels.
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
  if (bareLower === 'deepseek-chat') return 'DeepSeek V3.2';
  if (bareLower === 'deepseek-reasoner') return 'DeepSeek R1';
  if (bareLower === 'deepseek-flash') return 'DeepSeek V4.1 Flash';

  if (/^o[134](?:-[a-z0-9]+)?$/.test(bareLower)) {
    return bareLower.replace(/-202\d{5}$/, '');
  }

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

  core = core.replace(/-202\d{5}$/i, '');
  const coreLower = core.toLowerCase();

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

  if (coreLower.startsWith('claude-')) {
    const normalizedClaude = core.replace(/-([345])-([0-9])(?=-|$)/g, '-$1.$2');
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
  if (trimmed === 'DeepSeek / OpenAI 兼容' || trimmed === 'DeepSeek 官方') return 'DeepSeek';
  if (trimmed === 'Anthropic Claude') return 'Anthropic';
  return trimmed;
}

export interface ReasoningMenuOptionMeta {
  value: ReasoningEffort;
  label: string;
  sliderTitle: string;
  shortLabel: string;
  hint: string;
}

const EFFORT_SHORT_CN: Record<ReasoningEffort, string> = {
  auto: '自动',
  none: '关闭',
  minimal: '极速',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: 'Max',
  ultra: 'Ultra',
};

export function getModelReasoningMenuMeta(
  protocol: WireProtocol,
  modelId: string,
  caps: ResolvedModelCapabilities | null,
): {
  heading: string;
  options: ReasoningMenuOptionMeta[];
  defaultSliderValue: ReasoningEffort;
} {
  if (!caps || !caps.supportsReasoning || caps.reasoningEfforts.length === 0) {
    return { heading: '思考强度', options: [], defaultSliderValue: 'auto' };
  }

  const lower = modelId.trim().toLowerCase();
  const bare = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
  const efforts = caps.reasoningEfforts;

  if (
    caps.reasoningMode === 'binaryToggle' ||
    (efforts.length === 3 &&
      efforts.includes('auto') &&
      efforts.includes('none') &&
      efforts.includes('high') &&
      !efforts.includes('low') &&
      !efforts.includes('medium'))
  ) {
    return {
      heading: '深度思考模式',
      defaultSliderValue: caps.defaultEffort === 'none' ? 'none' : 'high',
      options: [
        {
          value: 'auto',
          label: '自动',
          sliderTitle: '自动',
          shortLabel: '自动',
          hint: '跟随服务端默认思考策略',
        },
        {
          value: 'none',
          label: '关闭思考',
          sliderTitle: '关闭思考',
          shortLabel: '关闭',
          hint: '跳过思维链，直接快速输出回复',
        },
        {
          value: 'high',
          label: '开启深度思考',
          sliderTitle: '深度思考',
          shortLabel: '深思',
          hint: '启用完整思维链推理复杂代码问题',
        },
      ],
    };
  }

  const defaultSuffix = caps.defaultEffort
    ? ` (${EFFORT_SHORT_CN[caps.defaultEffort]})`
    : '';

  const isClaude =
    caps.providerFamily === 'anthropic' ||
    protocol === 'anthropicMessages' ||
    bare.startsWith('claude-');

  const allDefs: Record<ReasoningEffort, ReasoningMenuOptionMeta> = isClaude
    ? {
        auto: {
          value: 'auto',
          label: `自动${defaultSuffix}`,
          sliderTitle: 'Auto',
          shortLabel: '自动',
          hint: '按模型默认自适应策略协商思考强度',
        },
        none: {
          value: 'none',
          label: '关闭思考',
          sliderTitle: '关闭思考',
          shortLabel: '关闭',
          hint: '关闭思考模式，直接输出回复',
        },
        minimal: {
          value: 'minimal',
          label: '极速',
          sliderTitle: 'Minimal',
          shortLabel: '极速',
          hint: '最小思考开销',
        },
        low: {
          value: 'low',
          label: '低',
          sliderTitle: 'Low',
          shortLabel: '低',
          hint: '轻量思考深度',
        },
        medium: {
          value: 'medium',
          label: '中',
          sliderTitle: 'Medium',
          shortLabel: '中',
          hint: '均衡思考深度',
        },
        high: {
          value: 'high',
          label: '高',
          sliderTitle: 'High',
          shortLabel: '高',
          hint: '深度多步推理',
        },
        xhigh: {
          value: 'xhigh',
          label: '极高',
          sliderTitle: 'Extra High',
          shortLabel: '极高',
          hint: '高算力扩展推理',
        },
        max: {
          value: 'max',
          label: 'Max',
          sliderTitle: 'Max',
          shortLabel: 'Max',
          hint: '最高单智能体思考强度',
        },
        ultra: {
          value: 'ultra',
          label: 'Ultra',
          sliderTitle: 'Ultra',
          shortLabel: 'Ultra',
          hint: '极限深度推理与复杂工程拆解',
        },
      }
    : {
        auto: {
          value: 'auto',
          label: `自动${defaultSuffix}`,
          sliderTitle: 'Auto',
          shortLabel: '自动',
          hint: '跟随模型默认推理强度',
        },
        none: {
          value: 'none',
          label: '关闭思考',
          sliderTitle: '关闭思考',
          shortLabel: '关闭',
          hint: '不执行额外推理链，最低延迟响应',
        },
        minimal: {
          value: 'minimal',
          label: '极速',
          sliderTitle: 'Minimal',
          shortLabel: '极速',
          hint: '最少推理开销，兼顾速度与基础校验',
        },
        low: {
          value: 'low',
          label: '低',
          sliderTitle: 'Low',
          shortLabel: '低',
          hint: '轻量推理，适合快速问答与小改动',
        },
        medium: {
          value: 'medium',
          label: '中',
          sliderTitle: 'Medium',
          shortLabel: '中',
          hint: '标准均衡推理深度',
        },
        high: {
          value: 'high',
          label: '高',
          sliderTitle: 'High',
          shortLabel: '高',
          hint: '深入分析复杂调用链与边界条件',
        },
        xhigh: {
          value: 'xhigh',
          label: '极高',
          sliderTitle: 'Extra High',
          shortLabel: '极高',
          hint: '高阶深度推理',
        },
        max: {
          value: 'max',
          label: 'Max',
          sliderTitle: 'Max',
          shortLabel: 'Max',
          hint: '单模型最高推理深度',
        },
        ultra: {
          value: 'ultra',
          label: 'Ultra',
          sliderTitle: 'Ultra',
          shortLabel: 'Ultra',
          hint: '超限推理与全局多路分析',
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
    'max',
    'ultra',
  ];
  const options = ordered.filter((eff) => efforts.includes(eff)).map((eff) => allDefs[eff]);
  const concrete = options.filter((o) => o.value !== 'auto' && o.value !== 'none');
  let defaultSliderValue: ReasoningEffort = 'medium';
  if (caps.defaultEffort && options.some((o) => o.value === caps.defaultEffort)) {
    defaultSliderValue = caps.defaultEffort;
  } else if (options.some((o) => o.value === 'medium')) {
    defaultSliderValue = 'medium';
  } else if (concrete.length > 0) {
    defaultSliderValue = concrete[Math.floor(concrete.length / 2)]!.value;
  } else if (options[0]) {
    defaultSliderValue = options[0].value;
  }

  return {
    heading: '思考强度',
    options,
    defaultSliderValue,
  };
}

export interface ModelPricing {
  inputPerMillionUsd: number;
  cachedInputPerMillionUsd: number;
  cacheWritePerMillionUsd: number;
  outputPerMillionUsd: number;
  pricingLabel: string;
}

export interface UsageCostBreakdown {
  isLocalFree: boolean;
  hasUsage: boolean;
  multiplier: number;
  estimatedCostUsd: number;
  uncachedEquivalentUsd: number;
  cacheSavedUsd: number;
  cacheHitPercent: number;
  totalInputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  pricingLabel: string;
}

export function resolveModelPricing(
  protocol: WireProtocol,
  modelId: string,
  isLocalLoopback = false,
): ModelPricing {
  if (isLocalLoopback) {
    return {
      inputPerMillionUsd: 0,
      cachedInputPerMillionUsd: 0,
      cacheWritePerMillionUsd: 0,
      outputPerMillionUsd: 0,
      pricingLabel: '本地回环免计费',
    };
  }
  const raw = modelId.trim().toLowerCase();
  const bare = raw.includes('/') ? (raw.split('/').pop() ?? raw) : raw;

  if (bare.startsWith('gpt-6.2-astra') || bare.startsWith('gpt-6.1-terra')) {
    return {
      inputPerMillionUsd: 2.5,
      cachedInputPerMillionUsd: 0.25,
      cacheWritePerMillionUsd: 2.5,
      outputPerMillionUsd: 15.0,
      pricingLabel: 'GPT-6 高阶参考单价',
    };
  }
  if (
    bare.startsWith('gpt-5.4-mini') ||
    bare.startsWith('gpt-5-mini') ||
    bare.startsWith('gpt-5-nano') ||
    bare.startsWith('o4-mini') ||
    bare.startsWith('o3-mini') ||
    bare.startsWith('codex-mini') ||
    bare.startsWith('gpt-4.1-mini') ||
    bare.startsWith('gpt-4o-mini')
  ) {
    return {
      inputPerMillionUsd: 0.4,
      cachedInputPerMillionUsd: 0.04,
      cacheWritePerMillionUsd: 0.4,
      outputPerMillionUsd: 1.6,
      pricingLabel: 'OpenAI 轻量模型参考单价',
    };
  }
  if (bare.startsWith('gpt-') || bare.startsWith('o1') || bare.startsWith('o3') || bare.includes('codex')) {
    return {
      inputPerMillionUsd: 2.0,
      cachedInputPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 2.0,
      outputPerMillionUsd: 10.0,
      pricingLabel: 'OpenAI 主力模型参考单价',
    };
  }
  if (bare.startsWith('claude-opus')) {
    return {
      inputPerMillionUsd: 15.0,
      cachedInputPerMillionUsd: 1.5,
      cacheWritePerMillionUsd: 18.75,
      outputPerMillionUsd: 75.0,
      pricingLabel: 'Claude Opus 参考单价',
    };
  }
  if (bare.startsWith('claude-haiku') || bare.includes('haiku')) {
    return {
      inputPerMillionUsd: 0.8,
      cachedInputPerMillionUsd: 0.08,
      cacheWritePerMillionUsd: 1.0,
      outputPerMillionUsd: 4.0,
      pricingLabel: 'Claude Haiku 参考单价',
    };
  }
  if (bare.startsWith('claude-')) {
    return {
      inputPerMillionUsd: 3.0,
      cachedInputPerMillionUsd: 0.3,
      cacheWritePerMillionUsd: 3.75,
      outputPerMillionUsd: 15.0,
      pricingLabel: 'Claude Sonnet 参考单价',
    };
  }
  if (
    bare.startsWith('deepseek-v4-pro') ||
    bare.startsWith('deepseek-reasoner') ||
    bare.startsWith('deepseek-r1') ||
    bare.endsWith('-r1')
  ) {
    return {
      inputPerMillionUsd: 0.55,
      cachedInputPerMillionUsd: 0.14,
      cacheWritePerMillionUsd: 0.55,
      outputPerMillionUsd: 2.19,
      pricingLabel: 'DeepSeek 推理模型参考单价',
    };
  }
  if (bare.startsWith('deepseek-')) {
    return {
      inputPerMillionUsd: 0.27,
      cachedInputPerMillionUsd: 0.07,
      cacheWritePerMillionUsd: 0.27,
      outputPerMillionUsd: 1.1,
      pricingLabel: 'DeepSeek 对话模型参考单价',
    };
  }
  if (bare.startsWith('gemini-') && bare.includes('flash')) {
    return {
      inputPerMillionUsd: 0.15,
      cachedInputPerMillionUsd: 0.0375,
      cacheWritePerMillionUsd: 0.15,
      outputPerMillionUsd: 0.6,
      pricingLabel: 'Gemini Flash 参考单价',
    };
  }
  if (bare.startsWith('gemini-')) {
    return {
      inputPerMillionUsd: 1.25,
      cachedInputPerMillionUsd: 0.3125,
      cacheWritePerMillionUsd: 1.25,
      outputPerMillionUsd: 10.0,
      pricingLabel: 'Gemini Pro 参考单价',
    };
  }
  if (bare.startsWith('grok-')) {
    return {
      inputPerMillionUsd: 3.0,
      cachedInputPerMillionUsd: 0.75,
      cacheWritePerMillionUsd: 3.0,
      outputPerMillionUsd: 15.0,
      pricingLabel: 'xAI Grok 参考单价',
    };
  }
  if (bare.startsWith('qwen') && (bare.includes('flash') || bare.includes('plus'))) {
    return {
      inputPerMillionUsd: 0.3,
      cachedInputPerMillionUsd: 0.06,
      cacheWritePerMillionUsd: 0.3,
      outputPerMillionUsd: 1.2,
      pricingLabel: 'Qwen 轻量参考单价',
    };
  }
  if (bare.startsWith('qwen') || bare.startsWith('qwq')) {
    return {
      inputPerMillionUsd: 1.2,
      cachedInputPerMillionUsd: 0.24,
      cacheWritePerMillionUsd: 1.2,
      outputPerMillionUsd: 4.8,
      pricingLabel: 'Qwen Max 参考单价',
    };
  }
  if (bare.startsWith('kimi-') || bare.startsWith('glm-') || bare.startsWith('minimax')) {
    return {
      inputPerMillionUsd: 0.6,
      cachedInputPerMillionUsd: 0.15,
      cacheWritePerMillionUsd: 0.6,
      outputPerMillionUsd: 2.4,
      pricingLabel: '国产模型参考单价',
    };
  }
  if (protocol === 'anthropicMessages') {
    return {
      inputPerMillionUsd: 3.0,
      cachedInputPerMillionUsd: 0.3,
      cacheWritePerMillionUsd: 3.75,
      outputPerMillionUsd: 15.0,
      pricingLabel: 'Anthropic 协议通用参考单价',
    };
  }
  if (protocol === 'openAiResponses') {
    return {
      inputPerMillionUsd: 2.0,
      cachedInputPerMillionUsd: 0.2,
      cacheWritePerMillionUsd: 2.0,
      outputPerMillionUsd: 10.0,
      pricingLabel: 'OpenAI Responses 通用参考单价',
    };
  }
  return {
    inputPerMillionUsd: 1.0,
    cachedInputPerMillionUsd: 0.25,
    cacheWritePerMillionUsd: 1.0,
    outputPerMillionUsd: 4.0,
    pricingLabel: '兼容接口通用参考单价',
  };
}

export function estimateUsageCostBreakdown(params: {
  protocol: WireProtocol;
  modelId: string;
  isLocalLoopback?: boolean;
  costMultiplier?: number | null;
  uncachedInputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens: number;
}): UsageCostBreakdown {
  const isLocalFree = Boolean(params.isLocalLoopback);
  const rawMult = params.costMultiplier;
  const multiplier =
    typeof rawMult === 'number' && Number.isFinite(rawMult) && rawMult >= 0 ? rawMult : 1;
  const uncached = Math.max(0, params.uncachedInputTokens || 0);
  const cacheRead = Math.max(0, params.cacheReadTokens || 0);
  const cacheWrite = Math.max(0, params.cacheWriteTokens || 0);
  const output = Math.max(0, params.outputTokens || 0);
  const totalInput = uncached + cacheRead + cacheWrite;
  const hasUsage = totalInput > 0 || output > 0;
  const cacheHitPercent =
    totalInput > 0 ? Math.min(100, Math.round((cacheRead / totalInput) * 100)) : 0;

  const pricing = resolveModelPricing(params.protocol, params.modelId, isLocalFree);
  if (isLocalFree || multiplier === 0) {
    return {
      isLocalFree: isLocalFree || multiplier === 0,
      hasUsage,
      multiplier,
      estimatedCostUsd: 0,
      uncachedEquivalentUsd: 0,
      cacheSavedUsd: 0,
      cacheHitPercent,
      totalInputTokens: totalInput,
      cacheReadTokens: cacheRead,
      outputTokens: output,
      pricingLabel: isLocalFree ? '本地回环免计费' : '倍率 0x 免计费',
    };
  }

  const actualUsd =
    ((uncached * pricing.inputPerMillionUsd +
      cacheRead * pricing.cachedInputPerMillionUsd +
      cacheWrite * pricing.cacheWritePerMillionUsd +
      output * pricing.outputPerMillionUsd) /
      1_000_000) *
    multiplier;

  const uncachedEquivalentUsd =
    ((totalInput * pricing.inputPerMillionUsd + output * pricing.outputPerMillionUsd) /
      1_000_000) *
    multiplier;

  const cacheSavedUsd = Math.max(0, uncachedEquivalentUsd - actualUsd);
  return {
    isLocalFree: false,
    hasUsage,
    multiplier,
    estimatedCostUsd: actualUsd,
    uncachedEquivalentUsd,
    cacheSavedUsd,
    cacheHitPercent,
    totalInputTokens: totalInput,
    cacheReadTokens: cacheRead,
    outputTokens: output,
    pricingLabel: pricing.pricingLabel,
  };
}

export function formatUsdCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.0000';
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
