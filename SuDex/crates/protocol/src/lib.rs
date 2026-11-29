use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

fn default_true() -> bool {
    true
}

fn default_json_object() -> serde_json::Value {
    serde_json::json!({ "type": "object", "properties": {} })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WireProtocol {
    OpenAiResponses,
    OpenAiChatCompletions,
    AnthropicMessages,
}

impl WireProtocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpenAiResponses => "openAiResponses",
            Self::OpenAiChatCompletions => "openAiChatCompletions",
            Self::AnthropicMessages => "anthropicMessages",
        }
    }

    pub fn from_db(value: &str) -> Option<Self> {
        match value {
            "openAiResponses" => Some(Self::OpenAiResponses),
            "openAiChatCompletions" => Some(Self::OpenAiChatCompletions),
            "anthropicMessages" => Some(Self::AnthropicMessages),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReasoningEffort {
    #[default]
    Auto,
    None,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
    Ultra,
}

impl ReasoningEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::None => "none",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
            Self::Ultra => "ultra",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "none" | "off" | "disabled" => Self::None,
            "minimal" => Self::Minimal,
            "low" => Self::Low,
            "medium" => Self::Medium,
            "high" => Self::High,
            "xhigh" | "x-high" | "very_high" => Self::Xhigh,
            "max" => Self::Max,
            "ultra" => Self::Ultra,
            _ => Self::Auto,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReasoningMode {
    #[default]
    None,
    FixedAlwaysOn,
    BinaryToggle,
    EffortLevels,
    TokenBudget,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModelLifecycle {
    #[default]
    Active,
    Deprecated,
    Shutdown,
    Unknown,
}

pub const UNKNOWN_MODEL_FALLBACK_CONTEXT_WINDOW: u32 = 272_000;
pub const DEFAULT_AUTO_COMPACT_PERCENT: u8 = 90;
pub const DEFAULT_EFFECTIVE_CONTEXT_PERCENT: u8 = 95;

fn default_provider_family() -> String {
    "unknown".to_string()
}

fn default_auto_compact_percent() -> u8 {
    DEFAULT_AUTO_COMPACT_PERCENT
}

fn default_effective_context_percent() -> u8 {
    DEFAULT_EFFECTIVE_CONTEXT_PERCENT
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PerModelCapability {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_input_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_mode: Option<ReasoningMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_reasoning: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_efforts: Option<Vec<ReasoningEffort>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<ReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_vision: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_tools: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModelCapabilities {
    #[serde(default = "default_provider_family")]
    pub provider_family: String,
    #[serde(default)]
    pub lifecycle: ModelLifecycle,
    pub context_window: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_input_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    #[serde(default)]
    pub reasoning_mode: ReasoningMode,
    pub supports_reasoning: bool,
    #[serde(default)]
    pub supports_thinking_toggle: bool,
    pub reasoning_efforts: Vec<ReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<ReasoningEffort>,
    #[serde(default = "default_auto_compact_percent")]
    pub auto_compact_percent: u8,
    #[serde(default = "default_effective_context_percent")]
    pub effective_context_percent: u8,
    #[serde(default)]
    pub verified: bool,
    pub supports_vision: bool,
    pub supports_tools: bool,
}

impl ResolvedModelCapabilities {
    pub fn usable_context_tokens(&self, effective_window: u32, has_override: bool) -> u32 {
        let pct = u64::from(self.effective_context_percent.clamp(50, 100));
        let mut usable = ((u64::from(effective_window.max(1024)) * pct) / 100) as u32;
        if !has_override {
            if let Some(max_in) = self.max_input_tokens.filter(|&n| n >= 1024) {
                usable = usable.min(max_in);
            }
        }
        usable.max(1024)
    }

    pub fn auto_compact_threshold(
        &self,
        effective_window: u32,
        has_override: bool,
        configured_threshold: Option<u32>,
    ) -> u32 {
        let pct = u64::from(self.auto_compact_percent.clamp(50, 99));
        let mut limit = ((u64::from(effective_window.max(1024)) * pct) / 100) as u32;
        if !has_override {
            if let Some(max_in) = self.max_input_tokens.filter(|&n| n >= 1024) {
                let input_limit = ((u64::from(max_in) * pct) / 100) as u32;
                limit = limit.min(input_limit);
            }
        }
        if let Some(cfg) = configured_threshold.filter(|&n| n >= 1024) {
            limit = limit.min(cfg);
        }
        limit.max(1024)
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalMode {
    #[default]
    ConfirmWrites,
    WorkspaceAuto,
    FullAccess,
    PlanOnly,
}

impl ApprovalMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ConfirmWrites => "confirmWrites",
            Self::WorkspaceAuto => "workspaceAuto",
            Self::FullAccess => "fullAccess",
            Self::PlanOnly => "planOnly",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value.trim() {
            "workspaceAuto" => Self::WorkspaceAuto,
            "fullAccess" | "full_access" => Self::FullAccess,
            "planOnly" | "plan_only" => Self::PlanOnly,
            _ => Self::ConfirmWrites,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MaxTokensFieldMode {
    #[default]
    Auto,
    MaxCompletionTokens,
    MaxTokens,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThinkingWireFormat {
    #[default]
    Auto,
    OpenAiReasoningEffort,
    DeepSeekThinking,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCompatConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_developer_role: Option<bool>,
    #[serde(default)]
    pub max_tokens_field: MaxTokensFieldMode,
    #[serde(default)]
    pub thinking_format: ThinkingWireFormat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub effort_wire_map: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_multiplier: Option<f64>,
}

impl PartialEq for ProviderCompatConfig {
    fn eq(&self, other: &Self) -> bool {
        let mult_eq = match (self.cost_multiplier, other.cost_multiplier) {
            (None, None) => true,
            (Some(a), Some(b)) => a.to_bits() == b.to_bits(),
            _ => false,
        };
        self.supports_developer_role == other.supports_developer_role
            && self.max_tokens_field == other.max_tokens_field
            && self.thinking_format == other.thinking_format
            && self.max_output_tokens == other.max_output_tokens
            && self.effort_wire_map == other.effort_wire_map
            && mult_eq
    }
}

impl Eq for ProviderCompatConfig {}

impl ProviderCompatConfig {
    pub fn is_default(&self) -> bool {
        self.supports_developer_role.is_none()
            && self.max_tokens_field == MaxTokensFieldMode::Auto
            && self.thinking_format == ThinkingWireFormat::Auto
            && self.max_output_tokens.is_none()
            && self.effort_wire_map.is_empty()
            && self.cost_multiplier.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCapabilities {
    pub supports_tools: bool,
    pub supports_vision: bool,
    pub supports_reasoning: bool,
    pub context_window: Option<u32>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub per_model: BTreeMap<String, PerModelCapability>,
    #[serde(default, skip_serializing_if = "ProviderCompatConfig::is_default")]
    pub compat: ProviderCompatConfig,
}

impl Default for ModelCapabilities {
    fn default() -> Self {
        Self {
            supports_tools: true,
            supports_vision: false,
            supports_reasoning: false,
            context_window: None,
            per_model: BTreeMap::new(),
            compat: ProviderCompatConfig::default(),
        }
    }
}

#[derive(Clone)]
struct RegistrySpec {
    provider_family: &'static str,
    lifecycle: ModelLifecycle,
    context_window: Option<u32>,
    max_input_tokens: Option<u32>,
    max_output_tokens: Option<u32>,
    reasoning_mode: ReasoningMode,
    supported_efforts: &'static [ReasoningEffort],
    default_effort: Option<ReasoningEffort>,
    supports_thinking_toggle: bool,
    verified: bool,
    supports_vision: Option<bool>,
}

fn match_model_prefix(bare: &str, prefix: &str) -> bool {
    bare == prefix
        || bare
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('-') || rest.starts_with(':'))
}

fn lookup_static_registry_spec(bare: &str) -> Option<RegistrySpec> {
    use ModelLifecycle as L;
    use ReasoningEffort as E;
    use ReasoningMode as M;

    // 1. OpenAI family (exact / strict versioned prefix first; never infer sol/astra across versions)
    if match_model_prefix(bare, "gpt-6.2-astra") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(1_050_000),
            max_input_tokens: Some(922_000),
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Xhigh, E::Max, E::Ultra],
            default_effort: Some(E::High),
            supports_thinking_toggle: false,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "gpt-6.2-sol") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(1_050_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Xhigh, E::Max, E::Ultra],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "gpt-6.1-terra") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(1_050_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[
                E::None,
                E::Low,
                E::Medium,
                E::High,
                E::Xhigh,
                E::Max,
                E::Ultra,
            ],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "gpt-6.1-sol") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(1_050_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Xhigh, E::Max, E::Ultra],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "gpt-5.5-astra") || match_model_prefix(bare, "gpt-5.5-sol") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Unknown,
            context_window: Some(400_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Xhigh],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "gpt-5.5") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(1_050_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High, E::Xhigh],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "gpt-5-codex") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Shutdown,
            context_window: Some(400_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Xhigh],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("codex-mini") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Shutdown,
            context_window: Some(200_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("codex-") || bare.contains("-codex") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(400_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Xhigh],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "gpt-5.2") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(400_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High, E::Xhigh],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("gpt-5.3") || bare.starts_with("gpt-5.4") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(400_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High, E::Xhigh],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "gpt-5.1") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Deprecated,
            context_window: Some(400_000),
            max_input_tokens: Some(272_000),
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if bare == "gpt-5"
        || bare.starts_with("gpt-5-mini")
        || bare.starts_with("gpt-5-nano")
        || bare.starts_with("gpt-5-2025")
    {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Deprecated,
            context_window: Some(400_000),
            max_input_tokens: Some(272_000),
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Minimal, E::Low, E::Medium, E::High],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "o3-mini") || match_model_prefix(bare, "o4-mini") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Shutdown,
            context_window: Some(200_000),
            max_input_tokens: None,
            max_output_tokens: Some(100_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(!bare.starts_with("o3-mini")),
        });
    }
    if match_model_prefix(bare, "o3")
        || match_model_prefix(bare, "o3-pro")
        || match_model_prefix(bare, "o1")
        || match_model_prefix(bare, "o1-pro")
        || match_model_prefix(bare, "o1-mini")
    {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Deprecated,
            context_window: Some(200_000),
            max_input_tokens: None,
            max_output_tokens: Some(100_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(!bare.starts_with("o1-mini")),
        });
    }
    if match_model_prefix(bare, "gpt-4.1-nano") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Shutdown,
            context_window: Some(1_047_576),
            max_input_tokens: Some(1_047_576),
            max_output_tokens: Some(32_768),
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("gpt-4.1") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(1_047_576),
            max_input_tokens: Some(1_047_576),
            max_output_tokens: Some(32_768),
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("gpt-4o") || bare.starts_with("gpt-4-turbo") || bare.starts_with("gpt-3.5") {
        return Some(RegistrySpec {
            provider_family: "openai",
            lifecycle: L::Active,
            context_window: Some(128_000),
            max_input_tokens: None,
            max_output_tokens: Some(16_384),
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: bare.starts_with("gpt-4o"),
            supports_vision: Some(!bare.starts_with("gpt-3.5")),
        });
    }

    // 2. Anthropic Claude family (5.5 & 4.6+ Adaptive Thinking vs 4.5/4.1/4.0/3.7 Extended Thinking)
    if match_model_prefix(bare, "claude-opus-5-5") || match_model_prefix(bare, "claude-opus-5.5") {
        return Some(RegistrySpec {
            provider_family: "anthropic",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::FixedAlwaysOn,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Max],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: false,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "claude-sonnet-5-5")
        || match_model_prefix(bare, "claude-sonnet-5.5")
    {
        return Some(RegistrySpec {
            provider_family: "anthropic",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High, E::Max],
            default_effort: Some(E::High),
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "claude-haiku-5-5") || match_model_prefix(bare, "claude-haiku-5.5") {
        return Some(RegistrySpec {
            provider_family: "anthropic",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High, E::Max],
            default_effort: Some(E::Medium),
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("claude-opus-4-6")
        || bare.starts_with("claude-opus-4.6")
        || bare.starts_with("claude-sonnet-4-6")
        || bare.starts_with("claude-sonnet-4.6")
        || bare.starts_with("claude-haiku-4-6")
        || bare.starts_with("claude-haiku-4.6")
        || bare.starts_with("claude-opus-4-7")
        || bare.starts_with("claude-opus-4.7")
        || bare.starts_with("claude-sonnet-4-7")
        || bare.starts_with("claude-sonnet-4.7")
    {
        let is_gateway_thinking_alias = bare.ends_with("-thinking");
        return Some(RegistrySpec {
            provider_family: "anthropic",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: Some(128_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High, E::Max],
            default_effort: Some(E::High),
            supports_thinking_toggle: true,
            verified: !is_gateway_thinking_alias
                && (match_model_prefix(bare, "claude-opus-4-6")
                    || match_model_prefix(bare, "claude-sonnet-4-6")),
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("claude-opus-4-5")
        || bare.starts_with("claude-opus-4.5")
        || bare.starts_with("claude-opus-4-1")
        || bare.starts_with("claude-opus-4.1")
        || bare.starts_with("claude-opus-4-0")
        || bare.starts_with("claude-opus-4-2025")
        || bare == "claude-opus-4"
    {
        let max_out = if bare.starts_with("claude-opus-4-1") || bare.starts_with("claude-opus-4.1") {
            Some(32_000)
        } else {
            Some(64_000)
        };
        return Some(RegistrySpec {
            provider_family: "anthropic",
            lifecycle: L::Active,
            context_window: Some(200_000),
            max_input_tokens: None,
            max_output_tokens: max_out,
            reasoning_mode: M::TokenBudget,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High, E::Max],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("claude-sonnet-4-5")
        || bare.starts_with("claude-sonnet-4.5")
        || bare.starts_with("claude-haiku-4-5")
        || bare.starts_with("claude-haiku-4.5")
        || bare.starts_with("claude-sonnet-4-0")
        || bare.starts_with("claude-sonnet-4-2025")
        || bare == "claude-sonnet-4"
        || bare.starts_with("claude-3-7-sonnet")
        || bare.starts_with("claude-3.7-sonnet")
    {
        return Some(RegistrySpec {
            provider_family: "anthropic",
            lifecycle: L::Active,
            context_window: Some(200_000),
            max_input_tokens: None,
            max_output_tokens: Some(64_000),
            reasoning_mode: M::TokenBudget,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: bare.starts_with("claude-sonnet-4-5") || bare.starts_with("claude-3-7-sonnet"),
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("claude-3-5")
        || bare.starts_with("claude-3.5")
        || bare.starts_with("claude-3-opus")
        || bare.starts_with("claude-3-sonnet")
        || bare.starts_with("claude-3-haiku")
    {
        return Some(RegistrySpec {
            provider_family: "anthropic",
            lifecycle: L::Deprecated,
            context_window: Some(200_000),
            max_input_tokens: None,
            max_output_tokens: Some(8_192),
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }

    // 3. DeepSeek family (V4 / V4.1 1M + 384K output + none/low/high/max vs V3.2 legacy)
    if match_model_prefix(bare, "deepseek-v4-pro")
        || match_model_prefix(bare, "deepseek-v4-flash")
        || match_model_prefix(bare, "deepseek-flash")
    {
        let is_legacy_flash = bare.starts_with("deepseek-v4-flash");
        let is_thinking_alias = bare.ends_with("-thinking");
        return Some(RegistrySpec {
            provider_family: "deepseek",
            lifecycle: if is_legacy_flash { L::Deprecated } else { L::Active },
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: Some(384_000),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::High, E::Max],
            default_effort: Some(E::High),
            supports_thinking_toggle: true,
            verified: !is_thinking_alias && !is_legacy_flash,
            supports_vision: Some(false),
        });
    }
    if bare.starts_with("deepseek-v3.2") || bare.starts_with("deepseek-v3-2") {
        return Some(RegistrySpec {
            provider_family: "deepseek",
            lifecycle: L::Deprecated,
            context_window: Some(128_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::BinaryToggle,
            supported_efforts: &[E::None, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if match_model_prefix(bare, "deepseek-chat") {
        return Some(RegistrySpec {
            provider_family: "deepseek",
            lifecycle: L::Deprecated,
            context_window: Some(128_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if match_model_prefix(bare, "deepseek-reasoner")
        || bare.starts_with("deepseek-r1")
        || bare.ends_with("-r1")
        || bare.contains("-r1:")
    {
        let local_32k = bare.contains(":7b")
            || bare.contains(":8b")
            || bare.contains(":14b")
            || bare.contains(":32b");
        return Some(RegistrySpec {
            provider_family: "deepseek",
            lifecycle: L::Deprecated,
            context_window: Some(if local_32k { 32_768 } else { 128_000 }),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::FixedAlwaysOn,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if bare.starts_with("deepseek-v3") || bare.starts_with("deepseek-coder") {
        return Some(RegistrySpec {
            provider_family: "deepseek",
            lifecycle: L::Deprecated,
            context_window: Some(128_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }

    // 4. Google Gemini family
    if bare.starts_with("gemini-3.1-pro") || bare.starts_with("gemini-3-pro") {
        return Some(RegistrySpec {
            provider_family: "google",
            lifecycle: L::Active,
            context_window: Some(1_048_576),
            max_input_tokens: Some(1_048_576),
            max_output_tokens: Some(65_536),
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High],
            default_effort: Some(E::High),
            supports_thinking_toggle: false,
            verified: bare == "gemini-3.1-pro-preview",
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("gemini-3") && bare.contains("flash") {
        let default_eff = if bare.starts_with("gemini-3-flash") {
            Some(E::High)
        } else {
            Some(E::Medium)
        };
        return Some(RegistrySpec {
            provider_family: "google",
            lifecycle: L::Active,
            context_window: Some(1_048_576),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Minimal, E::Low, E::Medium, E::High],
            default_effort: default_eff,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("gemini-2.5-pro") {
        return Some(RegistrySpec {
            provider_family: "google",
            lifecycle: L::Active,
            context_window: Some(1_048_576),
            max_input_tokens: None,
            max_output_tokens: Some(65_536),
            reasoning_mode: M::TokenBudget,
            supported_efforts: &[E::Low, E::Medium, E::High],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if bare.starts_with("gemini-2.5-flash") {
        return Some(RegistrySpec {
            provider_family: "google",
            lifecycle: L::Active,
            context_window: Some(1_048_576),
            max_input_tokens: None,
            max_output_tokens: Some(65_536),
            reasoning_mode: M::TokenBudget,
            supported_efforts: &[E::None, E::Low, E::Medium, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(true),
        });
    }

    // 5. xAI Grok family
    if match_model_prefix(bare, "grok-4.7") {
        return Some(RegistrySpec {
            provider_family: "xai",
            lifecycle: L::Active,
            context_window: Some(500_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Xhigh],
            default_effort: Some(E::High),
            supports_thinking_toggle: false,
            verified: true,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "grok-4.6") {
        return Some(RegistrySpec {
            provider_family: "xai",
            lifecycle: L::Active,
            context_window: None,
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High, E::Xhigh],
            default_effort: Some(E::High),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "grok-4.5") {
        return Some(RegistrySpec {
            provider_family: "xai",
            lifecycle: L::Active,
            context_window: None,
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::Medium, E::High],
            default_effort: Some(E::High),
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "grok-4.3") {
        return Some(RegistrySpec {
            provider_family: "xai",
            lifecycle: L::Active,
            context_window: None,
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::None, E::Low, E::Medium],
            default_effort: Some(E::Low),
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(true),
        });
    }
    if match_model_prefix(bare, "grok-3-mini") {
        return Some(RegistrySpec {
            provider_family: "xai",
            lifecycle: L::Deprecated,
            context_window: Some(128_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::EffortLevels,
            supported_efforts: &[E::Low, E::High],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if match_model_prefix(bare, "grok-4") || match_model_prefix(bare, "grok-3") {
        return Some(RegistrySpec {
            provider_family: "xai",
            lifecycle: L::Deprecated,
            context_window: Some(if bare.starts_with("grok-4") { 256_000 } else { 128_000 }),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(bare.starts_with("grok-4")),
        });
    }

    // 6. Alibaba Qwen family
    if match_model_prefix(bare, "qwen4-max") {
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: Some(991_808),
            max_output_tokens: Some(262_144),
            reasoning_mode: M::BinaryToggle,
            supported_efforts: &[E::None, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(bare.contains("vl")),
        });
    }
    if match_model_prefix(bare, "qwen3.8-max") || match_model_prefix(bare, "qwen3.8-flash") {
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: Some(131_072),
            reasoning_mode: M::BinaryToggle,
            supported_efforts: &[E::None, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(bare.contains("vl")),
        });
    }
    if match_model_prefix(bare, "qwen3.7-plus") {
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::BinaryToggle,
            supported_efforts: &[E::None, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(bare.contains("vl")),
        });
    }
    if match_model_prefix(bare, "qwen3-coder-flash") {
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: Some(65_536),
            reasoning_mode: M::BinaryToggle,
            supported_efforts: &[E::None, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(false),
        });
    }
    if match_model_prefix(bare, "qwen-plus") {
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Active,
            context_window: Some(1_000_000),
            max_input_tokens: None,
            max_output_tokens: Some(32_768),
            reasoning_mode: M::BinaryToggle,
            supported_efforts: &[E::None, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: true,
            supports_vision: Some(false),
        });
    }
    if bare.starts_with("qwen3") {
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Active,
            context_window: Some(256_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::BinaryToggle,
            supported_efforts: &[E::None, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(bare.contains("-vl") || bare.contains("vision")),
        });
    }
    if bare.starts_with("qwq") {
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Active,
            context_window: Some(128_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::FixedAlwaysOn,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if match_model_prefix(bare, "qwen-max") {
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Deprecated,
            context_window: Some(32_768),
            max_input_tokens: None,
            max_output_tokens: Some(8_192),
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if bare.starts_with("qwen2") || bare.starts_with("qwen-turbo") || bare.starts_with("qwen-long") {
        let win = if bare.starts_with("qwen-long") {
            1_000_000
        } else if bare.contains(":7b")
            || bare.contains(":8b")
            || bare.contains(":14b")
            || bare.contains(":32b")
        {
            32_768
        } else {
            128_000
        };
        return Some(RegistrySpec {
            provider_family: "qwen",
            lifecycle: L::Active,
            context_window: Some(win),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(bare.contains("-vl") || bare.contains("vision")),
        });
    }

    // 7. Moonshot Kimi family
    if match_model_prefix(bare, "kimi-k3") {
        return Some(RegistrySpec {
            provider_family: "moonshot",
            lifecycle: L::Active,
            context_window: Some(1_048_576),
            max_input_tokens: None,
            max_output_tokens: Some(1_048_576),
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if match_model_prefix(bare, "kimi-k2.6") || match_model_prefix(bare, "kimi-k2.5") {
        return Some(RegistrySpec {
            provider_family: "moonshot",
            lifecycle: L::Active,
            context_window: Some(262_144),
            max_input_tokens: None,
            max_output_tokens: Some(262_144),
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if bare.starts_with("kimi-k2-thinking") {
        return Some(RegistrySpec {
            provider_family: "moonshot",
            lifecycle: L::Active,
            context_window: Some(262_144),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::FixedAlwaysOn,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }
    if bare.starts_with("kimi-k2") || bare.starts_with("moonshot-v1") {
        let win = if bare.contains("128k") {
            128_000
        } else if bare.contains("32k") {
            32_768
        } else if bare.contains("8k") {
            8_192
        } else {
            262_144
        };
        return Some(RegistrySpec {
            provider_family: "moonshot",
            lifecycle: L::Deprecated,
            context_window: Some(win),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }

    // 8. Zhipu GLM family
    if match_model_prefix(bare, "glm-4.6") {
        return Some(RegistrySpec {
            provider_family: "zhipu",
            lifecycle: L::Active,
            context_window: Some(200_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::None,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(bare.contains("v") || bare.contains("vision")),
        });
    }
    if bare.starts_with("glm-4.5") {
        return Some(RegistrySpec {
            provider_family: "zhipu",
            lifecycle: L::Active,
            context_window: Some(128_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::BinaryToggle,
            supported_efforts: &[E::None, E::High],
            default_effort: None,
            supports_thinking_toggle: true,
            verified: false,
            supports_vision: Some(bare.contains("v") || bare.contains("vision")),
        });
    }
    if bare.starts_with("glm-z1") {
        return Some(RegistrySpec {
            provider_family: "zhipu",
            lifecycle: L::Deprecated,
            context_window: Some(128_000),
            max_input_tokens: None,
            max_output_tokens: None,
            reasoning_mode: M::FixedAlwaysOn,
            supported_efforts: &[],
            default_effort: None,
            supports_thinking_toggle: false,
            verified: false,
            supports_vision: Some(false),
        });
    }

    None
}

pub fn resolve_model_capabilities(
    protocol: WireProtocol,
    model_id: &str,
    provider_caps: Option<&ModelCapabilities>,
) -> ResolvedModelCapabilities {
    let trimmed = model_id.trim();
    let per_model = provider_caps.and_then(|caps| {
        caps.per_model.get(trimmed).or_else(|| {
            let lower_key = trimmed.to_ascii_lowercase();
            caps.per_model
                .iter()
                .find(|(k, _)| k.to_ascii_lowercase() == lower_key)
                .map(|(_, v)| v)
        })
    });

    let lower = trimmed.to_ascii_lowercase();
    let bare = lower.rsplit('/').next().unwrap_or(lower.as_str());
    let static_spec = lookup_static_registry_spec(bare);

    let size_tag_window: Option<u32> = if static_spec.is_none() {
        if bare.contains(":7b")
            || bare.contains(":8b")
            || bare.contains(":14b")
            || bare.contains(":32b")
            || bare.ends_with("-32k")
        {
            Some(32_768)
        } else if bare.ends_with("-64k") {
            Some(65_536)
        } else if bare.ends_with("-8k") {
            Some(8_192)
        } else if bare.ends_with("-128k") {
            Some(128_000)
        } else {
            None
        }
    } else {
        None
    };

    let context_window = per_model
        .and_then(|m| m.context_window)
        .or_else(|| static_spec.as_ref().and_then(|s| s.context_window))
        .or(size_tag_window)
        .or_else(|| provider_caps.and_then(|c| c.context_window))
        .unwrap_or(UNKNOWN_MODEL_FALLBACK_CONTEXT_WINDOW)
        .max(4_096);

    let max_input_tokens = per_model
        .and_then(|m| m.max_input_tokens)
        .or_else(|| static_spec.as_ref().and_then(|s| s.max_input_tokens));

    let max_output_tokens = per_model
        .and_then(|m| m.max_output_tokens)
        .or_else(|| static_spec.as_ref().and_then(|s| s.max_output_tokens));

    let provider_family = static_spec
        .as_ref()
        .map(|s| s.provider_family.to_string())
        .unwrap_or_else(|| "unknown".to_string());

    let lifecycle = static_spec
        .as_ref()
        .map(|s| s.lifecycle)
        .unwrap_or(ModelLifecycle::Unknown);

    let mut verified = static_spec.as_ref().is_some_and(|s| s.verified);
    let mut default_effort = per_model
        .and_then(|m| m.default_effort)
        .or_else(|| static_spec.as_ref().and_then(|s| s.default_effort));
    let mut supports_thinking_toggle = static_spec
        .as_ref()
        .is_some_and(|s| s.supports_thinking_toggle);

    let (reasoning_mode, supports_reasoning, reasoning_efforts) = if let Some(explicit_efforts) =
        per_model
            .and_then(|m| m.reasoning_efforts.as_ref())
            .filter(|v| !v.is_empty())
    {
        verified = true;
        let mut norm = vec![ReasoningEffort::Auto];
        for &eff in explicit_efforts {
            if eff != ReasoningEffort::Auto && !norm.contains(&eff) {
                norm.push(eff);
            }
        }
        supports_thinking_toggle = norm.contains(&ReasoningEffort::None);
        let mode = per_model
            .and_then(|m| m.reasoning_mode)
            .unwrap_or(ReasoningMode::EffortLevels);
        (mode, true, norm)
    } else if per_model.and_then(|m| m.supports_reasoning) == Some(false) {
        default_effort = None;
        supports_thinking_toggle = false;
        (ReasoningMode::None, false, Vec::new())
    } else if per_model.and_then(|m| m.supports_reasoning) == Some(true) {
        verified = true;
        if let Some(ref spec) = static_spec {
            if spec.reasoning_mode != ReasoningMode::None {
                let mut norm = vec![ReasoningEffort::Auto];
                for &eff in spec.supported_efforts {
                    if eff != ReasoningEffort::Auto && !norm.contains(&eff) {
                        norm.push(eff);
                    }
                }
                (spec.reasoning_mode, true, norm)
            } else {
                let efforts = if protocol == WireProtocol::AnthropicMessages {
                    vec![
                        ReasoningEffort::Auto,
                        ReasoningEffort::None,
                        ReasoningEffort::Low,
                        ReasoningEffort::Medium,
                        ReasoningEffort::High,
                    ]
                } else {
                    vec![
                        ReasoningEffort::Auto,
                        ReasoningEffort::Low,
                        ReasoningEffort::Medium,
                        ReasoningEffort::High,
                    ]
                };
                let mode = if protocol == WireProtocol::AnthropicMessages {
                    ReasoningMode::TokenBudget
                } else {
                    ReasoningMode::EffortLevels
                };
                (mode, true, efforts)
            }
        } else {
            let efforts = if protocol == WireProtocol::AnthropicMessages {
                vec![
                    ReasoningEffort::Auto,
                    ReasoningEffort::None,
                    ReasoningEffort::Low,
                    ReasoningEffort::Medium,
                    ReasoningEffort::High,
                ]
            } else {
                vec![
                    ReasoningEffort::Auto,
                    ReasoningEffort::Low,
                    ReasoningEffort::Medium,
                    ReasoningEffort::High,
                ]
            };
            let mode = per_model.and_then(|m| m.reasoning_mode).unwrap_or(
                if protocol == WireProtocol::AnthropicMessages {
                    ReasoningMode::TokenBudget
                } else {
                    ReasoningMode::EffortLevels
                },
            );
            (mode, true, efforts)
        }
    } else if let Some(ref spec) = static_spec {
        if spec.reasoning_mode == ReasoningMode::None {
            (ReasoningMode::None, false, Vec::new())
        } else {
            let mut norm = vec![ReasoningEffort::Auto];
            for &eff in spec.supported_efforts {
                if eff != ReasoningEffort::Auto && !norm.contains(&eff) {
                    norm.push(eff);
                }
            }
            (spec.reasoning_mode, true, norm)
        }
    } else {
        default_effort = None;
        supports_thinking_toggle = false;
        (ReasoningMode::None, false, Vec::new())
    };

    let inferred_vision = static_spec
        .as_ref()
        .and_then(|s| s.supports_vision)
        .or_else(|| {
            if bare.contains("-vl") || bare.contains("vision") || bare.starts_with("pixtral") {
                Some(true)
            } else {
                None
            }
        });

    let supports_vision = per_model
        .and_then(|m| m.supports_vision)
        .or(inferred_vision)
        .or_else(|| provider_caps.map(|c| c.supports_vision))
        .unwrap_or(false);

    let supports_tools = per_model
        .and_then(|m| m.supports_tools)
        .or_else(|| provider_caps.map(|c| c.supports_tools))
        .unwrap_or(true);

    ResolvedModelCapabilities {
        provider_family,
        lifecycle,
        context_window,
        max_input_tokens,
        max_output_tokens,
        reasoning_mode,
        supports_reasoning,
        supports_thinking_toggle,
        reasoning_efforts,
        default_effort,
        auto_compact_percent: DEFAULT_AUTO_COMPACT_PERCENT,
        effective_context_percent: DEFAULT_EFFECTIVE_CONTEXT_PERCENT,
        verified,
        supports_vision,
        supports_tools,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderProfile {
    pub id: String,
    pub name: String,
    pub protocol: WireProtocol,
    pub endpoint: String,
    pub has_api_key: bool,
    pub is_local_loopback: bool,
    pub models: Vec<ModelOption>,
    pub default_model: String,
    pub external_consent_granted: bool,
    pub verified_at: Option<i64>,
    pub capabilities: ModelCapabilities,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProviderInput {
    pub id: Option<String>,
    pub name: String,
    pub protocol: WireProtocol,
    pub endpoint: String,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    pub models: Vec<ModelOption>,
    pub default_model: String,
    pub capabilities: Option<ModelCapabilities>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTestResult {
    pub ok: bool,
    pub provider_id: String,
    pub latency_ms: u64,
    pub message: String,
    pub verified_at: Option<i64>,
    #[serde(default)]
    pub resolved_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestProviderDraftInput {
    #[serde(default)]
    pub provider_id: Option<String>,
    pub protocol: WireProtocol,
    pub endpoint: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    #[serde(default)]
    pub model_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchProviderModelsInput {
    #[serde(default)]
    pub provider_id: Option<String>,
    pub protocol: WireProtocol,
    pub endpoint: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchModelsResult {
    pub models: Vec<ModelOption>,
    pub resolved_url: String,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub model_capabilities: BTreeMap<String, PerModelCapability>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCodexConfigResult {
    pub imported_count: usize,
    #[serde(default)]
    pub imported_provider_ids: Vec<String>,
    #[serde(default)]
    pub imported_provider_names: Vec<String>,
    #[serde(default)]
    pub active_provider_id: Option<String>,
    #[serde(default)]
    pub active_model_id: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateThreadSettingsInput {
    pub thread_id: String,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
    #[serde(default)]
    pub fast_mode: Option<bool>,
    #[serde(default)]
    pub context_window_override: Option<u32>,
    #[serde(default)]
    pub clear_context_window_override: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetThreadPinnedInput {
    pub thread_id: String,
    pub pinned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSelection {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TurnStatus {
    Running,
    Completed,
    Cancelled,
    Interrupted,
    Failed,
}

impl TurnStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::Interrupted => "interrupted",
            Self::Failed => "failed",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "running" => Self::Running,
            "completed" => Self::Completed,
            "cancelled" => Self::Cancelled,
            "interrupted" => Self::Interrupted,
            _ => Self::Failed,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OperationState {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Unknown,
}

impl OperationState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Unknown => "unknown",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "queued" => Self::Queued,
            "running" => Self::Running,
            "succeeded" => Self::Succeeded,
            "failed" => Self::Failed,
            "cancelled" => Self::Cancelled,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionState {
    Proposed,
    AwaitingApproval,
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalChoice {
    ApproveOnce,
    ApproveForThread,
    ApprovePrefix,
    Reject,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NoticeTone {
    Neutral,
    Info,
    Positive,
    Warning,
    Danger,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    pub id: String,
    pub thread_id: String,
    pub client_command_id: String,
    pub provider_id: String,
    pub model_id: String,
    pub status: TurnStatus,
    pub error: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    #[serde(default)]
    pub root_path: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub is_git_repo: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    #[serde(default)]
    pub has_sukit_skill: bool,
    #[serde(default)]
    pub has_sukit_checker: bool,
    #[serde(default)]
    pub recent_workspaces: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetWorkspaceInput {
    #[serde(default)]
    pub root_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RespondApprovalInput {
    pub thread_id: String,
    pub approval_id: String,
    pub decision: ApprovalChoice,
    #[serde(default)]
    pub expected_plan_digest: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachmentInput {
    pub name: String,
    pub mime_type: String,
    pub base64_data: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachmentMeta {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub byte_len: u64,
    #[serde(default)]
    pub preview_data_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextAttachmentInput {
    pub name: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextAttachmentMeta {
    pub id: String,
    pub name: String,
    pub byte_len: usize,
    pub line_count: usize,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub preview_snippet: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spill_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepUsageStats {
    pub input_tokens: u32,
    #[serde(default)]
    pub cache_read_tokens: u32,
    #[serde(default)]
    pub cache_write_tokens: u32,
    pub output_tokens: u32,
    #[serde(default)]
    pub reasoning_tokens: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttft_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

impl StepUsageStats {
    pub fn total_prompt_tokens(&self) -> u32 {
        self.input_tokens
            .saturating_add(self.cache_read_tokens)
            .saturating_add(self.cache_write_tokens)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_step_cache_hit_percent: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_status_note: Option<String>,
    pub estimated_tokens: u32,
    pub context_window: u32,
    pub usage_percent: u8,
    pub active_message_count: u32,
    pub has_compaction_summary: bool,
    #[serde(default)]
    pub anchored_to_provider_usage: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_compact_token_limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective_context_tokens: Option<u32>,
    #[serde(default)]
    pub session_input_tokens: u64,
    #[serde(default)]
    pub session_cache_read_tokens: u64,
    #[serde(default)]
    pub session_output_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_ttft_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_output_tokens: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactThreadInput {
    pub thread_id: String,
    #[serde(default)]
    pub focus_note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactThreadResult {
    pub snapshot: ThreadSnapshot,
    pub compacted_count: u32,
    pub used_model_summary: bool,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoActionInput {
    pub thread_id: String,
    pub item_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ConversationItem {
    UserMessage {
        id: String,
        turn_id: String,
        text: String,
        context_label: Option<String>,
        #[serde(default)]
        referenced_files: Vec<String>,
        #[serde(default)]
        attachments: Vec<ImageAttachmentMeta>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        text_attachments: Vec<TextAttachmentMeta>,
        created_at: i64,
    },
    AssistantMessage {
        id: String,
        turn_id: String,
        text: String,
        #[serde(default)]
        reasoning_text: Option<String>,
        provider_id: String,
        model_id: String,
        streaming: bool,
        interrupted: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        usage: Option<StepUsageStats>,
        created_at: i64,
    },
    Action {
        id: String,
        turn_id: String,
        #[serde(default)]
        assistant_item_id: Option<String>,
        tool_call_id: String,
        #[serde(default)]
        tool_name: Option<String>,
        #[serde(default)]
        arguments_json: Option<String>,
        verb: String,
        target_label: String,
        #[serde(default)]
        detail: Option<String>,
        #[serde(default)]
        output_text: Option<String>,
        #[serde(default)]
        diff_preview: Option<String>,
        #[serde(default)]
        exit_code: Option<i32>,
        state: ActionState,
        #[serde(default)]
        operation_id: Option<String>,
        #[serde(default)]
        artifact_ref: Option<String>,
        #[serde(default)]
        undo_token: Option<String>,
        #[serde(default)]
        undone: bool,
        created_at: i64,
    },
    Approval {
        id: String,
        turn_id: String,
        approval_id: String,
        title: String,
        scope_label: String,
        #[serde(default)]
        steps: Vec<String>,
        plan_digest: String,
        #[serde(default)]
        diff_preview: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        suggested_prefix: Option<String>,
        #[serde(default)]
        decision: Option<ApprovalChoice>,
        #[serde(default)]
        cancelled: bool,
        created_at: i64,
    },
    UserInputRequest {
        id: String,
        turn_id: String,
        request_id: String,
        title: String,
        #[serde(default)]
        questions: Vec<AskUserQuestion>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        answers: Option<Vec<UserQuestionAnswer>>,
        #[serde(default)]
        skipped: bool,
        #[serde(default)]
        cancelled: bool,
        created_at: i64,
    },
    ModelSwitch {
        id: String,
        turn_id: Option<String>,
        from_label: String,
        to_label: String,
        note: String,
        created_at: i64,
    },
    SystemNotice {
        id: String,
        turn_id: Option<String>,
        tone: NoticeTone,
        text: String,
        created_at: i64,
    },
}

impl ConversationItem {
    pub fn id(&self) -> &str {
        match self {
            Self::UserMessage { id, .. }
            | Self::AssistantMessage { id, .. }
            | Self::Action { id, .. }
            | Self::Approval { id, .. }
            | Self::UserInputRequest { id, .. }
            | Self::ModelSwitch { id, .. }
            | Self::SystemNotice { id, .. } => id,
        }
    }

    pub fn kind_str(&self) -> &'static str {
        match self {
            Self::UserMessage { .. } => "userMessage",
            Self::AssistantMessage { .. } => "assistantMessage",
            Self::Action { .. } => "action",
            Self::Approval { .. } => "approval",
            Self::UserInputRequest { .. } => "userInputRequest",
            Self::ModelSwitch { .. } => "modelSwitch",
            Self::SystemNotice { .. } => "systemNotice",
        }
    }

    pub fn created_at(&self) -> i64 {
        match self {
            Self::UserMessage { created_at, .. }
            | Self::AssistantMessage { created_at, .. }
            | Self::Action { created_at, .. }
            | Self::Approval { created_at, .. }
            | Self::UserInputRequest { created_at, .. }
            | Self::ModelSwitch { created_at, .. }
            | Self::SystemNotice { created_at, .. } => *created_at,
        }
    }

    pub fn turn_id(&self) -> Option<&str> {
        match self {
            Self::UserMessage { turn_id, .. }
            | Self::AssistantMessage { turn_id, .. }
            | Self::Action { turn_id, .. }
            | Self::Approval { turn_id, .. }
            | Self::UserInputRequest { turn_id, .. } => Some(turn_id),
            Self::ModelSwitch { turn_id, .. } | Self::SystemNotice { turn_id, .. } => {
                turn_id.as_deref()
            }
        }
    }

    pub fn search_body(&self) -> String {
        match self {
            Self::UserMessage { text, .. } => text.clone(),
            Self::AssistantMessage { text, .. } => text.clone(),
            Self::Action {
                verb,
                target_label,
                detail,
                tool_name,
                ..
            } => {
                let mut parts = vec![verb.as_str(), target_label.as_str()];
                if let Some(tn) = tool_name.as_deref() {
                    if !tn.trim().is_empty() {
                        parts.push(tn);
                    }
                }
                if let Some(extra) = detail.as_deref() {
                    if !extra.trim().is_empty() {
                        parts.push(extra);
                    }
                }
                parts.join(" ")
            }
            Self::Approval {
                title, scope_label, ..
            } => format!("{title} {scope_label}"),
            Self::UserInputRequest {
                title, questions, ..
            } => {
                let mut parts = vec![title.clone()];
                for q in questions {
                    parts.push(q.question.clone());
                }
                parts.join(" ")
            }
            Self::ModelSwitch { .. } | Self::SystemNotice { .. } => String::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InboxDeliveryMode {
    #[default]
    Steer,
    FollowUp,
}

impl InboxDeliveryMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Steer => "steer",
            Self::FollowUp => "followUp",
        }
    }

    pub fn from_db(raw: &str) -> Self {
        match raw.trim() {
            "followUp" | "follow_up" | "nextTurn" => Self::FollowUp,
            _ => Self::Steer,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedPromptItem {
    pub id: String,
    pub thread_id: String,
    pub client_command_id: String,
    pub mode: InboxDeliveryMode,
    pub text: String,
    #[serde(default)]
    pub referenced_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pinned_skills: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<ImageAttachmentMeta>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub text_attachments: Vec<TextAttachmentMeta>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueuePromptInput {
    pub thread_id: String,
    pub client_command_id: String,
    #[serde(default)]
    pub mode: InboxDeliveryMode,
    pub text: String,
    #[serde(default)]
    pub referenced_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pinned_skills: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<ImageAttachmentInput>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub text_attachments: Vec<TextAttachmentInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelQueuedPromptInput {
    pub thread_id: String,
    pub queue_id: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TodoStatus {
    #[default]
    Pending,
    InProgress,
    Completed,
    Blocked,
}

impl TodoStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::InProgress => "inProgress",
            Self::Completed => "completed",
            Self::Blocked => "blocked",
        }
    }

    pub fn from_loose(raw: &str) -> Self {
        match raw.trim() {
            "inProgress" | "in_progress" | "running" | "active" => Self::InProgress,
            "completed" | "done" | "finished" => Self::Completed,
            "blocked" | "failed" | "skipped" => Self::Blocked,
            _ => Self::Pending,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub id: String,
    pub content: String,
    #[serde(default)]
    pub status: TodoStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskUserOption {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskUserQuestion {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub question: String,
    #[serde(default)]
    pub options: Vec<AskUserOption>,
    #[serde(default)]
    pub multi_select: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserQuestionAnswer {
    pub question_id: String,
    #[serde(default)]
    pub selected_options: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RespondUserInput {
    pub thread_id: String,
    pub request_id: String,
    #[serde(default)]
    pub answers: Vec<UserQuestionAnswer>,
    #[serde(default)]
    pub skipped: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileChangeSource {
    #[default]
    FileEdit,
    ShellDetected,
}

impl FileChangeSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FileEdit => "fileEdit",
            Self::ShellDetected => "shellDetected",
        }
    }

    pub fn from_db(raw: &str) -> Self {
        match raw.trim() {
            "shellDetected" | "shell_detected" => Self::ShellDetected,
            _ => Self::FileEdit,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileNetDiffEntry {
    pub file_path: String,
    pub source: FileChangeSource,
    pub edit_count: u32,
    pub added_lines: u32,
    pub removed_lines: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unified_diff: Option<String>,
    pub can_revert_file: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_reason: Option<String>,
    #[serde(default)]
    pub turn_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoTurnInput {
    pub thread_id: String,
    pub turn_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoTurnResult {
    pub reverted_files: Vec<String>,
    pub detail: String,
    pub snapshot: ThreadSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevertFileInput {
    pub thread_id: String,
    pub file_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevertFileResult {
    pub file_path: String,
    pub detail: String,
    pub snapshot: ThreadSnapshot,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFilePreviewInput {
    #[serde(default)]
    pub workspace_root: Option<String>,
    pub path: String,
    #[serde(default)]
    pub line: Option<usize>,
    #[serde(default)]
    pub context_lines: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreviewLine {
    pub line_number: usize,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreviewResult {
    pub path: String,
    pub total_lines: usize,
    pub start_line: usize,
    pub end_line: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus_line: Option<usize>,
    pub lines: Vec<FilePreviewLine>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ForkMode {
    #[default]
    Inclusive,
    RetryEdit,
    SummarySeed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkThreadInput {
    pub source_thread_id: String,
    #[serde(default)]
    pub up_to_turn_id: Option<String>,
    #[serde(default)]
    pub before_turn: bool,
    #[serde(default)]
    pub mode: Option<ForkMode>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub id: String,
    pub title: String,
    pub scope_label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_base_root: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    pub active_provider_id: String,
    pub active_model_id: String,
    pub pending_model_switch: Option<ModelSelection>,
    pub has_local_history: bool,
    pub running_turn_id: Option<String>,
    #[serde(default)]
    pub has_pending_approval: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_turn_status: Option<TurnStatus>,
    #[serde(default)]
    pub queued_count: u32,
    pub updated_at: i64,
    #[serde(default)]
    pub reasoning_effort: ReasoningEffort,
    #[serde(default)]
    pub approval_mode: ApprovalMode,
    #[serde(default)]
    pub fast_mode: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSnapshot {
    pub id: String,
    pub title: String,
    pub scope_label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_base_root: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    pub active_provider_id: String,
    pub active_model_id: String,
    pub pending_model_switch: Option<ModelSelection>,
    pub has_local_history: bool,
    pub turns: Vec<TurnRecord>,
    pub items: Vec<ConversationItem>,
    #[serde(default)]
    pub queued_prompts: Vec<QueuedPromptItem>,
    #[serde(default)]
    pub todos: Vec<TodoItem>,
    #[serde(default)]
    pub net_file_diffs: Vec<FileNetDiffEntry>,
    pub latest_seq: u64,
    pub updated_at: i64,
    #[serde(default)]
    pub reasoning_effort: ReasoningEffort,
    #[serde(default)]
    pub approval_mode: ApprovalMode,
    #[serde(default)]
    pub fast_mode: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window_override: Option<u32>,
    #[serde(default)]
    pub context_usage: Option<ContextUsage>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateThreadInput {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub scope_label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub isolate_worktree: bool,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
    #[serde(default)]
    pub context_window_override: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IsolateThreadWorktreeInput {
    pub thread_id: String,
    #[serde(default)]
    pub branch_hint: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartTurnInput {
    pub thread_id: String,
    pub client_command_id: String,
    pub text: String,
    #[serde(default)]
    pub context_label: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
    #[serde(default)]
    pub referenced_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pinned_skills: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<ImageAttachmentInput>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub text_attachments: Vec<TextAttachmentInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum StartTurnOutcome {
    Started {
        turn: TurnRecord,
        snapshot: ThreadSnapshot,
    },
    Deduplicated {
        turn: TurnRecord,
        snapshot: ThreadSnapshot,
    },
    DestinationConsentRequired {
        thread_id: String,
        provider_id: String,
        provider_name: String,
        endpoint: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectModelInput {
    pub thread_id: String,
    pub provider_id: String,
    pub model_id: String,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectModelResult {
    pub applied_immediately: bool,
    pub note: String,
    pub snapshot: ThreadSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RuntimeEventPayload {
    AssistantDelta {
        turn_id: String,
        item_id: String,
        delta: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    AssistantReasoningDelta {
        turn_id: String,
        item_id: String,
        delta: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    ActionOutputDelta {
        turn_id: String,
        item_id: String,
        delta: String,
        output_text: String,
    },
    ItemUpserted {
        item: ConversationItem,
    },
    TurnUpdated {
        turn: TurnRecord,
    },
    ThreadSummaryUpdated {
        summary: ThreadSummary,
    },
    DestinationConsentRequired {
        provider_id: String,
        provider_name: String,
        endpoint: String,
    },
    WorkspaceUpdated {
        workspace: WorkspaceInfo,
    },
    QueueUpdated {
        thread_id: String,
        queued_prompts: Vec<QueuedPromptItem>,
    },
    PlanUpdated {
        thread_id: String,
        todos: Vec<TodoItem>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeEvent {
    pub seq: u64,
    pub thread_id: String,
    pub timestamp: i64,
    pub payload: RuntimeEventPayload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoryBucket {
    Today,
    Yesterday,
    Previous7Days,
    Older,
}

impl HistoryBucket {
    pub fn label(self) -> &'static str {
        match self {
            Self::Today => "今天",
            Self::Yesterday => "昨天",
            Self::Previous7Days => "近 7 天",
            Self::Older => "更早",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryGroup {
    pub bucket: HistoryBucket,
    pub label: String,
    pub threads: Vec<ThreadSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOverview {
    pub groups: Vec<HistoryGroup>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchStrategy {
    Fts5Trigram,
    SubstringFallback,
    RecentOverview,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySearchHit {
    pub thread_id: String,
    pub thread_title: String,
    pub item_id: Option<String>,
    pub snippet: String,
    pub scope_label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySearchResult {
    pub query: String,
    pub match_strategy: SearchStrategy,
    pub hits: Vec<HistorySearchHit>,
}

// ---------------------------------------------------------------------------
// Battle 3: Skills, System Prompt Presets, and External MCP Client DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkillScope {
    Project,
    Global,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub scope: SkillScope,
    pub source_label: String,
    pub root_dir: String,
    pub skill_file_path: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRuleInfo {
    pub filename: String,
    pub path: String,
    #[serde(default)]
    pub char_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCommandInfo {
    pub name: String,
    pub description: String,
    pub scope: SkillScope,
    pub source_label: String,
    pub file_path: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsOverview {
    #[serde(default)]
    pub commands: Vec<WorkspaceCommandInfo>,
    #[serde(default)]
    pub skills: Vec<SkillEntry>,
    #[serde(default)]
    pub project_rules: Vec<ProjectRuleInfo>,
    #[serde(default)]
    pub workspace_root: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPreset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub content: String,
    #[serde(default)]
    pub is_builtin: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePromptPresetInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub content: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptsOverview {
    #[serde(default)]
    pub presets: Vec<PromptPreset>,
    #[serde(default)]
    pub active_preset_id: Option<String>,
    #[serde(default)]
    pub project_rules: Vec<ProjectRuleInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum McpTransportKind {
    Stdio,
    StreamableHttp,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum McpApprovalPolicy {
    #[default]
    AlwaysAsk,
    ReadOnlyHintAuto,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub qualified_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_json_object")]
    pub input_schema: serde_json::Value,
    #[serde(default)]
    pub read_only_hint: bool,
    #[serde(default)]
    pub destructive_hint: bool,
    #[serde(default)]
    pub disabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerProfile {
    pub id: String,
    pub name: String,
    pub transport: McpTransportKind,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env_keys: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub has_auth_token: bool,
    #[serde(default)]
    pub is_local_loopback: bool,
    #[serde(default)]
    pub approval_policy: McpApprovalPolicy,
    #[serde(default)]
    pub disabled_tools: Vec<String>,
    #[serde(default)]
    pub cached_tools: Vec<McpToolInfo>,
    #[serde(default)]
    pub last_checked_at: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMcpServerInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub transport: McpTransportKind,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub auth_token: Option<String>,
    #[serde(default)]
    pub clear_auth_token: bool,
    #[serde(default)]
    pub approval_policy: McpApprovalPolicy,
    #[serde(default)]
    pub disabled_tools: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerTestResult {
    pub ok: bool,
    pub server_id: String,
    pub latency_ms: u64,
    pub message: String,
    #[serde(default)]
    pub server_info: Option<String>,
    #[serde(default)]
    pub tools: Vec<McpToolInfo>,
    #[serde(default)]
    pub checked_at: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCodexMcpResult {
    #[serde(default)]
    pub imported_count: usize,
    #[serde(default)]
    pub imported_server_ids: Vec<String>,
    #[serde(default)]
    pub imported_server_names: Vec<String>,
    #[serde(default)]
    pub skipped_notices: Vec<String>,
    #[serde(default)]
    pub message: String,
}

// ---------------------------------------------------------------------------
// Batch 6: Real Git Working Tree, Worktree Merge, Prefix Policy & Bg Process DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitFileStatusKind {
    #[default]
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorkingTreeFile {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orig_path: Option<String>,
    pub status: GitFileStatusKind,
    pub staged: bool,
    pub unstaged: bool,
    #[serde(default)]
    pub added_lines: u32,
    #[serde(default)]
    pub removed_lines: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unified_diff: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorkingTreeOverview {
    pub is_git_repo: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    #[serde(default)]
    pub ahead_of_base: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_base_root: Option<String>,
    #[serde(default)]
    pub files: Vec<GitWorkingTreeFile>,
    #[serde(default)]
    pub total_added: u32,
    #[serde(default)]
    pub total_removed: u32,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectGitWorkingTreeInput {
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitInput {
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub paths: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResult {
    pub commit_sha: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub committed_files: usize,
    pub summary: String,
    pub overview: GitWorkingTreeOverview,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeMergeOutcome {
    pub merged_branch: String,
    pub target_branch: String,
    pub merged_commits: u32,
    pub removed_worktree: bool,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeThreadWorktreeInput {
    pub thread_id: String,
    #[serde(default)]
    pub commit_message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeThreadWorktreeResult {
    pub merged_branch: String,
    pub target_branch: String,
    pub merged_commits: u32,
    pub removed_worktree: bool,
    pub detail: String,
    pub snapshot: ThreadSnapshot,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceScopeInput {
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AllowedPrefixesOverview {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub prefixes: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAllowedPrefixInput {
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    pub prefix: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundProcessInfo {
    pub handle_id: String,
    pub pid: u32,
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub cwd: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub elapsed_ms: u64,
    pub recent_output: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopBackgroundProcessInput {
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    pub handle_id: String,
}

// ---------------------------------------------------------------------------
// Batch 7: Controlled Code Block Apply & Preview DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFileApplyInput {
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    pub file_path: String,
    pub new_content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFileApplyResult {
    pub file_path: String,
    pub existed_before: bool,
    pub added_lines: u32,
    pub removed_lines: u32,
    pub unified_diff: String,
    pub base_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyFileContentInput {
    pub thread_id: String,
    pub file_path: String,
    pub new_content: String,
    #[serde(default)]
    pub expected_base_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyFileContentResult {
    pub file_path: String,
    pub added_lines: u32,
    pub removed_lines: u32,
    pub detail: String,
    pub snapshot: ThreadSnapshot,
}

// ---------------------------------------------------------------------------
// Batch 8: Session Rename & Local Markdown File Export DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameThreadInput {
    pub thread_id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownInput {
    pub suggested_filename: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMarkdownResult {
    pub saved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_path: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tagged_conversation_item_uses_camel_case_fields() {
        let item = ConversationItem::AssistantMessage {
            id: "item-1".into(),
            turn_id: "turn-1".into(),
            text: "你好".into(),
            reasoning_text: Some("内部推理内容不应被全文检索".into()),
            provider_id: "openai".into(),
            model_id: "gpt-5.4".into(),
            streaming: false,
            interrupted: false,
            usage: Some(StepUsageStats {
                input_tokens: 120,
                cache_read_tokens: 480,
                cache_write_tokens: 0,
                output_tokens: 64,
                reasoning_tokens: 16,
                ttft_ms: Some(310),
                duration_ms: Some(1250),
            }),
            created_at: 1234,
        };
        let json = serde_json::to_value(&item).unwrap();
        assert_eq!(json["kind"], "assistantMessage");
        assert_eq!(json["turnId"], "turn-1");
        assert_eq!(json["providerId"], "openai");
        assert_eq!(json["modelId"], "gpt-5.4");
        assert_eq!(json["createdAt"], 1234);
        assert_eq!(json["reasoningText"], "内部推理内容不应被全文检索");
        assert_eq!(json["usage"]["cacheReadTokens"], 480);
        assert_eq!(item.search_body(), "你好");
        assert!(!item.search_body().contains("内部推理"));
    }

    #[test]
    fn legacy_assistant_and_inputs_deserialize_with_defaults() {
        let legacy_assistant = r#"{
            "kind": "assistantMessage",
            "id": "a1",
            "turnId": "t1",
            "text": "ok",
            "providerId": "openai",
            "modelId": "gpt-5.4",
            "streaming": false,
            "interrupted": false,
            "createdAt": 1
        }"#;
        let parsed: ConversationItem = serde_json::from_str(legacy_assistant).unwrap();
        match parsed {
            ConversationItem::AssistantMessage { reasoning_text, .. } => {
                assert!(reasoning_text.is_none());
            }
            _ => panic!("expected AssistantMessage"),
        }

        let legacy_start = r#"{
            "threadId": "th1",
            "clientCommandId": "c1",
            "text": "hello",
            "contextLabel": null
        }"#;
        let start_input: StartTurnInput = serde_json::from_str(legacy_start).unwrap();
        assert!(start_input.reasoning_effort.is_none());
        assert!(start_input.approval_mode.is_none());
    }

    #[test]
    fn legacy_stage1_action_and_approval_json_deserialize_cleanly() {
        let legacy_action = r#"{
            "kind": "action",
            "id": "act-legacy-1",
            "turnId": "turn-1",
            "toolCallId": "call-1",
            "verb": "读取配置",
            "targetLabel": "nginx.conf",
            "detail": "listen 443",
            "state": "succeeded",
            "operationId": "op-1",
            "artifactRef": null,
            "createdAt": 100
        }"#;
        let parsed_action: ConversationItem = serde_json::from_str(legacy_action).unwrap();
        match parsed_action {
            ConversationItem::Action {
                tool_name,
                arguments_json,
                output_text,
                diff_preview,
                exit_code,
                state,
                ..
            } => {
                assert_eq!(state, ActionState::Succeeded);
                assert!(tool_name.is_none());
                assert!(arguments_json.is_none());
                assert!(output_text.is_none());
                assert!(diff_preview.is_none());
                assert!(exit_code.is_none());
            }
            _ => panic!("expected Action"),
        }

        let legacy_approval = r#"{
            "kind": "approval",
            "id": "app-legacy-1",
            "turnId": "turn-1",
            "approvalId": "approval-1",
            "title": "确认修改文件",
            "scopeLabel": "src/App.tsx",
            "steps": ["写入变更"],
            "planDigest": "abc123",
            "decision": null,
            "createdAt": 200
        }"#;
        let parsed_approval: ConversationItem = serde_json::from_str(legacy_approval).unwrap();
        match parsed_approval {
            ConversationItem::Approval {
                diff_preview,
                decision,
                cancelled,
                ..
            } => {
                assert!(diff_preview.is_none());
                assert!(decision.is_none());
                assert!(!cancelled);
            }
            _ => panic!("expected Approval"),
        }
    }

    #[test]
    fn resolve_model_capabilities_recognizes_families_and_respects_per_model_overrides() {
        let astra = resolve_model_capabilities(WireProtocol::OpenAiResponses, "gpt-6.2-astra", None);
        assert!(astra.supports_reasoning);
        assert_eq!(astra.context_window, 1_050_000);
        assert_eq!(astra.max_input_tokens, Some(922_000));
        assert_eq!(astra.max_output_tokens, Some(128_000));
        assert!(!astra.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(astra.reasoning_efforts.contains(&ReasoningEffort::Xhigh));
        assert!(astra.reasoning_efforts.contains(&ReasoningEffort::Max));
        assert!(astra.reasoning_efforts.contains(&ReasoningEffort::Ultra));
        assert_eq!(astra.default_effort, Some(ReasoningEffort::High));
        assert!(astra.supports_vision);

        let sol61 = resolve_model_capabilities(WireProtocol::OpenAiResponses, "gpt-6.1-sol", None);
        assert!(!sol61.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(sol61.reasoning_efforts.contains(&ReasoningEffort::Max));
        assert!(sol61.reasoning_efforts.contains(&ReasoningEffort::Ultra));

        let sol = resolve_model_capabilities(WireProtocol::OpenAiResponses, "gpt-6.2-sol", None);
        assert!(sol.supports_reasoning);
        assert_eq!(sol.context_window, 1_050_000);
        assert!(!sol.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(sol.reasoning_efforts.contains(&ReasoningEffort::Max));
        assert_eq!(sol.default_effort, Some(ReasoningEffort::Medium));

        let terra = resolve_model_capabilities(WireProtocol::OpenAiResponses, "gpt-6.1-terra", None);
        assert!(terra.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(terra.reasoning_efforts.contains(&ReasoningEffort::Max));

        let gpt55 = resolve_model_capabilities(WireProtocol::OpenAiResponses, "gpt-5.5", None);
        assert_eq!(gpt55.context_window, 1_050_000);
        assert!(gpt55.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(gpt55.reasoning_efforts.contains(&ReasoningEffort::Xhigh));

        let gpt5 = resolve_model_capabilities(WireProtocol::OpenAiResponses, "gpt-5-mini", None);
        assert!(gpt5.supports_reasoning);
        assert_eq!(gpt5.max_input_tokens, Some(272_000));
        assert!(gpt5.reasoning_efforts.contains(&ReasoningEffort::Minimal));
        assert!(!gpt5.reasoning_efforts.contains(&ReasoningEffort::Xhigh));

        let codex = resolve_model_capabilities(WireProtocol::OpenAiResponses, "gpt-5.4-codex", None);
        assert!(codex.supports_reasoning);
        assert!(!codex.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(codex.reasoning_efforts.contains(&ReasoningEffort::Xhigh));

        let o4 = resolve_model_capabilities(WireProtocol::OpenAiResponses, "o4-mini", None);
        assert_eq!(o4.lifecycle, ModelLifecycle::Shutdown);
        assert_eq!(o4.context_window, 200_000);
        assert!(o4.reasoning_efforts.contains(&ReasoningEffort::High));
        assert!(!o4.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(!o4.reasoning_efforts.contains(&ReasoningEffort::Xhigh));

        let claude_opus55 = resolve_model_capabilities(
            WireProtocol::AnthropicMessages,
            "claude-opus-5-5",
            None,
        );
        assert_eq!(claude_opus55.context_window, 1_000_000);
        assert_eq!(claude_opus55.reasoning_mode, ReasoningMode::FixedAlwaysOn);
        assert!(!claude_opus55.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(claude_opus55.reasoning_efforts.contains(&ReasoningEffort::Max));

        let claude_opus46 = resolve_model_capabilities(
            WireProtocol::AnthropicMessages,
            "claude-opus-4-6",
            None,
        );
        assert_eq!(claude_opus46.context_window, 1_000_000);
        assert_eq!(claude_opus46.reasoning_mode, ReasoningMode::EffortLevels);
        assert!(claude_opus46.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(claude_opus46.reasoning_efforts.contains(&ReasoningEffort::Max));

        let claude_sonnet45 = resolve_model_capabilities(
            WireProtocol::AnthropicMessages,
            "claude-sonnet-4-5",
            None,
        );
        assert_eq!(claude_sonnet45.context_window, 200_000);
        assert_eq!(claude_sonnet45.reasoning_mode, ReasoningMode::TokenBudget);

        let ds_v4 = resolve_model_capabilities(
            WireProtocol::OpenAiChatCompletions,
            "deepseek-v4-pro",
            None,
        );
        assert_eq!(ds_v4.context_window, 1_000_000);
        assert_eq!(ds_v4.max_output_tokens, Some(384_000));
        assert_eq!(
            ds_v4.reasoning_efforts,
            vec![
                ReasoningEffort::Auto,
                ReasoningEffort::None,
                ReasoningEffort::Low,
                ReasoningEffort::High,
                ReasoningEffort::Max,
            ]
        );

        let gemini31 = resolve_model_capabilities(
            WireProtocol::OpenAiChatCompletions,
            "gemini-3.1-pro-preview",
            None,
        );
        assert_eq!(gemini31.context_window, 1_048_576);
        assert_eq!(
            gemini31.reasoning_efforts,
            vec![
                ReasoningEffort::Auto,
                ReasoningEffort::Low,
                ReasoningEffort::Medium,
                ReasoningEffort::High,
            ]
        );

        let grok47 = resolve_model_capabilities(
            WireProtocol::OpenAiResponses,
            "grok-4.7",
            None,
        );
        assert_eq!(grok47.context_window, 500_000);
        assert!(!grok47.reasoning_efforts.contains(&ReasoningEffort::None));
        assert!(grok47.reasoning_efforts.contains(&ReasoningEffort::Xhigh));

        let qwen_coder = resolve_model_capabilities(
            WireProtocol::OpenAiChatCompletions,
            "qwen3-coder-plus",
            None,
        );
        assert_eq!(qwen_coder.context_window, 256_000);
        assert_eq!(
            qwen_coder.reasoning_efforts,
            vec![ReasoningEffort::Auto, ReasoningEffort::None, ReasoningEffort::High]
        );

        let gpt4o = resolve_model_capabilities(WireProtocol::OpenAiResponses, "gpt-4o", None);
        assert!(!gpt4o.supports_reasoning);
        assert!(gpt4o.reasoning_efforts.is_empty());

        let ds_chat = resolve_model_capabilities(
            WireProtocol::OpenAiChatCompletions,
            "deepseek-chat",
            None,
        );
        assert!(!ds_chat.supports_reasoning);
        assert!(ds_chat.reasoning_efforts.is_empty());

        let ds_v32 = resolve_model_capabilities(
            WireProtocol::OpenAiChatCompletions,
            "deepseek-v3.2",
            None,
        );
        assert!(ds_v32.supports_reasoning);
        assert_eq!(ds_v32.reasoning_mode, ReasoningMode::BinaryToggle);

        let ds_r1 = resolve_model_capabilities(
            WireProtocol::OpenAiChatCompletions,
            "deepseek-reasoner",
            None,
        );
        assert!(ds_r1.supports_reasoning);
        assert_eq!(ds_r1.reasoning_efforts, vec![ReasoningEffort::Auto]);

        // Unknown custom model fallback (Codex 272K + conservative zero unverified reasoning params)
        let unknown_custom = resolve_model_capabilities(
            WireProtocol::OpenAiResponses,
            "custom-gateway-unknown-reasoning-v9",
            None,
        );
        assert_eq!(unknown_custom.context_window, 272_000);
        assert!(!unknown_custom.supports_reasoning);
        assert!(unknown_custom.reasoning_efforts.is_empty());

        let mut custom_caps = ModelCapabilities::default();
        custom_caps.per_model.insert(
            "my-custom-thinker".into(),
            PerModelCapability {
                context_window: Some(512_000),
                supports_reasoning: Some(true),
                reasoning_efforts: Some(vec![ReasoningEffort::Low, ReasoningEffort::High]),
                supports_vision: Some(true),
                supports_tools: Some(true),
                ..Default::default()
            },
        );
        let custom = resolve_model_capabilities(
            WireProtocol::OpenAiChatCompletions,
            "my-custom-thinker",
            Some(&custom_caps),
        );
        assert_eq!(custom.context_window, 512_000);
        assert!(custom.supports_reasoning);
        assert_eq!(
            custom.reasoning_efforts,
            vec![
                ReasoningEffort::Auto,
                ReasoningEffort::Low,
                ReasoningEffort::High
            ]
        );
        assert!(custom.supports_vision);
    }
}
