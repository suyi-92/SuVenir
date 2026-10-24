# SuVenir 第 7 轮实施 Prompt：PathField 与 ResizablePanels

复核日期：2026-10-23（Asia/Singapore）

仓库：https://github.com/suyi-92/SuVenir

审查基线：`0220b97f1e8e4f2dfbad17f43b5ed23230f722cb`；第六轮起点为 `7575cb4ee202a1620000005e576d0e7e36e3429b`。

将本文件放在 `E:\11\SuVenir\SuVenir-Round-07-PathField-ResizablePanels.md`。执行时读取实际分支与当前源码，不检出旧基线、不重置工作区。

## 一、第六轮源码复核结论

**第六轮组件实现与固定 0.3.0 交付可接受，可以继续第七轮；先补三处回归用例的稳定性。** Tabs、ConfirmDialog、两处业务迁移和内部归档均已落地，目前没有确认需要修改已发布组件的产品缺陷。第七轮先完成下述小型测试修补，再按九轮总计划补路径字段和可调整双栏，不重复上一轮发布。

| 范围 | 复核结论 |
| --- | --- |
| Tabs | 水平手动激活，焦点与活动项分开；受控拒绝保留旧内容。身份编码避免 ARIA IDREF 被空格分割，有效 disabled 父值继续显示对应面板。 |
| 卸载、表单和焦点 | 非活动内容卸载，原生字段退出 FormData/required。沿用卸载前记录、卸载后回焦；保留自然 blur 提交与程序卸载丢弃草稿的区别，旧折叠默认路径未被改写。 |
| ConfirmDialog | 确认只请求，不通过底层 Action 默认关框；取消优先、受控关闭、busy 防重与焦点、持续错误均有实现和实际组合。 |
| 业务与模态 | 删除/恢复复用公共确认框，原 persist、异常存档保护和备份流程保留；菜单、Toast、Select、快捷键兼容真实 alertdialog，Popover 仍按非模态处理。 |
| 正式归档 | 0.3.0 为 96 个文件、129155 字节；包含 Tabs、ConfirmDialog 及前五轮公开入口。未混入临时验证、恢复材料、测试源码或 Rust 产物。 |
| 版本与内容 | workspace/core/uiVersion/Lab 精确依赖及锁文件为 0.3.0，Lab/模板产品版本仍为 0.1.0。24 份直接对应的包内清单与维护文档内容相符；部分 Windows CRLF 与 Git LF 的换行差异不构成内容漂移。 |

### 本次独立执行的验证

| 检查 | 结果 |
| --- | --- |
| 源码快照 | 248 个审查使用文件与 Git blob SHA 一致。 |
| verify / 严格 UI 检查 | 通过；101/101 Node、类型检查、core/Lab 构建、26 个包内规范链接。 |
| 相关浏览器回归 | 首轮 4 workers、无重试：279/282 通过，3 项失败；原样单 worker 定向复验 3/3 通过。保留首轮失败事实，不合并写成一次 282/282。 |
| 定向诊断 | 暂停 Confirm 时钟、暂停/完成真实 Select 退出动画，以及调整 Combobox 重置准备顺序均验证通过；未改产品或正式测试，页面异常为空。 |
| 最终正式 0.3.0 新接口消费 | 通过；实际安装正式 tgz，公开入口/类型/CSS、Tabs/ConfirmDialog 与既有代表交互、26 个规范链接、两主题和归档身份检查通过，保护输入未变。 |
| 最终正式 0.3.0 三类模板 | 通过；普通、中文、含单引号模板首次安装、verify、严格归属与浏览器消费；源输入未变。 |
| 真实历史升级与回退 | 通过；真实 0.2.0 → 正式 0.3.0 → 真实 0.2.0，包含预演、应用、实际安装、verify、严格检查、浏览器运行与恢复材料保护。 |

固定归档核对：

| 文件 | SHA-256 |
| --- | --- |
| `mono-ui-core-0.3.0.tgz` | `61c47d482cdddba229cbe3946178f64a631c911d16809c5361dab71dfde55830` |
| `mono-ui-core-0.3.0.tgz.json` | `e810ef1ff427f14dbb51189e426a0939a1402e1197cb0c62482e46471658ad2c` |
| 保留的 `mono-ui-core-0.2.0.tgz` | `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa` |
| 保留的 `mono-ui-core-0.2.0.tgz.json` | `99e7037e73f73c8457ca7b4a555863435a68498ec2f083d23c0fd2d13d89a2e8` |

本次只读复核未修改或推送产品源码，未生成正式包。本会话不能访问用户本机 E: 盘，未打开 EXE、未执行 Windows Rust/NSIS 构建；完整 544 项 E2E 和正式 Windows 产物结果来自第六轮报告与仓库 VALIDATION，本次实际执行范围单列如上。原生 WebView2、真实中文输入法、DPI、读屏器、安装卸载及签名未独立验证。

### 第七轮开始前先修的三项

首轮浏览器回归与隔离包安装流程有并行负载；三个失败在原样单 worker 复验时均通过。结合失败位置、状态快照和定向探针，证据指向测试准备/时序依赖，不支持直接判定产品回归。下列修补针对真实检查的稳定性，不能通过放宽断言、增加重试或改产品行为完成。

| 编号 | 源码位置与问题 | 本轮要求 |
| --- | --- | --- |
| R6-1 | `confirm-dialog.spec.ts:23–29` 仅 `clock.install()`；fixture 的 800 ms 任务仍推进，忙碌焦点检查可能落到正确的失败状态之后 | 在动作前明确暂停时钟，检查真实双击、busy、焦点和关闭防护后再显式推进到失败状态；保留所有原断言 |
| R6-2 | `select-lifecycle.spec.ts:8–9,33–36` 依赖固定 700 ms 退出窗口，多步操作后动画可能已正常结束 | 仅在相关夹具暂停真实退出 CSS Animation，完成重叠状态和真实命中检查后 `finish()`，沿正常 animationend 验证卸载与指针锁清理 |
| R6-3 | `combobox.spec.ts:169–173` 展开候选后才点击外部 Beta 准备按钮；失败记录和命中探针显示按钮可能被候选覆盖 | 先在候选关闭时真实设置 Beta，再展开并输入草稿；保留真实 reset、单次请求、受控拒绝与 FormData 断言 |

以上定位不推翻第六轮当时完整 544 项通过的报告，也不能把本次有失败的并行结果改写成全绿。下一轮应把对应正式回归修稳，再做新组件。

## 二、第七轮范围与验收入口

| 交付 | 本轮范围 | 用户验收入口 |
| --- | --- | --- |
| 前置回归修补 | R6-1 时钟、R6-2 动画、R6-3 准备顺序；不改已发布组件行为 | 对应三处正式回归及直接受影响用例 |
| PathField | 受控路径字符串，清除/选择请求，禁用、只读、忙碌和错误，原生表单参与 | 组件实验室 → 输入与搜索 → 路径选择 |
| ResizablePanels | 左右双栏、单个垂直分隔条、比例尺寸、拖动与键盘、受控拒绝和取消清理 | 组件实验室 → 排列与分组 → 可调整双栏 |
| 实际组合 | 合成资源路径与预览；缩窄、拖动和切分类时保留已接受状态 | 同上两个分类，包含一个路径＋双栏资源预览组合 |
| 包消费 | 当前源码的真实合成 tgz 消费新增接口，不覆盖固定 0.3.0 | 隔离消费结果与版本说明 |

当前 Lab 只有 Tauri 本体与 CLI，capability 为 `core:default`，没有已注册的原生 dialog 插件。因此本轮按原计划的条件采用**明确标注的模拟选择器**；公共层保留真实平台适配入口。本轮不安装新原生选择插件、不增加文件系统或 shell 权限，不把模拟选择写成 Windows 原生选择已验证。

本轮不发布组件、不覆盖 0.2.0/0.3.0、不升级真实项目。新增能力写入 Unreleased；固定 0.3.0 仍保持其既有内容，后续桌面扩展版本统一交付。

## 三、可直接执行的完整 Prompt

~~~text
请在 E:\11\SuVenir 仓库的 mono-ui-kit 工程中完成第 7 轮：PathField、最小可用的左右双栏 ResizablePanels，以及 Lab 的合成资源预览组合。

仓库：https://github.com/suyi-92/SuVenir
复核基线：0220b97f1e8e4f2dfbad17f43b5ed23230f722cb。
以当前分支和实际源码为准；后续若已有对应实现，核对后复用，不回退、重置或重复实现。

一、开始前与本轮边界

1. 检查整个 Git 仓库状态、当前分支、起始 SHA 和已配置远端关系，保留用户已有修改。阅读总根、工程和受影响目录的 AGENTS.md、START_HERE.md，以及 API、设计、工作流、页面、测试、版本文档。
2. 根目录九轮总计划及各轮实施文档保持原样，不纳入实现提交。一次性探针放所属工程 .local；维护中的回归放现有 tests。保留 releases、真实 projects、vendor、.ui-history 及其他恢复材料。
3. 第六轮目前没有本次复核确认的产品实现缺陷；有下面三项回归稳定性修补，先完成再新增组件。保留Tabs、ConfirmDialog、折叠、表单和模态契约，不因测试时序问题修改产品行为；发现真实产品问题再作最小修复。
4. 公共层只负责 UI 和交互，应用负责业务验证、路径用途、异步选择、持久化及平台调用。本轮不做文件管理器、目录扫描、文件内容读取、下载、真实导出或文件删除。
5. 按现有组件生成器新增 PathField 与 ResizablePanels，公开组件、Props 和必要类型。继续使用共享字段、按钮、图标、设计参数，不另建基础输入或按钮体系，不开放任意 className/style。
6. 现有 SplitView、TabBar、Tabs 和列表/详情布局保留各自用途；不为了展示新能力批量替换旧页面。首版不做 TreeView、嵌套分栏、上下分栏、折叠面板、拖动排序、布局持久化或文档编辑器。

前置修补：R6-1、R6-2、R6-3

1. R6-1：检查 tests/e2e/confirm-dialog.spec.ts 的“real rapid double click and Enter...”用例。page.clock.install()不暂停推进，800ms fixture任务能在忙碌断言期间结束。复用现有round6-lab的固定时刻冻结方式，在动作前明确install+pauseAt；保留真实dblclick、Enter/Esc/遮罩、动作次数/关闭次数、两按钮禁用和面板焦点断言，之后显式runFor(900)验证持续错误及取消回焦。不能延长业务timer、删除焦点断言或靠重试通过。
2. R6-2：检查 tests/e2e/select-lifecycle.spec.ts 的退出重叠用例。用仅限相关fixture的animation-play-state:paused控制真实ui-select-out，保留动画名/产品时长；在旧menu确实退出中时打开Dialog、做真实背景命中与scope断言，再对目标CSSAnimation.finish()，沿原生animationend让Radix正常卸载。不得手动dispatch结束事件、删DOM、清指针锁或修改产品CSS来绕过逻辑。若调整该文件公共夹具，同步管理各直接受影响用例的真实结束点；自然导航/父层卸载仍按原路径检查，不把所有动画永久暂停。
3. R6-3：检查 tests/e2e/combobox.spec.ts 的原生reset接受/拒绝两种情况。先page.goto到对应fixture、在候选关闭时真实点击“外部设置 Beta”，再展开Combobox并输入未提交查询；继续真实点击reset，保留候选关闭、仅请求挂载值一次、父拒绝后的Beta显示及FormData原断言。不要使用force click或调整产品浮层位置来凑准备动作。
4. 先运行三项对应回归及因共享夹具改动直接受影响的同文件用例，保留真实pointer/focus/storage断言。记录初始问题与修补后的结果，不把本次原样复验通过当作无需修稳的理由，也不因此扩建新的测试平台。

二、PathField：保留原始字符串的公共路径输入

1. 建议接口采用受控 value:string、onValueChange:(value:string)=>void、onBrowse:()=>void，加 label/description/error、disabled/readOnly/busy、必要的 id/name/form/required/placeholder。空值为 ''，不混入 null；onBrowse 只发出选择请求，不返回或执行平台 API。
2. 实际输入和粘贴沿用 TextField 的文本语义。输入、失焦、清除和提交时不自动 trim、替换斜杠、改大小写、展开环境变量、加引号、解析成 URL 或补成绝对路径。路径存在、可访问、扩展名和权限由调用方判断。
3. 支持中文、空格、单引号/双引号、反斜杠、UNC 及连续英文长路径。完整字符串始终保留在实际 type="text" input，支持选择/复制、Home/End 和输入内部横向浏览；不能用省略后的文字替换 value。不新增 Enter 提交或 Esc 清除协议，组合输入中的 Enter/Esc/229 不映射为选择或清除；自动化组合事件只能说明浏览器模拟通过，不能代替真实中文输入法验收。
4. 清除使用共享 IconButton，发出 onValueChange('')，不直接改 DOM value。父级拒绝输入/清除/选择结果时，显示和 FormData 均回到父值，不在组件里留下第二份已提交路径状态。空值时清除不可执行。
5. 正常清除操作后无论父级接受还是拒绝，都让焦点留在或回到可用的路径输入，避免清除按钮消失后落到 body；如果父级已卸载/禁用字段，或用户/新界面已明确把焦点转移到其他控件，则不强行抢回。选择按钮有具体可访问名称；多个 PathField 的入口能够区分。
6. disabled 禁止编辑、选择和清除，并遵守原生禁用字段不参与 FormData 的行为。readOnly 禁止全部修改入口，仍允许聚焦、选中和复制；首版不隐含“文本只读但选择按钮仍可修改值”的第二种模式。
7. busy 阻止重复选择和清除，文本暂只读以避免和待返回结果竞争；不要仅为忙碌把已接受路径变为 disabled 导致 FormData 丢值。busy 与 readOnly 的原生 required 校验关系如实说明，需要在任务进行时阻止整表提交的责任留给调用方。忙碌进入/结束不能把焦点扔到背景，提供明确的处理中说明。
8. 所有附加按钮为 type="button"，放入 form 不误提交。通过实际 input 的 name/form 参与原生提交，不能额外复制同名隐藏字段；required、外部 form 和错误/说明关联复用现有 Field/TextField 规则。
9. 清除、选择按钮和路径文本在窄容器中仍可访问，无整页横向溢出。优先使用 TextField 加有限共享按钮组合；如其 trailing 布局确实不足，只在共享层作最小兼容扩展，不在 Lab 覆盖内部选择器或复制 input。
10. 当前 TextField 没有公开 input ref 接口；按实际需要选择小型私有焦点适配或兼容扩展，不为一个焦点动作重写全部字段 API。保留现有字段标签、错误和正常 Tab 顺序。

三、Lab 的选择适配：只做清楚可验证的模拟

1. 当前源码未安装原生 dialog 插件。本轮保留这一平台边界，不修改 Cargo、Tauri capabilities 或引入原生选择依赖；Lab 明确标注“模拟路径选择，不读取真实文件”。普通浏览器可以运行全部新增示例。
2. 模拟选择提供确定可重复的成功、用户取消、失败结果，并展示空值、已有路径、长中文/连续英文路径、禁用、只读、受控拒绝、清除与错误后重试。使用现有控件设置模拟结果，不增加演示专用基础组件。
3. 接受值留在调用方。成功且仍属于当前请求时才请求新路径；取消不请求值变更、不回填开始选择时的路径快照，保留调用方当前已接受值，取消不当作错误；失败同样不改值，并展示可恢复的持久错误。开始新请求时明确何时清除旧错误，关闭/重试不能静默丢掉未处理的失败。
4. 调用方在开始异步工作前同步占用请求标识/忙碌标志，避免连续点击或键盘操作启动两个选择任务。Promise resolve/reject/finally 都检查操作身份；迟到结果通过运行代次及路径/目标版本判断，外部重置、切目标、调用方显式切为disabled/readOnly、离开分类或卸载后不覆盖当前值、错误、busy 或焦点。旧finally不能解除新操作的忙碌或覆盖新错误。这里不包含本次busy在PathField内部派生的input.readOnly，避免任务一开始便自我取消；外部作废时由调用方同步释放该操作的busy/请求占用并清理可取消任务，不依赖已失效的旧finally收尾。
5. 对外部更新而言，不能只比较最终字符串是否相等；重置后又回到同一字符串仍应能作废原请求。复用现有 Lab 的代次与清理模式即可，不引入通用异步状态平台。
6. 结束时仅在当前有效操作仍拥有焦点的情况下，回到可用的选择入口或路径输入；不能用无条件 setTimeout.focus 抢走用户已经移到其他字段的焦点。真实原生对话框的焦点行为留待实际适配验证，不用模拟结果替代。
7. 合成资源名称、预览内容和路径都在 Lab 会话内管理。输入的路径只是展示文字；不会据此列目录、读取文件或访问网络，不写 mono-preferences、mono-records-v1 或其他用户持久存档。
8. 给未来应用留一段简短接入示例：由应用 adapter 调系统选择器，再把成功路径、错误、busy 传给 PathField；取消不变。不要把尚未实现的平台接入展示成已可用功能。

四、ResizablePanels：左右双栏与明确的尺寸契约

1. 首版固定左右双栏，一个垂直分隔条。公开 primary/secondary 内容槽与主栏名称等最小参数；两栏是已有内容的布局容器，不复制 Panel、SplitView 或页面业务。固定主栏为左侧，首版按 LTR 物理左右行为实现并记录范围。
2. 公开尺寸统一为“主栏占可分配宽度的百分比”，可分配宽度扣除分隔条自身；不同时接受 px、百分比字符串和 CSS 表达式。建议 primarySize/defaultPrimarySize、onSizeChange、可选 onSizeCommit，并给出有限的 minSize/maxSize。
3. 支持受控与非受控初始值，两种模式互斥。提供 primarySize 时父级值是唯一来源；提供 defaultPrimarySize 时仅在首次初始化使用，之后由组件管理。类型和文档阻止同时传两者或运行时悄悄切换模式；挂载、测量、普通 rerender、初始归一化都不发值变更回调。
4. 首版不支持折叠到零。minSize/maxSize 也使用百分比，默认可取 20/80，明确满足 0 < minSize <= maxSize < 100；min=max 表示固定分配、不可调整。非法配置、NaN/Infinity 有可定位说明和有限布局回退，禁用调整，不产生负尺寸、NaN CSS 或循环回调。
5. 有效有限 size 越界时按范围投影显示，不自动回写父值；后续用户调整从当前实际投影值开始。ARIA 当前值、范围、显示尺寸和回调使用同一口径，避免三种值互相矛盾。
6. 容器变窄保持所选比例，两个面板 min-width:0，必要时在面板内容区域局部滚动；不让整页横向溢出，不自动改成另一种分栏方向，不偷偷卸载副栏。此版百分比范围不是固定像素最小宽度承诺，文档写清楚。
7. 容器隐藏、初始零宽或重新显示时不除零、不发自动 change/commit；恢复测量后正确布局。容器可分配的横向宽度或约束在操作期间变化时结束旧操作并清理，保留已接受值，不把 ResizeObserver 测量变化当作用户提交。观察时比较实际可分配横向宽度，不因内容换行引起的容器高度变化，或本次拖动自身造成的面板宽度变化而取消操作。
8. 拖动只改变布局尺寸；两个内容槽持续挂载，已接受字段值、局部草稿、选择和现有滚动位置不因重建 key 或条件渲染而丢失。内容的溢出与滚动限制放在公共布局可解释的范围中，不全局改 AppShell。

五、拖动、键盘、受控接受与完成

1. 分隔条以主指针左键开始操作，正确捕获 pointerId；拖出分隔条/组件范围后仍能完成。非主指针、右键和无有效可用宽度不开始尺寸操作，不抢占面板内正常文本选择或控件事件。
2. onSizeChange 是请求。父级接受后才按新 props 显示；父级拒绝时不偷偷保留独立“已拖到”布局。内部可以保存指针起点和请求信息，但不能让最终布局脱离父值。非受控模式则更新自己的接受值并通知。
3. 若提供 onSizeCommit，一次有效指针/键盘操作正常完成时，只有最终已接受并显示的尺寸相对操作起点发生变化，才发一次完成，值为最后被接受的显示尺寸。全程拒绝、最终无变化、取消、外部重置、约束变化、禁用或卸载不报完成；用户取消不反向改写或回滚父级已接受值。结束后才到达的迟延父值不补发历史commit。
4. 同一时刻只允许一种输入操作，拖动期间忽略键盘调尺寸，Esc仍按取消处理；键盘连续按压（含repeat）按一次操作处理，开始指针操作前先取消未结束的键盘操作。pointerup、keyup、blur等结束信号清理幂等，取消后的尾部事件不产生新提交。可以参考Slider的操作身份和受控接受，但不把range input实现直接复制成分隔条，也不趁机改写Slider。
5. 处理 pointercancel、意外 lostpointercapture、窗口失焦、Esc、禁用及卸载，清理指针捕获、监听器、光标与文本选择锁。正常释放引起的 lostpointercapture 不能再算一次取消/完成。只恢复本组件实际修改的状态，不把其他组件或已有页面样式强行重置为空。
6. 优先局部控制拖动样式；如果确需短时 document 监听或选择锁，保留原值并在所有退出路径释放。不得为了拖动取消页面所有 pointer-events、全局吞掉键盘或持续禁止文本选择。
7. 活动拖动按 Esc 取消本次操作，保留已接受比例并消费本次 Esc；在 Dialog/Popover 中时，不能同时把外层关闭。可复用现有 escape-cancellation 私有机制；未在操作时不拦截外层 Esc。
8. 分隔条可通过 Tab 聚焦，提供 role="separator"、aria-orientation="vertical"、与主栏一致的可访问名称、稳定 aria-controls、aria-valuemin/max/now，必要时 aria-valuetext 表达百分比。它是分隔条语义，不伪装成普通提交按钮或 Slider。
9. 键盘左右按固定小步长移动分隔条，Home/End 到允许的边界；方向与实际物理移动一致，阻止这些已处理键导致页面滚动。Tab/Shift+Tab 保持正常离开，不设焦点陷阱。首版不加入 Enter 折叠、F6 切区、拖动排序或嵌套管理。
10. disabled/固定尺寸时不再响应调整，视觉和 aria-disabled 对应；已聚焦分隔条不能因切换 disabled 就无条件落到 body。组件卸载后的焦点交接由实际外层生命周期管理，不挂全局焦点恢复器。

六、Lab 实际组合与范围控制

1. “输入与搜索”加入“路径选择”示例：使用 PathField 和原生 form 展示原始字符串、FormData、清除、选择模拟、拒绝、忙碌、失败及重试。实际提交只更新 Lab 示例结果，不写用户存档。
2. “排列与分组”加入“可调整双栏”组合：左侧合成资源/路径设置，右侧读取同一份已接受状态的预览与说明；使用共享列表/文字/面板即可，不提前实现第八轮 TreeView。
3. 组合必须真实使用 PathField＋ResizablePanels，而不是只有两个互不相干的展示卡。加入可复现的父级拒绝、外部比例重置和窄容器入口；状态展示避免重复 live region 播报每次拖动。
4. 已接受的示例值按现有 Lab 模式放在分类条件外，切分类保留；正在进行的选择任务和拖动随本示例卸载取消。离开实验室主页面按现有生命周期重置，不新增永久存储或全局状态库。
5. 用一个实际 Dialog 内组合验证拖动 Esc 先取消、再 Esc 关闭父层，以及关闭/卸载后的指针和选择锁清理；不要为本轮再建立所有菜单/浮层的排列组合矩阵。
6. 检查两种主题、1280/960窗口、明显更窄的局部容器、长中文和连续英文路径、键盘与 reduced-motion；关注标签/按钮、分隔条命中范围、焦点环、内容滚动和页面溢出。只采集判断需要的实际画面，不默认整套截图归档或视觉批准。

七、未发布源码与固定版本消费

1. 本轮不执行 ui:release，不生成新的 releases 文件，不覆盖0.2.0/0.3.0及其元数据，不打标签或做公共 npm/GitHub Release，不操作真实消费项目。
2. 按现有未发布轮约定保留当前版本关系，不为了两个新接口擅自升级0.4.0或重发0.3.0。CHANGELOG在0.3.0段上方新增Unreleased，准确列本轮能力和真实修补；既有0.3.0发布记录不改写。
3. API、组件文档和“版本与交接”明确：Lab当前源码新增PathField/ResizablePanels，固定0.3.0不含它们；app:create仍使用当前固定归档，不宣称新建固定版本应用已经有本轮组件。文案不要出现“源码版本号相同，因此包内容自动更新”的暗示。
4. 当前源码的 test:package 合成a/b消费必须实际导入两个新组件与Props，检查类型、CSS、表单/尺寸交互和代表组合；继续保留现有安装、升级、回退及三类模板流程。不用Lab源码alias或只检查导出名称代替包消费。
5. 注意本轮新增导出不在正式0.3.0里：同一份包含新导入的全量consumer不能直接拿0.3.0跑，并据此判断旧包损坏。保留显式正式归档检查的已有用途时，使用能力范围明确的版本夹具或独立兼容入口；只对本轮新增部分作明确版本区分，不能吞异常、自动跳过所有失败或删除新接口断言。
6. 包脚本/文档要清楚说明当前源码验证和固定版本验证的范围。能复用同一套旧公共夹具就复用，最小分出新增能力，别复制整份巨型consumer或新建通用发布平台。
7. 只有调整归档选择/消费工具时，才复验直接受影响的正式0.3.0路径；历史升级工具未改不因本轮自动重跑整套0.2.0→0.3.0回退。合成a/b仍不能写成正式新版本或历史兼容证明。
8. 检查前后固定0.2.0/0.3.0 tgz和元数据SHA不变，保护现有vendor与恢复材料。源码文档更新不需要反写已发布包内文档。

八、验证、正式构建与收尾

1. 为真实新契约补必要回归：PathField原串/受控拒绝/清除焦点/disabled-readOnly-busy/表单/取消失败/迟到请求；ResizablePanels布局口径/受控拒绝/键盘/一次完成/拖动越界/取消/卸载/隐藏恢复/内容不重挂载。使用真实输入、点击、pointer拖动、FormData/requestSubmit，不只直接调用回调。
2. 保留已有真实存档保护断言；确认新Lab组合不修改合法非空mono-preferences及mono-records-v1原始内容。若改共享TextField/Field或Escape协调，运行直接受影响的既有字段、数值和浮层回归，不放松原断言。
3. 最终源码执行：
   - npm.cmd run verify
   - node scripts/check-ui.mjs --strict
   - npm.cmd run test:e2e
   - npm.cmd run test:package
   全部使用实际完成结果，测试数量不设指标；失败先定位修复，不通过增加重试或删除断言掩盖问题。同一门禁在最终源码通过后，不为形式重复运行。
4. 在mono-ui-kit根按AGENTS持续授权完成npm.cmd run desktop:build，核对正式apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe的更新、构建退出码及NSIS结果。处理占用前核对PID与可执行文件路径，仅结束属于本工程的桌面实例；不批量终止Node、浏览器或WebView2。
5. 集中构建一次最终产品源码；不能用临时EXE、浏览器构建或旧文件代替。本轮没有原生选择插件，不声称构建成功代表真实文件选择或原生输入已验证。WebView2、真实中文输入法、DPI、读屏器、安装卸载和签名按实际能力记录。
6. 同步公开导出、类型、API/两份组件文档、CHANGELOG、Lab页面说明与必要TESTING/VALIDATION。当前接手说明标记第七轮源码完成、固定0.3.0保持；不自动进入第八轮。先完成实际改动再记录检查结果，不预写通过。
7. 检查整个Git状态，只暂存本轮工程相关源码、必要依赖锁/文档与正式回归，保留根目录实施文件和无关修改。遵循当前分支上游提交推送，不强推、不改写历史，不暂存.local、target、消费探针或新正式归档。
8. 优先使用命令行、API、文件和项目自动化；Computer Use仍按仓库已有授权规则。遇到外部阻碍完成可独立工作并报告具体返回信息，不因已授权常规实现再次增加审批，也不跳过必需门禁宣告完成。
9. 最后报告：起始/结束SHA与推送；PathField原串/表单/选择适配契约；ResizablePanels尺寸单位/受控接受/完成与取消规则；组合入口与包消费；固定归档保护；verify/E2E/正式EXE/NSIS的实际结果及未验证事项。明确本轮为未发布源码、没有真实文件读取或原生选择器验收。
10. 用户查看入口：组件实验室→输入与搜索→路径选择；排列与分组→可调整双栏与资源预览；版本与交接。第七轮完成后停止，等待复核，不开始第八轮TreeView。
~~~

## 四、简短调用 Prompt

~~~text
请读取 E:\11\SuVenir\SuVenir-Round-07-PathField-ResizablePanels.md，按完整实施 Prompt 执行第七轮。先修R6-1～R6-3回归稳定性，再完成PathField、ResizablePanels及模拟资源预览。保留固定0.2.0/0.3.0和已有文件，不发布组件；按AGENTS完成验证、Windows正式构建及相关提交推送。最后汇报SHA、验证与未完成项，本轮完成后停止。
~~~

## 五、源码依据与官方参考

源码链接固定于本次复核提交。执行时仍需读取当前分支；以下用于定位现有能力和约束。

- [第六轮提交](https://github.com/suyi-92/SuVenir/commit/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb)
- [ConfirmDialog 忙碌回归](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/tests/e2e/confirm-dialog.spec.ts#L23-L29) / [Select 退出时序回归](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/tests/e2e/select-lifecycle.spec.ts#L8-L36) / [Combobox 重置回归](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/tests/e2e/combobox.spec.ts#L169-L173)
- [Tabs 实现](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/extensions/Tabs.tsx)
- [折叠/标签面板焦点边界](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/folding-focus.tsx)
- [ConfirmDialog](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/extensions/ConfirmDialog.tsx) / [业务迁移与存档保护](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/apps/ui-lab/src/App.tsx)
- [模态范围](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/modal-scope.ts) / [菜单回焦](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/menu-focus.ts)
- [现有 TextField 与 SearchField](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/components.tsx#L56-L65) / [Field](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/field.tsx)
- [静态 SplitView](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/patterns.tsx#L71) / [Slider 操作生命周期](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/packages/core/src/extensions/Slider.tsx)
- [Lab 依赖](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/apps/ui-lab/package.json) / [Cargo](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/apps/ui-lab/src-tauri/Cargo.toml) / [当前 capability](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/apps/ui-lab/src-tauri/capabilities/default.json)
- [正式 0.3.0 元数据](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/releases/mono-ui-core-0.3.0.tgz.json)
- [版本约定](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/docs/VERSIONING.md) / [当前验证记录](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/docs/VALIDATION.md)
- [真实包消费](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/scripts/check-package-consumer.mjs) / [归档身份检查](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/scripts/consumer-archive.mjs) / [真实历史升级回退](https://github.com/suyi-92/SuVenir/blob/0220b97f1e8e4f2dfbad17f43b5ed23230f722cb/mono-ui-kit/scripts/check-release-upgrade.mjs)
- [WAI-ARIA Window Splitter 模式](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/)：用于分隔条语义与键盘参考；页面仍说明模式审查未完成，不将其中扩展行为全部变成本轮范围。
- [Tauri 2 Dialog 官方文档](https://v2.tauri.app/plugin/dialog/)：未来应用适配参考，本轮不新增该插件或扩展平台权限。
- [Playwright Clock 官方说明](https://playwright.dev/docs/clock)：install、pauseAt 与 runFor 的职责不同，用显式时间控制稳定忙碌状态回归。
