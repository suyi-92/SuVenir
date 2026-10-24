# SuVenir 第 5 轮实施 Prompt：Collapsible、Accordion 与 Skeleton

复核日期：2026-10-23

仓库：https://github.com/suyi-92/SuVenir

审查基线：`e6b725b4bb6d41f001940c558af68ce74b790509`；第四轮起点为 `905ac51f21297860dd8970ed0818ede92b647f39`。

将本文件放在 `E:\11\SuVenir\SuVenir-Round-05-Collapsible-Accordion-Skeleton.md`。执行时读取实际分支与当前源码，不检出旧基线、不重置工作区。

## 一、第四轮源码复核结论

**可以继续第五轮。** 本次复核未发现需要阻塞下一轮的产品实现缺陷；发现一处应在第五轮开头修正的回归断言问题。第四轮已完成的 Combobox 与 Popover 契约应保留，不再安排重复实现或泛化浮层重构。

### 已核实的实现

| 范围 | 复核结果 |
| --- | --- |
| Popover 同级控件首击 | Select 的指针范围包含其实际所在的 Popover 表面，保留引用计数与释放；页面和 Dialog 内的输入框、按钮均有真实点击回归。 |
| Popover 初始焦点 | 按可用 autofocus、可用交互控件、面板依次尝试，跳过 hidden、visibility:hidden、inert、disabled 等目标，并核对 focus 是否真的成功。 |
| Combobox 状态 | 已提交 value、搜索 query、活动候选分别管理；过滤和高亮不改选择，明确清除才请求 null，父级拒绝后仍按 props 显示和提交。 |
| 身份与表单 | 标签允许重复，稳定 ID 负责身份；无效或重复 ID 不可选。已选项缺失时保留父 value，但表单投影为空串并参与 required；已选项变 disabled 仍保留既有值，这是已写明的规则。 |
| 交互与清理 | 输入保留 DOM 焦点；实际滚轮、原生滚动条、Popover 内选择、同级首击、逐层 Esc、外部焦点和 Portal 清理均未发现异常。 |
| 真实交付 | 公共导出、组件文档、Lab 页面/弹窗表单和真实 tgz 消费脚本齐备；固定 0.2.0 不含新增能力的说明明确。 |

### 前置小修 R4-1：偏好保护断言用了错误的存储键

`tests/e2e/combobox-lab.spec.ts` 的“切换分类不写应用存储”用例，在第 76、82 行读取 `mono-preferences-v1`；实际 `App.tsx` 第 21、176 行读写的是 **`mono-preferences`**。这通常是在比较未使用键的 `null → null`，无法验证真实偏好是否变化。项目记录键 `mono-records-v1` 是正确的。

当前 `ComboboxExamples.tsx` 未发现写偏好或项目记录的逻辑，因此这是**已确认的测试覆盖缺口，不是已证实的数据写坏故障**。修改真实键，并在进入应用前预置可辨识的合法偏好，再验证现有交互前后原始存档字符串不变即可；不需要新建存储层。

### 本次独立验证

| 检查 | 结果 |
| --- | --- |
| 源码快照 | 212 个本次审查使用的文件与当前提交的 Git blob SHA 核对一致。 |
| verify / 严格 UI 归属 | 通过；95/95 Node 测试、类型检查、core/Lab 构建及 26 个包内规范链接。 |
| 相关浏览器回归 | 221/221 通过，无失败、跳过或重试；包含 Combobox、Lab、Popover、数值修补、相关 Select/浮层、列选择与工作台回归。本次没有重跑完整 466 项。 |
| 额外定向探针 | 3 个表单/候选变化探针通过；真实滚轮与原生滚动条拖动、单层 Popover→Combobox 的选择/首击/Esc/回焦/清理通过，页面异常均为空。 |
| 当前源码真实包消费 | 通过；隔离 consumer-a/b 安装、升级预演/应用、回退及各阶段明暗主题检查通过；普通、中文、含单引号三类完整模板首次安装、verify、严格检查和浏览器消费通过。 |

复验结束后，212 个已核对文件仍与提交一致；固定 `mono-ui-core-0.2.0.tgz` 的 SHA-256 保持 `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`。远端 main 再核对仍为 `e6b725b`。

本次没有修改或推送产品源码。本会话不能访问用户本机 E: 盘，未打开 EXE，也未独立执行 Windows Rust/NSIS 构建。完整 466 项 E2E、正式 Windows 构建与产物信息以第四轮报告和仓库 `VALIDATION.md` 为来源。原生 WebView2、真实中文输入法、DPI、读屏器、安装卸载及签名仍未独立验证。

## 二、第五轮目标与边界

本轮完成一个小型折叠能力组合和一个加载占位组合：

| 能力 | 本轮范围 | Lab 验收入口 |
| --- | --- | --- |
| Collapsible | 单块受控展开/收起，承载高级选项，明确焦点、字段状态与表单提交规则 | 组件实验室 → 排列与分组 → 高级选项 |
| Accordion | 垂直、受控、单项展开、允许全部收起的分组说明；保留正确标题和键盘语义 | 组件实验室 → 排列与分组 → 分组说明 |
| Skeleton | 文本、列表行、内容块占位，配合模拟加载/成功/空结果/失败/重试 | 组件实验室 → 状态与反馈 → 模拟内容加载 |

第一版统一采用**收起时卸载内容子树**的策略，已接受的字段值由上层持有。这样必须明确：关闭区域内的字段不再进入原生 FormData 或原生校验；重新展开恢复父级已接受值，未提交草稿按现有字段行为和卸载边界处理。本轮不同时开放 keepMounted/forceMount 两套策略。

现有“查看调用方式”原生 details/summary 保留。主导航、真实设置保存流程、项目数据加载、正式版本发布均不属于本轮。

## 三、可直接执行的完整 Prompt

让开发助手读取本文件，执行下面完整代码块。先修正 R4-1，再连续完成折叠与 Skeleton，不需要另开一轮。

~~~text
请在 E:\11\SuVenir 仓库的 mono-ui-kit 工程中完成第 5 轮：先修正 Combobox Lab 的偏好保护断言，再实现公共 Collapsible、单开 Accordion、Skeleton 及真实 Lab 组合。

仓库：https://github.com/suyi-92/SuVenir
复核基线：e6b725b4bb6d41f001940c558af68ce74b790509。
按实际当前分支与源码工作；如果基线之后已有对应修复，验证后复用，不回退、重置或重复实现。

一、开始前与任务范围

1. 检查 Git 状态、实际分支、起始 SHA 和远端关系，保留用户已有修改。阅读总根、工程及受影响目录的 AGENTS.md、START_HERE.md，以及当前 API、设计、工作流、页面、测试和版本文档。
2. 仓库根的九轮总计划及各轮实施文档保持原样，不纳入实现提交。一次性探针放所属工程 .local，维护中的回归放 tests。保留固定归档、生成器恢复材料和其他用户工作。
3. 本轮限定：R4-1、小型公共折叠能力、Skeleton，以及 Lab 的高级选项/分组说明/模拟加载。公共层不处理业务保存、网络请求、定时任务或真实文件操作。
4. 折叠第一版只采用收起时卸载内容子树；Accordion 只做垂直单开、允许全部收起。暂不加入多开、水平排列、树形嵌套、拖动排序、折叠状态持久化或通用表单管理器。
5. 保留现有代码展示的 details/summary，不批量替换。保留主导航与 TabBar、真实 SettingsPage 保存状态、项目 CRUD 和已有模拟任务。
6. 常规兼容且可逆的实现细节自主完成。第四轮的 Combobox 值/查询/表单和 Popover 规则已经复核，不为本轮重构全部字段或浮层体系。

二、前置修补 R4-1：让 Lab 存档保护断言检查真实数据

1. 核对 tests/e2e/combobox-lab.spec.ts 的分类切换用例，以及 apps/ui-lab/src/App.tsx 中 loadPreferences 和保存偏好的实际键。当前真实键为 mono-preferences，测试误用 mono-preferences-v1；mono-records-v1 保持原有含义。
2. 在该独立测试进入应用之前，通过现有测试初始化机制写入一份合法且可辨识的偏好，例如不同于默认值的 workspace、compact、showVersion。读取真实键作为基线，并断言它不是 null、内容确实是预置值，避免仍然比较两个空值。
3. 沿用现有选择项目、编辑份数、提交、输入未提交查询、切换分类和返回流程；结束时比较真实偏好及记录存档的原始字符串未改变。新增第五轮 Lab 组合也沿用真实存储键验证不写应用存档。
4. 不把修复扩大成应用存储重构，不删除已有状态保持与浮层清理断言。先跑这一条和直接相关的 Lab 回归，通过后继续本轮功能。

三、公共折叠基础与接口

1. 按现有组件生成器和目录约定创建 Collapsible、Accordion，并公开组件、Props 和实际需要的条目类型。遵循现有设计参数、私有工具复用和组件文档格式。
2. 优先使用与当前体系兼容的 Radix Collapsible/Accordion 基础，查阅官方文档，确认并锁定新增依赖；只更新必要包及锁文件，不连带升级其他依赖。公开 API 由 Mono UI 定义，不直接透传整套底层参数。
3. Collapsible 最小契约：受控 open/onOpenChange，清晰的标题、内容、可选说明和 disabled。用户操作只发请求，props 决定最终状态；父级拒绝时不先卸载、隐藏或因未接受的请求程序性回焦。正常点击触发器带来的自然焦点转移仍然允许。
4. Accordion 最小契约：受控 value:string|null、onValueChange 和具有稳定唯一 ID、标题、内容、可选 disabled 的条目。null 表示全部收起；打开另一项请求它的 ID，关闭当前项请求 null。只交付这一种单开规则，不提前暴露没有用例的 multiple/orientation 等接口。
5. 条目身份使用稳定 ID，不依赖数组下标。对空/重复 ID 采用明确且可诊断的最小策略；父 value 暂时不在条目集合时显示全部收起，不自行选择首项或在挂载时回调。父级请求被拒绝时保持原展开项。
6. disabled 阻止用户发起新的切换，不擅自改写父级展开值；父级仍可更新 props。当前项转为 disabled 时可以保留展开内容，说明此规则，避免禁用操作顺便销毁用户字段。
7. 使用现有 Button/图标和设计参数组合触发器，避免嵌套 button 或在标题按钮里放其他交互控件；底层按需要组合 asChild，但不为了复用破坏 Disclosure/Accordion 语义。
8. 不开放任意 className/style，不增加第二套 Card/Panel/布局组件。折叠只控制内容可见性与交互，不承担业务验证或字段值缓存。

四、折叠的状态、表单与焦点契约

1. 本轮关闭时卸载内容子树，不开放 keepMounted/forceMount。可保留必要的空内容容器用于关联 ID，但其字段与浮层必须随内容卸载。首版不要求高度退出动画，先保证关闭完成与焦点、表单状态一致。
2. 已接受的 Checkbox/NumberField/Combobox 值由 Lab 或调用方持有，重新展开恢复这些值；折叠组件不私自复制一份 value。未提交草稿不能被文案称为已保存。
3. 保留字段已有行为：若用户先点击其他控件等操作产生合法 blur，NumberField 仍按既有规则提交；程序更新直接收起并卸载、此前未提交时，丢弃局部数值草稿。程序性收起的回焦不能先 focus 触发器而人为制造 blur，把本应丢弃的草稿提交；安排好卸载与回焦顺序并验证两种路径。Combobox 未提交查询随卸载丢弃，已接受选择保持。不得为了折叠在所有字段的 unmount 上新增提交回调。
4. 文档和示例明确说明：关闭区域的具名字段不在原生 FormData 中，也不参加原生 required 校验；展开后重新参加。父级保留 value 不代表原生 FormData 自动保留字段。需要始终提交高级参数的业务，由应用基于自己持有的值构造 payload，不在公共折叠组件里偷偷复制隐藏 input。
5. 用真实 form、FormData 和 requestSubmit/提交按钮验证上述规则。不要仅检查 React 状态，也不要用 form.submit() 绕过校验。高级示例可以包含一个明确的 required 字段，展开时空值确实阻止提交且能聚焦；关闭后不出现隐藏无效字段阻塞提交。
6. 正常触发器收起后焦点保留在该触发器。父级外部收起时，只有焦点仍属于将卸载的内容或其实际所属浮层，才安排回到可用触发器；触发器不可用时，提供并说明可用的局部程序性焦点回退。
7. 焦点已经移到外部按钮、其他字段或另一个 Accordion 标题时，不抢回旧触发器。单开 Accordion 切换时，保留新操作目标的焦点。不能依赖卸载后焦点掉到 body 来代表“已正确回焦”。
8. 在 Collapsible 内实际放 Combobox，打开候选后由父级收起，检查字段、候选 Portal、相关监听与指针锁都清理；重新展开不带旧 query 或旧列表。焦点归属只按本轮真实组合核对，不为任意第三方 Portal 建立全局归属系统，也不建设所有浮层的排列组合测试矩阵。
9. 内容区域不是 Dialog：不捕获全局 Tab、不建立焦点陷阱、不让 Esc 自动收起整个折叠区域。内部 Combobox/Popover 等已有 Esc 行为继续生效。

五、键盘与可访问语义

1. Collapsible 触发器是有名称的按钮，Enter/Space 可切换，aria-expanded 与受控实际状态一致，aria-controls 正确关联内容。触发器在 form 内使用 type=button，不误提交表单。
2. Accordion 标题具有符合页面结构的 heading 层级，标题内只有对应触发按钮；展开状态和内容关联完整。可通过有限 headingLevel 参数或等价的受控组合方式让调用方选择层级，不一律硬编码顶级标题。
3. Accordion 使用所选基础的纵向键盘导航：Enter/Space 切换，方向键及 Home/End 在可用标题之间移动；方向导航只移动焦点，不自动切换内容。Tab/Shift+Tab 仍包含正常页面顺序中的可用标题和已展开内容。
4. 关闭内容不能被 Tab 到达或被辅助技术当作可见内容；图标装饰隐藏，按钮具有清楚的中文名称。禁用、受控拒绝和长标题不破坏语义。
5. 不把每一小块说明都额外堆成 landmark，不为实现折叠引入页面级 document 键盘监听。展开动画如果加入，应尊重减少动态效果，且不能决定业务状态完成时机。

六、Lab 折叠组合

1. 在“组件实验室 → 排列与分组”加入一个“高级选项”组合：Collapsible 内使用已有 Checkbox、NumberField 和少量本地候选 Combobox，外部有展开控制、受控拒绝示例和提交结果。
2. 由不随折叠卸载的上层持有已接受字段值；展示当前值和实际 FormData，清楚说明关闭后的字段参与规则。外部控制以共享按钮/控件实现，不创建第二套自绘开关。
3. 使用两三个具有实际说明关系的 Accordion 分组，例如“参数提交规则”“加载状态规则”“使用边界”；演示单开、全部收起和禁用项。它是分组内容，不替换主导航或当前分类 TabBar。
4. 将交互说明、状态和代码展示组织成少量可读组合，不为每个边界生成整页。长中文标题、长英文内容、明暗主题和窄窗口都有可用布局。
5. 不写项目记录或偏好，不进入真实 SettingsPage 的保存逻辑；持久保存失败 Notice 不得被移进默认关闭的内容。切换 Lab 分类时保留已接受示例值；离开组件实验室后允许按现有页面生命周期重置。两种情况都清理临时浮层，不新增持久化，也不为跨主页面保留示例值而把状态提升到 App。

七、Skeleton 公共能力

1. 以纯展示的 Skeleton 为入口，覆盖文本、列表行、内容块三类基本占位。可以用有限的 variant/size/lines 等语义参数和现有 Stack/Inline/Panel 组合实现；不要求三个独立组件，也不提供任意宽高字符串或自由 CSS 覆盖。
2. 外观沿用现有颜色、间距、圆角与密度参数。文字行数量或尺寸参数给出合理的有效范围/回退；不引入复杂内容解析、自动测量真实页面或第三方动画库。
3. Skeleton 本身不获取数据、不持有加载生命周期、不决定成功/空结果/错误、不自动倒计时。调用方按 loading 状态挂载/替换它。
4. 占位不可点击，不产生 Tab 停靠点，不把每一行播报为内容。装饰性占位对辅助技术隐藏；由调用方有名称的内容区域管理 aria-busy，loading 结束、失败或空结果时都清除 busy。
5. 一个组合只保留一条明确的加载状态播报。若使用已有 Spinner/Notice，注意它们已有的 status/alert/announce 机制，避免同时叠加重复 live region；不要把唯一的加载提示放在会延迟更新播报的 busy 内容中。
6. prefers-reduced-motion 下明确停止 Skeleton 动画，例如 animation:none；不能仅依赖当前通用的极短 animation-duration。没有动画也能辨认占位，动画结束事件不触发“加载完成”。
7. 示例占位与对应内容使用相近结构和稳定的主要尺寸，减少明显布局跳动与横向溢出。不要把“任意内容完全零布局变化”当作本轮新框架目标。

八、Lab 模拟加载组合

1. 在“组件实验室 → 状态与反馈”增加“模拟内容加载”，使用少量本地记录，并清楚标注未执行真实下载、扫描、项目读取或文件操作。
2. 提供成功、空结果、失败三种可选结果及开始/重新加载、失败重试；loading 显示 Skeleton，完成后分别显示内容、已有 EmptyState、带重试入口的持久 Notice。状态说明和计数只由 Lab 管理。
3. 失败时移除 Skeleton 并结束 aria-busy；错误保持可见直到重试或状态改变，不能过几秒自动消失。重试仍按当前模拟条件执行；文案说明如何改为成功，不暗中强制成功。
4. 定时器、结果选择和运行代次放在 Lab。可参照 SimulatedTask.tsx 的 generation 与清理模式；重新开始、切换分类、离开页面和卸载均作废旧任务，旧完成回调不能覆盖新结果。
5. 这是内容加载示例，不重做 Progress/Spinner/Toast 的任务演示，也不把 Skeleton 接入真实工作台数据读取。两个演示各自保持清晰入口。

九、必要验证、文档与真实包消费

1. 前置小修验证真实存档键与非空基线；新 Lab 组合继续验证不写真实项目/偏好。不要放松原有断言或用无意义的 null 比较替代。
2. 折叠专项围绕实际行为：受控接受/拒绝、禁用、Enter/Space、Accordion 标题导航与单开、外部收起的焦点、外部已获焦点不被抢、折叠内 Combobox Portal 清理、重新展开后的值/草稿以及 FormData/required 变化。
3. Skeleton 专项验证非交互与装饰语义、唯一加载状态、aria-busy 转换、成功/空/失败/重试，以及快速重启和卸载后旧定时器不回写。模拟时钟可以验证生命周期，仍保留代表性的真实点击流程。
4. 检查 1280/960、明暗模式和 reduced-motion；重点看长标题、内容宽度、键盘焦点、占位切换和横向溢出。浏览器语义检查不冒充实际读屏器或 Windows WebView2 验收。
5. 在现有 test:package 中，当前源码生成的隔离真实 tgz 必须消费三个公开入口、必要类型及 CSS，并覆盖折叠交互/表单和占位样式。不能只用 Lab 的 Vite 源码 alias 证明包可用。
6. 保留真实安装、升级预演/应用、回退、明暗主题及普通/中文/含单引号三类模板消费流程。现有脚本已经包含的步骤无需额外重复一遍；测试包必须是隔离版本，不覆盖正式固定归档。
7. 同步 index/API、组件文档、必要设计/页面说明、CHANGELOG 未发布部分及 VALIDATION 实际记录。文档明确单开范围、关闭卸载、FormData 行为、焦点规则及 Skeleton 状态归属，说明这些属于尚未进入固定 0.2.0 的源码能力。
8. 执行 npm run verify、严格 UI 归属检查、本轮专项及受影响回归、真实包消费。全量 E2E 是否需要由实际改动和仓库门禁决定，不把达到某个测试数当作目标；不重复重跑已无风险的组合以凑数量。

十、最终构建、提交与汇报

1. 遵守最新 AGENTS.md 中既有 Windows 正式构建和相关源码提交推送约定；持续授权适用时直接完成，只暂存本轮相关修改，保留其他工程、实施文档和用户文件。
2. 本轮最终源码集中构建一次正式 EXE，核对退出码、正式路径、修改时间和 NSIS 结果。处理占用前核对 PID 与项目可执行路径，按已有授权范围操作。
3. 优先文件、命令行、API 和项目自动化；Computer Use 按仓库与会话既有授权处理。环境受阻时完成可独立事项并准确记录，不能把旧产物、浏览器构建或模拟事件记成本轮 Windows 原生验证。
4. 不发布正式组件归档、不覆盖固定 0.2.0、不升级真实消费项目；不进入第六轮内容 Tabs、ConfirmDialog 或新版本交付。
5. 最后报告起始/结束 SHA、分支与推送状态、R4-1 修补、三个公共能力的契约、关闭后的字段/焦点规则、模拟加载清理、实际验证与未验证事项，以及正式 EXE 路径和上述三个 Lab 验收入口。
6. 第五轮完成后停止，等待源码复核。
~~~

## 四、简短调用 Prompt

~~~text
请读取 E:\11\SuVenir\SuVenir-Round-05-Collapsible-Accordion-Skeleton.md，按完整实施 Prompt 执行第五轮。先修正 Lab 偏好保护断言，再完成 Collapsible、单开 Accordion、Skeleton 及对应 Lab 组合。遵守 AGENTS.md，保留已有修改，完成必要验证、Windows 正式构建及相关提交推送。最后汇报 SHA、验证结果与未完成项，本轮完成后停止。
~~~

## 五、源码证据与实现参考

以下源码链接固定在本次复核提交，执行时以仓库实际最新内容为准。官方交互文档用于核对语义，本轮有限接口与生命周期要求以上文为准。

- [第四轮提交](https://github.com/suyi-92/SuVenir/commit/e6b725b4bb6d41f001940c558af68ce74b790509)
- [Popover 指针范围](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/packages/core/src/components.tsx#L82-L103)
- [Popover 初始焦点回退](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/packages/core/src/extensions/Popover.tsx#L31-L42)
- [Combobox 实现](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/packages/core/src/extensions/Combobox.tsx)
- [Combobox 当前契约](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/packages/core/docs/components/Combobox.md)
- [Lab 存档保护断言](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/tests/e2e/combobox-lab.spec.ts#L75-L83)
- [实际偏好读取键](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/apps/ui-lab/src/App.tsx#L21)
- [实际偏好保存键](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/apps/ui-lab/src/App.tsx#L176)
- [Lab Combobox 表单与状态归属](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/apps/ui-lab/src/ComboboxExamples.tsx)
- [Lab 分类与原生代码折叠](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/apps/ui-lab/src/ComponentsPage.tsx)
- [现有模拟任务清理模式](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/apps/ui-lab/src/SimulatedTask.tsx#L10-L23)
- [真实包消费脚本](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/scripts/check-package-consumer.mjs)
- [仓库验证记录](https://github.com/suyi-92/SuVenir/blob/e6b725b4bb6d41f001940c558af68ce74b790509/mono-ui-kit/docs/VALIDATION.md)
- [Radix Collapsible 官方文档](https://www.radix-ui.com/primitives/docs/components/collapsible)
- [Radix Accordion 官方文档](https://www.radix-ui.com/primitives/docs/components/accordion)
- [WAI-ARIA Disclosure 模式](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)
- [WAI-ARIA Accordion 模式](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/)
- [MDN aria-busy 说明](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-busy)
- [MDN prefers-reduced-motion 说明](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)
