# SuVenir / Mono UI — 全组件可视化展示执行任务

日期：2026-10-24（Asia/Singapore，UTC+08:00）

建议保存路径：E:\11\SuVenir\SuVenir-Component-Showcase-Execution.md

## 0. 本轮目标与执行方式

请在现有 SuVenir / Mono UI 工程中直接实施本文件：完成 **4 个真实、可交互的组合场景 + 1 个全组件图鉴**，让用户打开 Mono UI Studio 后，能够找到、看到并操作当前已经实现的全部公开可视组件。

本轮属于现有能力的可视化展示与页面组合。交付重点是完整页面、可发现的入口、真实交互和可供用户判断的视觉效果。沿用现有组件、主题与应用宿主，保持既有组件 API、固定包和业务示例数据的边界。

按已确认的协作方式执行：本地代理实施、验证、正式 Windows 构建并提交推送；用户随后将提交交给 ChatGPT 做实际源码复核。请自主完成已明确工作，不停在方案、伪代码、截图概念图或等待第二次“开始”指令。

## 1. 开工基线：使用最新实际代码

本任务编写时只读核对的远端 main 为：

    8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931

提交标题：【苏忆】修复 TaskList 整批替换任务后的焦点回退。

当前事实：

- core、workspace、uiVersion、Lab 精确 core 依赖为 **0.4.1（维护源码，未归档）**。
- Lab 与模板应用自己的产品版本仍为 **0.1.0**。
- 最新固定组件包仍是 **0.4.0**，包含第九轮及此前能力；0.2.0、0.3.0、0.4.0 的 tgz 与元数据原样保留。
- TaskList 整批换成全新 ID 时回焦第一条新任务的分支已经存在，本轮保留该修补。
- 新界面仍属等待用户审美确认的草案。构建、自动化与截图不能替代用户视觉批准或 Windows 原生验收。

先检查当前分支、git status、最新 origin/main 与已有修改。若 main 已前进，按实际差异更新任务理解；上述 SHA 用于定位，不能据此 reset、回退或覆盖用户修改。不要把旧交接文件中的“0.4.1 未实施”和“TaskList 待修”继续当作当前事实。

本轮默认保持现有版本关系，不执行 ui:release、不生成新组件归档、不升级依赖、不打标签，不操作真实消费项目。

## 2. 必须先读的项目约定

总根：E:\11\SuVenir

工程根：E:\11\SuVenir\mono-ui-kit

按实际目录读取：

1. 总根 AGENTS.md、README.md。
2. mono-ui-kit/AGENTS.md、README.md、START_HERE.md、docs/DECISIONS.md、docs/VALIDATION.md。
3. apps/ui-lab/AGENTS.md、apps/ui-lab/docs/PAGES.md。
4. docs/DESIGN.md、docs/VISUAL_REVIEW.md、docs/TESTING.md。
5. packages/core/AGENTS.md、packages/core/docs/API.md，以及所用组件的专题 API；涉及相关边界时再读 docs/FILES.md、docs/VERSIONING.md。

保留所有旧 Prompt、计划/实施文档、归档及元数据、vendor、.ui-history、恢复材料、真实业务项目与用户存储。一次性探针及日志进入工程 .local/component-showcase/；正式回归进入 tests/；本轮确需交付的当前界面截图进入 preview/ 的独立目录。

沿用仓库已记录的正式 Windows EXE 构建与本子项目提交推送授权。Computer Use 另受仓库授权限制，优先使用命令行、API、现有 Playwright 自动化；本任务不要求通过原生 Computer Use 打开或操作用户桌面。

## 3. 已确认的现状与需要解决的问题

当前 App.tsx 有“所有项目、组件实验室、界面模板、版本与交接、设置”五个主导航；默认是“所有项目”。

组件实验室已经有八类真实示例：按钮、输入与搜索、选择与切换、状态与反馈、提示与浮层、文字与图标、排列与分组、数据展示。新组件已有展示，但分散在不同分类，部分主要交互位于较长的验证示例中。

“界面模板”当前只有“列表 / 详情、设置页面、操作弹窗”三张 PatternCard 结构缩略卡，点击后打开已有页面。用户需要的是能集中体验这些组件如何组成完整界面的展示入口。

本轮沿用这些实际实现，重点改善发现、组合和观看流程。

## 4. 导航与整体交付结构

### 4.1 入口

- 保留主导航现有 `templates` 身份和“界面模板”可访问名称，把其内容升级为“界面模板 · 组件展厅”。
- 使用公共 TabBar 切换下列五个展示页，默认进入“项目工作台”，直接显示可操作内容。
- 在现有“所有项目”或“组件实验室”页面头部增加清楚可见的“查看全部组件效果”入口，直接打开该展厅。
- 保留默认 `view='projects'`；原项目、设置、版本与实验室入口继续可用。
- 原有三张模板卡的入口能力保留，可在图鉴中的“页面模式 / 原有页面入口”区域紧凑展示。PatternCard 本身是结构示意，不能把它标成实际截图。
- 无需新增路由库、第二个应用、外部服务或 UI 依赖。

### 4.2 五个展示页

| 页面 | 首屏应能看到 | 主要可操作效果 |
| --- | --- | --- |
| 项目工作台 | 有数据的项目表格、搜索筛选、详情区、分页与操作 | 搜索、排序、勾选、列设置、查看、新建、确认删除、菜单与右键菜单 |
| 参数与设置 | 完整分组表单、数值联动、已保存状态 | 输入、选择、切换、折叠、校验、保存失败与重试 |
| 资源浏览 | 已展开的合成资源树、选中项、路径和右侧预览 | 树导航、模拟选择路径、拖动/键盘调分栏、空态与失败恢复 |
| 任务与日志 | 有任务的列表、当前任务日志、清楚的启动与查看入口 | 模拟执行、进度、取消、失败重试、过滤、暂停跟随、回到最新、复制 |
| 全组件图鉴 | 可搜索的完整清单、分组和真实示例入口 | 按中英文名称找组件、看状态、跳转到精确示例、查看布局与样式小样 |

每个场景提供“本页用到的组件”和“重置此场景”。组件说明应简短，可收起；主流程先展示内容与操作。技术测试开关、代码和说明放到次要区域，避免占满首屏。

## 5. 四个场景的具体要求

### 5.1 项目工作台

使用独立内存样例，至少 24 条稳定 ID 的记录，覆盖不同状态、类型、长中文与连续英文名称，使默认分页确实有多页可看。

必须能体验：

- Toolbar、SearchField、TabBar、SelectField 组合搜索与筛选；清空后恢复样例。
- DataTable 的升序、降序、清除排序；排序、筛选、分页数据处理放在应用层。
- Checkbox 的未选、已选、半选，以及不可选行；勾选与查看详情相互独立。
- Pagination 的翻页、每页数量、末页及空结果；更新结果后页码合理收敛。
- Popover + Checkbox 的列选择；保留必要列和窄窗规则。
- DropdownMenu 与 ContextMenu 的同一记录动作，键盘与鼠标入口都能操作。
- 点击记录可看到 SplitView、DetailHeader、DetailList、ItemIdentity 与 Badge 的真实组合。另保留 Dialog 的居中与侧层展示入口，不新增平行 Drawer 控件。
- 新建表单使用真实 Dialog 和公共字段；删除使用 ConfirmDialog；取消、处理中、失败保留与重试有可观察结果。
- 动作反馈区分持久 Notice 和短时 Toast；示例保存文案明确为本次演示内存状态。

优先复用 App.tsx 已导出的 ProjectList 和 model.mjs 中的纯筛选/排序/分页函数。若抽出应用层模块，保留现有导出兼容性，避免 App → Showcase → App 循环导入。不要把 Workbench 的真实持久化状态搬进场景。

### 5.2 参数与设置

做一个有明确主题的“批处理参数”示例表单，例如配置名称、说明、预设、执行方式、并发数、输出选项。字段只负责演示，不建立真实任务配置系统。

必须包含：

- TextField、TextArea、SelectField、Combobox；正常、空值、必填/错误、适用的禁用或只读状态。
- NumberField 与 Slider 共享调用方数值；显示已接受值，保留空值与提交规则，不把输入草稿当成已保存值。
- Checkbox、RadioGroup、Toggle、SegmentedControl；清楚显示不同交互的用途。
- Tabs 切换“基础参数 / 输出选项 / 说明”等真实内容；标签页采用现有手动激活语义。
- Collapsible 放高级参数，Accordion 放分组说明；折叠与标签页内的字段参与、已接受值、草稿和焦点沿用组件契约。
- SettingRow、Panel、Stack、Inline、Divider 等现有布局组合。
- 一次明确的保存操作，能查看加载、成功、持续错误和按当前值重试；错误不会因普通提示或无关操作被抹掉。

新表单的保存快照仅属于该场景，不写入 mono-preferences。现有 SettingsPage 继续维护原来的工作区名、主题、密度和版本列，不把本页虚拟参数塞进真实偏好。

### 5.3 资源浏览

把 TreeExamples、ResourceExamples 的真实组件组合整理成完整资源页面，主体清楚，额外边界开关收在“演示设置”中。

- 左侧 TreeView 使用内存树：多级目录、可选叶子、不可选分组、禁用项、长中文文件名。
- 右侧显示父级已接受选中的预览、DetailList、只读 PathField；不能用暂时焦点冒充已选资源。
- ResizablePanels 展示 LTR 左右双栏，支持指针拖动与键盘调整；调整过程中维持子组件实例与内容状态。
- 可编辑 PathField 的浏览动作明确标注“模拟选择”，可稳定触发成功、取消、失败及重试；手动输入、清除、只读与忙碌按现有 API 展示。
- 支持“正常资源 / 空资源 / 长路径”等确定样例，给用户明确恢复按钮。

不读取真实磁盘、不调用真实系统选择器、不推断路径是否存在；不扩展树多选、拖放或上下分栏。

### 5.4 任务与日志

复用 TaskLogExamples.tsx、task-log-model.mjs 中现有的有限模拟和身份保护。主要交互放到首屏；保留旧实验室示例和回归。

- TaskList 的等待、运行、成功、失败、取消五态均有清楚的观看入口，可通过可控运行或静态状态样例看到。
- 展示确定与未知进度、动作请求 pending、查看、取消、重试，以及失败消息持续可见。
- 任务选择驱动当前尝试日志；任务执行状态、动作请求状态、日志尝试身份继续分离。
- LogView 展示纯文本日志、等级筛选、跟随、主动阅读暂停、回到最新、清空与换行；保留局部滚动和锚点。
- 过滤隐藏数量与容量丢弃数量分别说明；保持每任务当前尝试最近 500 条上限。
- 复制使用点击时的确定文本快照；实际 clipboard Promise 成功才显示成功 Toast，失败 Notice 保留且可重试。
- 用 Skeleton、Spinner、Progress、EmptyState、Notice 展示加载、进度、空结果与错误；避免多个 live region 重复播报同一结果。
- 离开场景或重置后，旧计时器、Promise resolve/reject/finally、复制结果和通知不能污染当前场景。原有执行/操作/重置身份与 A→B→A 保护保留。

可将 SimulatedContent 的加载/空结果/失败能力作为该页次要演示区。静态五态样例的动作应如实说明为演示请求，动态执行继续使用现有模型。

## 6. 全组件图鉴：完整覆盖清单与定位

### 6.1 覆盖口径

本任务基线沿公开入口逐项盘点，共 **58 个可视组件、布局原语与页面模式**。另有 3 个 Provider、2 个 Hook、2 个运行时值；它们作为支撑 API 单列，不充当 7 个独立可视控件。

实施前再次沿 packages/core/src/index.ts 实际导出核对。如果后续 main 增加或移除公开 API，更新清单和口径，不为凑 58 而忽略真实变化。

建立一份应用层类型化展示清单，至少记录：英文导出名、中文名/检索别名、分组、场景位置、稳定示例目标、适用状态。搜索支持英文组件名与中文用途；无结果时给出清空搜索入口。

“已覆盖”必须有可到达的真实组件实例及可理解的示例。只用 import、代码文字、标签、CSS 模仿、结构缩略图或过期截图代替目标组件的实际渲染，不能算覆盖。CodeBlock、PatternCard 本身的真实实例则按其代码块/结构缩略图用途计入覆盖。

### 6.2 必须逐项覆盖的 58 项

| 分组 | 数量 | 必须有真实展示的公开导出 |
| --- | ---: | --- |
| 基础动作 | 3 | Button、ActionButton、IconButton |
| 基础字段 | 4 | TextField、SearchField、TextArea、SelectField |
| 基础选择与切换 | 3 | Toggle、SegmentedControl、TabBar |
| 基础浮层与反馈 | 3 | Dialog、Notice、EmptyState |
| 文字、基础布局与主题 | 7 | Badge、Text、Stack、Inline、Divider、Panel、ThemeToggle |
| 扩展组件 | 23 | Checkbox、RadioGroup、Tooltip、DropdownMenu、ContextMenu、Spinner、Progress、Toast、Pagination、NumberField、Slider、Popover、Combobox、Collapsible、Accordion、Skeleton、Tabs、ConfirmDialog、PathField、ResizablePanels、TreeView、TaskList、LogView |
| 页面模式 | 14 | AppShell、PageHeader、Page、Toolbar、DataTable、ItemIdentity、SplitView、DetailHeader、DetailList、SettingRow、CardGrid、PatternCard、CodeBlock、SwatchGrid |
| 图标 | 1 | Icon |

支撑 API 单列：ThemeProvider、TooltipProvider、ToastProvider、useTheme、useToast、actionRegistry、uiVersion。通过真实主题切换、提示、通知和动作示例解释其作用。不要把未公开的内部 Field 当成公共组件。

### 6.3 图鉴的观看方式

- 图鉴按分组提供精确示例入口；四个场景负责组合效果，已有组件实验室负责较完整的单组件状态。合理复用，避免把所有长示例同时挂载到一页。
- 每一项至少有可见用途说明、真实示例目标和状态入口。点击后能直接看到该组件，不只跳到一个还需自行寻找的大分类顶部。
- 布局原语和页面模式可以用紧凑的真实组合小样解释，并标注对应区域。AppShell 可以指向当前应用外壳及其主导航/内容区，不要求再套一个全窗口应用造成双滚动。
- 图鉴补齐 Button 变体、语义动作、Icon、Text、Badge、SwatchGrid、CardGrid、PatternCard、CodeBlock 等在业务场景中容易看不全的样例。
- 可以显示“可视组件与页面模式：已覆盖 X / Y”；X/Y 来自当前展示清单与真实覆盖核对，不硬编码一个未经检查的完成率。

### 6.4 跳转必须解决实际挂载与焦点

当前 ComponentsPage 只挂载选中分类，分类改变的 useLayoutEffect 会把 .ui-main 滚回顶部。请采用明确的类型化跳转请求，例如 category + exampleId + requestId，并在目标真实挂载后协调定位。

- 保持八个旧分类、默认“按钮”、一次只挂载一个 .lab-section。
- 普通分类切换继续回顶部；从图鉴主动跳转时定位目标标题/区域并给予合适焦点，避免被 sticky 分类条遮住。
- 在同一套导航/布局逻辑中区分两种意图，不用多个 setTimeout 与原回顶 effect 竞争。
- 消费完成后清除跳转请求；反复点击同一组件仍有效，未知目标有可理解的回退。
- 提供返回图鉴的入口，尽量恢复图鉴搜索条件与所选分组。
- 布局、图标等在展厅内展示的目标也必须可定位，不要求所有组件都绕到实验室。
- 不因新增图鉴改变旧实验室在分类间保留已接受值、清理当前示例通知与异步工作等规则。

## 7. 状态与 API 的真实边界

按适用性展示正常、悬停、键盘焦点、禁用、只读、加载、错误、空态、长文案。焦点与悬停通过真实交互看到；无需做全部 props 的笛卡尔积。

| 组件/能力 | 本轮应遵守的当前接口 |
| --- | --- |
| Button | primary / secondary / ghost / danger；sm / md；loading、图标、control / text treatment |
| ActionButton | create / save / delete / cancel / confirm / refresh / copy；复用登记动作 |
| Badge | neutral / positive / accent / danger |
| Notice | neutral / info / positive / warning / danger；静态状态墙使用 announce=false |
| Toast | neutral / positive；通过现有 Provider 与 useToast 真正触发 |
| Icon | 展示当前 26 个图标名；尺寸使用实际支持的 14/16/18/20/24/32 |
| Dialog | center / side；沿用现有 Portal、焦点和关闭规则 |
| TabBar / Tabs | 前者用于导航/筛选；后者是手动激活的内容标签页，非活动内容卸载 |
| RadioGroup / Combobox | 当前纵向单选 / 本地可搜索单选，按现有皮肤和行为展示 |
| DropdownMenu / ContextMenu | 普通项、语义项、分隔线；不虚构子菜单或勾选菜单 |
| DataTable | 受控勾选、选中、排序请求；应用负责实际排序、筛选与分页 |
| PathField / TreeView | 路径文字与浏览请求 / 内存树展开单选；平台功能属于应用层 |
| ResizablePanels | LTR 左右双栏 |
| TaskList / LogView | 受控任务快照与动作请求 / 有界纯文本日志 |

不增加多选 Combobox、树勾选、可编辑表格、虚拟列表、真实执行器、ANSI 终端、持久任务历史或文件系统集成。它们不属于本轮“把现有组件展示出来”的范围。

## 8. 页面实现、数据隔离与视觉要求

### 8.1 代码组织

- 页面与场景状态放 apps/ui-lab；可以新增 ShowcasePage、独立场景组件、showcase-registry、showcase-data 和少量页面布局 CSS。文件名可按现有风格调整。
- 公共控件、图标、语义动作全部从 @mono-ui/core 的公开入口使用。保持现有 Vite 开发 alias，不深层导入 core 源码。
- 不复制按钮、输入框、菜单、弹窗、树、任务行或日志容器的公共实现，不用局部 CSS 改公共控件内部皮肤。
- 页面 CSS 只处理排列、间距、区域尺寸、溢出与响应式；继续使用现有 tokens。
- 首选复用已有 Examples 及其状态模型；必要时提取应用层组合，保持旧实验室入口和测试语义。
- 本轮以现有 API 完成，不引入新的公共组件或全局主题改造。若发现阻塞展示的真实缺陷，先明确复现和影响，做最小兼容修正并记录验证。

### 8.2 演示数据与重置

- 新展厅数据只在内存中存在，稳定 ID、固定初始数据、可重复结果；初次进入应已有足够内容可看。
- 新场景进入时可从初始样例开始；离开时清理异步工作。内部 Tabs 等子视图需要保留的已接受值由场景父级管理。
- “重置此场景”只处理当前场景自己的状态、计时器、操作身份和通知，不清除其他页面的数据或通知。
- 不调用 Workbench persist/loadRecords/restoreDefaultRecords 修改项目存档，不写 mono-records-v1、mono-preferences，不清理 localStorage。
- 用户主动操作现有 ThemeProvider 切换主题可保持原有语义；场景重置不重置主题。
- 模拟成功、取消、失败的控制只影响该示例，不改全局 clipboard、存储实现或用户系统状态。
- 复制真实文本等用户动作按实际 Promise 结果反馈；模拟保存明确使用“演示”文案。

### 8.3 视觉与可用性

- 沿用当前克制中性色、细边框、清楚层级和适度密度，不引入装饰渐变、玻璃效果或新组件库。
- 四个场景要像可用的桌面工具页面：主内容、主要动作、次要设置层级清楚，避免把技术开关排列成整页测试仪表盘。
- 明暗主题使用同一结构；确保正文、辅助文字、边框、选中、焦点、禁用和错误可分辨。
- 检查 1280×880 与 960×680；主页面不出现意外横向溢出，浮层不出窗口，固定/粘性区域不遮焦点。
- 合理使用主内容滚动；表格、树与日志需要局部滚动时遵守现有组件边界，不把两套整页滚动嵌在一起。
- 用户可用 Tab、Shift+Tab、方向键、Enter/Space、Esc 走完主要流程；含菜单与弹窗的焦点交接真实可用。
- 长中文与长路径有可观察样例；不要靠强制截短标题、隐藏关键操作或减少内容掩盖布局问题。
- 视觉批准仍保持 draft，待用户看实际页面后判断。

## 9. 验证：检查新观看流程并保留既有能力

先对受影响范围运行定向验证，最后按本轮修改范围运行工程门禁。新增测试集中覆盖真实用户路径，不新增与实现逐行对应的空洞断言。

### 9.1 本轮新增/调整的有意义回归

1. 从“查看全部组件效果”进入展厅，五页均可进入，返回旧页面正常。
2. 图鉴搜索、无结果、每个登记目标的真实可达性；点击跨分类目标后实际组件可见，焦点不被分类条遮挡；重复跳转与返回图鉴可用。
3. 项目场景的搜索→排序→翻页→勾选→列设置→详情/确认操作，以及空结果恢复。
4. 参数场景的数值联动、必填错误、折叠/Tabs、保存失败与按当前值重试。
5. 资源树已接受选择驱动预览，分栏调整和模拟路径取消/失败/重试。
6. 任务场景运行、取消、失败重试、日志阅读与切流；重置/离页使迟到异步结果失效。
7. 场景重置/切换前后，隔离预置的项目与偏好存储原文不变；不清除其他页面通知。
8. 明暗两主题、标准与最小桌面窗口的主要布局、键盘与浮层流程。

保留旧 lab-categories、round7/8/9-lab、current-ui、workbench、列表、设置、浮层、任务/日志等实际断言。因明确新增入口需调整定位时，只调整相应定位或准备；不删除旧断言、不把失败改为 skip、不增加重试掩盖竞态。

### 9.2 命令与范围

命令在 E:\11\SuVenir\mono-ui-kit 执行；已有锁文件且需要安装时使用 npm ci。PowerShell 优先使用 npm.cmd 以保证参数转发。

```powershell
npm.cmd run verify
node scripts/check-ui.mjs --strict
npm.cmd run test:e2e -- --workers=4
npm.cmd run desktop:build
```

本轮涉及应用导航、多个场景与旧示例复用，最终完整 E2E 有明确回归价值；记录实际数量、退出码、重试/跳过和失败原因。不要复制此前 709/709 或局部 0.4.1 检查数充当本轮结果。

纯 Lab 页面组合无需重新发布组件包，也不要求无关的历史包升级/回退流程。若实际修改超出页面层，按受影响公共行为补充必要验证，明确原因。

## 10. 必须交付给用户看的当前界面证据

本轮需要实际运行新页面，并采集少量足以让用户看到效果的截图。使用项目现有 Playwright/命令行流程和隔离数据。

- 五个展示页各提供一张浅色和一张深色代表截图，共 10 张；可按需要补 1–2 张实际打开的菜单、Popover 或 Dialog/ConfirmDialog 状态。
- 截图使用新源码真实渲染，场景数据有内容且关键效果可见；图鉴截图能看出完整覆盖的入口，不只截空表或页面标题。
- 960×680 的布局须实际检查；只对需要解释的窄窗问题额外保留截图，不生成无意义的大量组合。
- 建议输出到 preview/component-showcase-20261024/，含一个简洁 index.html，可通过 preview/index.html 进入。保留旧预览和证据，不覆盖旧截图基准。
- 图片/页面标题写清场景、主题、截图基于的源码状态及“浏览器渲染”。构建前的截图说明使用本次工作区；提交后在交付消息给出对应最终 SHA，避免自引用提交哈希。
- 截图不应包含用户真实项目或敏感内容，不制作生成式效果图，不把 PatternCard 的示意结构当成完整页面截图。

用户应能直接看到截图，也能打开 EXE 实际点击。两种交付各自说明其验证范围。

## 11. Windows 正式构建与提交推送

按适用 AGENTS 执行本轮最终正式构建，不以 Vite 产物或旧 EXE 替代。

正式路径：

    E:\11\SuVenir\mono-ui-kit\apps\ui-lab\src-tauri\target\release\mono-ui-studio.exe

构建前如需解除占用，依据已有授权，先核对 PID 和可执行路径，只结束属于本工程的 Mono UI Studio / UI Lab 实例；不要批量结束其他应用、Node、浏览器或 WebView2 进程。

核对 npm.cmd run desktop:build 的实际退出码、正式 EXE 修改时间、实际 NSIS 输出，必要时记录 SHA-256。若使用临时构建目录排障，最终仍须更新正式路径；受阻则如实说明，保留已完成工作。

提交前检查总仓库状态，只暂存本子项目本轮相关改动，不夹带用户其他修改。按现有分支和已配置上游提交推送，不强推、不改历史、不强制暂存 target 或安装包。核对推送后的远端 SHA。

更新 apps/ui-lab/docs/PAGES.md 与必要的 START_HERE/VALIDATION 入口，写实际新入口、场景重置规则、覆盖口径、实际检查和未验证事项。保留旧历史，不批量重写历史记录。

浏览器检查、EXE 构建、实际 WebView2 操作、DPI/读屏器/中文输入法、安装卸载与签名各自说明。未实际执行的部分仍标未验证。

## 12. 完成标准与最终回复格式

以下内容全部可核对后，才能称本轮展示交付完成：

- [ ] 现有完整应用中已有四个可操作场景和全组件图鉴，入口明显。
- [ ] 当前公开可视组件逐项有真实可达示例；基线 58 项无遗漏，支撑 API 单独说明。
- [ ] 用户可以看到适用的默认、禁用、焦点、加载、错误、空态与长文案。
- [ ] 明暗主题、标准与最小桌面窗口实际检查完成，关键浮层/焦点路径可用。
- [ ] 新场景使用独立样例，重置与异步清理不影响旧页面、真实存档或其他通知。
- [ ] 旧八类实验室、项目与设置页面继续可用，相关回归与本轮工程门禁有真实结果。
- [ ] 当前页面截图及预览入口可打开，用户能直接判断效果。
- [ ] 正式 Windows EXE 与 NSIS 构建结果已核对，提交与推送已核对。
- [ ] core 维护版本及固定归档关系保持正确，旧材料和用户修改完整保留。

最终回复只需清楚给出：

1. 改了哪些页面；当前可视覆盖数量与尚有缺口（如有）。
2. 用户如何查看：打开正式 EXE → 左侧“界面模板” → 五个展示页；或者点击“查看全部组件效果”。
3. 正式 EXE 路径、截图/预览路径，并直接展示代表截图。
4. 实际执行检查的命令、结果、退出码与未覆盖事项。
5. 最终提交 SHA、提交标题、推送核对结果。

完成本轮展示后等待用户看效果及源码复核，不自动继续扩充组件。

## 附：本任务的源码核对依据

本执行文件基于只读源码核对与交接协作规则编写。文件本身不是新界面已实现、已截图或 Windows 已验收的证明。

- [当前交接与维护版本](https://github.com/suyi-92/SuVenir/blob/8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931/mono-ui-kit/START_HERE.md)
- [实际导航、现有模板卡和业务页](https://github.com/suyi-92/SuVenir/blob/8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931/mono-ui-kit/apps/ui-lab/src/App.tsx)
- [八类组件实验室与示例组合](https://github.com/suyi-92/SuVenir/blob/8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931/mono-ui-kit/apps/ui-lab/src/ComponentsPage.tsx)
- [公开入口](https://github.com/suyi-92/SuVenir/blob/8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931/mono-ui-kit/packages/core/src/index.ts)
- [基础组件](https://github.com/suyi-92/SuVenir/blob/8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931/mono-ui-kit/packages/core/src/components.tsx)
- [页面模式](https://github.com/suyi-92/SuVenir/blob/8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931/mono-ui-kit/packages/core/src/patterns.tsx)
- [实验室分类、挂载与清理回归](https://github.com/suyi-92/SuVenir/blob/8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931/mono-ui-kit/tests/e2e/lab-categories.spec.ts)
- [TaskList 已有焦点回退修补](https://github.com/suyi-92/SuVenir/blob/8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931/mono-ui-kit/packages/core/src/extensions/TaskList.tsx)

