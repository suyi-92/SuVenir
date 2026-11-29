import React from 'react';
import {
  Download,
  Folder,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  Checkbox,
  Collapsible,
  Divider,
  DropdownMenu,
  IconButton,
  Inline,
  Kbd,
  Notice,
  SegmentedControl,
  Select,
  Spinner,
  Stack,
  Text,
  TextField,
  ThemePicker,
  Tooltip,
  type ThemeMode,
} from '@sukit/primitives';
import {
  formatContextWindowShort,
  formatModelDisplayLabel,
  resolveModelCapabilities,
  type ReasoningMenuOptionMeta,
} from '../modelCapabilities.ts';
import type { resolveEndpointPreview } from '../endpointPreview.ts';

type ResolvedEndpointPreview = ReturnType<typeof resolveEndpointPreview>;
import type {
  ApprovalMode,
  MaxTokensFieldMode,
  McpServerProfile,
  ModelCapabilities,
  ModelOption,
  NoticeTone,
  PerModelCapability,
  PromptsOverview,
  ProviderCompatConfig,
  ProviderProfile,
  ReasoningEffort,
  SkillsOverview,
  SuDexClient,
  WorkspaceScopeInput,
  ThinkingWireFormat,
  WireProtocol,
} from '../types.ts';
import type { SettingsTabKey } from '../SuDexPanel.tsx';

const LazyMcpSettingsTab = React.lazy(() =>
  import('../ExtensionsSettingsTabs.tsx').then((m) => ({ default: m.McpSettingsTab })),
);
const LazyPromptsSettingsTab = React.lazy(() =>
  import('../ExtensionsSettingsTabs.tsx').then((m) => ({ default: m.PromptsSettingsTab })),
);
const LazySkillsSettingsTab = React.lazy(() =>
  import('../ExtensionsSettingsTabs.tsx').then((m) => ({ default: m.SkillsSettingsTab })),
);

export interface SettingsProviderPreset {
  id: string;
  buttonLabel: string;
  name: string;
  protocol: WireProtocol;
  endpoint: string;
  models: ModelOption[];
  defaultModel: string;
  capabilities?: ModelCapabilities;
}

export interface ModelCapabilityTagItem {
  key: string;
  label: string;
  tone: string;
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

function parseEffortWireMapInput(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const part of raw.split(/[,;\n]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim().toLowerCase();
    const val = trimmed.slice(eq + 1).trim();
    if (key && val) {
      out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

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

const PROTOCOL_OPTIONS: ReadonlyArray<{ value: WireProtocol; label: string }> = [
  { value: 'openAiResponses', label: 'OpenAI Responses (/v1/responses)' },
  { value: 'anthropicMessages', label: 'Anthropic Messages (/v1/messages)' },
  { value: 'openAiChatCompletions', label: 'OpenAI Chat Completions 兼容' },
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

export interface SettingsSubViewProps {
  client: SuDexClient;
  hideSubViewChrome: boolean;
  settingsTab: SettingsTabKey;
  onSelectSettingsTab: (next: SettingsTabKey) => void;
  settingsMainTabItems: Array<{ value: SettingsTabKey; label: string; count?: number }>;
  supportsApprovalModeToggle: boolean;
  approvalMode: ApprovalMode;
  approvalModeOptions: ReadonlyArray<{ value: ApprovalMode; label: string }>;
  onSelectApprovalMode: (val: ApprovalMode) => Promise<void>;
  effectiveReasoningEffort: ReasoningEffort;
  allowedReasoningOptions: ReasoningMenuOptionMeta[];
  onSelectReasoningEffort: (val: ReasoningEffort) => Promise<void>;
  scope: WorkspaceScopeInput;
  onRequestWorkspacePicker?: () => void;
  activeProvider: ProviderProfile | null;
  currentModelDisplay: string;
  themeMode: ThemeMode;
  onSetThemeMode: (mode: ThemeMode) => void;
  skillsOverview: SkillsOverview | null;
  loadingSkills: boolean;
  onReloadSkills: (opts?: { throwOnError?: boolean }) => Promise<void>;
  onSkillsOverviewChange: (ov: SkillsOverview) => void;
  promptsOverview: PromptsOverview | null;
  onReloadPrompts: () => Promise<void>;
  onPromptsOverviewChange: (ov: PromptsOverview) => void;
  mcpServers: McpServerProfile[];
  onReloadMcpServers: () => Promise<McpServerProfile[]>;
  providers: ProviderProfile[];
  providerPresets: ReadonlyArray<SettingsProviderPreset>;
  isCreatingProvider: boolean;
  selectedSettingsId: string;
  selectedSavedProvider: ProviderProfile | null;
  onStartCreateProvider: (preset: SettingsProviderPreset) => void;
  onSyncSettingsDraftFromProvider: (p: ProviderProfile) => void;
  importingCodex: boolean;
  onImportCodexConfig: () => Promise<void>;
  settingsFeedback: { tone: NoticeTone; text: string } | null;
  onClearSettingsFeedback: () => void;
  onBumpDraftEpoch: () => void;
  formName: string;
  onFormNameChange: (val: string) => void;
  formProtocol: WireProtocol;
  onFormProtocolChange: (val: WireProtocol) => void;
  formEndpoint: string;
  onFormEndpointChange: (val: string) => void;
  endpointPreview: ResolvedEndpointPreview;
  formApiKey: string;
  onFormApiKeyChange: (val: string) => void;
  formClearKey: boolean;
  onFormClearKeyChange: (val: boolean) => void;
  fetchingModels: boolean;
  onFetchProviderModels: () => Promise<void>;
  fetchedModels: ModelOption[] | null;
  fetchedModelsUrl: string | null;
  onCloseFetchedModels: () => void;
  fetchedModelsFilter: string;
  onFetchedModelsFilterChange: (val: string) => void;
  filteredFetchedModels: ModelOption[];
  formModels: Array<{ id: string; label: string }>;
  onToggleFetchedModel: (model: ModelOption, checked: boolean) => void;
  formCapabilities: ModelCapabilities | null;
  getModelCapabilityTags: (
    protocol: WireProtocol,
    modelId: string,
    caps: ModelCapabilities | null,
  ) => ModelCapabilityTagItem[];
  editingModelCapId: string | null;
  onSetEditingModelCapId: React.Dispatch<React.SetStateAction<string | null>>;
  onRemoveModelOption: (modelId: string) => void;
  onUpdatePerModelCapability: (modelId: string, patch: Partial<PerModelCapability> | null) => void;
  newModelId: string;
  onNewModelIdChange: (val: string) => void;
  newModelLabel: string;
  onNewModelLabelChange: (val: string) => void;
  onAddModelOption: () => void;
  formDefaultModel: string;
  onFormDefaultModelChange: (val: string) => void;
  compatSectionOpen: boolean;
  onCompatSectionOpenChange: (open: boolean) => void;
  onUpdateFormCompat: (
    updater: (cur: ProviderCompatConfig) => ProviderCompatConfig,
  ) => void;
  effortWireMapDraft: string;
  onEffortWireMapDraftChange: (val: string) => void;
  savingProvider: boolean;
  onSaveProvider: () => Promise<void>;
  testingProvider: boolean;
  onTestProvider: () => Promise<void>;
  onDeleteCurrentProvider: () => Promise<void>;
}

export function SettingsSubView({
  client,
  hideSubViewChrome,
  settingsTab,
  onSelectSettingsTab,
  settingsMainTabItems,
  supportsApprovalModeToggle,
  approvalMode,
  approvalModeOptions,
  onSelectApprovalMode,
  effectiveReasoningEffort,
  allowedReasoningOptions,
  onSelectReasoningEffort,
  scope,
  onRequestWorkspacePicker,
  activeProvider,
  currentModelDisplay,
  themeMode,
  onSetThemeMode,
  skillsOverview,
  loadingSkills,
  onReloadSkills,
  onSkillsOverviewChange,
  promptsOverview,
  onReloadPrompts,
  onPromptsOverviewChange,
  mcpServers,
  onReloadMcpServers,
  providers,
  providerPresets,
  isCreatingProvider,
  selectedSettingsId,
  selectedSavedProvider,
  onStartCreateProvider,
  onSyncSettingsDraftFromProvider,
  importingCodex,
  onImportCodexConfig,
  settingsFeedback,
  onClearSettingsFeedback,
  onBumpDraftEpoch,
  formName,
  onFormNameChange,
  formProtocol,
  onFormProtocolChange,
  formEndpoint,
  onFormEndpointChange,
  endpointPreview,
  formApiKey,
  onFormApiKeyChange,
  formClearKey,
  onFormClearKeyChange,
  fetchingModels,
  onFetchProviderModels,
  fetchedModels,
  fetchedModelsUrl,
  onCloseFetchedModels,
  fetchedModelsFilter,
  onFetchedModelsFilterChange,
  filteredFetchedModels,
  formModels,
  onToggleFetchedModel,
  formCapabilities,
  getModelCapabilityTags,
  editingModelCapId,
  onSetEditingModelCapId,
  onRemoveModelOption,
  onUpdatePerModelCapability,
  newModelId,
  onNewModelIdChange,
  newModelLabel,
  onNewModelLabelChange,
  onAddModelOption,
  formDefaultModel,
  onFormDefaultModelChange,
  compatSectionOpen,
  onCompatSectionOpenChange,
  onUpdateFormCompat,
  effortWireMapDraft,
  onEffortWireMapDraftChange,
  savingProvider,
  onSaveProvider,
  testingProvider,
  onTestProvider,
  onDeleteCurrentProvider,
}: SettingsSubViewProps) {
  const { workspaceRoot: threadWorkspaceRoot, threadId: activeThreadId } = scope;
  const [allowedPrefixes, setAllowedPrefixes] = React.useState<string[]>([]);
  const [newPrefixInput, setNewPrefixInput] = React.useState('');
  const [prefixError, setPrefixError] = React.useState<string | null>(null);
  const [savingPrefix, setSavingPrefix] = React.useState(false);

  const loadAllowedPrefixes = React.useCallback(async () => {
    if (!client.listAllowedCommandPrefixes) return;
    try {
      const ov = await client.listAllowedCommandPrefixes({
        threadId: activeThreadId,
        workspaceRoot: threadWorkspaceRoot || null,
      });
      setAllowedPrefixes(ov.prefixes);
    } catch {
      // Non-fatal
    }
  }, [activeThreadId, client, threadWorkspaceRoot]);

  React.useEffect(() => {
    if (settingsTab === 'general') {
      void loadAllowedPrefixes();
    }
  }, [loadAllowedPrefixes, settingsTab]);

  const handleAddPrefix = async () => {
    if (!client.addAllowedCommandPrefix || !newPrefixInput.trim()) return;
    setSavingPrefix(true);
    setPrefixError(null);
    try {
      const ov = await client.addAllowedCommandPrefix({
        threadId: activeThreadId,
        workspaceRoot: threadWorkspaceRoot || null,
        prefix: newPrefixInput.trim(),
      });
      setAllowedPrefixes(ov.prefixes);
      setNewPrefixInput('');
    } catch (err) {
      setPrefixError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPrefix(false);
    }
  };

  const handleRemovePrefix = async (prefix: string) => {
    if (!client.removeAllowedCommandPrefix) return;
    setPrefixError(null);
    try {
      const ov = await client.removeAllowedCommandPrefix({
        threadId: activeThreadId,
        workspaceRoot: threadWorkspaceRoot || null,
        prefix,
      });
      setAllowedPrefixes(ov.prefixes);
    } catch (err) {
      setPrefixError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClearPrefixes = async () => {
    if (!client.clearAllowedCommandPrefixes) return;
    setPrefixError(null);
    try {
      const ov = await client.clearAllowedCommandPrefixes({
        threadId: activeThreadId,
        workspaceRoot: threadWorkspaceRoot || null,
      });
      setAllowedPrefixes(ov.prefixes);
    } catch (err) {
      setPrefixError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="sudex-subview" data-testid="sudex-settings-view">
      <div
        className="sudex-settings-body sk-scroll"
        data-flat-stage={hideSubViewChrome ? 'true' : undefined}
      >
        <div
          className="sudex-settings-inner"
          data-flat-stage={hideSubViewChrome ? 'true' : undefined}
        >
          <Stack gap={5}>
            {!hideSubViewChrome ? (
              <div
                className="sudex-settings-main-tabs"
                data-testid="sudex-settings-tabs"
                role="tablist"
                aria-label="设置分类"
              >
                {settingsMainTabItems.map((tab) => {
                  const active = settingsTab === tab.value;
                  return (
                    <button
                      key={tab.value}
                      type="button"
                      role="tab"
                      className="sudex-settings-tab-btn"
                      data-active={active ? 'true' : undefined}
                      aria-selected={active}
                      onClick={(e) => {
                        e.currentTarget.scrollIntoView({
                          block: 'nearest',
                          inline: 'nearest',
                        });
                        onSelectSettingsTab(tab.value);
                        if (tab.value === 'skills') void onReloadSkills();
                        if (tab.value === 'prompts') void onReloadPrompts();
                        if (tab.value === 'mcp') void onReloadMcpServers();
                      }}
                    >
                      <span>{tab.label}</span>
                      {tab.count ? <Badge tone="neutral">{tab.count}</Badge> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {settingsTab === 'general' ? (
              <div className="sudex-codex-flat-page" data-testid="sudex-general-tab-panel">
                <div className="sudex-codex-page-head">
                  <div className="sudex-codex-page-head-main">
                    <h1 className="sudex-codex-page-title">常规</h1>
                    <p className="sudex-codex-page-desc">
                      管理工作区文件写入审批策略、命令安全白名单、模型默认推理强度与工程目录关联
                    </p>
                  </div>
                </div>

                <div className="sudex-codex-flat-group">
                  <div className="sudex-codex-section-heading">执行与安全</div>
                  <div className="sudex-codex-flat-rows">
                    {supportsApprovalModeToggle ? (
                      <div className="sudex-codex-flat-row">
                        <div className="sudex-codex-flat-meta">
                          <div className="sudex-codex-flat-label">默认文件修改审批策略</div>
                          <div className="sudex-codex-flat-hint">
                            运行终端命令与调用外部 MCP 工具始终需要显式确认（命中安全前缀白名单除外）
                          </div>
                        </div>
                        <div className="sudex-codex-flat-control">
                          <Select
                            aria-label="默认文件修改审批策略"
                            value={approvalMode}
                            onValueChange={(val) =>
                              void onSelectApprovalMode(val as ApprovalMode)
                            }
                            options={approvalModeOptions.map((o) => ({
                              value: o.value,
                              label: o.label,
                            }))}
                          />
                        </div>
                      </div>
                    ) : null}

                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">默认思考强度</div>
                        <div className="sudex-codex-flat-hint">
                          支持推理的模型将按此档位自动协商思考深度
                        </div>
                      </div>
                      <div className="sudex-codex-flat-control">
                        <Select
                          aria-label="默认思考强度"
                          value={effectiveReasoningEffort}
                          onValueChange={(val) =>
                            void onSelectReasoningEffort(val as ReasoningEffort)
                          }
                          options={
                            allowedReasoningOptions.length > 0
                              ? allowedReasoningOptions.map((o) => ({
                                  value: o.value,
                                  label: o.label,
                                }))
                              : [{ value: 'auto', label: '自动（随所选模型启用）' }]
                          }
                        />
                      </div>
                    </div>

                    {client.listAllowedCommandPrefixes ? (
                      <div
                        className="sudex-prefix-allowlist-card"
                        data-testid="sudex-allowed-prefixes-card"
                      >
                        <div className="sudex-prefix-allowlist-head">
                          <div className="sudex-codex-flat-meta">
                            <div className="sudex-codex-flat-label">
                              <Inline gap={1}>
                                <ShieldCheck size={14} strokeWidth={1.85} />
                                <span>项目级命令前缀安全白名单</span>
                              </Inline>
                            </div>
                            <div className="sudex-codex-flat-hint">
                              {threadWorkspaceRoot
                                ? `仅对当前项目生效（自动拦截管道、重定向、子命令与危险执行器）`
                                : '关联项目目录后按项目维度隔离存储命令前缀白名单'}
                            </div>
                          </div>
                          {allowedPrefixes.length > 0 && client.clearAllowedCommandPrefixes ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => void handleClearPrefixes()}
                              data-testid="sudex-clear-prefixes-btn"
                            >
                              清空全部
                            </Button>
                          ) : null}
                        </div>

                        {prefixError ? (
                          <div data-testid="sudex-prefix-error">
                            <Notice tone="danger" onDismiss={() => setPrefixError(null)}>
                              {prefixError}
                            </Notice>
                          </div>
                        ) : null}

                        <div className="sudex-prefix-input-row">
                          <div className="sudex-prefix-input-field">
                            <TextField
                              aria-label="新增安全命令前缀"
                              placeholder="如 cargo test、npm run verify、git status"
                              value={newPrefixInput}
                              disabled={!threadWorkspaceRoot || savingPrefix}
                              onChange={(e) => setNewPrefixInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleAddPrefix();
                                }
                              }}
                              data-testid="sudex-prefix-input"
                            />
                          </div>
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Plus size={13} strokeWidth={1.8} />}
                            loading={savingPrefix}
                            disabled={!threadWorkspaceRoot || !newPrefixInput.trim()}
                            onClick={() => void handleAddPrefix()}
                            data-testid="sudex-prefix-add-btn"
                          >
                            添加白名单
                          </Button>
                        </div>

                        {allowedPrefixes.length > 0 ? (
                          <div
                            className="sudex-prefix-pills"
                            data-testid="sudex-allowed-prefixes-list"
                          >
                            {allowedPrefixes.map((pfx) => (
                              <span
                                key={pfx}
                                className="sudex-ref-chip sudex-prefix-pill"
                                data-testid="sudex-allowed-prefix-pill"
                              >
                                <span className="sudex-ref-chip-label">{pfx}</span>
                                <IconButton
                                  icon={<X size={11.5} strokeWidth={1.85} />}
                                  size="xs"
                                  variant="ghost"
                                  label={`移除命令前缀 ${pfx}`}
                                  onClick={() => void handleRemovePrefix(pfx)}
                                  data-testid={`sudex-remove-prefix-${pfx}`}
                                />
                              </span>
                            ))}
                          </div>
                        ) : (
                          <Text size="xs" tone="muted">
                            {threadWorkspaceRoot
                              ? '当前项目尚未配置免确认命令前缀；也可在终端命令审批卡片点击「记住此前缀」一键加入。'
                              : '请先关联本地工程目录后再添加命令前缀白名单。'}
                          </Text>
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="sudex-codex-flat-group">
                  <div className="sudex-codex-section-heading">本地工作区</div>
                  <div className="sudex-codex-flat-rows">
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">当前关联项目目录</div>
                        <div className="sudex-codex-flat-hint">
                          {threadWorkspaceRoot || '未关联本地工程目录（当前为通用对话）'}
                        </div>
                      </div>
                      {onRequestWorkspacePicker ? (
                        <div className="sudex-codex-flat-control">
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Folder size={14} strokeWidth={1.7} />}
                            onClick={onRequestWorkspacePicker}
                          >
                            {threadWorkspaceRoot ? '切换目录…' : '选择目录…'}
                          </Button>
                        </div>
                      ) : null}
                    </div>

                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">当前活跃模型</div>
                        <div className="sudex-codex-flat-hint">
                          {activeProvider
                            ? `${activeProvider.name} · ${currentModelDisplay}`
                            : '未选择服务商'}
                        </div>
                      </div>
                      <div className="sudex-codex-flat-control">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onSelectSettingsTab('models')}
                        >
                          配置模型与 API
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {settingsTab === 'appearance' ? (
              hideSubViewChrome ? (
                <div className="sudex-codex-flat-page" data-testid="sudex-appearance-tab-panel">
                  <div className="sudex-codex-page-head">
                    <div className="sudex-codex-page-head-main">
                      <h1 className="sudex-codex-page-title">外观</h1>
                      <p className="sudex-codex-page-desc">
                        调整界面日夜明暗模式与 5 套正交桌面风格主题
                      </p>
                    </div>
                  </div>

                  <div className="sudex-codex-flat-group">
                    <div className="sudex-codex-section-heading">明暗与色彩</div>
                    <div className="sudex-codex-flat-rows">
                      <div className="sudex-codex-flat-row">
                        <div className="sudex-codex-flat-meta">
                          <div className="sudex-codex-flat-label">明暗模式</div>
                          <div className="sudex-codex-flat-hint">
                            支持浅色、深色或跟随系统日夜自动切换
                          </div>
                        </div>
                        <div className="sudex-codex-flat-control">
                          <SegmentedControl
                            size="sm"
                            aria-label="明暗模式"
                            value={themeMode}
                            onValueChange={(next) => onSetThemeMode(next as ThemeMode)}
                            options={[
                              { value: 'light', label: '浅色' },
                              { value: 'dark', label: '深色' },
                              { value: 'system', label: '跟随系统' },
                            ]}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="sudex-codex-flat-group">
                    <div className="sudex-codex-section-heading">界面风格预设</div>
                    <ThemePicker showModeSwitch={false} />
                  </div>
                </div>
              ) : (
                <PanelSectionCard
                  title="外观与主题"
                  description="自由切换 5 套正交风格主题（人文纸墨默认 / 无界纯白 / 水银柔紫 / 大地青瓷 / 空气玻璃）与浅色、深色或跟随系统模式。"
                >
                  <ThemePicker />
                </PanelSectionCard>
              )
            ) : null}

            {settingsTab === 'shortcuts' ? (
              <div className="sudex-codex-flat-page" data-testid="sudex-shortcuts-tab-panel">
                <div className="sudex-codex-page-head">
                  <div className="sudex-codex-page-head-main">
                    <h1 className="sudex-codex-page-title">键盘快捷键</h1>
                    <p className="sudex-codex-page-desc">
                      对话输入、全文搜索与快捷工作流指令键盘操作速查
                    </p>
                  </div>
                </div>

                <div className="sudex-codex-flat-group">
                  <div className="sudex-codex-section-heading">对话与导航</div>
                  <div className="sudex-codex-flat-rows">
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">打开全局命令面板</div>
                        <div className="sudex-codex-flat-hint">
                          搜索并一键执行新建对话、切换模型/思考档位、打开 Git 抽屉或压缩上下文
                        </div>
                      </div>
                      <Inline gap={1}>
                        <Kbd>Ctrl</Kbd>
                        <Kbd>K</Kbd>
                      </Inline>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">会话内全文查找</div>
                        <div className="sudex-codex-flat-hint">
                          在当前对话与已折叠的执行过程中定位关键词并上下跳转
                        </div>
                      </div>
                      <Inline gap={1}>
                        <Kbd>Ctrl</Kbd>
                        <Kbd>F</Kbd>
                      </Inline>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">发送消息</div>
                        <div className="sudex-codex-flat-hint">在输入框中直接提交当前提问</div>
                      </div>
                      <Kbd>Enter</Kbd>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">输入换行</div>
                        <div className="sudex-codex-flat-hint">在多行提问或代码片段中插入换行</div>
                      </div>
                      <Inline gap={1}>
                        <Kbd>Shift</Kbd>
                        <Kbd>Enter</Kbd>
                      </Inline>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">切换审批与规划只读模式</div>
                        <div className="sudex-codex-flat-hint">
                          在输入框中循环切换写确认、自动改文件与 Plan 只读规划模式
                        </div>
                      </div>
                      <Inline gap={1}>
                        <Kbd>Shift</Kbd>
                        <Kbd>Tab</Kbd>
                      </Inline>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">历史对话与全文检索</div>
                        <div className="sudex-codex-flat-hint">打开本地 SQLite 历史记录与中文短词搜索</div>
                      </div>
                      <Inline gap={1}>
                        <Kbd>Ctrl</Kbd>
                        <Kbd>H</Kbd>
                      </Inline>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">打开设置</div>
                        <div className="sudex-codex-flat-hint">快速进入模型与工作台设置</div>
                      </div>
                      <Inline gap={1}>
                        <Kbd>Ctrl</Kbd>
                        <Kbd>,</Kbd>
                      </Inline>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">斜杠工作流与自定义命令</div>
                        <div className="sudex-codex-flat-hint">
                          行首输入唤起 /review、/init、/compact、/new 及自定义提示词命令
                        </div>
                      </div>
                      <Kbd>/</Kbd>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">显式直注技能规范</div>
                        <div className="sudex-codex-flat-hint">
                          输入唤起已启用 Skill 补全，首轮直接注入完整 SKILL.md
                        </div>
                      </div>
                      <Kbd>$</Kbd>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">引用工作区文件</div>
                        <div className="sudex-codex-flat-hint">检索并附加当前工程内代码文件上下文</div>
                      </div>
                      <Kbd>@</Kbd>
                    </div>
                    <div className="sudex-codex-flat-row">
                      <div className="sudex-codex-flat-meta">
                        <div className="sudex-codex-flat-label">关闭弹层或返回对话</div>
                        <div className="sudex-codex-flat-hint">收起补全菜单、清空搜索词或退出子页面</div>
                      </div>
                      <Kbd>Esc</Kbd>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {settingsTab === 'skills' && client.listSkills ? (
              <React.Suspense
                fallback={
                  <div className="sudex-thinking-placeholder">
                    <Spinner size={14} />
                  </div>
                }
              >
                <LazySkillsSettingsTab
                  scope={scope}
                  client={client}
                  overview={skillsOverview}
                  loading={loadingSkills}
                  onReload={() => onReloadSkills({ throwOnError: true })}
                  onOverviewChange={onSkillsOverviewChange}
                  flatStage={hideSubViewChrome}
                />
              </React.Suspense>
            ) : null}

            {settingsTab === 'prompts' && client.listPrompts ? (
              <div className="sudex-codex-flat-page">
                {hideSubViewChrome ? (
                  <div className="sudex-codex-page-head">
                    <div className="sudex-codex-page-head-main">
                      <h1 className="sudex-codex-page-title">个性化</h1>
                      <p className="sudex-codex-page-desc">
                        配置系统提示词预设，定制代码审阅规范与回复风格
                      </p>
                    </div>
                  </div>
                ) : null}
                <React.Suspense
                  fallback={
                    <div className="sudex-thinking-placeholder">
                      <Spinner size={14} />
                    </div>
                  }
                >
                  <LazyPromptsSettingsTab
                    client={client}
                    overview={promptsOverview}
                    onOverviewChange={onPromptsOverviewChange}
                  />
                </React.Suspense>
              </div>
            ) : null}

            {settingsTab === 'mcp' && client.listMcpServers ? (
              <React.Suspense
                fallback={
                  <div className="sudex-thinking-placeholder">
                    <Spinner size={14} />
                  </div>
                }
              >
                <LazyMcpSettingsTab
                  scope={scope}
                  client={client}
                  servers={mcpServers}
                  onReload={onReloadMcpServers}
                  flatStage={hideSubViewChrome}
                />
              </React.Suspense>
            ) : null}

            {settingsTab === 'models' ? (
              <div className="sudex-codex-flat-page" data-testid="sudex-models-tab-panel">
                {hideSubViewChrome ? (
                  <div className="sudex-codex-page-head">
                    <div className="sudex-codex-page-head-main">
                      <h1 className="sudex-codex-page-title">模型与 API</h1>
                      <p className="sudex-codex-page-desc">
                        配置模型服务商、接口地址与凭据箱密钥，支持一键拉取模型与导入本机 Codex 配置
                      </p>
                    </div>
                    <div className="sudex-codex-page-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Plus size={13} strokeWidth={1.8} />}
                        onClick={() => onStartCreateProvider(providerPresets[0]!)}
                        data-testid="sudex-preset-openai-compat"
                      >
                        {providerPresets[0]!.buttonLabel}
                      </Button>
                      <DropdownMenu
                        side="bottom"
                        align="end"
                        tooltip="一键套用主流官方与兼容中转服务商预设"
                        trigger={
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Sparkles size={13} strokeWidth={1.7} />}
                            data-testid="sudex-provider-presets-menu"
                          >
                            主流服务商预设
                          </Button>
                        }
                        items={providerPresets.slice(1).map((preset) => ({
                          id: `preset:${preset.id}`,
                          label: `${preset.buttonLabel} (${preset.endpoint.replace(/^https?:\/\//, '')})`,
                          onSelect: () => {
                            onStartCreateProvider(preset);
                          },
                        }))}
                      />
                      {client.importCodexConfig ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<Download size={13} strokeWidth={1.7} />}
                          loading={importingCodex}
                          onClick={() => void onImportCodexConfig()}
                          data-testid="sudex-import-codex-btn"
                        >
                          导入本机 Codex 配置
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <div className="sudex-provider-selector-bar" aria-label="模型服务商切换">
                  <div className="sudex-provider-pills">
                    {providers.map((p) => {
                      const isSelected = !isCreatingProvider && selectedSettingsId === p.id;
                      const isReady = p.hasApiKey || p.isLocalLoopback;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          className="sudex-provider-pill"
                          data-active={isSelected ? 'true' : undefined}
                          onClick={() => onSyncSettingsDraftFromProvider(p)}
                        >
                          <span
                            className="sudex-provider-status-dot"
                            data-configured={isReady ? 'true' : 'false'}
                            aria-hidden="true"
                          />
                          <span className="sudex-provider-pill-label">{p.name}</span>
                        </button>
                      );
                    })}
                    {isCreatingProvider ? (
                      <button
                        type="button"
                        className="sudex-provider-pill"
                        data-active="true"
                        onClick={() => {}}
                      >
                        <span
                          className="sudex-provider-status-dot"
                          data-configured="false"
                          aria-hidden="true"
                        />
                        <span className="sudex-provider-pill-label">
                          {formName.trim() || '新增服务商'}
                        </span>
                      </button>
                    ) : null}
                  </div>

                  {!hideSubViewChrome ? (
                    <div className="sudex-provider-preset-row">
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Plus size={13} strokeWidth={1.8} />}
                        onClick={() => onStartCreateProvider(providerPresets[0]!)}
                        data-testid="sudex-preset-openai-compat"
                      >
                        {providerPresets[0]!.buttonLabel}
                      </Button>
                      <DropdownMenu
                        side="bottom"
                        align="start"
                        tooltip="一键套用主流官方与兼容中转服务商预设"
                        trigger={
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Sparkles size={13} strokeWidth={1.7} />}
                            data-testid="sudex-provider-presets-menu"
                          >
                            主流服务商预设
                          </Button>
                        }
                        items={providerPresets.slice(1).map((preset) => ({
                          id: `preset:${preset.id}`,
                          label: `${preset.buttonLabel} (${preset.endpoint.replace(/^https?:\/\//, '')})`,
                          onSelect: () => {
                            onStartCreateProvider(preset);
                          },
                        }))}
                      />
                      {client.importCodexConfig ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<Download size={13} strokeWidth={1.7} />}
                          loading={importingCodex}
                          onClick={() => void onImportCodexConfig()}
                          data-testid="sudex-import-codex-btn"
                        >
                          导入本机 Codex 配置
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="sudex-provider-detail">
                  <Stack gap={4}>
                    {settingsFeedback ? (
                      <div data-testid="sudex-settings-feedback">
                        <Notice
                          tone={settingsFeedback.tone}
                          onDismiss={onClearSettingsFeedback}
                        >
                          {settingsFeedback.text}
                        </Notice>
                      </div>
                    ) : null}

                    <PanelSectionCard
                      title={isCreatingProvider ? '新增自定义服务商' : `配置 ${formName}`}
                      description="支持直接填写 Base URL（如 https://host/v1），API 密钥仅保存在操作系统凭据箱。"
                    >
                      <Stack gap={4}>
                        <div className="sudex-form-two-col">
                          <TextField
                            label="服务商名称"
                            value={formName}
                            onChange={(e) => {
                              onBumpDraftEpoch();
                              onFormNameChange(e.target.value);
                            }}
                            data-testid="sudex-provider-name-input"
                          />

                          <Select
                            label="通信协议"
                            value={formProtocol}
                            onValueChange={(val) => {
                              onBumpDraftEpoch();
                              onFormProtocolChange(val as WireProtocol);
                            }}
                            options={PROTOCOL_OPTIONS}
                          />
                        </div>

                        <Stack gap={2}>
                          <TextField
                            label="Base URL / 接口地址"
                            hint="可直接填写 Base URL（自动按协议补全路径）；公网强制 https://，http:// 仅允许本地回环"
                            value={formEndpoint}
                            onChange={(e) => {
                              onBumpDraftEpoch();
                              onFormEndpointChange(e.target.value);
                            }}
                            data-testid="sudex-provider-endpoint-input"
                          />
                          <div
                            className="sudex-endpoint-preview"
                            data-testid="sudex-resolved-endpoint-preview"
                            data-valid={endpointPreview.ok ? 'true' : 'false'}
                          >
                            {endpointPreview.ok ? (
                              <Text size="small" tone="secondary">
                                实际请求地址：{endpointPreview.requestUrl}
                              </Text>
                            ) : (
                              <Text size="small" tone="muted">
                                地址校验提示：{endpointPreview.error}
                              </Text>
                            )}
                          </div>
                        </Stack>

                        <Stack gap={2}>
                          <Inline justify="between" wrap>
                            <Text size="small" tone="secondary">
                              密钥保管状态
                            </Text>
                            {selectedSavedProvider?.hasApiKey && !formClearKey ? (
                              <Badge tone="positive">密钥已存入系统凭据箱</Badge>
                            ) : endpointPreview.ok && endpointPreview.isLocalLoopback ? (
                              <Badge tone="neutral">本地回环免密钥</Badge>
                            ) : (
                              <Badge tone="neutral">尚未存入密钥</Badge>
                            )}
                          </Inline>

                          <TextField
                            label="API 密钥"
                            type="password"
                            placeholder={
                              selectedSavedProvider?.hasApiKey && !formClearKey
                                ? '留空保存不覆盖原密钥；输入新密钥将更新'
                                : '输入 API Key（本地回环可留空）'
                            }
                            value={formApiKey}
                            onChange={(e) => {
                              onBumpDraftEpoch();
                              onFormApiKeyChange(e.target.value);
                              if (e.target.value.trim()) {
                                onFormClearKeyChange(false);
                              }
                            }}
                            data-testid="sudex-provider-apikey-input"
                          />

                          {selectedSavedProvider?.hasApiKey && !formClearKey ? (
                            <Inline gap={2}>
                              <Button
                                variant="ghost"
                                size="sm"
                                style={{ color: 'var(--sk-danger)' }}
                                onClick={() => {
                                  onFormClearKeyChange(true);
                                  onFormApiKeyChange('');
                                }}
                              >
                                清除已存密钥
                              </Button>
                            </Inline>
                          ) : null}
                        </Stack>

                        <Divider />

                        <Stack gap={3}>
                          <Inline justify="between" wrap>
                            <Text size="label">可用模型列表</Text>
                            {client.fetchProviderModels ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                icon={<Download size={13} strokeWidth={1.7} />}
                                loading={fetchingModels}
                                disabled={!endpointPreview.ok}
                                onClick={() => void onFetchProviderModels()}
                                data-testid="sudex-fetch-models-btn"
                              >
                                拉取模型
                              </Button>
                            ) : null}
                          </Inline>

                          {fetchedModels ? (
                            <div
                              className="sudex-fetched-models-box"
                              data-testid="sudex-fetched-models-panel"
                            >
                              <Stack gap={2}>
                                <Inline justify="between" wrap>
                                  <Text size="small" tone="secondary">
                                    远端返回 {fetchedModels.length} 个模型
                                    {fetchedModelsUrl ? `（${fetchedModelsUrl}）` : ''}
                                  </Text>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={onCloseFetchedModels}
                                  >
                                    收起
                                  </Button>
                                </Inline>
                                <TextField
                                  aria-label="筛选拉取的模型"
                                  leading={<Search size={14} strokeWidth={1.7} />}
                                  placeholder="输入关键词筛选远端模型…"
                                  value={fetchedModelsFilter}
                                  onChange={(e) => onFetchedModelsFilterChange(e.target.value)}
                                  data-testid="sudex-fetched-models-filter"
                                />
                                <div className="sudex-fetched-model-list sk-scroll">
                                  {filteredFetchedModels.length > 0 ? (
                                    filteredFetchedModels.map((m) => {
                                      const selected = formModels.some((x) => x.id === m.id);
                                      return (
                                        <div
                                          key={m.id}
                                          className="sudex-fetched-model-row"
                                          data-testid={`sudex-fetched-model-${m.id}`}
                                        >
                                          <Checkbox
                                            label={
                                              m.label !== m.id ? `${m.label} (${m.id})` : m.id
                                            }
                                            checked={selected}
                                            onCheckedChange={(next) =>
                                              onToggleFetchedModel(m, next === true)
                                            }
                                          />
                                        </div>
                                      );
                                    })
                                  ) : (
                                    <Text size="small" tone="muted">
                                      无匹配模型，可清空筛选词或手动添加。
                                    </Text>
                                  )}
                                </div>
                              </Stack>
                            </div>
                          ) : null}

                          <div className="sudex-model-list">
                            {formModels.map((m) => {
                              const isEditingCap = editingModelCapId === m.id;
                              const explicitCap = formCapabilities?.perModel?.[m.id];
                              const resolvedCap = resolveModelCapabilities(
                                formProtocol,
                                m.id,
                                formCapabilities,
                              );
                              return (
                                <div key={m.id} className="sudex-model-item-block">
                                  <div className="sudex-model-item-row">
                                    <div className="sudex-model-item-meta">
                                      <div className="sudex-model-item-title-row">
                                        <Text size="small">
                                          {formatModelDisplayLabel(m.id, m.label)}
                                        </Text>
                                        <span
                                          className="sudex-model-cap-tags"
                                          data-testid={`sudex-model-cap-tags-${m.id}`}
                                        >
                                          {getModelCapabilityTags(
                                            formProtocol,
                                            m.id,
                                            formCapabilities,
                                          ).map((tag) => (
                                            <span
                                              key={tag.key}
                                              className="sudex-model-cap-tag"
                                              data-tone={tag.tone}
                                            >
                                              {tag.label}
                                            </span>
                                          ))}
                                        </span>
                                        {explicitCap ? (
                                          <Badge tone="accent">已定制</Badge>
                                        ) : null}
                                      </div>
                                      <Text size="xs" mono tone="muted">
                                        {m.id}
                                      </Text>
                                    </div>
                                    <div className="sudex-model-item-actions">
                                      <Tooltip content="定制此模型的上下文窗口、思考与识图能力">
                                        <IconButton
                                          icon={<SlidersHorizontal size={13.5} strokeWidth={1.7} />}
                                          label={`配置模型能力 ${m.id}`}
                                          variant="ghost"
                                          size="sm"
                                          active={isEditingCap}
                                          onClick={() =>
                                            onSetEditingModelCapId((cur) =>
                                              cur === m.id ? null : m.id,
                                            )
                                          }
                                          data-testid={`sudex-model-cap-toggle-${m.id}`}
                                        />
                                      </Tooltip>
                                      <Tooltip content="移除此模型">
                                        <IconButton
                                          icon={<Trash2 size={14} strokeWidth={1.7} />}
                                          label={`移除模型 ${m.id}`}
                                          variant="ghost"
                                          size="sm"
                                          onClick={() => onRemoveModelOption(m.id)}
                                        />
                                      </Tooltip>
                                    </div>
                                  </div>

                                  {isEditingCap ? (
                                    <div
                                      className="sudex-model-cap-editor"
                                      data-testid={`sudex-model-cap-editor-${m.id}`}
                                    >
                                      <div className="sudex-form-two-col">
                                        <Stack gap={2}>
                                          <TextField
                                            label="上下文窗口上限（支持自定义数值）"
                                            placeholder={`留空按模型默认 (${formatContextWindowShort(resolvedCap.contextWindow)})，如 272K 或 131072`}
                                            value={
                                              explicitCap?.contextWindow
                                                ? String(explicitCap.contextWindow)
                                                : ''
                                            }
                                            onChange={(e) => {
                                              const raw = e.target.value;
                                              if (!raw.trim()) {
                                                onUpdatePerModelCapability(m.id, {
                                                  contextWindow: null,
                                                });
                                                return;
                                              }
                                              const parsed = parseCustomContextWindowInput(raw);
                                              if (parsed !== null) {
                                                onUpdatePerModelCapability(m.id, {
                                                  contextWindow: parsed,
                                                });
                                              }
                                            }}
                                            data-testid={`sudex-model-cap-window-input-${m.id}`}
                                          />
                                          <div className="sudex-usage-preset-pills">
                                            {CONTEXT_WINDOW_QUICK_PRESETS.map((preset) => {
                                              const isActive =
                                                preset.value === null
                                                  ? !explicitCap?.contextWindow
                                                  : explicitCap?.contextWindow === preset.value;
                                              return (
                                                <button
                                                  key={preset.label}
                                                  type="button"
                                                  className="sudex-usage-preset-pill"
                                                  data-active={isActive ? 'true' : undefined}
                                                  onClick={() =>
                                                    onUpdatePerModelCapability(m.id, {
                                                      contextWindow: preset.value,
                                                    })
                                                  }
                                                >
                                                  {preset.label}
                                                </button>
                                              );
                                            })}
                                          </div>
                                        </Stack>
                                        <div className="sudex-model-cap-toggles">
                                          <Text size="small" tone="secondary">
                                            模型能力覆盖
                                          </Text>
                                          <Inline gap={3} wrap>
                                            <Checkbox
                                              label="深度思考"
                                              checked={resolvedCap.supportsReasoning}
                                              onCheckedChange={(chk) =>
                                                onUpdatePerModelCapability(m.id, {
                                                  supportsReasoning: chk === true,
                                                })
                                              }
                                            />
                                            <Checkbox
                                              label="视觉识图"
                                              checked={resolvedCap.supportsVision}
                                              onCheckedChange={(chk) =>
                                                onUpdatePerModelCapability(m.id, {
                                                  supportsVision: chk === true,
                                                })
                                              }
                                            />
                                            <Checkbox
                                              label="工具调用"
                                              checked={resolvedCap.supportsTools}
                                              onCheckedChange={(chk) =>
                                                onUpdatePerModelCapability(m.id, {
                                                  supportsTools: chk === true,
                                                })
                                              }
                                            />
                                          </Inline>
                                        </div>
                                      </div>
                                      {explicitCap ? (
                                        <Inline justify="end">
                                          <Button
                                            variant="ghost"
                                            size="xs"
                                            onClick={() => onUpdatePerModelCapability(m.id, null)}
                                          >
                                            恢复自动识别
                                          </Button>
                                        </Inline>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>

                          <div className="sudex-add-model-grid">
                            <TextField
                              label="新增模型 ID"
                              placeholder="如 gpt-5.4-mini"
                              value={newModelId}
                              onChange={(e) => onNewModelIdChange(e.target.value)}
                            />
                            <TextField
                              label="显示名称（可选）"
                              placeholder="如 GPT-5.4 Mini"
                              value={newModelLabel}
                              onChange={(e) => onNewModelLabelChange(e.target.value)}
                            />
                            <div className="sudex-add-model-action">
                              <Button
                                variant="secondary"
                                size="md"
                                icon={<Plus size={13} strokeWidth={1.8} />}
                                disabled={!newModelId.trim()}
                                onClick={onAddModelOption}
                              >
                                添加模型
                              </Button>
                            </div>
                          </div>

                          <Select
                            label="默认模型"
                            value={formDefaultModel}
                            onValueChange={onFormDefaultModelChange}
                            options={formModels.map((m) => ({
                              value: m.id,
                              label: `${m.label} (${m.id})`,
                            }))}
                          />
                        </Stack>

                        <Divider />

                        <div
                          className="sudex-compat-section"
                          data-testid="sudex-provider-compat-section"
                        >
                          <Collapsible
                            flush
                            title={
                              hasNonDefaultCompat(formCapabilities?.compat)
                                ? '高级网关兼容与请求控制 · 已自定义'
                                : '高级网关兼容与请求控制（中转站 / 私有化部署可选）'
                            }
                            open={compatSectionOpen}
                            onOpenChange={onCompatSectionOpenChange}
                          >
                            <Stack gap={3}>
                              <Text size="small" tone="muted">
                                适配第三方 OpenAI 兼容网关、OneAPI / NewAPI 中转及国产大模型在角色名、最大输出字段与深度思考开关上的协议差异。
                              </Text>

                              <div className="sudex-form-two-col">
                                <Select
                                  label="系统指令角色 (Role)"
                                  value={
                                    formCapabilities?.compat?.supportsDeveloperRole === true
                                      ? 'developer'
                                      : formCapabilities?.compat?.supportsDeveloperRole ===
                                          false
                                        ? 'system'
                                        : 'auto'
                                  }
                                  onValueChange={(val) => {
                                    onUpdateFormCompat((cur) => ({
                                      ...cur,
                                      supportsDeveloperRole:
                                        val === 'developer'
                                          ? true
                                          : val === 'system'
                                            ? false
                                            : null,
                                    }));
                                  }}
                                  options={[
                                    {
                                      value: 'auto',
                                      label: '自动（官方 OpenAI 用 developer，其余 system）',
                                    },
                                    {
                                      value: 'system',
                                      label: '强制 system（兼容 DeepSeek / 中转网关）',
                                    },
                                    {
                                      value: 'developer',
                                      label: '允许 developer',
                                    },
                                  ]}
                                />

                                <Select
                                  label="输出上限字段名"
                                  value={formCapabilities?.compat?.maxTokensField ?? 'auto'}
                                  onValueChange={(val) => {
                                    onUpdateFormCompat((cur) => ({
                                      ...cur,
                                      maxTokensField: val as MaxTokensFieldMode,
                                    }));
                                  }}
                                  options={[
                                    { value: 'auto', label: '自动协商' },
                                    {
                                      value: 'maxTokens',
                                      label: 'max_tokens（通用兼容网关）',
                                    },
                                    {
                                      value: 'maxCompletionTokens',
                                      label: 'max_completion_tokens（OpenAI 推理）',
                                    },
                                  ]}
                                />

                                <Select
                                  label="深度思考参数格式"
                                  value={formCapabilities?.compat?.thinkingFormat ?? 'auto'}
                                  onValueChange={(val) => {
                                    onUpdateFormCompat((cur) => ({
                                      ...cur,
                                      thinkingFormat: val as ThinkingWireFormat,
                                    }));
                                  }}
                                  options={[
                                    { value: 'auto', label: '自动按协议与模型识别' },
                                    {
                                      value: 'openAiReasoningEffort',
                                      label: 'OpenAI reasoning_effort 档位',
                                    },
                                    {
                                      value: 'deepSeekThinking',
                                      label: 'DeepSeek thinking 显式开关 (enabled/disabled)',
                                    },
                                  ]}
                                />

                                <TextField
                                  label="单次最大输出 Token（可选）"
                                  placeholder="留空按模型默认，如 8192 或 16384"
                                  value={
                                    formCapabilities?.compat?.maxOutputTokens
                                      ? String(formCapabilities.compat.maxOutputTokens)
                                      : ''
                                  }
                                  onChange={(e) => {
                                    const cleaned = e.target.value.replace(/[^\d]/g, '');
                                    const num = cleaned ? Number(cleaned) : null;
                                    onUpdateFormCompat((cur) => ({
                                      ...cur,
                                      maxOutputTokens:
                                        num && Number.isFinite(num) && num > 0
                                          ? Math.min(1_048_576, num)
                                          : null,
                                    }));
                                  }}
                                  data-testid="sudex-compat-max-output-tokens"
                                />
                              </div>

                              <div className="sudex-form-two-col">
                                <TextField
                                  label="思考档位字段映射（可选）"
                                  hint="部分网关将极高/高档映射为自定义词，格式如 xhigh=max, high=high"
                                  placeholder="如 xhigh=max"
                                  value={effortWireMapDraft}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    onEffortWireMapDraftChange(raw);
                                    onUpdateFormCompat((cur) => ({
                                      ...cur,
                                      effortWireMap: parseEffortWireMapInput(raw),
                                    }));
                                  }}
                                  data-testid="sudex-compat-effort-map"
                                />

                                <TextField
                                  label="参考计费倍率（可选）"
                                  hint="按官方参考单价乘以中转分组倍率估算开销，留空默认 1.0x"
                                  placeholder="如 0.5 或 1.5"
                                  value={
                                    formCapabilities?.compat?.costMultiplier != null
                                      ? String(formCapabilities.compat.costMultiplier)
                                      : ''
                                  }
                                  onChange={(e) => {
                                    const cleaned = e.target.value.replace(/[^\d.]/g, '');
                                    const num = cleaned ? Number(cleaned) : null;
                                    onUpdateFormCompat((cur) => ({
                                      ...cur,
                                      costMultiplier:
                                        num !== null && Number.isFinite(num) && num >= 0
                                          ? Math.min(100, num)
                                          : null,
                                    }));
                                  }}
                                  data-testid="sudex-compat-cost-multiplier"
                                />
                              </div>
                            </Stack>
                          </Collapsible>
                        </div>

                        <div className="sudex-settings-action-footer">
                          <Inline justify="between" wrap>
                            <Inline gap={2} wrap>
                              <Button
                                variant="primary"
                                size="sm"
                                icon={<Save size={13} strokeWidth={1.7} />}
                                loading={savingProvider}
                                onClick={() => void onSaveProvider()}
                                data-testid="sudex-save-provider-btn"
                              >
                                保存配置
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                icon={<RefreshCw size={13} strokeWidth={1.7} />}
                                loading={testingProvider}
                                onClick={() => void onTestProvider()}
                                data-testid="sudex-test-provider-btn"
                              >
                                测试连接
                              </Button>
                            </Inline>
                            {isCreatingProvider && providers.length > 0 ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => onSyncSettingsDraftFromProvider(providers[0]!)}
                              >
                                取消
                              </Button>
                            ) : !isCreatingProvider && providers.length > 1 ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                icon={<Trash2 size={13} strokeWidth={1.7} />}
                                onClick={() => void onDeleteCurrentProvider()}
                              >
                                删除服务商
                              </Button>
                            ) : null}
                          </Inline>
                        </div>
                      </Stack>
                    </PanelSectionCard>
                  </Stack>
                </div>
              </div>
            ) : null}
          </Stack>
        </div>
      </div>
    </div>
  );
}
