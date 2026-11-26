import React from 'react';
import { Copy, Download, Layers, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import {
  Badge,
  Button,
  Checkbox,
  Divider,
  EmptyState,
  IconButton,
  Inline,
  Notice,
  Select,
  Stack,
  Text,
  TextArea,
  TextField,
  Toggle,
  Tooltip,
  useToast,
} from '@sukit/primitives';
import { sanitizeUrlForDisplay } from './endpointPreview.ts';
import type {
  McpApprovalPolicy,
  McpServerProfile,
  McpTransportKind,
  NoticeTone,
  PromptPreset,
  PromptsOverview,
  SkillsOverview,
  SuDexClient,
} from './types.ts';

function SectionCard({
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

const MCP_TRANSPORT_OPTIONS: ReadonlyArray<{ value: McpTransportKind; label: string }> = [
  { value: 'stdio', label: 'Stdio 本地子进程' },
  { value: 'streamableHttp', label: 'Streamable HTTP 远端服务' },
];

const MCP_APPROVAL_OPTIONS: ReadonlyArray<{ value: McpApprovalPolicy; label: string }> = [
  { value: 'alwaysAsk', label: '每次调用确认（默认推荐）' },
  { value: 'readOnlyHintAuto', label: '仅只读且非破坏性注解免确认' },
];

function parseEnvLines(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1);
    if (key) {
      out[key] = val;
    }
  }
  return out;
}

function formatEnvLines(env?: Record<string, string>): string {
  if (!env) return '';
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function parseArgsLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function SkillsSettingsTab({
  client,
  overview,
  loading,
  onReload,
  onOverviewChange,
}: {
  client: SuDexClient;
  overview: SkillsOverview | null;
  loading: boolean;
  onReload: () => Promise<void>;
  onOverviewChange: (next: SkillsOverview) => void;
}) {
  const { toast } = useToast();
  const [togglingId, setTogglingId] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<{ tone: NoticeTone; text: string } | null>(null);

  const handleToggleSkill = React.useCallback(
    async (skillId: string, enabled: boolean) => {
      if (!client.setSkillEnabled) return;
      setTogglingId(skillId);
      setFeedback(null);
      try {
        const next = await client.setSkillEnabled(skillId, enabled);
        onOverviewChange(next);
        toast(enabled ? '已启用 Skill' : '已禁用 Skill', { tone: 'neutral' });
      } catch (err) {
        setFeedback({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setTogglingId(null);
      }
    },
    [client, onOverviewChange, toast],
  );

  const handleRefresh = React.useCallback(async () => {
    setFeedback(null);
    try {
      await onReload();
      toast('已刷新 Skills 与项目规则', { tone: 'neutral' });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [onReload, toast]);

  const skills = overview?.skills ?? [];
  const rules = overview?.projectRules ?? [];
  const enabledCount = skills.filter((s) => s.enabled).length;

  return (
    <div className="sudex-ext-tab" data-testid="sudex-skills-tab-panel">
      <Stack gap={4}>
        {feedback ? (
          <div data-testid="sudex-skills-feedback">
            <Notice tone={feedback.tone} onDismiss={() => setFeedback(null)}>
              {feedback.text}
            </Notice>
          </div>
        ) : null}

        <SectionCard
          title="工作区规则与 Skills 扫描"
          description="仅扫描 1 层子目录中的 SKILL.md；启用后模型仅看到紧凑索引，按需通过只读工具 skill_read 读取正文。"
        >
          <Stack gap={3}>
            <Inline justify="between" wrap>
              <Inline gap={2} wrap>
                <Badge tone={enabledCount > 0 ? 'positive' : 'neutral'}>
                  {`已启用 ${enabledCount} / ${skills.length}`}
                </Badge>
                {overview?.workspaceRoot ? (
                  <Text size="small" tone="secondary">
                    工作区：{overview.workspaceRoot}
                  </Text>
                ) : (
                  <Text size="small" tone="muted">
                    未绑定本地工作区（仅扫描全局 Skills）
                  </Text>
                )}
              </Inline>
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw size={13} strokeWidth={1.7} />}
                loading={loading}
                onClick={() => void handleRefresh()}
                data-testid="sudex-skills-refresh-btn"
              >
                刷新扫描
              </Button>
            </Inline>

            <div data-testid="sudex-project-rules-bar">
              <Stack gap={2}>
                <Text size="small" tone="secondary">
                  项目规则文件（自动只读注入系统提示词，上限 16 KiB）
                </Text>
                {rules.length > 0 ? (
                  <Inline gap={2} wrap>
                    {rules.map((rule) => (
                      <Tooltip key={rule.path} content={rule.path}>
                        <span className="sudex-ext-rule-chip">
                          <Badge tone="accent">
                            {`${rule.filename} · ${rule.charCount} 字`}
                          </Badge>
                        </span>
                      </Tooltip>
                    ))}
                  </Inline>
                ) : (
                  <Text size="small" tone="muted">
                    当前工作区根目录未检测到 AGENTS.md 或 CLAUDE.md
                  </Text>
                )}
              </Stack>
            </div>
          </Stack>
        </SectionCard>

        <Divider />

        {skills.length > 0 ? (
          <Stack gap={2}>
            {skills.map((skill) => (
              <div
                key={skill.id}
                className="sudex-ext-card"
                data-testid={`sudex-skill-row-${skill.id}`}
              >
                <div className="sudex-ext-card-top">
                  <div className="sudex-ext-card-main">
                    <Inline gap={2} wrap>
                      <Text size="label">{skill.name}</Text>
                      <Badge tone={skill.scope === 'project' ? 'accent' : 'neutral'}>
                        {skill.scope === 'project' ? '项目' : '全局'}
                      </Badge>
                      <Text size="small" tone="muted">
                        {skill.sourceLabel}
                      </Text>
                    </Inline>
                    <Text size="small" tone="secondary">
                      {skill.description || '按需调用 skill_read 查看完整指引'}
                    </Text>
                    <Tooltip content={skill.skillFilePath}>
                      <span className="sudex-ext-path-text" title={skill.skillFilePath}>
                        {skill.skillFilePath}
                      </span>
                    </Tooltip>
                  </div>
                  <div className="sudex-ext-card-control">
                    <Toggle
                      aria-label={`启用 ${skill.name}`}
                      checked={skill.enabled}
                      disabled={togglingId === skill.id}
                      onChange={(checked) => void handleToggleSkill(skill.id, checked)}
                    />
                  </div>
                </div>
              </div>
            ))}
          </Stack>
        ) : (
          <EmptyState
            icon={<Layers size={18} strokeWidth={1.7} />}
            title="未扫描到可用 Skills"
            description="在工作区 .agents/skills、.codex/skills、skills 或用户全局目录放入 <skill>/SKILL.md 后点击刷新扫描。"
          />
        )}
      </Stack>
    </div>
  );
}

export function PromptsSettingsTab({
  client,
  overview,
  onOverviewChange,
}: {
  client: SuDexClient;
  overview: PromptsOverview | null;
  onOverviewChange: (next: PromptsOverview) => void;
}) {
  const { toast } = useToast();
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [content, setContent] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<{ tone: NoticeTone; text: string } | null>(null);

  const presets = overview?.presets ?? [];
  const activeId = overview?.activePresetId ?? null;
  const projectRules = overview?.projectRules ?? [];

  const resetForm = React.useCallback(() => {
    setEditingId(null);
    setName('');
    setDescription('');
    setContent('');
  }, []);

  const handleEditPreset = React.useCallback((preset: PromptPreset) => {
    setEditingId(preset.id);
    setName(preset.name);
    setDescription(preset.description);
    setContent(preset.content);
    setFeedback(null);
  }, []);

  const handleDuplicateBuiltin = React.useCallback((preset: PromptPreset) => {
    setEditingId(null);
    setName(`${preset.name}（副本）`);
    setDescription(preset.description);
    setContent(preset.content);
    setFeedback({ tone: 'info', text: '已载入内置预设副本，修改后点击保存即可创建自定义预设' });
  }, []);

  const handleActivate = React.useCallback(
    async (presetId: string | null) => {
      if (!client.setActivePromptPreset) return;
      setBusyId(presetId ?? '__none__');
      setFeedback(null);
      try {
        const next = await client.setActivePromptPreset(presetId);
        onOverviewChange(next);
        toast(presetId ? '已切换系统提示词预设' : '已切回不附加系统提示词预设', {
          tone: 'positive',
        });
      } catch (err) {
        setFeedback({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setBusyId(null);
      }
    },
    [client, onOverviewChange, toast],
  );

  const handleSave = React.useCallback(async () => {
    if (!client.savePromptPreset) return;
    setSaving(true);
    setFeedback(null);
    try {
      const next = await client.savePromptPreset({
        id: editingId,
        name,
        description,
        content,
      });
      onOverviewChange(next);
      resetForm();
      setFeedback({ tone: 'positive', text: '已保存自定义系统提示词预设' });
      toast('已保存提示词预设', { tone: 'positive' });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  }, [client, content, description, editingId, name, onOverviewChange, resetForm, toast]);

  const handleDelete = React.useCallback(
    async (presetId: string) => {
      if (!client.deletePromptPreset) return;
      setBusyId(presetId);
      setFeedback(null);
      try {
        const next = await client.deletePromptPreset(presetId);
        onOverviewChange(next);
        if (editingId === presetId) {
          resetForm();
        }
        toast('已删除自定义预设', { tone: 'neutral' });
      } catch (err) {
        setFeedback({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setBusyId(null);
      }
    },
    [client, editingId, onOverviewChange, resetForm, toast],
  );

  return (
    <div className="sudex-ext-tab" data-testid="sudex-prompts-tab-panel">
      <Stack gap={4}>
        {feedback ? (
          <div data-testid="sudex-prompts-feedback">
            <Notice tone={feedback.tone} onDismiss={() => setFeedback(null)}>
              {feedback.text}
            </Notice>
          </div>
        ) : null}

        <SectionCard
          title="当前系统提示词预设"
          description="每次对话编译请求时，将按顺序合并：宿主基础指令 → 当前激活预设 → 工作区 AGENTS.md/CLAUDE.md → 已启用 Skills 索引 → 已启用 MCP 说明。"
        >
          <Stack gap={3}>
            <Inline justify="between" wrap>
              <Inline gap={2} wrap>
                <Badge tone={activeId ? 'positive' : 'neutral'}>
                  {activeId
                    ? `已激活：${presets.find((p) => p.id === activeId)?.name ?? activeId}`
                    : '未附加预设'}
                </Badge>
                {projectRules.map((r) => (
                  <Badge key={r.path} tone="accent">{`规则 ${r.filename}`}</Badge>
                ))}
              </Inline>
              <Button
                variant={activeId === null ? 'secondary' : 'ghost'}
                size="sm"
                disabled={activeId === null || busyId === '__none__'}
                onClick={() => void handleActivate(null)}
                data-testid="sudex-prompt-clear-active-btn"
              >
                不附加预设
              </Button>
            </Inline>

            <Stack gap={2}>
              {presets.map((preset) => {
                const isActive = activeId === preset.id;
                return (
                  <div
                    key={preset.id}
                    className="sudex-ext-card"
                    data-active={isActive ? 'true' : undefined}
                    data-testid={`sudex-prompt-row-${preset.id}`}
                  >
                    <div className="sudex-ext-card-top">
                      <div className="sudex-ext-card-main">
                        <Inline gap={2} wrap>
                          <Text size="label">{preset.name}</Text>
                          {preset.isBuiltin ? (
                            <Badge tone="neutral">内置</Badge>
                          ) : (
                            <Badge tone="accent">自定义</Badge>
                          )}
                          {isActive ? <Badge tone="positive">使用中</Badge> : null}
                        </Inline>
                        {preset.description ? (
                          <Text size="small" tone="secondary">
                            {preset.description}
                          </Text>
                        ) : null}
                        <Text size="small" tone="muted">
                          {preset.content.length > 120
                            ? `${preset.content.slice(0, 120)}…`
                            : preset.content}
                        </Text>
                      </div>
                      <Inline gap={1} wrap>
                        <Button
                          variant={isActive ? 'secondary' : 'primary'}
                          size="sm"
                          disabled={isActive || busyId === preset.id}
                          onClick={() => void handleActivate(preset.id)}
                          data-testid={`sudex-prompt-activate-${preset.id}`}
                        >
                          {isActive ? '已选中' : '启用'}
                        </Button>
                        {preset.isBuiltin ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={<Copy size={13} strokeWidth={1.7} />}
                            onClick={() => handleDuplicateBuiltin(preset)}
                          >
                            复制
                          </Button>
                        ) : (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleEditPreset(preset)}
                              data-testid={`sudex-prompt-edit-${preset.id}`}
                            >
                              编辑
                            </Button>
                            <Tooltip content="删除此自定义预设">
                              <IconButton
                                icon={<Trash2 size={14} strokeWidth={1.7} />}
                                label={`删除预设 ${preset.name}`}
                                variant="ghost"
                                size="sm"
                                disabled={busyId === preset.id}
                                onClick={() => void handleDelete(preset.id)}
                                data-testid={`sudex-prompt-delete-${preset.id}`}
                              />
                            </Tooltip>
                          </>
                        )}
                      </Inline>
                    </div>
                  </div>
                );
              })}
            </Stack>
          </Stack>
        </SectionCard>

        <Divider />

        <SectionCard
          title={editingId ? '编辑自定义提示词预设' : '新建自定义提示词预设'}
          description="自定义预设保存在本地 extensions-v1.json 中，随时可切换或删除。"
        >
          <Stack gap={3}>
            <div className="sudex-form-two-col">
              <TextField
                label="预设名称"
                placeholder="例如：网格算法审阅助手"
                value={name}
                onChange={(e) => setName(e.target.value)}
                data-testid="sudex-prompt-name-input"
              />
              <TextField
                label="简短说明（可选）"
                placeholder="一句话说明适用场景"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                data-testid="sudex-prompt-desc-input"
              />
            </div>
            <TextArea
              label="提示词正文"
              rows={4}
              placeholder="输入要附加到系统提示词中的角色、约束与输出格式要求…"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              data-testid="sudex-prompt-content-input"
            />
            <Inline gap={2} wrap>
              <Button
                variant="primary"
                size="sm"
                icon={<Save size={13} strokeWidth={1.7} />}
                loading={saving}
                disabled={!name.trim() || !content.trim()}
                onClick={() => void handleSave()}
                data-testid="sudex-prompt-save-btn"
              >
                {editingId ? '更新预设' : '创建预设'}
              </Button>
              {editingId ? (
                <Button variant="ghost" size="sm" onClick={resetForm}>
                  取消编辑
                </Button>
              ) : null}
            </Inline>
          </Stack>
        </SectionCard>
      </Stack>
    </div>
  );
}

export function McpSettingsTab({
  client,
  servers,
  onReload,
}: {
  client: SuDexClient;
  servers: McpServerProfile[];
  onReload: () => Promise<McpServerProfile[]>;
}) {
  const { toast } = useToast();
  const initialServer = servers[0] ?? null;
  const [selectedId, setSelectedId] = React.useState<string | null>(initialServer?.id ?? null);
  const [isCreating, setIsCreating] = React.useState<boolean>(initialServer === null);
  const [name, setName] = React.useState(initialServer?.name ?? '');
  const [transport, setTransport] = React.useState<McpTransportKind>(
    initialServer?.transport ?? 'stdio',
  );
  const [enabled, setEnabled] = React.useState(initialServer?.enabled ?? false);
  const [command, setCommand] = React.useState(initialServer?.command ?? '');
  const [argsText, setArgsText] = React.useState(initialServer ? initialServer.args.join('\n') : '');
  const [envText, setEnvText] = React.useState(
    initialServer ? formatEnvLines(initialServer.env) : '',
  );
  const [endpoint, setEndpoint] = React.useState(initialServer?.endpoint ?? '');
  const [authToken, setAuthToken] = React.useState('');
  const [clearAuthToken, setClearAuthToken] = React.useState(false);
  const [approvalPolicy, setApprovalPolicy] = React.useState<McpApprovalPolicy>(
    initialServer?.approvalPolicy ?? 'alwaysAsk',
  );
  const [disabledTools, setDisabledTools] = React.useState<string[]>(
    initialServer ? [...initialServer.disabledTools] : [],
  );
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [togglingTool, setTogglingTool] = React.useState<string | null>(null);
  const togglingToolRef = React.useRef(false);
  const hasAutoSelectedRef = React.useRef<boolean>(initialServer !== null);
  const userDraftDirtyRef = React.useRef<boolean>(false);
  const [feedback, setFeedback] = React.useState<{ tone: NoticeTone; text: string } | null>(null);

  const populateDraftFromServer = React.useCallback(
    (srv: McpServerProfile, clearFeedback: boolean) => {
      hasAutoSelectedRef.current = true;
      userDraftDirtyRef.current = false;
      setIsCreating(false);
      setSelectedId(srv.id);
      setName(srv.name);
      setTransport(srv.transport);
      setEnabled(srv.enabled);
      setCommand(srv.command ?? '');
      setArgsText(srv.args.join('\n'));
      setEnvText(formatEnvLines(srv.env));
      setEndpoint(srv.endpoint ?? '');
      setAuthToken('');
      setClearAuthToken(false);
      setApprovalPolicy(srv.approvalPolicy);
      setDisabledTools([...srv.disabledTools]);
      if (clearFeedback) {
        setFeedback(null);
      }
    },
    [],
  );

  React.useEffect(() => {
    if (!hasAutoSelectedRef.current && servers.length > 0) {
      hasAutoSelectedRef.current = true;
      if (!userDraftDirtyRef.current) {
        populateDraftFromServer(servers[0]!, false);
      }
      return;
    }
    if (!isCreating && selectedId && !servers.some((s) => s.id === selectedId)) {
      if (servers.length > 0) {
        populateDraftFromServer(servers[0]!, false);
      } else {
        setIsCreating(true);
        setSelectedId(null);
        userDraftDirtyRef.current = false;
      }
    }
  }, [isCreating, populateDraftFromServer, selectedId, servers]);

  const selectedServer = React.useMemo(
    () => (!isCreating && selectedId ? servers.find((s) => s.id === selectedId) ?? null : null),
    [isCreating, selectedId, servers],
  );

  const handleStartNew = React.useCallback(() => {
    hasAutoSelectedRef.current = true;
    userDraftDirtyRef.current = true;
    setIsCreating(true);
    setSelectedId(null);
    setName('');
    setTransport('stdio');
    setEnabled(false);
    setCommand('');
    setArgsText('');
    setEnvText('');
    setEndpoint('');
    setAuthToken('');
    setClearAuthToken(false);
    setApprovalPolicy('alwaysAsk');
    setDisabledTools([]);
    setFeedback(null);
  }, []);

  const handleSave = React.useCallback(async () => {
    if (!client.saveMcpServer) return;
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await client.saveMcpServer({
        id: isCreating ? null : selectedId,
        name,
        transport,
        enabled,
        command: transport === 'stdio' ? command : null,
        args: transport === 'stdio' ? parseArgsLines(argsText) : [],
        env: transport === 'stdio' ? parseEnvLines(envText) : {},
        endpoint: transport === 'streamableHttp' ? endpoint : null,
        authToken:
          transport === 'streamableHttp' && authToken.trim() ? authToken.trim() : null,
        clearAuthToken: transport === 'streamableHttp' ? clearAuthToken : false,
        approvalPolicy,
        disabledTools,
      });
      await onReload();
      populateDraftFromServer(saved, false);
      setFeedback({ tone: 'positive', text: `已保存 MCP Server「${saved.name}」` });
      toast(`已保存 MCP Server ${saved.name}`, { tone: 'positive' });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  }, [
    approvalPolicy,
    argsText,
    authToken,
    clearAuthToken,
    client,
    command,
    disabledTools,
    enabled,
    endpoint,
    envText,
    isCreating,
    name,
    onReload,
    populateDraftFromServer,
    selectedId,
    toast,
    transport,
  ]);

  const handleTest = React.useCallback(async () => {
    if (!client.testMcpServer || !selectedId || isCreating) return;
    setTesting(true);
    setFeedback(null);
    try {
      const res = await client.testMcpServer(selectedId);
      await onReload();
      setFeedback({
        tone: res.ok ? 'positive' : 'danger',
        text: res.message,
      });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }, [client, isCreating, onReload, selectedId]);

  const handleDelete = React.useCallback(async () => {
    if (!client.deleteMcpServer || !selectedId || isCreating) return;
    setFeedback(null);
    try {
      await client.deleteMcpServer(selectedId);
      const fresh = await onReload();
      if (fresh.length > 0) {
        populateDraftFromServer(fresh[0]!, false);
      } else {
        handleStartNew();
      }
      toast('已删除 MCP Server', { tone: 'neutral' });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [client, handleStartNew, isCreating, onReload, populateDraftFromServer, selectedId, toast]);

  const handleImportCodexMcp = React.useCallback(async () => {
    if (!client.importCodexMcp) return;
    setImporting(true);
    setFeedback(null);
    try {
      const res = await client.importCodexMcp();
      const fresh = await onReload();
      const firstImported = res.importedServerIds[0]
        ? fresh.find((s) => s.id === res.importedServerIds[0])
        : null;
      if (firstImported) {
        populateDraftFromServer(firstImported, false);
      }
      setFeedback({ tone: 'positive', text: res.message });
      toast(`已导入 ${res.importedCount} 个 Codex MCP（默认禁用）`, { tone: 'positive' });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImporting(false);
    }
  }, [client, onReload, populateDraftFromServer, toast]);

  const handleToggleToolDisabled = React.useCallback(
    async (toolName: string, enableTool: boolean) => {
      if (!selectedServer || !client.saveMcpServer || togglingToolRef.current) return;
      const prevDisabled = disabledTools;
      const nextDisabled = enableTool
        ? prevDisabled.filter((t) => t !== toolName)
        : prevDisabled.includes(toolName)
          ? prevDisabled
          : [...prevDisabled, toolName];
      togglingToolRef.current = true;
      setTogglingTool(toolName);
      setDisabledTools(nextDisabled);
      try {
        const saved = await client.saveMcpServer({
          id: selectedServer.id,
          name: selectedServer.name,
          transport: selectedServer.transport,
          enabled: selectedServer.enabled,
          command: selectedServer.command,
          args: selectedServer.args,
          env: selectedServer.env ?? {},
          endpoint: selectedServer.endpoint,
          authToken: null,
          clearAuthToken: false,
          approvalPolicy: selectedServer.approvalPolicy,
          disabledTools: nextDisabled,
        });
        await onReload();
        setDisabledTools([...saved.disabledTools]);
      } catch (err) {
        setDisabledTools(prevDisabled);
        setFeedback({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        togglingToolRef.current = false;
        setTogglingTool(null);
      }
    },
    [client, disabledTools, onReload, selectedServer],
  );

  return (
    <div className="sudex-ext-tab" data-testid="sudex-mcp-tab-panel">
      <Stack gap={4}>
        <Inline justify="between" wrap>
          <Inline gap={2} wrap>
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus size={13} strokeWidth={1.8} />}
              onClick={handleStartNew}
              data-testid="sudex-mcp-new-btn"
            >
              新增 MCP Server
            </Button>
            {client.importCodexMcp ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<Download size={13} strokeWidth={1.7} />}
                loading={importing}
                onClick={() => void handleImportCodexMcp()}
                data-testid="sudex-mcp-import-codex-btn"
              >
                从本机 Codex 导入（默认禁用）
              </Button>
            ) : null}
          </Inline>
          <Text size="small" tone="muted">
            仅信任用户显式启用的 MCP；WorkspaceAuto 绝不跳过外部 MCP 审批
          </Text>
        </Inline>

        {feedback ? (
          <div data-testid="sudex-mcp-feedback">
            <Notice tone={feedback.tone} onDismiss={() => setFeedback(null)}>
              {feedback.text}
            </Notice>
          </div>
        ) : null}

        {servers.length > 0 ? (
          <Stack gap={2}>
            {servers.map((srv) => {
              const isSelected = !isCreating && selectedId === srv.id;
              return (
                <div
                  key={srv.id}
                  className="sudex-ext-card"
                  data-active={isSelected ? 'true' : undefined}
                  data-testid={`sudex-mcp-server-row-${srv.id}`}
                >
                  <div className="sudex-ext-card-top">
                    <div className="sudex-ext-card-main">
                      <Inline gap={2} wrap>
                        <Text size="label">{srv.name}</Text>
                        <Badge tone={srv.enabled ? 'positive' : 'neutral'}>
                          {srv.enabled ? '已启用' : '已禁用'}
                        </Badge>
                        <Badge tone="neutral">
                          {srv.transport === 'stdio' ? 'Stdio' : 'HTTP'}
                        </Badge>
                        {srv.cachedTools.length > 0 ? (
                          <Badge tone="accent">{`${srv.cachedTools.length} 个工具`}</Badge>
                        ) : null}
                      </Inline>
                      <Text size="small" tone="muted">
                        {srv.transport === 'stdio'
                          ? `${srv.command ?? ''} ${srv.args.join(' ')}`.trim()
                          : srv.endpoint
                            ? sanitizeUrlForDisplay(srv.endpoint)
                            : ''}
                      </Text>
                    </div>
                    <Button
                      variant={isSelected ? 'secondary' : 'ghost'}
                      size="sm"
                      onClick={() => populateDraftFromServer(srv, true)}
                    >
                      {isSelected ? '编辑中' : '配置'}
                    </Button>
                  </div>
                </div>
              );
            })}
          </Stack>
        ) : null}

        {servers.length > 0 ? <Divider /> : null}

        <SectionCard
          title={isCreating ? '新增外部 MCP Server' : `配置 MCP · ${name || selectedId}`}
          description="支持 Stdio 本地子进程与 Streamable HTTP（公网强制 https://）；Bearer 密钥仅存入系统凭据箱，不落盘 JSON。"
        >
          <Stack gap={3}>
            <div className="sudex-form-two-col">
              <TextField
                label="Server 名称"
                placeholder="例如：内部文档检索 MCP"
                value={name}
                onChange={(e) => {
                  userDraftDirtyRef.current = true;
                  setName(e.target.value);
                }}
                data-testid="sudex-mcp-name-input"
              />

              <Select
                label="传输方式"
                value={transport}
                onValueChange={(v) => {
                  userDraftDirtyRef.current = true;
                  setTransport(v as McpTransportKind);
                }}
                options={MCP_TRANSPORT_OPTIONS}
              />
            </div>

            <Toggle
              label="启用该 MCP Server（关闭时不会暴露其工具，也不会常驻子进程）"
              checked={enabled}
              onChange={(v) => {
                userDraftDirtyRef.current = true;
                setEnabled(v);
              }}
            />

            <Select
              label="调用审批策略"
              value={approvalPolicy}
              onValueChange={(v) => {
                userDraftDirtyRef.current = true;
                setApprovalPolicy(v as McpApprovalPolicy);
              }}
              options={MCP_APPROVAL_OPTIONS}
            />

            {transport === 'stdio' ? (
              <Stack gap={3}>
                <TextField
                  label="启动命令 (command)"
                  placeholder="例如：node 或 npx 或 uvx"
                  value={command}
                  onChange={(e) => {
                    userDraftDirtyRef.current = true;
                    setCommand(e.target.value);
                  }}
                  data-testid="sudex-mcp-command-input"
                />
                <TextArea
                  label="启动参数（每行一个参数，可选）"
                  rows={3}
                  placeholder={'-y\n@modelcontextprotocol/server-memory'}
                  value={argsText}
                  onChange={(e) => {
                    userDraftDirtyRef.current = true;
                    setArgsText(e.target.value);
                  }}
                  data-testid="sudex-mcp-args-input"
                />
                <TextArea
                  label="非敏感环境变量（每行 KEY=VALUE，切勿填写密钥）"
                  rows={2}
                  placeholder="NODE_ENV=production"
                  value={envText}
                  onChange={(e) => {
                    userDraftDirtyRef.current = true;
                    setEnvText(e.target.value);
                  }}
                  data-testid="sudex-mcp-env-input"
                />
              </Stack>
            ) : (
              <Stack gap={3}>
                <TextField
                  label="Streamable HTTP 地址 (endpoint)"
                  hint="公网强制 https://；http:// 仅允许 localhost / 127.0.0.1 / [::1]"
                  placeholder="https://mcp.example.com/mcp"
                  value={endpoint}
                  onChange={(e) => {
                    userDraftDirtyRef.current = true;
                    setEndpoint(e.target.value);
                  }}
                  data-testid="sudex-mcp-endpoint-input"
                />
                <Inline justify="between" wrap>
                  <Text size="small" tone="secondary">
                    Bearer 认证密钥状态
                  </Text>
                  {selectedServer?.hasAuthToken && !clearAuthToken ? (
                    <Badge tone="positive">密钥已存入系统凭据箱</Badge>
                  ) : (
                    <Badge tone="neutral">未配置 Bearer 密钥</Badge>
                  )}
                </Inline>
                <TextField
                  label="Bearer Token（可选，仅存凭据箱）"
                  type="password"
                  placeholder={
                    selectedServer?.hasAuthToken && !clearAuthToken
                      ? '留空保存不覆盖原密钥；输入新值将更新'
                      : '输入 HTTP Bearer Token（可选）'
                  }
                  value={authToken}
                  onChange={(e) => {
                    userDraftDirtyRef.current = true;
                    setAuthToken(e.target.value);
                    if (e.target.value.trim()) setClearAuthToken(false);
                  }}
                  data-testid="sudex-mcp-token-input"
                />
                {selectedServer?.hasAuthToken && !clearAuthToken ? (
                  <Inline gap={2}>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => {
                        setClearAuthToken(true);
                        setAuthToken('');
                      }}
                    >
                      清除已存 Bearer 密钥
                    </Button>
                  </Inline>
                ) : null}
              </Stack>
            )}

            <Inline justify="between" wrap>
              <Inline gap={2} wrap>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Save size={13} strokeWidth={1.7} />}
                  loading={saving}
                  disabled={!name.trim()}
                  onClick={() => void handleSave()}
                  data-testid="sudex-mcp-save-btn"
                >
                  保存
                </Button>
                {!isCreating && selectedId ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<RefreshCw size={13} strokeWidth={1.7} />}
                    loading={testing}
                    onClick={() => void handleTest()}
                    data-testid="sudex-mcp-test-btn"
                  >
                    测试并拉取工具
                  </Button>
                ) : null}
              </Inline>
              {!isCreating && selectedId ? (
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Trash2 size={13} strokeWidth={1.7} />}
                  onClick={() => void handleDelete()}
                  data-testid="sudex-mcp-delete-btn"
                >
                  删除 Server
                </Button>
              ) : null}
            </Inline>

            {selectedServer && selectedServer.cachedTools.length > 0 ? (
              <>
                <Divider />
                <div data-testid="sudex-mcp-tools-list">
                  <Stack gap={2}>
                    <Text size="label">
                      {`已拉取工具列表（共 ${selectedServer.cachedTools.length} 个，勾选启用）`}
                    </Text>
                    <div className="sudex-mcp-tool-list sk-scroll">
                      {selectedServer.cachedTools.map((tool) => {
                        const isEnabledTool = !disabledTools.includes(tool.name);
                        return (
                          <div
                            key={tool.name}
                            className="sudex-ext-tool-row"
                            data-testid={`sudex-mcp-tool-${tool.name}`}
                          >
                            <Checkbox
                              label={tool.name}
                              description={
                                tool.description
                                  ? `${tool.description} (${tool.qualifiedName})`
                                  : tool.qualifiedName
                              }
                              checked={isEnabledTool}
                              disabled={togglingTool !== null}
                              onCheckedChange={(next) =>
                                void handleToggleToolDisabled(tool.name, next === true)
                              }
                            />
                            <Inline gap={1} wrap>
                              {tool.readOnlyHint && !tool.destructiveHint ? (
                                <Badge tone="positive">只读注解</Badge>
                              ) : null}
                              {tool.destructiveHint ? (
                                <Badge tone="danger">可能破坏性</Badge>
                              ) : null}
                            </Inline>
                          </div>
                        );
                      })}
                    </div>
                  </Stack>
                </div>
              </>
            ) : null}
          </Stack>
        </SectionCard>
      </Stack>
    </div>
  );
}
