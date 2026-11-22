# 从这里接手 SuKit

这是当前工程唯一的接手入口。SuVenir 是 Git 总根，`SuKit` 是共享 UI 工程；目录、职责和常用命令见 [README.md](README.md)，开发边界见 [AGENTS.md](AGENTS.md)。

先读 [最新实际验证与限制](docs/VALIDATION.md)，再读目标目录的 AGENTS 和专题文档。历史执行结果只在 [VALIDATION-HISTORY.md](docs/VALIDATION-HISTORY.md) 查阅；不要把旧截图、报告或包清单当成当前状态。

0.4.17 起，居中 Dialog 与 ConfirmDialog 默认支持按住标题区拖动，双击标题回到中央，位置限制在窗口内，再次打开自动居中。需要固定位置时传 `draggable={false}`。表单焦点、草稿、Select 菜单和关闭返回焦点沿用共享实现。详见 [API](packages/core/docs/API.md) 与验证记录最新条目。

2026-10-28 工程目录与展示软件品牌已统一为 **SuKit**，正式程序为 [sukit.exe](apps/ui-lab/src-tauri/target/release/sukit.exe)，桌面快捷方式为 `SuKit`；**0.4.29** 起内部组件包与调试台包身份进一步统一为 `@sukit/core` 与 `@sukit/lab`（新正式归档 `sukit-core-0.4.29.tgz`，历史 `0.4.28` 及更早 `mono-ui-core-*.tgz` 归档、应用标识和存储键原样保留）。根目录旧任务文档的恢复位置见 [文件与清理](docs/FILES.md#2026-10-28-总根任务文档整理)，本次实际检查见验证记录最新条目。下文的自然正向编排和工作台验收描述保留前一轮背景。

当前查看入口为 **正式 EXE → 所有项目 → 新建项目**，创建后直接进入项目工作区；已有项目点击名称查看详情，再点“打开工作区”。沿 **资源 → 处理配置 → 任务与结果** 操作：添加文本或 JSON、勾选输入、保存规则并开始处理，在其他页面继续工作后回来查看同一批次的日志和结果。生成的 JSON/Markdown 可完整预览和复制；逻辑路径仅用于清单定位，不读取磁盘。

所有业务页面使用原有唯一项目集合。资源、备注和成功保存配置以项目 ID 关联，存入独立的 `mono-workbench-v1`；草稿与成功快照分开，普通导航保留草稿。运行批次保存输入与配置快照，取消/重试有独立请求和尝试身份，跨页和跨项目继续执行。任务和日志只在应用会话中保留，关闭应用后不恢复运行。读取异常时保护整份原存档；重新读取和确认备份恢复位于工作区提示中。原项目存档与全局偏好格式不变。

最新连续流程画面与应用实际生成的 JSON/Markdown 见 [工作台体验验收](preview/integrated-workbench-20261024/index.html#experience-20261025)，详细数据、保存、执行规则与简短组件位置见 [页面与状态](apps/ui-lab/docs/PAGES.md)，本轮实际结果与未覆盖范围见 [验证记录](docs/VALIDATION.md)。两条受控负向修复和完整工作台验收材料已接受；本次只把两条自然正向测试的关闭观测与 B 聚焦合到浏览器回调，减少关闭后协议往返，保留自然动画、真实 Enter、旧节点状态/身份、内部初始焦点和最终 B 回焦。独立 Linux 联合 55/56 与随后单 worker 2/2 分别保留，不能据此认定产品焦点缺陷。没有新增体验反馈，产品行为与现有界面未改，完成本轮门禁后停止并等待用户反馈。旧“界面模板 → 组件展厅”、全组件图鉴和八类实验室保留为独立开发工具；它们的场景重置/离页清理契约只适用于隔离示例。历史 [组件展厅截图](preview/component-showcase-20261024/index.html) 仍保留，不代表当前工作台。

当前维护版本为 **0.4.29**（`@sukit/core` / `@sukit/lab`），保留 0.4.28 的 SelectField 隐藏候选滚动按钮、Combobox 自由输入与菜单淡入，0.4.25–0.4.27 的弹窗具名面板初始焦点与非模态导航，以及 0.4.24 的 `ui-reduced-motion` 局部减少动态效果。0.4.22 起 SelectField 已选长标签单行省略、候选完整换行，完整标签、可访问名称与提交原值保留。继续提供 Dialog 公开激活 ref、稳定回焦和模态所属浮层交接；保留 `grip` 六点拖动把手和 `columns`、`rows` 公共分屏图标。标题区悬停及移动使用普通箭头，交付 Dialog/ConfirmDialog 默认标题拖动、菜单工具窗焦点与外部表单生命周期修复，保留 0.4.15 的 Dialog/Tooltip 输入方式合同及 0.4.14 日志整行语义色。固定包消费按精确能力验证，独立应用显式升级；当前归档与验收结果见 [验证记录](docs/VALIDATION.md)。0.4.13 修复鼠标关闭菜单后的错误键盘焦点边框，并提供 Checkbox 行内说明布局；0.4.12 支持顶层 Dialog modal=false 的非模态工具交互，并让四类浮层入口在展开期间保持选中；0.4.11 修正关闭按钮继承拖动标题提示；0.4.10 兼容新增 `Dialog size="wide"`、`Page fill` 与 `LogView viewportHeight`，改善宽参数表单及随窗伸展的日志阅读区，紧凑级别使用文字和语义浅底标记；默认尺寸与原阅读/焦点合同保持。0.4.9 的 Panel 可选 `fill` 实现拉伸卡片正文及 footer 靠底，应用负责父级布局与包装容器的高度传递；Notice 的前导图标、文字块和关闭按钮上下居中，`settings` 使用中心对称的六齿轮廓；PathField busy 说明改为辅助技术可读，浏览按钮 loading 与原状态/焦点合同保留，避免选择器开关导致字段/弹窗变高；LogView 兼容新增 `followControl="icon"`、`actions` 图标工具栏及 `pause`/`arrow-down` 图标；Notice 关闭色与 `density="compact"` 同行紧凑布局保留；默认标准布局、320px 正文、阅读锚点及跟随合同保留。应用负责当前任务绑定、有效日志筛选和完整原始日志导出，公共层不加入转换业务。滚动槽位命中、Progress、PathField 与既有共享行为继续保留。此前已完成父折叠/模态所属 Portal 的交互撤销、Dialog/ConfirmDialog 快速重开与真实入口回焦、按实际消费包能力的模板门禁，以及 Select 高对比度优先级；keepMounted 草稿/字段与默认卸载契约保留。项目详情/删除/归档、资源编辑/删除和实验室自动复用共享修正，图鉴定位不修改日志键盘入口；查看 [最新验证与限制](docs/VALIDATION.md)、[上一轮浏览器画面](preview/shared-consistency-20261024/index.html) 和 [能力关系](docs/ARCHITECTURE.md)。源码版本、uiVersion、Lab 精确依赖和 workspace/锁文件保持一致，Lab/模板产品版本仍为 0.1.0。已固定 0.4.8 及旧归档/元数据保留；0.4.9 的归档与本次检查以 releases 元数据和最新验证记录为准。独立应用需显式升级；TreeView 行间留白修复在共享层，路径选择和 Notice 关闭由应用回调接通。下面第九轮描述保留当时的交付范围与版本关系。

第九轮新增 **TaskList 受控任务快照/动作请求** 与 **LogView 纯文本日志/阅读暂停/锚点保持**，并以内部固定 **0.4.0** 汇总第七至九轮桌面能力（另含 PathField、ResizablePanels、TreeView）与全部保留能力。版本关系同步到 0.4.0，Lab/模板产品版本独立保持 0.1.0。旧固定 **0.3.0** 只包含前六轮，**0.2.0** 保持自己的历史能力；旧归档、元数据和恢复材料保留。实际门禁、归档验收及正式 EXE/NSIS 结果见最新验证记录。完成后停止，等待最终源码复核，不开展下一轮。

用户查看“组件实验室 → 状态与反馈 → 模拟批处理任务与日志”及“版本与交接”。任务执行、有限日志缓存、过滤与剪贴板适配属于 Lab；公共层只展示快照和请求交互。离开示例会停止模拟，回来显示初始任务，不写用户存档。树示例继续位于“排列与分组”，保留原有会话规则。接口见 [TaskList](packages/core/docs/components/TaskList.md)、[LogView](packages/core/docs/components/LogView.md) 与 [TreeView](packages/core/docs/components/TreeView.md)。

九轮目标已形成以下能力范围；执行事实仍以验证记录为准，不表示原生或视觉验收通过：

| 轮次 | 当前能力 |
| --- | --- |
| 1–3 | 显示名/NSIS 预检与版本交接，NumberField/Slider，Popover 与列可见性 |
| 4–6 | Combobox，Collapsible/Accordion/Skeleton，Tabs/ConfirmDialog；固定 0.3.0 截止于此 |
| 7–9 | PathField/ResizablePanels，TreeView，TaskList/LogView；内部 0.4.0 汇总 |

真实系统选择、任务执行器/依赖调度、海量日志虚拟化、ANSI/终端与跨会话日志持久化留待具体业务决定，本轮不扩展。

## 运行当前源码

Node.js >=22.12；在本工程根执行，已有依赖可以直接启动：

```powershell
npm ci
npm run dev
```

打开 http://127.0.0.1:5173/ 。现有组件在左侧“组件实验室”，项目、设置、模板和弹窗也在同一完整程序中。浏览器检查用隔离会话，不操作用户真实存储。

Windows 源码运行用 `npm run desktop:dev`，需要 Rust/MSVC、Windows SDK 和 WebView2；它自带 Vite，与 `npm run dev` 择一启动。已有 EXE 可能早于当前源码，不能代替本轮原生验收。

检查入口为 `npm run verify`、`node scripts/check-ui.mjs --strict`、`npm run test:e2e`。缺少浏览器时先 `npx playwright install chromium`；隔离真实包消费可按 [TESTING.md](docs/TESTING.md) 执行。

## 接着验收什么

- Windows 当前源码的真实 WebView2 交互、DPI、最小窗口、安装卸载及签名；已执行和未覆盖范围以验证记录为准。
- 用户对完整程序明暗主题、列表、设置、实验室和弹窗的视觉确认；当前仍为草案。

查看证据从 [预览总入口](preview/index.html) 开始：新行为证据、仍有效的历史视觉对比和原生 JPEG 分开标注。预览不是完整应用，也不代表最新全量截图。

文件生命周期、外部清理备份与恢复方法见 [FILES.md](docs/FILES.md)。源码交接 ZIP 是工作区快照，包含应保留的未提交和新增文件；它与组件发布、EXE 和安装包分别管理。
