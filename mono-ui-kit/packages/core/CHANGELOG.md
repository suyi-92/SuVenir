# Changelog

## 0.4.0 — 第七至九轮桌面扩展内部固定版本（2026-10-24）

保留 0.3.0 的全部公开能力，兼容新增 TaskList 与 LogView，并汇总此前未发布的 PathField、ResizablePanels、TreeView。旧 0.2.0/0.3.0 及元数据原样保留；独立应用显式升级，不自动改变真实消费项目。Lab/模板产品版本保持 0.1.0。

- TaskList/TaskListProps/TaskListItem/TaskStatus/TaskAction 展示受控任务快照：五种状态、已知/未知进度、持久错误、允许动作与状态交集，pending 请求与执行状态分开；取消/重试/查看只请求调用方。稳定行容器和更新前焦点归属使动作失效、移除或整行删除有局部回退，普通 tick/重排不抢焦。
- LogView/LogViewProps/LogEntry 展示有界纯文本日志；受控 follow 与内部阅读暂停分开，用户阅读历史优先。追加前判断近底（4px），稳定 ID 锚点适配过滤/裁剪/换行，切流失效旧测量，只调整本区滚动且不移焦。正文不逐行 live 播报、不解释 HTML/ANSI。
- Lab 新增“模拟批处理任务与日志”：有限模拟、执行/操作身份隔离、每流最近 500 条及容量丢弃计数、应用过滤/清空/复制。复制当前已保留且已过滤的确定快照，等待实际 Promise 成功后 Toast；错误持续 Notice，可重试，旧流/旧请求结果失效。没有真实文件/网络任务或平台插件。
- 包消费增加第九轮实际公开 JS/类型/CSS/文档检查，历史转换工具可显式 `--from` 选择已验证旧正式包，默认仍为 0.2.0。完整门禁、正式归档消费与 Windows 构建各自记录，构建不表示原生安装或视觉批准。

### 第七至八轮纳入内容

- 新增 TreeView/TreeViewProps/TreeViewNode：稳定唯一非空 ID 的内存树，展开与单选分别受控；方向键和标签前缀仅移焦，Enter/Space/行点击才请求默认动作。父级拒绝或延迟接受时结构和选择外观保持实际参数值。
- 禁用沿祖先继承，仍可聚焦发现；不可选分组可切换展开且不禁用后代。隐藏选择保留，空/冲突 ID 显示命名空态且不触发业务回调；真实 DOM roving 入口及动态数据焦点回退只在树拥有焦点时生效。
- Lab 在“排列与分组”新增“树形资源浏览”：复用 ResizablePanels 与只读 PathField，预览从已接受 ID 派生，分类切换保留独立会话状态；控制面板与正式回归覆盖拒绝、删除、替换和空树恢复。保留第八轮公开入口消费；旧固定 0.3.0 继续只验证前六轮。

- 新增 PathField/PathFieldProps，组合 TextField 与共享 IconButton。受控原始字符串直接参与原生表单，清除后按焦点归属回到输入；disabled/readOnly/busy 限制修改入口，busy 保留表单值。公共层只发选择请求，不执行平台或文件操作。
- 新增 ResizablePanels/ResizablePanelsProps/ResizablePanelsSize：LTR 左右双栏，主栏尺寸为扣除分隔条后宽度的百分比；受控请求或非受控初值，拖动/键盘、接受后的一次完成与取消清理，两槽持续挂载。
- Lab 使用明确标注的模拟选择器与合成资源预览，成功、取消、失败重试、请求代次/目标/外部更新防护只属于应用会话。切分类保留已接受路径和比例，不写用户存档。
- 修稳 R6-1～R6-3：Confirm 测试动作前暂停时钟，Select 夹具暂停真实退出动画并正常 finish，Combobox 在候选关闭时设置 reset 准备值；保留原断言，不改变已发布组件行为。

以上第七、八轮记录保留当时实施边界，这些能力在 0.4.0 汇总；固定 0.3.0 不包含 PathField/ResizablePanels/TreeView/TaskList/LogView，0.2.0/0.3.0 归档和元数据保持原字节。

## 0.3.0 — 内部固定版本交付（2026-10-23）

兼容新增内容 Tabs、ConfirmDialog，并汇总 0.2.0 之后的 Notice 手动关闭、Toast 进出场动效、TabBar 换行、NumberField、Slider、Popover、Combobox、Collapsible、单开 Accordion 和 Skeleton 及相应修补。旧 0.2.0 归档保持原字节；独立应用需显式升级固定包。视觉仍为待用户确认的草案。

### 2026-10-23 — 内容 Tabs 与公共确认框
Tabs 固定水平、手动激活，以受控稳定 value 显示内容；左右/Home/End 移焦，Enter/Space/点击才请求切换。无效身份排除并诊断，禁用仅限制用户激活，不覆盖父级有效选择；非活动内容卸载，字段退出 FormData/required，已接受值由调用方持有，程序切换先清理草稿和 Combobox Portal 再按归属回焦。TabBar 保留导航/筛选和换行用途。
ConfirmDialog 使用有标题/说明的模态 alertdialog，复用 Dialog 外观和 ActionButton；初始聚焦取消，遮罩不关闭，无额外关闭叉。确认只请求业务执行，busy 阻止重复确认与用户关闭，错误由调用方保留和清除；open 始终由调用方决定。共享菜单回焦、Toast 宿主、Select 模态范围兼容 alertdialog；非模态 Popover 通过实际触发关系保留其所属模态和菜单回焦，不扩大背景交互范围。
精确新增 Radix Tabs/AlertDialog 1.2.1，复用现有依赖，不升级其他包。Lab 加入真实字段关联的参数/预览/说明和模拟异步确认；删除项目、恢复示例记录迁移至公共 ConfirmDialog，目标、存储、备份、持久错误与迟到结果处理留在应用。Lab/模板产品版本独立维持 0.1.0。

配套工具保留合成测试包流程，并支持最终正式归档公开接口消费及真实 0.2.0 升级/回退验证；这些属于源码工具，核心包仅携带公共实现、类型、CSS、API 与规范快照。归档须通过全部门禁后生成，实际结果和产物摘要在源码 VALIDATION.md，校验值不表示视觉批准、原生安装或签名验收。

以下研发记录保留各轮当时“未发布”的过程含义，以上能力在本版汇总，不重复计为 0.2.0 新增。

### 2026-10-23 — Collapsible、单开 Accordion 与 Skeleton
先修正 Combobox Lab 存档保护回归读取的偏好键，进入应用前预置可辨识合法偏好，并核验非空原始字符串及真实记录存档在交互/分类切换后保持一致。
通过生成器新增 Collapsible/CollapsibleProps、Accordion/AccordionProps/AccordionItem 和 Skeleton/SkeletonProps，精确新增 Radix Collapsible 1.2.1、Accordion 1.3.1，复用现有传递依赖。折叠触发器复用 Button/图标，受控拒绝不提前隐藏；Accordion 仅垂直单开/允许全部收起，稳定 ID、可选 heading 层级、方向/Home/End 导航与禁用保持父值有明确边界。
关闭立即卸载字段和 Combobox 候选，已接受值由调用方保存，关闭字段不参加 FormData/required。私有焦点快照在 DOM 删除前判定内容及实际 Combobox Portal 归属、删除后才回焦，避免程序收起人为 blur 提交 NumberField 草稿；已在外部或新标题的焦点保留，disabled/移除使用局部程序性回退。不改变已有 NumberField、Combobox 或 Popover 公开契约。
Skeleton 提供有限 text/list/block、尺寸与行数，整体装饰隐藏、无 Tab 停靠点，减少动态效果时明确停止动画。Lab 在“排列与分组”加入高级选项真实表单和分组说明，在“状态与反馈”加入本地模拟加载/成功/空/持久失败及当前条件重试；accepted 值、aria-busy、唯一状态播报、任务代次和卸载清理由 Lab 管理，不写真实偏好或项目存档。
维护公共契约、Lab、真实隔离 tgz 公开类型/CSS/表单/交互回归，保留安装、升级、回退及三类模板流程。以上为未发布源码，不覆盖固定 0.2.0、不升级真实应用；实际执行和 Windows 限制见工程 VALIDATION.md。

### 2026-10-23 — Combobox 本地单选与 Popover 复核修补
修复 Select 在 Popover 内打开后吞掉同级控件首次原生点击的问题，存活指针范围同时覆盖真实面板及合法页面/父 Dialog，保持遮罩和退出清理。Popover 初始焦点逐个跳过 hidden、不可见、inert、disabled 目标，并核对实际 focus 成功后才停止。
通过生成器新增 Combobox/ComboboxProps/ComboboxOption，复用 Field、输入与 IconButton 及既有 Radix Popover 定位，不添加依赖。受控 string|null 选择与 query/活动候选分离，本地中英文子串过滤、稳定身份、重复标签、禁用与空结果、清除/拒绝/候选变化、IME 与分层 Esc 有明确边界。FormData 只提交一个有效已选 ID，缺失项投影空值，required、外部 form 与可取消 reset 读取受控选择。
Lab“输入与搜索”新增16项本地项目表单与公共 Dialog 组合，NumberField 参数和实际提交结果留在调用方；新增专项和真实隔离 tgz 消费回归。能力尚未进入固定0.2.0；不发布组件、不升级真实应用，实际检查与原生限制见工程 VALIDATION.md。

### 2026-10-23 — Popover、列表列选择与数值复核修补
修复 NumberField 越界草稿的方向键/加减按钮：先归一化到合法格点，再朝范围内部步进；required 与 FormData 统一按已提交值判断，保留必填可访问语义，空草稿不再阻止有效已提交值的 requestSubmit。Slider 将拖动期间的键盘调整并入同一指针操作，取消后旧指针移动/释放不再产生完成回调。数值草稿或活动操作通过共享取消机制先消费 Escape，公共 Dialog/Popover 留到闲置后的下一次 Escape 关闭。
通过现有生成器新增 Popover/PopoverProps，精确依赖 Radix Popover 1.3.1。采用受控 open/onOpenChange、单个共享按钮触发器、明确 title/description、非模态焦点与边缘避让；支持字段、Checkbox、SelectField 和按钮组合。关闭按来源保留外部焦点、返回有效触发器或让新 Dialog 优先，退出及卸载清理指针/焦点影响。与 Dialog 遮罩、Select/Menu 的最上层关闭规则协同，长内容受限滚动，沿用明暗浮层参数。
UI Lab 在“提示与浮层”加入示例，在“所有项目”通过 Popover/Checkbox 调整状态、类型、更新日期三个可选列。会话列状态留在 Workbench，名称/操作列和 DataTable checking 保留，版本列仍唯一使用设置中的 showVersion；列显隐不改变排序、分页、选择、记录或偏好保存。隐藏活动排序列时只投影可见表头状态，表格外排序说明与清除入口保留，响应式隐藏不回写列选择。
补充数值、浮层/列表组合及当前源码真实隔离 tgz 的类型、样式、交互消费检查，保留安装/升级/回退与三类完整模板流程。不发布组件、不覆盖 0.2.0 固定归档、不升级真实消费项目；实际执行结果和 Windows 原生限制见工程 docs/VALIDATION.md。

### 2026-10-23 — NumberField 与单值 Slider
新增 NumberField/Slider 及公开 Props，通过现有生成器创建组件并抽取私有 Field 复用标签、说明和错误；加减入口沿用 Button，Slider 使用原生水平 range，无新增依赖。共享十进制格点规则统一范围、步长、半步舍入、小数连续步进及非有限/无效配置处理，不在挂载时回写业务状态。
NumberField 区分可空受控值与文本草稿，保留负号、小数、粘贴、选区与 IME；失焦/Enter 提交、非法恢复和错误、方向键/按钮步进、受控拒绝、外部更新及表单 reset 有明确边界。Slider 区分变化与单次完成，覆盖键盘/拖动、拒绝、真实取消、外部重置、禁用和卸载；取消不回滚已接受值，结束监听和延迟 reset 均受生命周期保护。
UI Lab「输入与搜索」增加数值参数组合、整数/小数/空值/禁用/只读/错误/长说明、拒绝与外部重置，保留 Progress 原有越界演示。增加纯数值、真实浏览器及当前源码隔离 tgz 的公开类型/CSS/受控组合验证；版本与交接继续区分源码能力和既有 0.2.0 固定归档。本轮不发布组件、不覆盖固定包、不升级已有应用；实际执行结果及 Windows 限制见工程 docs/VALIDATION.md。

### 2026-10-23 — Notice 手动关闭与项目页体验
Notice 兼容新增可选 onDismiss、dismissLabel 与公开 NoticeProps，关闭入口复用 IconButton；只请求调用方关闭，不内置计时、隐藏状态、全局 Esc 或焦点移动。保留旧调用、五种语义和播报规则，正文换行与关闭入口布局由公共样式统一处理。UI Lab 项目页提供可反复开启的持续提示体验，关闭后回到体验入口；组件实验室分类移除多余长分隔线。仅更新源码，不覆盖 0.2.0 固定包。

### 2026-10-23 — TabBar 多项换行与实验室分类统一
TabBar 在窄容器中按项换行，保留原有字体、下划线、键盘与受控调用方式。UI Lab 顶部八类导航改为复用与项目列表相同的 TabBar，继续只展示当前类别并保留切换清理规则。此项仅更新源码，不覆盖 0.2.0 固定包。

### 2026-10-23 — Toast 进出场动效
共享 Toast 增加轻微位移与淡入淡出，沿用公共 motion tokens。Provider 关闭时保留退出过程，立即停用交互并移出可访问目标，动画结束不重复回焦；关闭中同文消息可重新发送，减少动态效果时直接移除。保留三条上限、活动去重、计时暂停、F8 / Esc 和 Dialog 配合，公共调用不变。明确短暂成功反馈用 Toast，持久错误与重试用 Notice；项目保存成功继续只显示一份 Toast。此项仅更新源码，不覆盖 0.2.0 固定包。

## 0.2.0 — 内部固定版本（2026-10-22）

将选择控件、提示与菜单、状态反馈、DataTable 受控勾选/排序、独立 Pagination 及 SelectField 焦点修复汇总为内部 `.tgz`，包含公开 JS/类型/CSS、组件文档与规范快照。保持现有接口兼容；数据筛选、比较、分页、存储及业务选择策略仍由消费方负责。

视觉与交互变化包括统一控件状态、Page 滚动范围、浮层回焦和 Toast 阴影；鼠标选择后 SelectField 不再持续高亮，键盘焦点提示保留。版本固定不表示视觉批准、Windows 安装验收或安全认证。

配套应用生成器支持机器项目名、显示名称与应用标识，完整模板通过实际归档安装和运行验证；模板生成应用和 Lab 的产品版本继续独立管理。只生成内部固定包，不向公共 npm 发布、不自动升级已有应用。以下为本版本纳入的研发记录，“未发布”等过程描述表示各阶段当时状态。

### 2026-10-22 — SelectField 鼠标选择后焦点外观修复
修复下拉菜单用鼠标选择后触发器持续高亮：保留 Radix 真实回焦，公共 SelectField 区分指针与键盘输入，关闭后仅键盘焦点显示焦点环。鼠标与键盘混用、Tab 返回、Esc、打开态、错误边框及强制颜色模式保持可用；不修改公共参数、业务数据或页面皮肤。补充真实分页与弹窗的深浅主题回归。

### 2026-10-22 — 独立受控 Pagination
新增 Pagination/PaginationProps，复用 Button、SelectField 和共享样式。受控页码从 1 开始，显示页码/范围/总数及可选每页数量；处理零条、单页、末页、异常数字和重复/无效选项。仅交互请求发出变化，父组件拒绝时保持 props 显示，归一化不回调、数量变化不隐式重置页码。原生导航、键盘、状态播报与窄容器换行沿用公共行为；core 不取数、切割记录、存储或清空业务选择。
UI Lab 项目列表按筛选、完整结果稳定排序、分页处理，默认 10 条，可选 5/10/20；当前页选择与相关变化清空、搜索/筛选/排序/数量变化回第一页、删除后页码收敛、新建置顶、完整记录 ID 详情和菜单目标均留在业务层。翻页与排序不写存档，也不清除持久错误。组件示例、公开文档、隔离多页浏览器回归与真实包消费覆盖分页。不新增批量操作、虚拟滚动或可编辑表格；实际检查见工程 docs/VALIDATION.md。

### 2026-10-22 — DataTable 单列受控排序
Column 兼容新增 sortable；DataTable 配套接收 sort/onSortChange，公开 DataTableSort/DataTableSorting 类型。表头复用 Button，按无排序、升序、降序、无排序循环；切换列从升序开始，仅当前排序 th 带 aria-sort，保留原生 table、键盘、焦点和旧调用。父组件不接受回调时不提前更新，core 不比较数据、不重排 rows、不清空业务勾选。
UI Lab 项目列表支持名称与更新日期，筛选副本整体稳定排序；中文、数字名称与日期比较留在应用，相同值保持原顺序，清除恢复默认，新建恢复置顶，不修改 records 或因排序写存档。可见工具栏保留排序状态与清除入口，兼容窄窗隐藏日期列；详情和两种菜单继续按记录 ID 操作。补充组件示例、受控/键盘/ARIA 与业务顺序回归，并在真实固定包消费中覆盖最小排序契约。未新增依赖、分页或组件发布；实际检查见工程 docs/VALIDATION.md。

### 2026-10-22 — Toast 阴影与弹窗内关闭
通知滚动容器为阴影和键盘焦点环留出绘制空间，修复连续通知左右和底部的硬裁切；保持页面卡片宽度、右下位置、既有阴影 token 与长消息滚动。Dialog 内使用相同留白，并保留原有内容滚动额度。
修复已存在通知移入 Dialog 后仍被旧 Radix 层禁用指针的问题：只在当前打开的 Dialog 内恢复通知交互，保留实例与剩余计时；手动关闭时接续 Radix 移到容器的焦点，转向剩余通知或返回来源。补测超长通知滚动后依次关闭、返回焦点与锁清理。公共接口、依赖及锁文件不变。

### 2026-10-22 — 加载、进度与短消息
从 Button loading 提取共享 Spinner：正常独立布局、12/16/24px、独立状态说明与装饰类型互斥；按钮尺寸、原文字占位、禁用及 aria-busy 保留。新增 Radix Progress 1.2.1，受控展示有限值/未知进度，处理越界、非有限值及无效 max；减少动态效果时停止圆环和未知进度动画。
新增 Radix Toast 1.3.1、ToastProvider/useToast 与公开类型，统一容器、5000ms、最多三条、活动同文同 tone 合并且不续时、手动/接口关闭及悬停/焦点暂停。通知不抢焦点；稳定容器跟随当前 Dialog 的可访问范围，支持 F8、逐层 Esc、返回来源及卸载清理。锁文件只新增这两个包，未升级原依赖。
UI Lab 状态反馈增加明确标注的模拟任务、尺寸/边界/连续消息及调用示例；任务代次与定时器留在应用，取消/重启/离页使旧回调失效。复制项目名称等待实际写入成功后显示 Toast；失败用可重试 Notice，记录读取/未保存与设置保存失败保持持久提示；成功组合仅播报一次。补齐真实包消费及浏览器回归，保留选择控件、菜单、Select/Dialog 与数据保存检查。实际结果、Windows 构建及原生限制见根 docs/VALIDATION.md；不发布组件或升级真实消费项目。

### 2026-10-22 — 共享右键菜单
新增 Radix ContextMenu 2.4.1 及 ContextMenu/ContextMenuProps/ContextMenuItem 公开入口；锁文件只新增该依赖，复用已有 Radix Menu。MenuItem、actionRegistry 映射和项/分隔线/危险/禁用视觉由普通菜单与右键菜单共享，DropdownMenu 旧项类型与接口兼容，触发和焦点机制各自保留。
DataTable 仅增加可选 renderRow 组合真实 tr，UI Lab 每行同一份配置用于更多与右键菜单；名称直接查看、复选与详情独立、原删除确认和异步复制反馈保留。Dialog 从两种菜单捕获明确返回目标，菜单退场不抢新弹窗焦点；目标删除/卸载/禁用后在存活弹窗或主内容中后备聚焦。输入区域保留原生 contextmenu，无全局禁用、合成/重放 click 或 Select 指针补丁。
实验室补状态、长中文、禁用、输入原生操作、Dialog 内菜单与调用代码；新增契约和真实列表回归，真实 tgz 消费加入 ContextMenu 类型/CSS/Portal/原生键盘/弹窗交接。实际执行与 Windows 构建见根 docs/VALIDATION.md；没有组件发布、标签或真实消费项目升级。

### 2026-10-22 — 提示与普通操作菜单
新增 Tooltip/TooltipProvider、DropdownMenu 与公开类型；只增加 Radix Tooltip 1.4.1、DropdownMenu 2.2.1 及必要传递依赖。Button 类型支持 React 19 ref，IconButton/ActionButton 继续沿用同一实现。
操作菜单复用 actionRegistry；与 Dialog/Tooltip 的焦点衔接局部处理，不改 Select 底层或复制其指针特例。菜单/提示外观采用现有控件 token。
UI Lab 项目行更多菜单提供详情、复制名称、删除确认，复制结果与未保存状态分别反馈。保留 Checkbox/RadioGroup/DataTable 勾选及直接查看入口。实验室补参数、长中文、禁用/危险、弹窗组合和调用代码。
保留既有回归，新增动作浮层/真实列表测试；真实 tgz 消费检查加入四组件类型、CSS、表单、键盘、Portal 与弹窗衔接。未公共发布，视觉仍待用户判断。

### 2026-10-22 — 第一批选择控件
新增 Radix Checkbox / RadioGroup 的共享受控封装、公共类型与导出，复用字段文字、边框、焦点、错误和明暗参数；支持半选、禁用、可点击标签、键盘和 name/value/form/required 表单契约。RadioGroup 分别关联组与选项标签，处理快速方向键后异步焦点仍需选择，以及无名/禁用值的组级必填校验。
DataTable 兼容新增 checkedKeys/onCheckedKeysChange/getRowLabel/isRowCheckable，与 selectedKey 独立；表头只切换传入可选行，保留范围外 key。清空/删除等业务规则留在 UI Lab，新增实验室参数、状态与设置式表单组合。只新增两个 Radix 直接依赖及所需传递依赖，不升级原依赖、不发布组件版本；测试、截图与 Windows 构建结果见根 docs/VALIDATION.md。
为选择控件、字段与表格补充局部定位范围，使隐藏标签、原生校验输入与表格 caption 保留在所属滚动内容内，避免长实验室和窄窗关闭详情后撑出文档滚动；未改字体、布局或全局视觉参数。

### 2026-10-22 — 页面滚动范围
独立 Page 使用文档滚动，共享 CSS 不再全局锁定 body。AppShell 在自身视口内限制溢出并保留唯一主内容滚动区，Dialog 仍沿用 Radix 的背景锁定与内容滚动。公共 props、视觉参数和依赖不变；实际验证与 Windows 原生限制见根 docs/VALIDATION.md。

### 2026-10-21 — 公共组件行为与数据保存流程收尾
Field 将空白失焦监听移到冒泡阶段，尊重 preventDefault，只对主要指针的普通左键非交互空白主动失焦；外部控件、选区、右键、修饰操作与 Portal 保持原生意图。
Select 退场菜单和定位容器不再拦截后方目标；保留单击衔接、动画、范围计数及 Radix 焦点管理。补测并写清占位/真实空值、required、FormData、form.reset 与 autoFocus 现有契约，未改变公开 props 或既有空值语义。实际执行范围见根 docs/VALIDATION.md。

### 2026-10-21 — Select 单击衔接
展开菜单后，点击同一交互范围的文本框、其他 Select 或按钮，关闭当前菜单并正常处理这一次原生指针操作；不合成点击，不把悬停项当成确认。指针范围覆盖退场动画，按挂载生命周期释放，保留 Esc/确认回焦、禁用行为与弹窗遮罩边界。公开 props 不变；回归与原生限制见根 docs/VALIDATION.md。

### 2026-10-21 — 组件交互与实验室完善
字段标签缩到文字范围，点击旁边或外侧空白退出焦点；SearchField 增加可选 label，清除与键盘行为保留。Select 按关闭来源区分焦点返回：Esc/确认返回触发器，外侧指针关闭不残留高亮。
菜单、Dialog/侧层增加轻量进入退出动效，主题改变平滑过渡语义颜色，均适配 reduced-motion。按钮图标描边与箭头字形更清楚，原尺寸、加载占位和截断规则保留；SettingRow 标签与控件按行对齐。
Notice 兼容新增 info/warning、title 和 announce，五种语义在实验室展示，静态示例不广播。未新增依赖或发布版本；实际检查与原生限制统一见根 docs/VALIDATION.md。

### 2026-10-21 — 局部精修与边界修复
增加仅影响列表行间距的 data-list-density，保留显式控件密度能力；Button 单行文字可省略，图标、React children、导航计数与 loading 占位保持原语义。
ItemIdentity 名称维持原字号与字重，说明复用 small 字号/行高并增加 2px 间隔；Select 以勾号表达已选中、背景表达当前活动，禁用优先；Toggle 使用独立语义圆点颜色改善深色关闭态。
公共 props 保持兼容。实际验证与未验证范围见根 docs/VALIDATION.md，视觉待用户确认。

### 2026-10-21 — 现有界面视觉校准
统一页面标题 22/30、分组标题 15/22、主要内容和正文 14/22、辅助内容 12–13px；保留现有字体，移除名称的局部 13px 覆盖。
协调 216px 侧栏、48px 顶栏、64px 双行列表、控制区及列宽；设置保持平整分组与单一保存入口。共享控件的菜单、状态、边框和浮层分别校准明暗主题，公共接口不变。
该阶段检查与同条件截图见根 docs/VALIDATION-HISTORY.md；保留既有交互和本地数据，视觉仍待用户评估。

## 0.1.1 — 当前页面与控件打磨（源码草案）
统一中性主题、文字/容器比例、焦点和展开状态；完善受控布局、标签内容宽度、搜索清除、列表选中及长文本；详情复用 Dialog side 形态；设置平整分组和单一保存入口。
本机补验修正顶栏不受支持的图标尺寸；该阶段完整类型、构建、14 项 Node 测试与 42 项全应用 E2E 通过，保留当前布局和 2px 焦点设计。当时 Windows 仅确认 dev 编译与启动；历轮范围见根 docs/VALIDATION-HISTORY.md，当前限制见 docs/VALIDATION.md。


## 初期开发记录（已纳入 0.2.0）
修复所有按钮变体的 hover/pressed 对比；IconButton 显式方形尺寸，loading 不改变按钮宽高，加载状态保留变体配色。
字段共用标签、说明、错误与 required 结构，增加贴边焦点 halo、错误聚焦、禁用与只读状态及 forced-colors 回退。
SelectField/Dialog 内部统一 Radix Primitives；保持公共调用兼容，补齐菜单状态、边界避让、空值/禁用选项、嵌套关闭及焦点返回。长弹窗仅滚动内容区。
该阶段验证见根 docs/VALIDATION-HISTORY.md，保留的明暗证据从 preview/index.html 查阅；视觉仍待用户确认。

修正 TextField/TextArea 的 autoFocus 在原生 Dialog 打开时失效的问题；保持现有接口与外观。
长工作区名、项目详情标题和描述按容器宽度换行，避免连续英文或标识符溢出。
验证：在实际 Vite origin 补充初次打开、重新打开及 Escape 返回触发按钮的端到端焦点检查。
补充明暗主题下最长合法工作区名、项目名与描述的布局回归检查。

## 0.1.0 — 初始交接源码
共享控件、语义动作、桌面页面模式、明暗主题、交互调试台、模板与版本脚本。
视觉：初始草案，尚未得到用户确认。
验证：见根 docs/VALIDATION.md；不能将源码交付记为 Windows 发行通过。
