import React from 'react';
import {
  ArrowUp,
  Check,
  Code2,
  Command,
  FolderGit2,
  GitBranch,
  Layers,
  MoreHorizontal,
  Palette,
  PanelLeft,
  Paperclip,
  Plus,
  Send,
  Settings,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  Badge,
  Button,
  Checkbox,
  Collapsible,
  Combobox,
  ConfirmDialog,
  ContextMenu,
  Dialog,
  Divider,
  DropdownMenu,
  EmptyState,
  IconButton,
  Inline,
  Kbd,
  NavItem,
  Notice,
  Popover,
  Progress,
  RadioGroup,
  ScrollArea,
  SearchField,
  SegmentedControl,
  Select,
  SettingRow,
  Spinner,
  Stack,
  Tabs,
  Text,
  TextArea,
  TextField,
  ThemeModeToggle,
  ThemePicker,
  ThemeProvider,
  ToastProvider,
  Toggle,
  Tooltip,
  TooltipProvider,
  useTheme,
  useToast,
} from '@sukit/primitives';
import {
  CodeCard,
  CommandPalette,
  ComposerCard,
  DiffView,
  StepTimeline,
  WindowTitlebar,
  WorkbenchShell,
} from '@sukit/workbench';

const SAMPLE_CODE = `// SuKit v2 open composable primitives
import { Button } from '@sukit/primitives';
import { Sparkles } from 'lucide-react';

export function ActionBar() {
  return (
    <Button variant="primary" icon={<Sparkles size={15} />}>
      启动并行代理
    </Button>
  );
}`;

const SAMPLE_DIFF = `@@ -1,4 +1,5 @@
-import { Button } from '@sukit/core';
+import { Button } from '@sukit/primitives';
+import { Sparkles } from 'lucide-react';

-<Button icon="spark">Run</Button>
+<Button variant="primary" icon={<Sparkles size={14} />}>运行任务</Button>`;

function PlaygroundContent() {
  const { preset, mode, resolvedMode, setPreset, setMode } = useTheme();
  const { toast } = useToast();
  const [section, setSection] = React.useState<'overview' | 'forms' | 'overlays' | 'workbench'>('overview');
  const [sidebarOpen, setSidebarOpen] = React.useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 900 : true,
  );
  const userToggledSidebarRef = React.useRef(false);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      if (!userToggledSidebarRef.current) {
        setSidebarOpen(window.innerWidth >= 900);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [search, setSearch] = React.useState('');
  const [model, setModel] = React.useState('codex-5');
  const [combo, setCombo] = React.useState('paper');
  const [checked, setChecked] = React.useState(true);
  const [toggle, setToggle] = React.useState(true);
  const [radio, setRadio] = React.useState('balanced');
  const [draft, setDraft] = React.useState('请检查 @sukit/tokens 的 5 套主题对比度并生成 Diff 摘要');
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [modelessOpen, setModelessOpen] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [popoverOpen, setPopoverOpen] = React.useState(false);
  const [cmdOpen, setCmdOpen] = React.useState(false);

  React.useEffect(() => {
    const win = window as Window & {
      __sukitPlayground?: {
        setPreset: typeof setPreset;
        setMode: typeof setMode;
        setSection: typeof setSection;
      };
    };
    win.__sukitPlayground = { setPreset, setMode, setSection };
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setPreset, setMode]);

  return (
    <WorkbenchShell
      sidebarOpen={sidebarOpen}
      sidebarWidth={236}
      titlebar={
        <WindowTitlebar
          leading={
            <>
              <Tooltip content={sidebarOpen ? '收起侧栏' : '展开侧栏'}>
                <IconButton
                  size="sm"
                  label="切换侧栏"
                  icon={<PanelLeft size={15} strokeWidth={1.7} />}
                  onClick={() => {
                    userToggledSidebarRef.current = true;
                    setSidebarOpen((v) => !v);
                  }}
                />
              </Tooltip>
              <Text size="label">SuKit v2 Playground</Text>
              <Badge tone="accent">{preset}</Badge>
              <Badge>{resolvedMode}</Badge>
            </>
          }
          center={
            <Inline gap={2}>
              <GitBranch size={13} strokeWidth={1.7} />
              <Text size="xs" tone="muted" mono>
                main · 5 themes × light/dark
              </Text>
            </Inline>
          }
          trailing={
            <>
              <Button
                size="sm"
                variant="secondary"
                icon={<Command size={13} />}
                trailingIcon={<Kbd>Ctrl+K</Kbd>}
                onClick={() => setCmdOpen(true)}
              >
                命令面板
              </Button>
              <ThemeModeToggle size="sm" />
            </>
          }
        />
      }
      sidebar={
        <>
          <div className="pg-sidebar-head">
            <Text size="xs" tone="muted" weight="semibold">
              组件与主题导航
            </Text>
          </div>
          <ScrollArea className="pg-sidebar-list">
            <NavItem
              active={section === 'overview'}
              leading={<Palette size={15} strokeWidth={1.7} />}
              label="主题与基础动作"
              trailing="5×2"
              onClick={() => setSection('overview')}
            />
            <NavItem
              active={section === 'forms'}
              leading={<Layers size={15} strokeWidth={1.7} />}
              label="表单与选择控件"
              trailing="10"
              onClick={() => setSection('forms')}
            />
            <NavItem
              active={section === 'overlays'}
              leading={<Sparkles size={15} strokeWidth={1.7} />}
              label="浮层、菜单与反馈"
              trailing="8"
              onClick={() => setSection('overlays')}
            />
            <NavItem
              active={section === 'workbench'}
              leading={<Terminal size={15} strokeWidth={1.7} />}
              label="桌面工作台复合件"
              trailing="6"
              onClick={() => setSection('workbench')}
            />
          </ScrollArea>
          <div className="pg-sidebar-foot">
            <Text size="xs" tone="muted" mono>
              @sukit/* 2.0.0
            </Text>
            <Badge tone="positive" dot>
              Ready
            </Badge>
          </div>
        </>
      }
    >
      <div className="pg-stage sk-scroll">
        <div className="pg-inner">
          <div className="pg-card">
            <Inline justify="between" wrap>
              <Stack gap={1}>
                <Text as="h1" size="2xl" weight="semibold" display>
                  SuKit v2 · 开放桌面设计系统
                </Text>
                <Text size="sm" tone="muted">
                  默认主风格 paper（02 人文纸墨）+ 05 微方圆角按钮，正交切换 pure / silk / botanical / glass 四套主题。
                </Text>
              </Stack>
              <Inline gap={2}>
                <Badge tone="accent">Preset: {preset}</Badge>
                <Badge>Mode: {mode}</Badge>
              </Inline>
            </Inline>
            <ThemePicker />
          </div>

          {section === 'overview' || section === 'workbench' ? (
            <div className="pg-card">
              <Inline justify="between">
                <Text as="h2" size="lg" weight="semibold">
                  微方圆角按钮层级与图标规范（lucide-react）
                </Text>
                <Text size="xs" tone="muted" mono>
                  radius: 7 / 9 / 10px
                </Text>
              </Inline>
              <Inline gap={2} wrap>
                <Button variant="primary" icon={<Sparkles size={14} />} onClick={() => toast('已触发主操作按钮', { tone: 'positive' })}>
                  主操作 Primary
                </Button>
                <Button variant="accent" icon={<Send size={14} />} onClick={() => toast('已触发强调按钮', { tone: 'accent' })}>
                  主题强调 Accent
                </Button>
                <Button variant="secondary" icon={<FolderGit2 size={14} />}>
                  次级 Secondary
                </Button>
                <Button variant="ghost" icon={<Settings size={14} />}>
                  幽灵 Ghost
                </Button>
                <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => setConfirmOpen(true)}>
                  危险 Danger
                </Button>
                <Button variant="primary" loading>
                  执行中
                </Button>
              </Inline>
              <Inline gap={2} wrap>
                <Button size="xs" variant="secondary">XS 24px</Button>
                <Button size="sm" variant="secondary">SM 28px</Button>
                <Button size="md" variant="secondary">MD 34px</Button>
                <Button size="lg" variant="secondary">LG 40px</Button>
                <Divider orientation="vertical" />
                <Badge>Neutral</Badge>
                <Badge tone="accent" dot>Accent</Badge>
                <Badge tone="positive" dot>已通过</Badge>
                <Badge tone="warning" dot>待确认</Badge>
                <Badge tone="danger" dot>异常</Badge>
                <Badge tone="info">同步中</Badge>
              </Inline>
            </div>
          ) : null}

          {section === 'overview' || section === 'workbench' ? (
            <div className="pg-card">
              <Text as="h2" size="lg" weight="semibold">
                桌面工作台核心复合件（ComposerCard / StepTimeline / CodeCard / DiffView）
              </Text>
              <ComposerCard
                header={
                  <>
                    <Badge tone="accent">@SuKit</Badge>
                    <Badge>DESIGN.md</Badge>
                  </>
                }
                footerLeft={
                  <>
                    <IconButton
                      size="sm"
                      label="添加附件"
                      icon={<Paperclip size={15} />}
                      onClick={() => toast('已模拟附加 DESIGN.md', { tone: 'neutral' })}
                    />
                    <Select
                      size="sm"
                      value={model}
                      onValueChange={setModel}
                      options={[
                        { value: 'codex-5', label: 'Codex 5.2 · 推理' },
                        { value: 'sonnet', label: 'Claude Sonnet · 快速' },
                      ]}
                    />
                  </>
                }
                footerRight={
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<ArrowUp size={14} />}
                    onClick={() => toast(`已发送指令（${draft.length} 字）`, { tone: 'positive' })}
                  >
                    发送
                  </Button>
                }
              >
                <TextArea
                  variant="bare"
                  autoResize
                  rows={2}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="输入任务指令…"
                />
              </ComposerCard>

              <div className="pg-grid-2">
                <Stack gap={3}>
                  <StepTimeline
                    items={[
                      { id: '1', title: '读取设计规范', detail: 'SuKit/DESIGN.md', meta: '12ms', status: 'done' },
                      {
                        id: '2',
                        title: '生成 5×2 正交 Token 矩阵',
                        detail: 'packages/tokens/src/tokens.css',
                        meta: '84ms',
                        status: 'done',
                        defaultExpanded: true,
                        content: <DiffView diff={SAMPLE_DIFF} filename="Button.tsx" />,
                      },
                      { id: '3', title: '执行无头五主题视觉验收', detail: 'playwright headless', meta: '运行中', status: 'running' },
                    ]}
                  />
                </Stack>
                <CodeCard code={SAMPLE_CODE} language="tsx" filename="ActionBar.tsx" showLineNumbers />
              </div>
            </div>
          ) : null}

          {section === 'forms' ? (
            <div className="pg-card">
              <Text as="h2" size="lg" weight="semibold">
                表单、选择与设置行
              </Text>
              <div className="pg-grid-2">
                <TextField label="工作区路径" defaultValue="D:\SuMeshing\SuVenir" hint="支持直接粘贴本地目录路径" />
                <SearchField label="快速检索" hideLabel={false} value={search} onChange={(e) => setSearch(e.target.value)} onClear={() => setSearch('')} />
                <Select
                  label="执行策略"
                  value={model}
                  onValueChange={setModel}
                  options={[
                    { value: 'codex-5', label: 'Codex 5.2', description: '适合多文件重构与深度推理' },
                    { value: 'sonnet', label: 'Claude Sonnet', description: '日常快速交互与文档撰写' },
                  ]}
                />
                <Combobox
                  label="预设筛选（Combobox）"
                  value={combo}
                  onChange={setCombo}
                  options={[
                    { value: 'paper', label: 'paper · 人文纸墨' },
                    { value: 'pure', label: 'pure · 无界纯白' },
                    { value: 'silk', label: 'silk · 水银柔紫' },
                    { value: 'botanical', label: 'botanical · 大地青瓷' },
                    { value: 'glass', label: 'glass · 空气玻璃' },
                  ]}
                />
              </div>
              <Divider />
              <SettingRow
                title="自动跟随桌面无边框沉浸顶栏"
                description="启用后在 Tauri 桌面壳中隐藏原生标题栏并挂载 WindowTitlebar"
                control={<Toggle checked={toggle} onChange={setToggle} />}
              />
              <div className="pg-grid-2">
                <Checkbox checked={checked} onCheckedChange={setChecked} label="启用键鼠输入模态感知" description="鼠标点击隐藏焦点环，键盘 Tab 清晰高亮" />
                <Stack gap={2}>
                  <Text size="xs" tone="muted" weight="semibold">
                    界面密度
                  </Text>
                  <RadioGroup
                    aria-label="界面密度"
                    orientation="horizontal"
                    value={radio}
                    onValueChange={setRadio}
                    options={[
                      { value: 'compact', label: '紧凑' },
                      { value: 'balanced', label: '标准' },
                      { value: 'relaxed', label: '宽松' },
                    ]}
                  />
                </Stack>
              </div>
            </div>
          ) : null}

          {section === 'overlays' ? (
            <div className="pg-card">
              <Text as="h2" size="lg" weight="semibold">
                浮层、菜单、折叠与反馈
              </Text>
              <Inline gap={2} wrap>
                <Button variant="primary" onClick={() => setDialogOpen(true)}>打开可拖拽 Dialog</Button>
                <Button variant="secondary" onClick={() => setModelessOpen(true)}>打开非模态浮窗 (modal=false)</Button>
                <Button variant="danger" onClick={() => setConfirmOpen(true)}>打开 ConfirmDialog</Button>
                <Popover
                  open={popoverOpen}
                  onOpenChange={setPopoverOpen}
                  title="快速上下文设置"
                  description="嵌套在页面或 Dialog 内均受 PresentationScope 保护"
                  trigger={<Button variant="secondary">打开 Popover</Button>}
                >
                  <Stack gap={2}>
                    <TextField size="sm" placeholder="输入目录路径…" />
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        setPopoverOpen(false);
                        toast('Popover 操作已提交', { tone: 'positive' });
                      }}
                    >
                      保存
                    </Button>
                  </Stack>
                </Popover>
                <DropdownMenu
                  trigger={<Button variant="secondary" trailingIcon={<MoreHorizontal size={14} />}>下拉菜单</Button>}
                  items={[
                    { id: 'new', label: '新建会话', icon: <Plus size={14} />, shortcut: '⌘N', onSelect: () => toast('新建会话') },
                    { id: 'code', label: '查看 Diff', icon: <Code2 size={14} />, shortcut: '⌘D', onSelect: () => toast('打开 Diff') },
                    { type: 'separator', id: 's1' },
                    { id: 'del', label: '删除当前会话', icon: <Trash2 size={14} />, tone: 'danger', onSelect: () => setConfirmOpen(true) },
                  ]}
                />
                <ContextMenu
                  items={[
                    { id: 'ok', label: '标记已审阅', icon: <Check size={14} />, onSelect: () => toast('已标记审阅', { tone: 'positive' }) },
                    { id: 'rm', label: '移除节点', icon: <Trash2 size={14} />, tone: 'danger', onSelect: () => toast('已移除节点', { tone: 'danger' }) },
                  ]}
                >
                  <Button variant="secondary" className="pg-context-zone" icon={<MoreHorizontal size={14} />}>
                    右键点击区域 · ContextMenu
                  </Button>
                </ContextMenu>
              </Inline>

              <Tabs
                items={[
                  {
                    value: 'notices',
                    label: '语义通知',
                    badge: '4',
                    content: (
                      <Stack gap={2}>
                        <Notice tone="info" title="工作区同步">已连接根级 Monorepo Workspace，改动即时热生效。</Notice>
                        <Notice tone="positive" title="构建通过">零 !important，所有样式严格位于 @layer 之内。</Notice>
                        <Notice tone="warning" title="提示">当前使用测试夹具数据预览。</Notice>
                        <Notice tone="danger" title="错误演示">远端节点握手超时，请重试。</Notice>
                      </Stack>
                    ),
                  },
                  {
                    value: 'progress',
                    label: '进度与空态',
                    content: (
                      <Stack gap={3}>
                        <Inline gap={3}>
                          <Spinner label="正在同步索引…" />
                          <div style={{ flex: 1 }}>
                            <Progress value={68} tone="accent" />
                          </div>
                        </Inline>
                        <Collapsible title="展开查看底层交互引擎明细" meta="5 项已启用" defaultOpen>
                          <Text size="xs" tone="muted">
                            包含 input-modality、presentation-scope、modal-focus、dialog-drag 与 IME Escape 保护。
                          </Text>
                        </Collapsible>
                        <EmptyState
                          icon={<Sparkles size={18} />}
                          title="还没有待审阅变更"
                          description="发起一次任务后，改动摘要与 Unified Diff 会自动出现在这里。"
                        />
                      </Stack>
                    ),
                  },
                ]}
              />
            </div>
          ) : null}
        </div>
      </div>

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title="可拖拽桌面模态框"
        description="按住标题栏可自由拖动，双击标题栏自动回中；支持嵌套 Popover 与 IME Escape 防误触。"
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setDialogOpen(false)}>取消</Button>
            <Button variant="primary" size="sm" onClick={() => { setDialogOpen(false); toast('配置已保存', { tone: 'positive' }); }}>
              确认保存
            </Button>
          </>
        }
      >
        <Stack gap={3}>
          <TextField label="配置名称" defaultValue="SuDex 默认工作流" />
          <SegmentedControl
            aria-label="权限级别"
            value={radio}
            onChange={setRadio}
            options={[
              { value: 'compact', label: '只读' },
              { value: 'balanced', label: '审批写入' },
              { value: 'relaxed', label: '自动执行' },
            ]}
          />
        </Stack>
      </Dialog>

      <Dialog
        open={modelessOpen}
        onOpenChange={setModelessOpen}
        modal={false}
        dismissOnOutsidePointer={false}
        title="非模态可拖拽工具浮窗"
        description="无遮罩且不锁死主界面；打开期间可自由点击底层页面、切换 5×2 主题或编辑输入。"
        footer={
          <Button variant="secondary" size="sm" onClick={() => setModelessOpen(false)}>
            关闭浮窗
          </Button>
        }
      >
        <Stack gap={3}>
          <Text size="sm" tone="secondary">
            按住标题栏可将其拖动到一旁对照查看，按 Esc 在焦点位于浮窗内时安全关闭。
          </Text>
          <ThemePicker showModeSwitch={false} />
        </Stack>
      </Dialog>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="确认删除此项？"
        description="删除后无法撤销，但已提交的 Git 历史不会受影响。"
        tone="danger"
        confirmLabel="确认删除"
        onConfirm={() => {
          setConfirmOpen(false);
          toast('已删除目标项', { tone: 'danger' });
        }}
      />

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        items={[
          { id: 't-paper', label: '切换主题：人文纸墨 (paper)', group: 'Theme', onSelect: () => setPreset('paper') },
          { id: 't-pure', label: '切换主题：无界纯白 (pure)', group: 'Theme', onSelect: () => setPreset('pure') },
          { id: 't-silk', label: '切换主题：水银柔紫 (silk)', group: 'Theme', onSelect: () => setPreset('silk') },
          { id: 't-botanical', label: '切换主题：大地青瓷 (botanical)', group: 'Theme', onSelect: () => setPreset('botanical') },
          { id: 't-glass', label: '切换主题：空气玻璃 (glass)', group: 'Theme', onSelect: () => setPreset('glass') },
          { id: 'm-light', label: '切换为浅色模式', group: 'Mode', onSelect: () => setMode('light') },
          { id: 'm-dark', label: '切换为深色模式', group: 'Mode', onSelect: () => setMode('dark') },
        ]}
      />
    </WorkbenchShell>
  );
}

export function App() {
  return (
    <ThemeProvider defaultPreset="paper" defaultMode="light" storageKey="sukit-playground-theme">
      <TooltipProvider>
        <ToastProvider>
          <PlaygroundContent />
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
