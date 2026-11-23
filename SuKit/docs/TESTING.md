# 检查命令

0.4.29 起组件包与调试台身份统一为 `@sukit/core` / `@sukit/lab`，正式包检查命令为 `npm.cmd run test:package -- ./releases/sukit-core-0.4.29.tgz`、`npm.cmd run test:template -- ./releases/sukit-core-0.4.29.tgz` 与 `npm.cmd run test:release-upgrade -- ./releases/sukit-core-0.4.29.tgz`；其中历史升级回退继续默认验证真实固定 `0.2.0`（`@mono-ui/core`）→ `0.4.29`（`@sukit/core`）→ `0.2.0`（`@mono-ui/core`），所有旧归档保持原字节不变。

当前固定包门禁按精确版本选择能力：0.4.15 新增真实指针/键盘输入、程序回焦后的 Tooltip 检查；0.4.16 再增加 SelectField 校验可见焦点/取消重置与 DropdownMenu 入口卸载回焦。`tests/package-consumer/input-focus.tsx` 只从公共包入口导入，`scripts/package-consumer-input-focus.mjs` 在明暗主题、实际安装/升级/回退阶段检查对应能力。旧版不启用未发布合同，未知正式版本拒绝；Node 回归校验当前 core 版本已登记，避免正式版本再次被消费工具遗漏。

0.4.17 的菜单工具窗焦点由 `menu-modeless-focus.spec.ts` 检查 DropdownMenu/ContextMenu 打开非模态工具窗的鼠标与键盘焦点交接、入口卸载及同一工具内的普通关闭。`select-form-owner.spec.ts` 检查同 ID 外部表单替换、旧节点 reset、待处理重置期间替换、迟挂载表单、嵌套重置取消与受控拒绝，以及空值选项变化后的监听身份。后者还通过真实点击重置按钮，检查捕获/冒泡阶段同步更新受控值、取消重置及下一次正常重置，防止监听重绑重新接受同一次旧事件。默认拖动及显式关闭由 `dialog-drag.spec.ts` 覆盖。包消费的展开按钮样式检查等待真实 CSS 过渡结束，继续要求入口保持展开且背景不透明。

0.4.1 兼容参数的隔离消费由 `tests/package-consumer/consistency.tsx` 与 `scripts/package-consumer-consistency.mjs` 检查：实际 tgz 安装/升级/回退的明暗阶段编译并使用保留折叠、布局参数、正式名称 ref、TextArea 组合过渡、长 Select 与目标退出。能力映射显式区分当前源码合成包、固定 0.3.0、0.4.0 和 0.4.1；合成包与固定 0.4.1 启用同一 consistency 夹具的编译和明暗检查，并在结果中记录能力范围。旧固定归档继续按其原 API 合同检查，未知版本应拒绝，不能探测缺导出后跳过。这里定义检查入口，不表示 0.4.1 归档已经生成或通过验收。

`shared-lifecycle.spec.ts` 继续使用真实 React/Radix 夹具，新增父折叠/模态接受关闭时子 Portal 仍打开的输入与 ArrowDown/Enter 回归；检查保留节点、草稿、FormData、隐藏期内部更新与原生 form.reset，受控拒绝、过期 true 不复活、独立/兄弟区域与存活父模态、最终锁释放。快速重开从 B 真实入口开始，先检查内部焦点再检查最终回焦，覆盖换目标、隐藏/禁用/移除入口、减少动态效果和外部焦点优先。Select 的 forced-colors 与 TextArea 同为 thin/系统颜色，真实键盘到末项仍有效。原有 15 项共享一致性专项保留。真实包消费在每个 A→B→A 阶段另检查保留折叠所属 Select、Dialog/ConfirmDialog 的快速重开、内部焦点和最终真实入口。

键盘重开回归另在旧面板仍连接、closed/inert 且退出动画运行时，给实际 B 入口焦点并发送真实 Enter；click 捕获只读记录 isTrusted、旧节点身份与动画状态，重开后检查普通 Dialog 初始控件/ConfirmDialog 取消与最终 B 回焦。没有 force click、合成 click 或等待卸载后代替反转。无打开、拒绝打开的激活及提交前的新外部焦点选择也有对照，保留原 30ms 程序重开和外部字段断言。现有隔离合成包 A→B→A 明暗阶段沿同一入口增加真实 Enter 检查，不扩展历史固定包合同。

`shared-consistency.spec.ts` 覆盖本轮确定风险：普通/图鉴进入 LogView 的 Tab 顺序；TextArea 与 TextField/NumberField 的过渡和状态组合；项目详情/删除/归档及资源删除在真实退出动画里的 DOM/帧采样；共享弹层实时换目标、快速重开、退出动作、busy/error、减少动态效果、Select/Popover/Toast；折叠保留/卸载模式的草稿和 FormData；ThemeProvider 单独接入及已知路由的实际 scroll owner。保留资源编辑逐帧回归和完整工作台执行/存档回归。原生 details 的旧定位断言改为公共按钮及 aria-expanded，目标、状态和业务断言不放宽。

`ui-ownership.test.mjs` 检查有限 TSX/CSS 规则的正反例与工程/模板脚本逐字一致性，并隔离验证已支持、旧固定与未知/身份不一致三类消费环境，同时覆盖 `inspectUiDependency` 消费身份诊断与 `check-ui.mjs` 的 `--project`、`--files`（含跨文件 CSS `overflow` 上下文与越界拒绝）、`--baseline` 存量棘轮及 `--format json` 严格门禁；消费端协作流程见源码工程 `skills/sukit-ui/SKILL.md`。门禁只读取声明/锁/本地安装及能力文件，不修改依赖或归档；模板不误用相邻源码版本。静态检查能定位简单 overflow 类漏接或能力未确认/不支持、原生折叠、私有 CSS 与可追踪的内部 DOM 修改；动态 class、复杂选择器、未知内容和任意语义仍需审查和渲染验证。代码字符串、只读测试观察、页面自己的 id/ref、公开 ui-scroll-area 与主题变量正确区分。

安装清单真正缺失（ENOENT）时，明确已知旧固定声明仍可判断不支持并注明未安装；损坏 JSON 或读取失败则返回 unknown 与解析/读取原因。回归用损坏 JSON 和清单路径为目录的稳定读取错误验证分类，不依赖权限变更；旧固定正常/未安装、支持、未知和锁冲突的原断言均保留。

工作台专项为 `tests/workspace-model.test.mjs` 与 `tests/e2e/integrated-workbench.spec.ts`。模型用注入调度/存储验证项目与资源身份、保存期间编辑、失败重试、原始快照、真实 JSON/Markdown、并发、取消/重试竞争、500 条日志、读写保护、备份恢复及精确保存键。完整应用用隔离存储验证创建到可复制结果、跨项目推进、重开恢复资源与成功配置、日期、单一播报、无效 JSON、取消/重试、新旧批次与归档限制、删除失败数据保护、日志筛选/阅读和剪贴板 A→B→A/迟到 Promise，以及明暗 960×680 焦点和布局。旧展厅的隔离场景生命周期继续单独验证；项目列表相关回归在创建后显式返回列表，并同时检查工具行消失与真实复选框归零。

0.4.1 包含兼容的折叠、布局与正式 ref 参数，以及共享生命周期、滚动、Tabs 外观、Dialog 拖动和可选 PathField 选择回调。无参数 `test:package` 验证当前源码隔离消费，不生成正式组件归档或升级真实消费项目。固定包以 `releases/` 实际文件、对应元数据和 SHA-256 为准；生成归档后须对该文件执行显式包消费、完整模板和真实历史升级回退检查，不能用合成包结果代替。旧包不自动升级，命令见 [版本流程](VERSIONING.md)；实际命令、数量和未覆盖范围只记在源码仓库的 `docs/VALIDATION.md`（不随固定组件包提供）。

`shared-scroll-areas.spec.ts` 验证树内层、LogView、独立文档和页面显式 `ui-scroll-area` 标记共用控制器，包含嵌套独立计时、类组件重渲染/阅读位置、原生编辑、卸载清理与无双重根滚动槽。`shared-navigation-appearance.spec.ts` 检查 Tabs/Collapsible/Accordion 的透明选中/悬停反馈、真实键盘焦点及展厅组合；分栏继续由原鼠标、键盘、约束、稳定子树和资源场景回归验证。

`dialog-drag.spec.ts` 检查居中 Dialog 的可选标题拖动、可见边界、草稿与字段焦点、关闭/重开和标题双击复位。`path-field.spec.ts` 继续覆盖原串、清除、受控拒绝、busy 与原生表单合同；0.4.1 的可选 `onBrowse` 还须验证省略时选择按钮不存在、文本编辑和清除可用，提供回调时保留原行为。原生文件选择及平台权限由消费应用另行验证。这些是检查范围，不能据此推定本轮已执行或通过。

`field-alignment.spec.ts` 使用真实 native UA 文字框、Select Range 与 PNG 笔画检查单行基线，覆盖明暗、100/125/150% 像素比、标准/紧凑和中英混排；独立字体 probe 通过实际平台字体确认 Noto 可用时默认中文回退命中，并检查“继/续”字形。默认栈优先 Segoe UI Variable Text / Segoe UI，中文依次使用本机可用的 Noto Sans CJK SC、Noto Sans SC、Microsoft YaHei；组件包不附带字体，未安装 Noto 时仍检查真实兜底字体和两个完整 glyph。`auto-hide-scrollbar.spec.ts` 同时观测原生颜色过渡中间帧、500ms 后淡出与再次滚动反向恢复，保留拖动、高对比与减少动态效果检查。

`resource-dialog.spec.ts` 在真实退出动画中逐帧检查资源表单、标题、底部、通知与取消时的外框尺寸，覆盖两主题、两窗口和关闭叉/取消/Escape/保存/重开；`auto-hide-scrollbar.spec.ts` 检查 AppShell 滚动条的默认隐藏、500ms 延迟与连续滚动续时、稳定宽度、滚轮/键盘/原生拖动、嵌套滚动隔离和系统高对比度模式。

第九轮专项由 `task-list.spec.ts`、`log-view.spec.ts`、`round9-lab.spec.ts` 及对应正式夹具覆盖。TaskList 检查五种状态、动作交集、拒绝/延迟/pending、更新前焦点归属和稳定 ID；LogView 使用真实滚轮/键盘阅读与实际内容追加检查受控拒绝、内部阅读暂停、同值 true 的恢复、ID 锚点裁剪/过滤、换行和切流失效。Lab 检查执行/操作代次竞争、500 条容量、过滤计数和复制确定快照的 Promise/切流/卸载身份。DOM/ARIA 检查只证明自动化路径，不声称真实读屏器或 Windows 剪贴板通过。

第九轮包消费新增 `tests/package-consumer/round9.tsx` 与 `scripts/package-consumer-round9.mjs`，从公开入口强制导入组件与类型、实际包 JS/CSS/说明，保留全部旧消费。无参数 consumer-a/b 包含至第九轮；显式旧固定 0.3.0 只包含至第六轮；显式新固定 0.4.0 包含至第九轮并记录实际版本、归档和 SHA-256。未知正式版本明确拒绝，不能检测到缺导出后跳过。

最终包输入上运行 `npm.cmd run verify`、`npm.cmd run ui:check -- --strict`、完整 `npm.cmd run test:e2e -- --workers=4`、无参数 `npm.cmd run test:package`，再运行显式旧固定 `npm.cmd run test:package -- ./releases/mono-ui-core-0.3.0.tgz`。各消费命令按顺序执行，避免固定端口冲突。正式 `ui:release` 后必须独立运行新归档 `test:package`、`test:template` 与 `test:release-upgrade`，命令见 VERSIONING；显式 package 分支不隐含后两条。

历史转换支持 `npm.cmd run test:release-upgrade -- <新正式归档> --from <旧正式归档>`，原来只传新包仍默认旧 0.2.0。参数/default/无效输入有 Node 回归；两端只用共同 API，保留预演无写入、apply 后 pending、真实安装/lock/vendor 身份、恢复材料与输入字节保护。第九轮主验证路径为 **0.3.0 → 0.4.0 → 0.3.0**，不与合成 a/b 回退混用，也不代表含新 API 的业务源码能直接编译旧包。以下历轮定义保留其当时范围，实际执行结果统一见源码 VALIDATION。

第八轮 `treeview.spec.ts` 使用真实公共组件检查内存树身份与语义、受控接受/拒绝/延迟、可见序列键盘与指针、禁用继承、不可选分组、隐藏选择、动态数据与内外焦点归属、空态/恢复、前缀定位及 Dialog 的 Tab/Esc。`round8-lab.spec.ts` 验证只跟随已接受选择的预览、只读路径原串、分类会话状态、窄容器局部横滚和真实分栏拖动的持续挂载。组合事件仅证明自动化浏览器路径，不能称为真实中文输入法或读屏器验证。

当前源码的真实合成包消费通过 `tests/package-consumer/round8.tsx`、`scripts/package-consumer-round8.mjs` 强制导入 TreeView 及公开类型、实际 CSS，在安装/升级/回退的明暗阶段检查受控树与双栏组合；保留第七轮及更早完整消费和三类模板。当前源码 capabilityScope 包含第八轮；显式固定 0.3.0 仍只验证到第六轮，不导入 PathField、ResizablePanels 或 TreeView。两条包入口顺序执行，实际结果见源码 VALIDATION。

第七轮新增 `path-field.spec.ts`、`resizable-panels.spec.ts` 与 `round7-lab.spec.ts`：使用真实输入、剪贴板、鼠标拖动、键盘、FormData/requestSubmit 检查原串、受控拒绝、清除/忙碌焦点、原生状态、百分比口径、一次完成/取消、隐藏恢复和两槽持续挂载。Lab 覆盖模拟成功/取消/持久失败/重试、同串外部重置与旧 finally 身份保护、切目标/禁用/只读/分类卸载、存档原文保护、Dialog Esc 和两主题 1280/960 与 360px 局部容器。浏览器组合事件不等于真实中文输入法验收。

R6-1～R6-3 回归准备明确控制时钟与真实 CSS Animation：Confirm 动作前暂停、Select 相关夹具暂停 `ui-select-out` 并用 `CSSAnimation.finish()` 沿原生 animationend 清理、Combobox 在候选关闭时设置 Beta；保留真实双击、命中、焦点、scope、FormData 与拒绝断言，不增加重试。

第七轮当前源码真实合成 tgz 消费通过 `tests/package-consumer/round7.tsx` 与 `scripts/package-consumer-round7.mjs` 导入 PathField/ResizablePanels/Props，检查 CSS、真实表单、尺寸交互和同份预览状态。默认 `test:package` 保留合成 a/b、升级/回退和三类模板。显式 `npm.cmd run test:package -- ./releases/mono-ui-core-0.3.0.tgz` 保留前六轮完整消费，将第七、八轮新接口以明确 capabilityScope 分开，不让固定包导入尚未发布接口；固定 0.3.0 不含这些新组件。调整过该消费分支后复验正式路径，不改历史升级工具或归档。实际执行结果由源码 VALIDATION 记录。


第五轮折叠专项使用真实 React/Radix 组合，检查 Collapsible 受控接受/拒绝、禁用、按钮语义、关闭卸载与原生 FormData/required，以及 NumberField 的自然 blur 提交和程序收起草稿丢弃。Accordion 检查稳定 ID、纵向标题导航、单开/全部收起、标题层级及切换焦点；折叠中的 Combobox 检查查询、候选 Portal 和重新展开清理。Lab 专项在真实 `mono-preferences` 非空预置原文和 `mono-records-v1` 快照下检查分类状态保留、模拟内容加载的成功/空结果/失败/按当前条件重试、快速重启与卸载作废旧代次。模拟时钟和浏览器语义检查不等同原生输入法、读屏器或 WebView2 验收。

当前源码真实 tgz 消费同时导入 Tabs、ConfirmDialog、Collapsible、Accordion、Skeleton 及其公开类型和 CSS。Tabs 检查手动键盘激活、受控拒绝、禁用项外部显示、未知值、卸载后原生 FormData/required 和 NumberField/Combobox 草稿及 Portal 清理；ConfirmDialog 检查 alertdialog 关联、初始取消焦点、受控拒绝关闭、快速重复动作、busy 阻止 Esc/遮罩、失败保持及重试。原有前五轮消费断言继续保留，覆盖受控折叠、字段/校验参与、单开标题语义和装饰占位减少动态效果。默认命令仍在隔离 consumer-a/b 完成安装、升级预演/应用、回退和两主题检查，并保留普通、中文、含单引号三类完整模板流程。固定 0.2.0 的内容保持归档时状态，第七轮新增能力由当前源码的隔离合成包单独消费验证，固定 0.3.0 不含新增接口。实际执行结果见源码工程的 VALIDATION.md；当前状态记录不打入固定组件包规范快照。

第四轮 `combobox.spec.ts` 使用公开组件夹具检查本地过滤、选择/query/活动项分离、真实指针命中、键盘与原生文本编辑、中文组合事件、稳定 ID/候选变化、清除和受控拒绝、FormData/required/外部 form、真实 requestSubmit/提交按钮及 reset 生命周期，并在公共 Dialog 中验证 Esc、焦点和遮罩。`combobox-lab.spec.ts` 检查真实 Lab 表单、NumberField 参数、移除/替换候选及两主题/1280和960宽。`popover.spec.ts` 增加同面板 Select 后同级输入/按钮一次原生点击与隐藏 autofocus 回退，保留既有检查。组合事件仅证明浏览器程序路径。

test:package 从当前源码隔离归档导入 Combobox/ComboboxProps/ComboboxOption 和真实 CSS，检查表单与 Dialog、查询不提交、required、清除/拒绝、reset、缺失项与禁用；保留安装、升级、回退及三类完整模板流程。固定0.2.0不代替新源码消费，实际结果单独记录在 VALIDATION.md。

`npm test`：通过 `tests/*.test.mjs` 纳入逻辑、脚本生命周期与组件构建回归，包含三个维护阶段新增的审计链接、构建残留、生成器冲突、升级一致性、写入恢复、规范链接和异常记录读取测试；构建回归需要已安装工程依赖。
`npm run ui:check`：AST 复用报告；加 --strict 可在发布时检查明确边界，不检查美丑。
`npm run typecheck`：需要安装真实依赖，检查组件和应用类型。
`npm run build`：编译组件并构建 Vite 应用。
`npx playwright install chromium` 然后 `npm run test:e2e`：在实际 Vite origin 检查交互与持久化。
需要指定 worker 时核对日志中的实际数量；本机 PowerShell 的 npm 入口曾吞掉转发参数，本轮 `npm.cmd run test:e2e -- --workers=4` 已确认正确转发，也可直接运行 `node node_modules/@playwright/test/cli.js test --workers=4`。4 worker 是本轮全套回归的执行配置，不是新的全局限制。
`npm run desktop:dev` / `npm run desktop:build`：Windows 工具链下验证原生应用。

`npm.cmd run test:template -- ./releases/mono-ui-core-0.2.0.tgz`：使用指定真实包、实际生成器和完整 desktop 模板，在 `.local/template-consumer-*` 内生成普通、中文及含 ASCII 单引号名称的隔离应用，首次安装、verify 并启动页面；检查机器名/显示名/标识、实际运行版本、固定依赖、锁文件、ui-system.json、vendor 归档与 SHA-256 一致及已有目标保护。单引号名称保留原文并输出生成警告；通过生成项目的预检脚本分别断言 Windows NSIS 放行/拒绝及文件不变，这一步不运行 Rust 或 NSIS。`test:package` 同时用合成固定包调用此流程，保留原安装/升级/回退检查；最终正式包需显式再执行本命令。Windows 生成应用构建独立执行，结果不代表原生操作或安装验收。

`npm.cmd run test:package -- ./releases/mono-ui-core-0.3.0.tgz`：显式安装固定正式归档，复用前六轮公开接口夹具（不导入第七轮 Unreleased 新接口），检查实际 `node_modules` 版本、运行 `uiVersion`、无源码 alias 的物理安装、`file:vendor`、锁文件 `resolved`/SHA-512 `integrity`、`ui-system.json`、vendor 与源归档 SHA-256 及元数据字节。这个参数分支不生成 consumer-a/b，也不把相同源码合成升级作为历史回退证据；三类完整模板另执行 `npm.cmd run test:template -- ./releases/mono-ui-core-0.3.0.tgz`。不带参数的 `test:package` 保留合成 a/b 及模板流程，两种模式的结果写明实际 archive、版本和摘要。归档与元数据在验证前后核对不变。

`npm.cmd run test:release-upgrade -- ./releases/mono-ui-core-0.3.0.tgz`：在 `.local/release-upgrade-*` 用实际生成器和仅消费 0.2.0 已有 API 的完整兼容模板，执行真实固定 `0.2.0 → 新正式包 → 0.2.0`。每次转换先运行同一 `app:upgrade` CLI 的无写入预演，再 `--apply`，确认此时仍为 pending-install-and-review；随后执行 `npm install`、`npm run verify`、严格 UI 归属与两主题浏览器页面/公共 Dialog/业务回调，核对安装版本与运行 `uiVersion`。每个 `.ui-history` 保留原 package/lock/state 字节和 recovery 清单；旧、新 vendor 及原正式归档和元数据均保留并核对。该流程独立于新接口消费，不要求 Tabs/ConfirmDialog consumer 回退到不含这些 API 的 0.2.0 后编译。测试不会操作真实 `projects/`，原生 EXE、安装卸载及签名仍分别验证。

`tests/consumer-archive.test.mjs` 使用不可安装的隔离字节夹具验证消费身份检查本身：各记录一致时通过；锁文件 resolved/integrity/version 过期、vendor 字节改变或 apply 后仍安装旧版本时拒绝。它不替代上面实际 npm 安装和浏览器流程。

`tests/desktop-name.test.mjs` 检查构建名称预检的目标平台、基础/Windows/CLI 配置合并、NSIS 选择、仅 EXE 分支及参数转发；使用隔离夹具和最小 CLI 替身验证传参与判断，不能代替真实 Tauri 构建。`tests/create-app.test.mjs` 同时检查三类名称、生成提示、已有目标及预检拒绝时保留原文件。

`npm run build:ui` 先清理本工程 `packages/core/dist`，再编译 JS / 类型并复制 CSS 与规范；路径以脚本位置为准，拒绝清理被链接或重解析到其他位置的组件目录。`copy-assets.mjs` 只复制资源，不负责清理过期 JS / 类型，完整构建应使用 `build:ui`。

`node scripts/capture-ui-audit.mjs` 从 `MONO_AUDIT_ORIGIN`（默认 `http://127.0.0.1:5173`）采集截图到 `MONO_AUDIT_OUTPUT`（默认 `.local/ui-capture/output`）。报告只链接该输出目录中实际存在的 `verify.log`、`e2e.log`、`desktop-dev.log`。也可设置 `MONO_AUDIT_VERIFY_LOG`、`MONO_AUDIT_E2E_LOG`、`MONO_AUDIT_DESKTOP_LOG` 明确传入文件，脚本会复制到对应报告日志位置；路径支持绝对路径，相对路径以工程根为准。明确传入的文件缺失会报错，不回退到旧日志。未提供的日志及测试结果会明确标注，日志存在不表示测试通过。

`tests/audit-report.test.mjs` 检查缺失 / 已提供日志、无效输入及生成页面的全部本地链接；`tests/build-ui.test.mjs` 在隔离夹具中预置过期 JS / 声明后运行真实组件构建，同时检查资源完整、异地工作目录及链接目标保护。

`tests/create-component.test.mjs` 使用临时组件工程检查真实导出冲突、Props / 文件冲突、正常创建、重复创建与写入恢复。`tests/update-app.test.mjs` 使用临时消费项目检查各版本记录、精确依赖、vendor 包及元数据的一致性和无副作用预演，通过文件操作注入模拟准备失败、第二次依赖文件替换失败及恢复失败；不操作真实消费项目。依赖文件已一致但尚未 npm install 的状态单独覆盖。

`tests/guideline-links.test.mjs` 检查复制后的规范链接与源码专属资料标注。`copy-assets.mjs` 和 `test:package` 都会检查 `dist/guidelines` 中 Markdown / HTML 相对链接目标必须存在于同一组件包内；不依赖源码检出目录恰好存在，也不检查远程 URL 可用性或页内标题锚点。

自动检查不负责审美批准；视觉变化按 VISUAL_REVIEW.md 处理。
已执行与未执行的区别在 VALIDATION.md 中，不要因为存在测试文件就声称它运行过。

`tests/project-pagination.test.mjs` 检查 Lab 分页的零条、单页、完整/不足末页、异常参数、删除/筛选后页码收敛、先整体排序再切页及输入不变。`pagination-contract.spec.ts` 验证独立 Pagination 的受控拒绝/外部更新、合法范围、选项过滤、无纠正回调/隐式重置、键盘/ARIA/表单和窄容器明暗布局。`project-pagination.spec.ts` 使用隔离的多页存档覆盖默认 10 条及 5/10/20、当前页全选/半选、各类变化清空与回第一页、删除末页最后一条/全部记录、详情与两种菜单的 ID 目标、触发行消失后的回焦，以及翻页/排序不写存档且保留持久错误。测试不替换真实用户存档。真实包消费在安装、升级、回退的明暗阶段同时检查 Pagination/PaginationProps 导出、受控拒绝、键盘、零条/单页/末页、每页数量及消费方切页。

`tests/project-sorting.test.mjs` 检查 Lab 排序函数的中文与数字名称、日历日期、同值稳定顺序、清除后恢复原序及输入不变。`table-sorting-contract.spec.ts` 通过真实行为夹具验证 DataTable 受控拒绝、三态循环、切列、键盘、ARIA、旧调用和勾选独立；`project-sorting.spec.ts` 在完整应用明暗主题验证整体筛选结果排序、无存档写入、搜索/筛选/排序清空勾选、空结果与窄窗口清除排序、新建置顶，以及同名不同 ID 在排序后的详情和两种菜单目标。真实包消费的安装、升级、回退阶段增加公共排序类型、消费方比较、三态顺序、键盘/ARIA 与旧调用检查。

`tests/e2e/selection-controls.spec.ts` 使用已有行为夹具验证 Checkbox 的标签、Space、半选、禁用与受控值，以及 RadioGroup 的组/项标签、说明、快速/持续方向键、循环、禁用跳过和 Space。覆盖两者的 FormData、required、禁用与无 name、表单外关联；DataTable 契约验证可选范围、保留外部 key、受控拒绝与详情独立。
`table-checking.spec.ts` 在完整应用明暗主题中验证全选/半选、数量/清除、搜索/状态/类型变化清空、无可选行、删除 key 清理、详情独立及保存失败提示保留。`selection-appearance.spec.ts` 在完整应用检查明暗/悬停/键盘焦点/禁用/半选/错误/forced-colors、长中文、1280×880 和 960×680 布局与字段/按钮对齐。以上均由原 `test:e2e` 发现；浏览器检查不代替 Windows WebView2 原生验收。

`npm run test:package` 不带参数：先构建组件，再在独立 `.local/package-consumer-*` 中编译和打两个明确标注的测试版本、安装、生产构建，验证导出、类型、CSS、规范及其包内链接、独立长 Page 滚动、Dialog 内容滚动与背景锁定、焦点与真实 Portal，并执行升级 dry-run / apply / 回退。合成消费页面通过公开类型和实际导入使用 Checkbox、RadioGroup、Tooltip/TooltipProvider、DropdownMenu，检查半选、键盘跳过禁用、FormData、提示与菜单 Portal、动作回调、Dialog 焦点衔接和明暗 CSS；无源码 alias。显式 archive 参数按上文直接验证指定包。两种模式只使用测试项目，不写正式 releases 或真实项目；可能需要 npm 缓存或网络。脚本及消费页面在 `scripts/check-package-consumer.mjs`，不依赖已清理的旧本地材料。日志保留在该次输出目录，失败不会自动覆盖上次结果。

`tests/e2e/field-focus.spec.ts`、`select-contract.spec.ts`、`select-lifecycle.spec.ts` 使用 `tests/visual-fixtures/behavior.html` 中的真实 React/Radix 组合，借用 Vite 的 `/@fs/` 入口，不新增产品测试路由，也不模拟浮层实现；这些是隔离契约测试，不替代完整应用。`records-persistence.spec.ts` 在完整应用的隔离浏览器会话中注入写入失败，并使用固定时间、明确时区检查新建日期。Node 模型测试另覆盖跨月跨年与历史日期保留。

`page-scroll.spec.ts` 使用同一夹具验证独立 / AppShell 长 Page 在 1280×880 与 960×680 的真实滚轮滚动、唯一滚动区、横向溢出、Dialog 开关和背景锁定释放。`records-persistence.spec.ts` 还覆盖混入非法记录、JSON 损坏、读取失败、合法空数组和首次使用，检查异常加载后的普通操作不会覆盖原存档，并注入备份 / 恢复写入失败。两者由现有 `test:e2e` 默认发现；不访问真实用户存储。窗口尺寸回归是 Chromium 检查，不能代替 Windows WebView2 原生最小窗口验收。

`action-overlays.spec.ts` 使用真实 React/Radix 行为夹具检查 Tooltip 的延迟、独立名称/说明、ref/事件、Space、Esc、禁用；DropdownMenu 的键盘/禁用/单次回调、语义动作/分隔线、焦点返回、菜单打开 Dialog、Dialog 内菜单/嵌套 Esc/遮罩保护、共用 Tooltip、卸载清理及 960×680 边缘与长中文。`project-actions.spec.ts` 在完整应用明暗主题检查勾选与更多菜单独立、直接查看入口、详情/删除确认焦点、删除 key 清理；延迟 clipboard Promise 和失败注入确认成功反馈只在实际完成后显示，未保存 Notice 不被覆盖。保留原选择控件及 Select/Dialog 全套回归；更新图标数量断言仅因新增共享 more 图标。

`context-menu.spec.ts` 验证原生鼠标右键、Shift+F10 / 菜单键、方向/Home/End/禁用跳过/单次选择、独立 click、菜单与 Dialog 焦点交接、取消删除、Dialog 内菜单/内层 Dialog/逐层 Esc/遮罩保护、目标删除/卸载后的后备焦点及锁清理；明暗 960×680 四角避让与长中文、区域内/外输入保留未取消的原生 contextmenu。`project-context-menu.spec.ts` 验证完整应用明暗中同一份菜单动作、checkedKeys 独立、名称直接查看、合法 table/tr/td、单行删除与取消、真实复制 Promise、删除后焦点、实验室组合。两者由现有 test:e2e 自动发现。test:package 同时使用 ContextMenu/ContextMenuProps/ContextMenuItem/MenuItem 公共导出，在物理 tgz 安装、升级和回退的每阶段检查 CSS、Portal、禁用项、单次动作、原生键盘和 Dialog 焦点交接；不操作真实消费项目。

`feedback.spec.ts` 使用同一真实行为夹具验证 Button loading 前后 sm/md/图标按钮的尺寸、名称/禁用/busy 与装饰语义；独立 Spinner 的三种尺寸和 status；Progress 的 0/完成/越界/非有限值/无效 max、未知 ARIA 与说明。Toast 覆盖连续四条保留最新三条、同文合并不续时/不重播、手动/接口关闭、不移焦点、悬停/聚焦暂停剩余时间、Provider 卸载、新 Provider 独立计时、Dialog 内 F8/逐层 Esc、两种菜单发送一次后的焦点和锁清理。明暗 960×680 长中文、减少动态效果使用真实 DOM/CSS 断言；不会删除断言或增加重试掩盖失败。测试使用 Playwright clock 控制时间，键盘入口在通知真正挂载后验证焦点。

`simulated-task.spec.ts` 在完整 UI Lab 检查准备未知、确定进度、取消后无完成通知、运行中重启的代次隔离、失败持久/重试、离页清理，以及完成 Notice 与 Toast 只有一处播报。明暗复制 Promise 成功等待/失败重试与记录未保存、设置失败 Notice 共存；另验证记录读取异常时复制成功也保留错误和重新读取入口。原 polish-finish 设置回归加强为跨页仍有持久 Notice，保存最新草稿/重试与持久化断言保留。

真实包消费同时导入 Spinner/Progress/Toast/ToastProvider/useToast 及其全部公开类型；每次物理 tgz 安装、升级、回退都验证独立加载 CSS/语义、按钮 busy、确定/未知进度、Toast 单次 polite 播报、数量/重复/接口和手动关闭、暂停及 F8/Esc。测试版只写隔离 `.local/package-consumer-*`，不发布或升级真实项目。

真实包消费同时从公开入口导入 NumberField、Slider、NumberFieldProps、SliderProps 和公共 CSS；在安装、升级、回退的明暗主题阶段运行调用方持值的最小组合，覆盖空值映射为“未设置”并禁用滑块、外部重置无自动回调、编辑草稿和非法恢复、小数提交归一化、方向键及共享加减按钮步进、Slider 变化与一次完成回调，以及调用方拒绝更新后的显示恢复和无完成回调。默认测试包来自当前源码的隔离 `consumer-a` / `consumer-b`，正式包参数使用实际指定归档；已有 `releases/mono-ui-core-0.2.0.tgz` 不包含这些后续新增能力，不能代替新版本的消费检查。

`tests/number-rules.test.mjs` 直接运行两组件共用的数值源码，覆盖十进制步进、范围与步长网格、非法配置、极端有限数和草稿解析。`numeric-controls.spec.ts` 使用 `tests/visual-fixtures/numeric.html` 的真实 React 夹具检查键盘、指针、粘贴、组合输入事件、受控拒绝与外部更新、表单取值和重置、取消与卸载，以及窄容器的明暗主题；另在完整 Lab 验证共享值与 Progress 越界演示。组合事件检查不代表 Windows 原生中文输入法或读屏器验收。

`numberfield-review.spec.ts` 与 `slider-review.spec.ts` 保留上述回归并覆盖第二轮定向复核：越界草稿先归一化再向内步进，真实加减按钮与方向键一致；required 按已提交值执行真实 form.requestSubmit 校验；鼠标保持按下、方向键调整、继续移动到释放的单次完成，以及取消后旧指针结束不补发。公共 Dialog 内使用真实 Escape 验证草稿/活动操作先取消、下一次才关闭，等待浮层退出后核对状态，不以单个 stopPropagation 断言代替组合行为。

`popover.spec.ts` 验证受控 Popover 的公共名称、asChild/ref/原事件、disabled/loading、初始焦点、Tab/Shift+Tab 循环、Esc/显式关闭/触发器切换与外部点击的不同回焦路径。覆盖开关拒绝、外部更新、触发器移除/禁用、条件卸载与重新打开，以及 Dialog 内 Popover、Popover 内 Select/Menu 和数值取消的实际组合；检查遮罩不穿透、逐层关闭、长内容/窄容器/边缘/滚动范围及明暗样式。非模态面板内的 Tab 循环是 Radix 的键盘顺序，外部指针与程序焦点仍可正常交互，不等同于模态锁定。

`project-columns.spec.ts` 在完整 Lab 检查会话级状态/类型/更新日期列选择，第二页勾选后隐藏/恢复保持页码、记录顺序、checkedKeys、详情和菜单 ID；隐藏活动排序列保留排序说明/清除入口，恢复后恢复 aria-sort。1280→960→1280 保留选择并沿用 hideBelow；版本列仍由设置页 showVersion 单独管理，列调整不写存档/偏好、不清理保存失败，返回设置仍可重试当前草稿。

真实包消费从公开入口同时导入 Popover/PopoverProps，并在每个安装、升级、回退的明暗阶段检查实际 CSS、Portal、受控开关拒绝、共享触发器 ref/事件/ARIA、Checkbox 连续调整、Select 最上层 Escape、NumberField/Slider 内部取消、显式/触发器关闭返回与外部输入/动作的原生点击。相同样例在真实包的公共 Dialog 中再组合，遮罩先关闭 Popover 并保留父 Dialog；保留原有全部断言及普通/中文/单引号名称的完整模板流程。默认归档来自当前源码的隔离 consumer-a/consumer-b；正式包参数复用相同新接口检查，真实 0.2.0 历史回退由单独兼容模板完成。所有检查保留既有正式归档，不操作真实消费项目。执行结果单独记录在 VALIDATION.md，本节测试定义不代表本轮已通过。

名称专项另覆盖 Tauri CLI 2.8.4 的 `-dbmsi`、`-vbmsi`、`-db nsis` 组合、`--` 分界及带值短选项；逐项核对原参数转发，并联动真实名称预检。轻量 CLI 解析、替身转发与模拟 Windows 预检各自独立于最终 Rust / NSIS 构建。
