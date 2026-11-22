# 当前能力边界与接入限制

0.4.29 起公共组件包身份与调试台包身份统一为 `@sukit/core` 与 `@sukit/lab`（新归档 `sukit-core-0.4.29.tgz`），历史 `0.4.28` 及更早 `mono-ui-core-*.tgz` 归档与元数据保留原字节不变；`app:create`、`app:upgrade` 与 `ui:check` 同时兼容新旧包身份与升级回退。

0.4.24 新增公开 CSS 标记 `ui-reduced-motion`，应用可在自有容器选择局部减少动态效果。范围为自身、实际 DOM 后代与伪元素，Portal 内容可在所属宿主显式添加标记。应用负责业务状态、操作计时和接受取消策略。独立应用显式安装新固定包后使用。合同见 [公共 API](../packages/core/docs/API.md#局部减少动态效果)。

0.4.21 公开 DialogHandle.activate 与稳定回焦选项；只处理当前 Web 视口内已打开的非模态窗口，不创建原生窗口，不执行任务或解释业务目标。真实模态期间拒绝激活且不排队；临时子浮层按所有者撤销。固定消费需安装新归档，源码变化不会更新旧包。

本文核对日期为 **2026-10-29**，基准为内部固定包 **`@mono-ui/core 0.4.1`**：

- 归档：[mono-ui-core-0.4.1.tgz](../releases/mono-ui-core-0.4.1.tgz)。
- [发布元数据](../releases/mono-ui-core-0.4.1.tgz.json)中的 SHA-256：`8a33af8a131800682614b6f151fce63fca30f1111e2b7284f156f14e82d61217`。
- 发布后审计已核对包内公共 API、相关组件说明、CSS 及十份规范快照，与审计时对应源码一致；规范快照按正式打包规则改写包内链接。后续源码文档更新不改变该固定快照。

**这是发布后的源码补充文档，不在上述固定归档内，也不回写其内容。** 安装项目仍以该版本包内 `docs/API.md`、公开类型和 `dist/guidelines/` 为接口依据。本文保留上述 0.4.1 固定包的审计依据，并补充 0.4.2 的 PathField、0.4.3 的滚动内容区悬停行为、0.4.4 的实际滚动槽位命中修正、0.4.5 的 Notice/紧凑日志、0.4.6 的日志图标工具栏、0.4.7 的 PathField 稳定 busy 布局、0.4.8 的 Notice 垂直居中/settings 对称轮廓及 0.4.9 的 Panel 可选填充，不改变旧归档。各版归档身份与实际执行结果见[验证记录](VALIDATION.md)；本文不把文档核对当作新一轮运行验收。

## 必须遵守的边界

0.4.28 的 SelectField 可隐藏上下自动滚动按钮，Combobox 可选择启用自由输入。业务校验、文本规范化和候选数据由消费应用负责。两种动作菜单共享开启动效。公开参数见 [公共 API](../packages/core/docs/API.md)。

0.4.20 新增 `grip` 六点拖动把手图标，可通过 IconButton 以共享方形尺寸显示居中的拖动入口。

0.4.19 新增 `columns` 与 `rows` 公共图标，可用于 IconButton 分屏入口，沿用共享尺寸、描边与居中布局。

0.4.18 将 Dialog 与 ConfirmDialog 可拖动标题区的悬停及移动指针统一为普通箭头，通过新固定归档供消费项目升级。

0.4.17 将居中 Dialog 与 ConfirmDialog 的标题拖动默认开启，需要固定位置时显式传 `draggable={false}`。同版纳入此前的菜单工具窗焦点及外部表单生命周期修复，保留菜单打开非模态 Dialog 后的焦点，使 SelectField 重置跟随实际表单节点身份，并保留同一次重置捕获或冒泡期间设置的新受控值。版本交付与消费检查见 [验证记录](VALIDATION.md)。

0.4.16 将第三轮 SelectField 的校验焦点/取消重置及 DropdownMenu 入口卸载后的回焦修复纳入固定包，见 [API](../packages/core/docs/API.md) 和 [变更记录](../packages/core/CHANGELOG.md)。0.4.15 仅包含此前的输入方式与 Tooltip 修复；旧归档和独立应用 vendor 不变，独立应用须显式升级、安装并验证。实际归档与消费结果见 [验证记录](VALIDATION.md)。

| 边界 | 应怎样做 | 依据 |
| --- | --- | --- |
| core 只提供公共显示和交互 | 业务校验、转换执行、文件读写、网络、权限、持久化及 Tauri 适配放在应用；通过值和回调连接。UI Lab 是开发使用者，不是所有产品的业务容器。 | [架构](ARCHITECTURE.md)、[core 约定](../packages/core/AGENTS.md) |
| 相同控件共用实现 | 按相同版本、变体、尺寸和状态判断一致性。已有语义动作使用 ActionButton；其他操作使用 Button 或适用的公共组件。共性缺口在共享层做最小扩展。 | [公共 API](../packages/core/docs/API.md#相同功能唯一实现) |
| 公共组件不开放任意皮肤覆盖 | 不传任意 `className/style`、深层导入源码、复制控件或修改私有 `.ui-*`/Radix DOM。页面拥有的容器仍可决定网格、宽高和响应式布局，文档化的变体、主题变量和正式 ref 可以使用。 | [架构中的公共入口](ARCHITECTURE.md#共享基础能力的实际关系041)、[设计规则](DESIGN.md#可调整的规则) |
| 独立应用消费固定版本 | 使用公共包和 CSS 入口，保存 vendor 归档/元数据、`ui-system.json` 和锁文件；不 alias 到开发源码。Lab 的源码联动不改变其他应用。 | [版本流程](VERSIONING.md)、[包入口](../packages/core/README.md) |
| 平台实现有明确范围 | 组件是 React DOM，当前 peer dependency 为 React/React DOM `^19.1.1`。Tauri/Electron 可提供宿主；Qt、Flutter、原生手机不能直接调用这套 DOM 组件。 | [平台边界](ARCHITECTURE.md#平台边界)、[包清单](../packages/core/package.json) |

这些边界不要求逐项审批间距、列宽或已有参数选择。局部、兼容、可逆的组合调整按现有[开发约定](../AGENTS.md)推进；公共接口不兼容或明显改变整体视觉方向时才说明影响。

## 公开可选能力与应用接入责任

引入组件只获得其显示和交互合同。组件请求改变值、关闭提示或执行动作后，应用必须明确接受请求并更新状态；回调存在也不表示真实业务已经实现。

| 组件 | 正确使用 | 容易踩的坑与应用责任 |
| --- | --- | --- |
| Button / ActionButton / IconButton | Button 支持 `primary/secondary/ghost/danger`、`sm/md`、`loading/fullWidth`、`treatment=control\|text`，透传原生按钮属性与 ref。ActionButton 的动作是 `create/save/delete/cancel/confirm/refresh/copy`，可改文案和 emphasis。IconButton 必须有可访问 label。 | 变体差异是正式能力，不要求所有按钮外观相同。`loading` 禁用按钮并保留占位，不启动、取消或判断任务结果；保存等业务仍由回调执行。详情见[API](../packages/core/docs/API.md#基础控件)。 |
| Icon | 当前源码从 28 个注册图标名选择（0.4.6 新增 pause/arrow-down），支持 `14/16/18/20/24/32` 六档尺寸；颜色继承文本；0.4.8 的 settings 使用中心对称六齿轮廓。 | 图标本身是装饰性、`aria-hidden`；独立动作名称由 IconButton 等宿主提供。`icon` 参数不是任意 SVG/图片插槽；应用 PNG 图标与公共控件图标分开配置。见[图标接口](../packages/core/src/icons.tsx)。 |
| Notice | 选择 `neutral/info/positive/warning/danger`；需要关闭时提供 `onDismiss`，应用移除对应提示并处理焦点。默认播报；同一结果已由 Toast 播报时可设 `announce=false`。 | 未传 `onDismiss` 就不显示关闭按钮。组件无内部隐藏状态、倒计时、全局 Escape 或自动回焦；必要的持续错误可以有意不允许关闭。0.4.5 关闭图标按提示 tone 使用深色语义色与浅色交互背景，默认透明。0.4.8 的图标、文字块和关闭入口上下居中，正文仍左对齐。关闭提示不等于错误已解决。见[Notice](../packages/core/docs/components/Notice.md)。 |
| Dialog | 由 `open/onOpenChange` 控制。`placement=center/side`，0.4.10 的 `size=default/wide` 选择居中 480/800px 宽度并受视口限制。0.4.17 起居中形态的 `draggable` 默认 true，标题/说明可拖动，双击居中，关闭后重新打开复位。需要固定位置时传 `draggable={false}`。 | 拖动适用于 center。0.4.12 的顶层 `modal=false` 允许主区操作且点击外部保持打开，真实模态祖先内按模态显示，跨原生窗口由宿主实现。退出呈现快照保留最后的显示输入，应用须处理后代异步业务结果。ConfirmDialog 的 busy/遮罩规则由其自身合同定义。见[API](../packages/core/docs/API.md#基础控件)与[ConfirmDialog](../packages/core/docs/components/ConfirmDialog.md)。 |
| Panel | `title/description/children/footer`、`surface=card\|plain`；0.4.9 可选 `fill` 默认 false，启用后正文吸收父布局余量、footer 靠底。 | 父级 Grid/flex 及中间包装容器须传递拉伸高度；不自动让任意兄弟等高、不固定/裁切正文或增加内部滚动。长内容自然增长，窄屏上下排列按内容排版。见[Panel](../packages/core/docs/components/Panel.md)。 |
| PathField | 受控保存完整路径字符串；0.4.1 的 `onBrowse` 可省略。0.4.2 空值隐藏清除按钮，路径内禁用图标按钮保持透明；清除后仍聚焦输入，选择 busy 开始不主动聚焦输入，结束仅按有效所有权恢复可用选择按钮。0.4.7 的 busy 说明仅辅助技术可读，不插入可见行改变字段或弹窗尺寸，浏览按钮 loading 保留。原生选择器通过应用 adapter 接入。 | 组件不读取文件、不检查路径存在/权限，也不 trim 或规范化路径。`busy` 使字段暂只读并阻止动作，但 input 仍参与 FormData；应用决定任务中能否提交、维护操作身份和迟到结果，取消/失败保持原值。用户外部焦点、字段禁用/只读及卸载优先于回焦，外部直接设置 busy 不建立回焦请求。网页未接选择能力时应省略回调，不能用空回调制造可用入口。见[PathField](../packages/core/docs/components/PathField.md)。 |
| Tabs / TabBar | 内容 Tabs 是水平手动激活：方向键/Home/End 移焦，Enter/Space/点击请求切换。应用持有当前值及已接受的业务数据；TabBar 用于导航或筛选。 | Tabs 非活动面板卸载，局部草稿和字段的 FormData/required 参与随之消失，无 `keepMounted/forceMount`。需要长期保留的状态放到上层。TabBar 的换行和普通 Tab 导航不等于内容 Tabs 的语义。见[Tabs](../packages/core/docs/components/Tabs.md)。 |
| TreeView | 内存树、受控展开和单选；全树 ID 稳定、唯一、非空，label 为文字。焦点、选择和展开独立；`selectable=false` 可建立不可选分组，禁用继承祖先。 | 选择回调不读取文件或生成预览；隐藏的有效选择保留，外部改选不自动展开。数据身份错误会显示无效空态，不自动修写 ID。0.4.1 的相邻可见行已有 2px 留白，不能继续把旧包的零间隙列为当前未修复问题。见[TreeView](../packages/core/docs/components/TreeView.md)。 |
| AppShell | 支持品牌/工作区文字、导航、侧栏说明、headerExtra、footerStart/footerEnd 和 navigationRef；导航内容由应用按已接受状态切换。 | 不提供路由、账号、存储或窗口生命周期。品牌 mark、工作区 `S` 头像、侧栏 `SuKit` 库名及库版本由组件固定，无 logo/avatar 替换参数。Tauri/HTML 图标不会自动变成侧栏 logo；需要该插槽时应共享扩展。见[页面模式接口](../packages/core/src/patterns.tsx)。 |
| TaskList | 提供任务快照及允许动作；实际按钮是 `onAction` 存在、`actions` 授权和状态允许的交集。应用接受取消/重试前先同步占用操作身份，再设置 pending。 | 无 callback 或未授予动作就无入口；组件不推测 Promise、不内置调度或异步锁、不清错误。100% 不等于成功；pending 只阻止取消/重试，查看仍可用。应用保留错误并提供一处离散结果播报。见[TaskList](../packages/core/docs/components/TaskList.md)。 |
| LogView | 应用提供有界 entries、稳定流身份/条目 ID 及 follow 状态；日志为原样顺序与时间字符串、保留换行的纯文本。用户上翻可进入内部阅读暂停，“回到最新”按受控状态恢复。0.4.5 可选 `density="compact"` 使时间/级别/等宽消息同行，默认标准布局保持。0.4.6 可选 `followControl="icon"` 与 `actions` 将动作和跟随控制同组；图标模式应用根提供 TooltipProvider，默认仍为文字控制。 | `follow=true` 不会强行解除用户阅读暂停；它不是实时终端或日志存储。应用负责容量、筛选、清空、复制、持久化和丢弃计数；500 条是代表规模，不是强制上限。见[LogView](../packages/core/docs/components/LogView.md)。 |

AppShell 自己约束视口并让主内容区滚动，独立 Page 使用文档滚动。0.4.10 的 `Page fill` 需要父容器提供高度，自有子布局继续传递拉伸；不自动固定视口或裁切长内容。应用自有 overflow 容器需要共享滚动行为时，在 ThemeProvider 内为该容器加公开标记 `ui-scroll-area`；需要吸顶内容留白可使用 `--ui-content-scroll-padding-start`。这不授权覆盖组件内部样式，也不能让 0.3.0/0.4.0 自动获得 0.4.1 的滚动能力。详见[API 的页面模式](../packages/core/docs/API.md#页面模式)。

0.4.3 曾将最内层共享滚动内容区的悬停/按住作为显示触发范围，范围过宽；0.4.4 修正为静止悬停内容不显示，仅实际原生槽位命中或拖动该条时显示，嵌套区域独立命中。实际滚动仍沿用原500ms延迟隐藏，强制颜色与减少动态效果合同保留。旧固定归档保持原行为，须显式升级。Progress 的不确定移动条已经支持省略 value/null；调用方提供真实完成量和总量时才可显示确定百分比，终态应移除等待显示。

## 当前没有提供的能力

以下是当前 API 范围，不因缺少某项测试就判为缺陷；新增需求应先确定属于应用业务还是共享交互。

| 范围 | 当前未提供 | 接续方式 |
| --- | --- | --- |
| 图标与品牌 | Icon 的运行时自定义图标注册/任意 SVG 参数；AppShell 的 logo、头像及库脚替换插槽。 | 保留应用原生图标配置；确需公共插槽时增加明确、兼容的接口。 |
| Dialog | 拖动侧层、拖动位置跨打开持久化、公共调整尺寸/最大化参数。 | 原生窗口行为由宿主处理；新的弹窗交互在共享层评估。 |
| Tabs | 垂直内容 Tabs、自动激活模式、保留非活动面板参数。 | 先确认业务状态能否上提；不可借私有 CSS/DOM 改写 Tabs 合同。 |
| TreeView | 多选、复选级联、拖拽排序、重命名、异步文件系统、任意交互节点渲染插槽；当前键盘合同为 LTR。 | 文件系统和预览由应用维护；新的树交互作为共享扩展处理。 |
| TaskList / LogView | 执行器、调度器、终端/ANSI/HTML 解释、日志虚拟化或无限历史性能承诺。LogView 渲染全部输入，默认正文高度 320px；0.4.10 的 `viewportHeight` 仅接受正有限 CSS px，不提供无限高度或自动工作区测量。 | 应用维护有界任务/日志快照与业务生命周期；超出现有规模或布局需先验证并明确扩展。 |
| 产品与跨平台 | 模板不实现任意产品的业务服务；本阶段不做拖拽编辑器、低代码平台、手机适配、云服务或插件市场。 | 独立应用实现自己的领域服务；新平台另行验证或实现组件。 |

接口出处为[公共 API](../packages/core/docs/API.md)、[LogView](../packages/core/docs/components/LogView.md)、[TreeView](../packages/core/docs/components/TreeView.md)和[工程范围](../AGENTS.md#目标与已确认范围)。

## 版本、模板与升级限制

| 事项 | 当前合同及操作要求 |
| --- | --- |
| 版本不能只看源码或 EXE | 0.3.0 不含 PathField/ResizablePanels/TreeView/TaskList/LogView；0.4.0 已含这些组件，但不含 0.4.1 的 Dialog 拖动、可省略 onBrowse 等后续能力；0.4.1 仍保留空值清除入口与 busy 开始时的输入聚焦，0.4.2 才包含对应修正。核对应用声明、vendor、锁文件、实际安装包和运行 uiVersion。 |
| 固定分发 | 0.4.29 起包名统一为 `@sukit/core`（0.4.28 及更早历史归档保留 `@mono-ui/core`），`private=true`、`UNLICENSED`，当前通过内部 tgz 使用。同版本归档和元数据不可覆盖。SHA-256 用于核对字节，不是发布者签名或视觉/安全认证。应用产品版本独立于 UI 包版本。 |
| 创建目录 | `app:create` 输出固定为 `SuKit/projects/<机器项目名>`，无任意输出目录参数，拒绝覆盖已有文件/目录。迁移完整项目时保留 vendor、版本记录、锁文件并检查配置路径。 |
| 升级不是自动安装 | `app:upgrade` 默认仅显示计划；`--apply` 备份并替换依赖相关文件，结果仍为 `pending-install-and-review`。随后在应用目录安装、verify、查看代表页面并重建原生应用。 |
| 恢复不是跨文件原子事务 | `.ui-history` 保存原文件和恢复清单；写入失败逐项尝试恢复。进程终止、断电或并发修改仍需人工核对。回退旧 UI 不迁移业务数据库、不替换用户已安装软件；使用新 API 的源码可能也需回退。 |
| 模板与产品身份 | 机器名、显示名、identifier 和应用版本有各自作用。模板默认标识仅是起点，分发前配置产品实际身份；网页、EXE、NSIS、安装副本分别核验。 |

具体命令和恢复步骤见[版本、更新与回退](VERSIONING.md)及[桌面模板说明](../templates/desktop/README.md)。本文不追加进已发布 0.4.1；0.4.2 按正式发布与消费流程分发，文档更新本身不代表归档已生成或消费应用已升级。

## 已知问题与环境差异

| 分类 | 已知事实 | 处理方式 |
| --- | --- | --- |
| 已知上游缺陷 | 模板固定的 Tauri CLI 2.8.4 对显示名称中的 ASCII 单引号 `'` 处理有误：EXE 资源可能出现多余转义，NSIS 快捷方式宏会失败。完整 Windows NSIS 构建有前置检查；它是拦截，不是修复。 | 需要 NSIS 时明确选择不含 ASCII 单引号的显示名并同步产品配置。不要把此问题扩写成中文、空格或全部 Unicode 不支持。见[Windows 显示名限制](VERSIONING.md#windows-显示名限制)。 |
| 环境差异，非已判定缺陷 | 字体栈使用系统字体，并包含 Noto Sans CJK SC / Noto Sans SC / Microsoft YaHei 回退；包不附带或安装字体。同一行盒不保证不同字体、DPI 的字形视觉完全相同。 | 在目标机器检查实际字体和截图；Button 没有针对汉字逐字位移。不要将浏览器几何检查写成所有 Windows 字体观感已经修复。见[包入口](../packages/core/README.md)。 |
| 已解决的历史问题 | TreeView 零间隙、PathField 无回调仍显示选择入口、TaskList 全部任务替换后的焦点回退已进入 0.4.1；真实历史升级测试的旧品牌硬编码已在测试工具修正。 | 不再列为当前待修复缺陷。旧归档仍保留原行为；核对消费版本和接入状态。执行证据见[验证记录](VALIDATION.md)。 |
| 本轮 PathField 修正 | 0.4.2 修正空值清除灰块、路径内禁用图标背景及选择期间主动聚焦输入；选择结束按有效所有权回到浏览按钮。 | 旧 0.4.1 归档保持原行为，应用须显式升级；原生选择器、安装副本和视觉认可按实际验证记录，不由源码修正推定。 |

## 检查实际能证明什么

构建、自动化和原生验收回答不同问题。**构建通过不证明回调接通；导入成功不证明真实业务可用；浏览器通过不证明 Windows 原生交互或视觉批准。**

| 检查 | 能证明的范围 | 不能据此推定 |
| --- | --- | --- |
| `ui:check --strict` | 有限 TSX/CSS/AST 规则能定位重复基础控件、可追踪的私有 DOM/样式修改、简单 overflow 类漏接及依赖能力身份问题。 | 没有所有重复实现、任意动态 class/复杂选择器正确、业务语义正确、审美或完整可访问性通过。未知包身份是“未确认”，不等于已知不支持。 |
| 类型与 Node 测试 | 公开类型兼容、被覆盖的纯逻辑和脚本输入/恢复规则。 | 真实渲染、操作系统权限、文件选择器、安装、签名或真实用户数据安全已经验收。 |
| 浏览器 E2E | 指定 Chromium、尺寸、主题和夹具下的 DOM、键盘、指针、焦点、滚动与生命周期。 | 所有 WebView2 版本、Windows DPI/字体、读屏器和真实中文输入法均通过；合成 composition 事件不是原生输入法验收。 |
| 固定包消费与模板检查 | 实际 tgz 的导出、类型、CSS、规范、身份/锁/摘要与代表性浏览器组合。 | 只要版本号相同就内容一致、所有业务组合可用，或生成模板的 EXE/安装链路自动通过。 |
| 升级/回退检查 | 合成 A→B→A 验证工具流程；真实历史版本检查验证两端共同 API、安装身份和恢复材料。 | 合成测试等于历史发布兼容；使用新 API 的完整业务源码可直接降级；业务数据库迁移安全。 |
| EXE 与 NSIS 构建 | 对应源码和依赖能够产生所记录的程序/安装包；需分别核对路径、时间和结果。 | 已运行正确安装副本、已完成文件选择/键盘/拖动、安装卸载、签名验证或用户认可。 |
| 某应用的原生验收 | 该程序、机器、WebView2、DPI 和实际执行场景的结果。 | 所有 SuKit 消费项目、全部组件组合或其他机器自动获得同样结论。 |

共享库记录尚不能替代各消费应用的真实路径选择及权限、转换引擎执行/取消、持久化、异常恢复、安装升级与卸载验证；跨机器的 100/125/150% DPI、真实中文输入法、读屏器和视觉认可也须按实际范围记录。没有覆盖的场景写“未验证”，不能仅因缺少测试就写“组件不支持”。[测试入口](TESTING.md)定义覆盖方式，[验证记录](VALIDATION.md)记录真正执行过的命令、产物和未覆盖范围。

## 维护方式

公共能力、默认行为、平台或分发限制发生变化时，同步更新本文相应分类和依据；接口合同仍维护在 API/类型/组件说明，执行结果仍维护在 VALIDATION，避免重复维护测试通过数量。修复后将问题移出当前缺陷清单，并写明进入哪个固定版本；尚在源码中的修复不能写成旧包已经获得。局部页面布局调整不要求为本文新增限制或审批项。

新增功能、组件或动作的完整实施与完成标准见 [WORKFLOW.md](WORKFLOW.md)，包括实际依赖核对、职责判断、交互合同、针对性验证、固定分发及授权范围内的桌面交付。

## 0.4.13 补充

DropdownMenu 鼠标关闭后的返回焦点不带错误键盘边框，键盘访问与 Escape 回焦保持指示；原展开/受控关闭合同不变。Checkbox 的可选 descriptionLayout=inline 仅调整说明布局，默认 below 保持；宽处同行、窄处自然换行，不让消费应用覆盖组件内部 CSS 或改变描述关联。

## 0.4.14 补充

LogEntry.level 兼容接收 progress，调用方按真实类型提供；进度日志不表达任务成功。两种密度使用整行语义背景、左色标和文字级别，高对比保留边线。数据来源、筛选、原始导出与有界历史继续由应用负责，阅读锚点和受控跟随不变；旧固定包不获得新外观或类型。

## 0.4.15 补充

Dialog 与 Tooltip 在共享层跟踪输入方式和浮层返回焦点。0.4.25 起，普通 Dialog、侧层和 ConfirmDialog 首次打开及关闭后重开均聚焦具名面板。程序返回入口时恢复相应输入方式的外观；鼠标返回时抑制该次 Tooltip。消费应用仍需管理业务窗口所属、异步请求与关闭行为。
