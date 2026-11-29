import React from 'react';
import {
  Blocks,
  ChevronDown,
  Code2,
  Copy,
  Database,
  Download,
  FolderGit2,
  Globe,
  HardDrive,
  Layers,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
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
  WorkspaceScopeInput,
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

interface McpQuickTemplate {
  id: string;
  name: string;
  subtitle: string;
  tone: 'blue' | 'orange' | 'emerald' | 'violet' | 'slate' | 'teal';
  icon: React.ReactNode;
  transport: McpTransportKind;
  command: string;
  args: string[];
}

const MCP_QUICK_TEMPLATES: ReadonlyArray<McpQuickTemplate> = [
  {
    id: 'tpl-filesystem',
    name: 'Filesystem',
    subtitle: '受控访问指定本地目录与工程文件',
    tone: 'blue',
    icon: <HardDrive size={16} strokeWidth={1.8} />,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
  },
  {
    id: 'tpl-git',
    name: 'Git',
    subtitle: '读取仓库提交历史、分支对比与状态',
    tone: 'orange',
    icon: <FolderGit2 size={16} strokeWidth={1.8} />,
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-git'],
  },
  {
    id: 'tpl-github',
    name: 'GitHub',
    subtitle: '检索 Issues、PR 评审与仓库工作流',
    tone: 'slate',
    icon: <Code2 size={16} strokeWidth={1.8} />,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
  },
  {
    id: 'tpl-fetch',
    name: 'Fetch',
    subtitle: '抓取技术文档网页并转换为整洁 Markdown',
    tone: 'teal',
    icon: <Globe size={16} strokeWidth={1.8} />,
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
  },
  {
    id: 'tpl-sqlite',
    name: 'SQLite',
    subtitle: '查询本地 SQLite 数据表结构与统计分析',
    tone: 'emerald',
    icon: <Database size={16} strokeWidth={1.8} />,
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-sqlite'],
  },
  {
    id: 'tpl-memory',
    name: 'Memory',
    subtitle: '跨会话持久化本地知识图谱与上下文记忆',
    tone: 'violet',
    icon: <Sparkles size={16} strokeWidth={1.8} />,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
  },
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
  scope,
  overview,
  loading,
  onReload,
  onOverviewChange,
  flatStage = false,
}: {
  client: SuDexClient;
  scope?: WorkspaceScopeInput;
  overview: SkillsOverview | null;
  loading: boolean;
  onReload: () => Promise<void>;
  onOverviewChange: (next: SkillsOverview) => void;
  flatStage?: boolean;
}) {
  const [togglingId, setTogglingId] = React.useState<string | null>(null);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [feedback, setFeedback] = React.useState<{ tone: NoticeTone; text: string } | null>(null);

  const handleToggleSkill = React.useCallback(
    async (skillId: string, enabled: boolean) => {
      if (!client.setSkillEnabled) return;
      setTogglingId(skillId);
      setFeedback(null);
      try {
        const next = await client.setSkillEnabled(skillId, enabled, scope);
        onOverviewChange(next);
      } catch (err) {
        setFeedback({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setTogglingId(null);
      }
    },
    [client, scope, onOverviewChange],
  );

  const handleRefresh = React.useCallback(async () => {
    setFeedback(null);
    try {
      await onReload();
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [onReload]);

  const skills = overview?.skills ?? [];
  const rules = overview?.projectRules ?? [];
  const enabledCount = skills.filter((s) => s.enabled).length;
  const filteredSkills = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.description ?? '').toLowerCase().includes(q) ||
        s.skillFilePath.toLowerCase().includes(q),
    );
  }, [searchQuery, skills]);

  return (
    <div className="sudex-ext-tab" data-testid="sudex-skills-tab-panel">
      <Stack gap={4}>
        {flatStage ? (
          <div className="sudex-codex-page-head">
            <div className="sudex-codex-page-head-main">
              <h1 className="sudex-codex-page-title">技能</h1>
              <p className="sudex-codex-page-desc">
                扫描项目与本机目录中的 SKILL.md，按需调用只读工具读取专业工作流指引
              </p>
              <div className="sudex-codex-filter-pills">
                <span className="sudex-codex-pill" data-active="true">
                  {`已启用 ${enabledCount} / ${skills.length}`}
                </span>
              </div>
            </div>
            <div className="sudex-codex-page-actions">
              <div className="sudex-codex-search-pill">
                <Search size={14} strokeWidth={1.75} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="搜索技能"
                  placeholder="搜索技能"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery ? (
                  <button
                    type="button"
                    aria-label="清空技能搜索"
                    onClick={() => setSearchQuery('')}
                  >
                    <X size={12} strokeWidth={1.8} />
                  </button>
                ) : null}
              </div>
              <Tooltip content="刷新扫描" side="bottom">
                <IconButton
                  icon={<RefreshCw size={15} strokeWidth={1.75} />}
                  label="刷新扫描"
                  variant="ghost"
                  size="sm"
                  loading={loading}
                  onClick={() => void handleRefresh()}
                  data-testid="sudex-skills-refresh-btn"
                />
              </Tooltip>
            </div>
          </div>
        ) : null}

        {feedback ? (
          <div data-testid="sudex-skills-feedback">
            <Notice tone={feedback.tone} onDismiss={() => setFeedback(null)}>
              {feedback.text}
            </Notice>
          </div>
        ) : null}

        <div className="sudex-codex-banner-card" data-testid="sudex-project-rules-bar">
          <div className="sudex-codex-banner-icon" data-tone="teal" aria-hidden="true">
            <Layers size={16} strokeWidth={1.8} />
          </div>
          <div className="sudex-codex-banner-body">
            <div className="sudex-codex-banner-title">
              工作区规则自动注入（AGENTS.md / CLAUDE.md）
            </div>
            <div className="sudex-codex-banner-sub">
              {rules.length > 0 ? (
                <Inline gap={2} wrap>
                  {rules.map((rule) => (
                    <Tooltip key={rule.path} content={rule.path}>
                      <span className="sudex-ext-rule-chip">
                        <Badge tone="accent">{`${rule.filename} · ${rule.charCount} 字`}</Badge>
                      </span>
                    </Tooltip>
                  ))}
                </Inline>
              ) : overview?.workspaceRoot ? (
                `当前工作区（${overview.workspaceRoot}）根目录未检测到 AGENTS.md 或 CLAUDE.md`
              ) : (
                '未绑定本地工作区（当前仅扫描用户全局技能目录）'
              )}
            </div>
          </div>
          {!flatStage ? (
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
          ) : null}
        </div>

        {Boolean(overview?.commands?.length) && (
          <div className="sudex-codex-section-block" data-testid="sudex-workspace-commands">
            <div className="sudex-codex-section-heading">自定义斜杠命令</div>
            <div className="sudex-codex-flat-list">
              {overview?.commands?.map((command) => (
                <div key={command.name} className="sudex-codex-plugin-row">
                  <div className="sudex-codex-plugin-copy">
                    <Inline gap={2} wrap>
                      <strong>/{command.name}</strong>
                      <Badge tone="neutral">{command.sourceLabel}</Badge>
                    </Inline>
                    <div className="sudex-codex-plugin-desc">{command.description}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {filteredSkills.length > 0 ? (
          <div className="sudex-codex-section-block">
            <div className="sudex-codex-section-heading">已扫描技能</div>
            <div className="sudex-codex-flat-list">
              {filteredSkills.map((skill) => (
                <div
                  key={skill.id}
                  className="sudex-codex-plugin-row"
                  data-testid={`sudex-skill-row-${skill.id}`}
                >
                  <div
                    className="sudex-codex-plugin-icon"
                    data-tone={skill.scope === 'project' ? 'blue' : 'violet'}
                    aria-hidden="true"
                  >
                    <Sparkles size={16} strokeWidth={1.8} />
                  </div>
                  <div className="sudex-codex-plugin-copy">
                    <div className="sudex-codex-plugin-title-line">
                      <span className="sudex-codex-plugin-name">{skill.name}</span>
                      <Badge tone={skill.scope === 'project' ? 'accent' : 'neutral'}>
                        {skill.scope === 'project' ? '项目' : '全局'}
                      </Badge>
                    </div>
                    <div className="sudex-codex-plugin-desc">
                      {skill.description || '按需调用 skill_read 查看完整指引'}
                    </div>
                    <span className="sudex-ext-path-text">
                      {skill.skillFilePath}
                    </span>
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
              ))}
            </div>
          </div>
        ) : (
          <EmptyState
            icon={<Layers size={18} strokeWidth={1.7} />}
            title={searchQuery.trim() ? '没有匹配的技能' : '未扫描到可用技能'}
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
      } catch (err) {
        setFeedback({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setBusyId(null);
      }
    },
    [client, onOverviewChange],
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
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  }, [client, content, description, editingId, name, onOverviewChange, resetForm]);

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
      } catch (err) {
        setFeedback({
          tone: 'danger',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setBusyId(null);
      }
    },
    [client, editingId, onOverviewChange, resetForm],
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

        <div className="sudex-codex-section-block">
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

          <div className="sudex-codex-flat-list">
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
          </div>
        </div>

        <Divider />

        <SectionCard
          title={editingId ? '编辑自定义提示词预设' : '新建自定义提示词预设'}
          description="自定义预设保存在本地配置文件中，随时可一键切换或删除。"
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
  scope,
  servers,
  onReload,
  flatStage = false,
  externalSelectedServerId,
  onExternalSelectHandled,
}: {
  client: SuDexClient;
  scope?: WorkspaceScopeInput;
  servers: McpServerProfile[];
  onReload: () => Promise<McpServerProfile[]>;
  flatStage?: boolean;
  externalSelectedServerId?: string | null;
  onExternalSelectHandled?: () => void;
}) {
  const initialServer = servers[0] ?? null;
  const [selectedId, setSelectedId] = React.useState<string | null>(initialServer?.id ?? null);
  const [isCreating, setIsCreating] = React.useState<boolean>(initialServer === null);
  const [editorExpanded, setEditorExpanded] = React.useState<boolean>(!flatStage);
  const [searchQuery, setSearchQuery] = React.useState('');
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
  const editorRef = React.useRef<HTMLDivElement | null>(null);
  const [feedback, setFeedback] = React.useState<{ tone: NoticeTone; text: string } | null>(null);

  const populateDraftFromServer = React.useCallback(
    (srv: McpServerProfile, clearFeedback: boolean, openEditor = true) => {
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
      if (openEditor) {
        setEditorExpanded(true);
      }
      if (clearFeedback) {
        setFeedback(null);
      }
    },
    [],
  );

  React.useEffect(() => {
    if (!externalSelectedServerId) return;
    const found = servers.find((s) => s.id === externalSelectedServerId);
    if (found) {
      populateDraftFromServer(found, true, true);
      requestAnimationFrame(() => {
        editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
    onExternalSelectHandled?.();
  }, [externalSelectedServerId, onExternalSelectHandled, populateDraftFromServer, servers]);

  React.useEffect(() => {
    if (!hasAutoSelectedRef.current && servers.length > 0) {
      hasAutoSelectedRef.current = true;
      if (!userDraftDirtyRef.current) {
        populateDraftFromServer(servers[0]!, false, !flatStage);
      }
      return;
    }
    if (!isCreating && selectedId && !servers.some((s) => s.id === selectedId)) {
      if (servers.length > 0) {
        populateDraftFromServer(servers[0]!, false, !flatStage);
      } else {
        setIsCreating(true);
        setSelectedId(null);
        userDraftDirtyRef.current = false;
      }
    }
  }, [flatStage, isCreating, populateDraftFromServer, selectedId, servers]);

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
    setEditorExpanded(true);
    setFeedback(null);
    requestAnimationFrame(() => {
      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, []);

  const handleApplyQuickTemplate = React.useCallback((tpl: McpQuickTemplate) => {
    hasAutoSelectedRef.current = true;
    userDraftDirtyRef.current = true;
    setIsCreating(true);
    setSelectedId(null);
    setName(tpl.name);
    setTransport(tpl.transport);
    setEnabled(true);
    setCommand(tpl.command);
    setArgsText(tpl.args.join('\n'));
    setEnvText('');
    setEndpoint('');
    setAuthToken('');
    setClearAuthToken(false);
    setApprovalPolicy('alwaysAsk');
    setDisabledTools([]);
    setEditorExpanded(true);
    setFeedback({
      tone: 'info',
      text: `已载入「${tpl.name}」插件模板，核对参数后点击保存即可接入。`,
    });
    requestAnimationFrame(() => {
      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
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
      populateDraftFromServer(saved, false, true);
      setFeedback({ tone: 'positive', text: `已保存插件「${saved.name}」` });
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
        populateDraftFromServer(fresh[0]!, false, !flatStage);
      } else {
        handleStartNew();
      }
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [client, flatStage, handleStartNew, isCreating, onReload, populateDraftFromServer, selectedId]);

  const handleImportCodexMcp = React.useCallback(async () => {
    if (!client.importCodexMcp) return;
    setImporting(true);
    setFeedback(null);
    try {
      const res = await client.importCodexMcp(scope);
      const fresh = await onReload();
      const firstImported = res.importedServerIds[0]
        ? fresh.find((s) => s.id === res.importedServerIds[0])
        : null;
      if (firstImported) {
        populateDraftFromServer(firstImported, false, true);
      }
      setFeedback({ tone: 'positive', text: res.message });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImporting(false);
    }
  }, [client, scope, onReload, populateDraftFromServer]);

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

  const filteredServers = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.command ?? '').toLowerCase().includes(q) ||
        (s.endpoint ?? '').toLowerCase().includes(q),
    );
  }, [searchQuery, servers]);

  const filteredTemplates = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return MCP_QUICK_TEMPLATES;
    return MCP_QUICK_TEMPLATES.filter(
      (t) =>
        t.name.toLowerCase().includes(q) || t.subtitle.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  return (
    <div className="sudex-ext-tab" data-testid="sudex-mcp-tab-panel">
      <Stack gap={4}>
        {flatStage ? (
          <div className="sudex-codex-page-head">
            <div className="sudex-codex-page-head-main">
              <h1 className="sudex-codex-page-title">插件</h1>
              <p className="sudex-codex-page-desc">
                连接本地与远程 MCP 插件，让 SuDex 在你的各类工程工具中协同工作
              </p>
              <div className="sudex-codex-filter-pills">
                <span className="sudex-codex-pill" data-active="true">
                  MCP 协议
                </span>
                <span className="sudex-codex-pill">
                  {`已安装 ${servers.length}`}
                </span>
              </div>
            </div>
            <div className="sudex-codex-page-actions">
              <div className="sudex-codex-search-pill">
                <Search size={14} strokeWidth={1.75} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="搜索插件"
                  placeholder="搜索插件"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  data-testid="sudex-mcp-search-input"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    aria-label="清空插件搜索"
                    onClick={() => setSearchQuery('')}
                  >
                    <X size={12} strokeWidth={1.8} />
                  </button>
                ) : null}
              </div>
              <Tooltip content="刷新插件列表" side="bottom">
                <IconButton
                  icon={<RefreshCw size={15} strokeWidth={1.75} />}
                  label="刷新插件列表"
                  variant="ghost"
                  size="sm"
                  onClick={() => void onReload()}
                />
              </Tooltip>
              {client.importCodexMcp ? (
                <Tooltip content="从工作区 .mcp.json、Codex 和 Claude 配置导入 MCP（默认禁用）" side="bottom">
                  <IconButton
                    icon={<Download size={15} strokeWidth={1.75} />}
                    label="导入本地 MCP 配置"
                    variant="ghost"
                    size="sm"
                    loading={importing}
                    onClick={() => void handleImportCodexMcp()}
                    data-testid="sudex-mcp-import-codex-btn"
                  />
                </Tooltip>
              ) : null}
              <button
                type="button"
                className="sudex-codex-dark-pill-btn"
                onClick={handleStartNew}
                data-testid="sudex-mcp-new-btn"
              >
                <span>添加</span>
                <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : (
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
                  导入本地 MCP 配置（.mcp.json / Codex / Claude）
                </Button>
              ) : null}
            </Inline>
            <Text size="small" tone="muted">
              仅信任用户显式启用的 MCP；自动改文件模式绝不跳过外部插件审批
            </Text>
          </Inline>
        )}

        {feedback ? (
          <div data-testid="sudex-mcp-feedback">
            <Notice tone={feedback.tone} onDismiss={() => setFeedback(null)}>
              {feedback.text}
            </Notice>
          </div>
        ) : null}

        {filteredServers.length > 0 ? (
          <div className="sudex-codex-section-block">
            <div className="sudex-codex-section-heading">已安装</div>
            <div className={flatStage ? 'sudex-codex-plugin-grid' : 'sudex-codex-flat-list'}>
              {filteredServers.map((srv) => {
                const isSelected = editorExpanded && !isCreating && selectedId === srv.id;
                return (
                  <div
                    key={srv.id}
                    className="sudex-codex-plugin-row"
                    data-active={isSelected ? 'true' : undefined}
                    data-testid={`sudex-mcp-server-row-${srv.id}`}
                  >
                    <div
                      className="sudex-codex-plugin-icon"
                      data-tone={srv.enabled ? 'emerald' : 'slate'}
                      aria-hidden="true"
                    >
                      <Blocks size={16} strokeWidth={1.8} />
                    </div>
                    <div className="sudex-codex-plugin-copy">
                      <div className="sudex-codex-plugin-title-line">
                        <span className="sudex-codex-plugin-name">{srv.name}</span>
                        <Badge tone={srv.enabled ? 'positive' : 'neutral'}>
                          {srv.enabled ? '已启用' : '已禁用'}
                        </Badge>
                        {srv.cachedTools.length > 0 ? (
                          <Badge tone="accent">{`${srv.cachedTools.length} 工具`}</Badge>
                        ) : null}
                      </div>
                      <div className="sudex-codex-plugin-desc">
                        {srv.transport === 'stdio'
                          ? `${srv.command ?? ''} ${srv.args.join(' ')}`.trim()
                          : srv.endpoint
                            ? sanitizeUrlForDisplay(srv.endpoint)
                            : 'Streamable HTTP'}
                      </div>
                    </div>
                    <Button
                      variant={isSelected ? 'secondary' : 'ghost'}
                      size="xs"
                      onClick={() => populateDraftFromServer(srv, true, true)}
                    >
                      {isSelected ? '编辑中' : '配置'}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {editorExpanded ? (
          <div ref={editorRef}>
            <SectionCard
              title={isCreating ? '添加 MCP 插件服务' : `配置插件 · ${name || selectedId}`}
              description="支持 Stdio 本地子进程与 Streamable HTTP（公网强制 https://）；Bearer 密钥仅存入系统凭据箱。"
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
                  label="启用该 MCP 插件（关闭时不会暴露其工具，也不会常驻子进程）"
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
                    {flatStage ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditorExpanded(false)}
                      >
                        收起配置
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
                      删除插件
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
          </div>
        ) : null}

        {flatStage && filteredTemplates.length > 0 ? (
          <div className="sudex-codex-section-block">
            <div className="sudex-codex-section-heading">{'常用工程插件 ›'}</div>
            <div className="sudex-codex-plugin-grid">
              {filteredTemplates.map((tpl) => (
                <div key={tpl.id} className="sudex-codex-plugin-row">
                  <div
                    className="sudex-codex-plugin-icon"
                    data-tone={tpl.tone}
                    aria-hidden="true"
                  >
                    {tpl.icon}
                  </div>
                  <div className="sudex-codex-plugin-copy">
                    <div className="sudex-codex-plugin-title-line">
                      <span className="sudex-codex-plugin-name">{tpl.name}</span>
                    </div>
                    <div className="sudex-codex-plugin-desc">{tpl.subtitle}</div>
                  </div>
                  <Tooltip content={`添加 ${tpl.name}`} side="left">
                    <IconButton
                      icon={<Plus size={16} strokeWidth={1.75} />}
                      label={`添加 ${tpl.name}`}
                      variant="ghost"
                      size="sm"
                      onClick={() => handleApplyQuickTemplate(tpl)}
                    />
                  </Tooltip>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Stack>
    </div>
  );
}
