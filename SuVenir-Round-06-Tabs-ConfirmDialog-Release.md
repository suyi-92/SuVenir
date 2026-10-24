# SuVenir 第 6 轮实施 Prompt：内容 Tabs、ConfirmDialog 与内部版本交付

复核日期：2026-10-23（Asia/Singapore）

仓库：https://github.com/suyi-92/SuVenir

审查基线：`7575cb4ee202a1620000005e576d0e7e36e3429b`；第五轮起点为 `e6b725b4bb6d41f001940c558af68ce74b790509`。

将本文件放在 `E:\11\SuVenir\SuVenir-Round-06-Tabs-ConfirmDialog-Release.md`。执行时读取实际分支与当前源码，不检出旧基线、不重置工作区。

## 一、第五轮源码复核结论

**可以继续第六轮，目前没有发现必须先修复的产品实现问题。** R4-1 已修正，Collapsible、单开 Accordion、Skeleton、Lab 组合和公开包消费均已落地。本轮不重复实现这些能力，也不为没有证据的问题安排泛化重构。

| 范围 | 已核实的结果 |
| --- | --- |
| R4-1 存档保护 | Combobox Lab 用例改用真实 `mono-preferences`，进入应用前预置合法偏好并断言非空原串；第五轮 Lab 同时保护真实偏好和记录存档。 |
| 受控折叠 | Collapsible 按 open，Accordion 按稳定 ID/null 决定内容；拒绝请求不提前收起，禁用不会自行改写父值，未知或歧义 ID 有明确处理。 |
| 草稿、表单和焦点 | 关闭卸载内容子树，字段退出 FormData/required。私有焦点边界在 DOM 移除前记录归属，卸载后才回焦，避免程序收起人为触发 blur 提交草稿；自然失焦仍沿用原规则。 |
| 实际组合 | Combobox 候选 Portal 随字段清理，外部已获焦点或新面板 autofocus 不被抢回；上层保留已接受值，分类切换与离开主页面的生命周期区分清楚。 |
| Skeleton 与模拟加载 | 占位为装饰结构，无 Tab 停靠点；reduced-motion 明确停止动画。唯一状态播报在 busy 区外，失败持续可见，重试按当前条件，重启与卸载作废旧任务。 |
| 交付边界 | 三个公共入口、类型、文档与真实包消费齐备；本轮没有发布组件或覆盖旧归档。 |

### 本次独立验证

| 检查 | 结果 |
| --- | --- |
| 源码快照 | 228 个本次审查使用的文件与提交的 Git blob SHA 核对一致。 |
| verify / 严格 UI 归属 | 通过；95/95 Node 测试、类型检查、core/Lab 构建和 26 个包内规范链接。 |
| 相关浏览器回归 | 177/177 通过，无失败、跳过或重试；覆盖折叠、Skeleton、Lab、Combobox、NumberField、Popover、字段焦点及模拟任务等受影响范围。本次没有重跑完整 498 项。 |
| 额外定向探针 | Accordion 程序切换到含 autofocus 的新面板时，新焦点保留，旧 NumberField 草稿不提交，父值与重开显示正确；通过，页面异常为空。 |
| 当前源码真实包消费 | 通过；当前源码合成版本 a/b 的真实 tgz 安装、升级、回退，以及普通、中文、含单引号三类模板消费均通过。流程结束后源输入未变。 |

验证结束后再次核对：远端 main 仍为上述审查基线，228 个审查文件仍与 Git blob 一致；固定 0.2.0 归档及其元数据字节未变。

本次没有修改或推送产品源码，未生成正式发布包。本会话不能访问用户本机 E: 盘，未打开 EXE，也未独立执行 Windows Rust/NSIS 构建。仓库记录明确区分：完整 498 项 E2E 在末次 Lab 局部修补前通过；末次修补后又通过 15 项 Lab/Skeleton 专项及最终 verify。Windows 正式构建和产物摘要以第五轮报告及 `VALIDATION.md` 为来源。原生 WebView2、真实中文输入法、DPI、读屏器、安装卸载和签名仍未独立验证。

## 二、第六轮范围与三个交付结果

| 交付 | 本轮要做到什么 | 主要验收入口 |
| --- | --- | --- |
| 内容 Tabs | 正确关联 tablist/tab/tabpanel；受控切换，水平手动激活，明确面板卸载、表单与焦点规则 | 组件实验室 → 排列与分组 → 内容标签页 |
| ConfirmDialog | 统一确认、取消、处理中和错误；迁移删除项目与恢复示例记录，保留原业务保障 | 组件实验室 → 提示与浮层；所有项目的删除/恢复流程 |
| 新内部固定包 | 汇总实际未发布能力，生成新的不可变 tgz/元数据，验证最终归档的新接口及真实历史升级回退 | 版本与交接；隔离包/模板消费结果 |

当前正式归档只有 `0.2.0`。兼容新增能力可以选择新的次版本，但执行时必须重新核对已用版本和实际兼容性，不在本文件中锁死新版本号。组件版本、Lab/模板应用的产品版本分别管理。

第六轮仍是一轮；内部按“组件与业务组合 → 发布前门禁 → 正式归档消费”顺序完成。门禁失败先修复，不能跳过；无需把这些顺序步骤拆成新的开发轮次。

## 三、可直接执行的完整 Prompt

~~~text
请在 E:\11\SuVenir 仓库的 mono-ui-kit 工程中完成第 6 轮：内容 Tabs、ConfirmDialog，以及前六轮实际改动的新内部不可变组件版本交付。

仓库：https://github.com/suyi-92/SuVenir
复核基线：7575cb4ee202a1620000005e576d0e7e36e3429b。
以实际当前分支与源码为准；如果之后已经有对应实现，核对后复用，不回退、重置或重复实现。

一、开始前、授权与任务边界

1. 检查整个 Git 仓库状态、当前分支、起始 SHA 和远端关系，保留已有修改。阅读总根、工程和受影响目录的 AGENTS.md、START_HERE.md，以及 API、设计、工作流、页面、测试、版本和模板文档。
2. 总根的九轮总计划及各轮实施文件保持原样，不纳入实现提交。一次性探针放所属工程 .local；维护中的正式回归和发布检查放现有 tests/scripts 合适位置。保护旧 releases、用户 projects、vendor、.ui-history 及其他恢复材料。
3. 第五轮没有本次复核确认的前置产品修补项。保留 R4-1、折叠卸载/草稿/焦点和 Skeleton 生命周期契约；发现与本轮直接相关的真实问题才局部修复。
4. 本 Prompt 明确要求：所有规定门禁通过后，生成本仓库 releases 下一个新的正式内部 .tgz 及其元数据，并按本轮范围提交推送。该要求不包括公共 npm、Git 标签、GitHub Release、网站部署或真实消费项目升级。不要在必要检查之前创建正式归档。
5. 公共层只负责 UI 与交互；业务执行、持久化、备份、异步状态和目标身份由调用方管理。不引入全局 confirm() 服务、状态管理框架、通用弹窗管理平台或全新发布系统。
6. 保留现有 TabBar 的导航/筛选用途。首版 Tabs 不加入文档关闭、未保存标记、拖动排序、跨窗口标签、垂直模式或自定义渲染框架。

二、公共内容 Tabs：有限且完整的契约

1. 按组件生成器和目录规范新增 Tabs，公开组件、Props 与必要的条目类型。优先使用与现有体系兼容的 Radix Tabs，查阅官方文档并锁定必要依赖；不连带升级其他包。
2. 建议主接口为 label、受控 value:string|null、onValueChange，以及 readonly items；条目含稳定唯一 value、label、content、可选 disabled。null 表示无活动项；调用方在正常初始化时明确给出初始项，不由组件自行发挂载回调。
3. 第一版固定水平排列、手动激活：左右键/Home/End 只移动标签焦点；Enter/Space 或真实点击才请求切换。鼠标悬停、获得焦点或普通 rerender 不自动切换。左右键按基础组件的循环导航规则处理，跳过 disabled；上下键保留浏览器正常行为。
4. tablist 具有可访问名称；tab 的 aria-selected、aria-controls 与实际活动项一致，tabpanel 关联对应 tab。使用共享 Button 和设计参数，避免嵌套 button；触发器在 form 内不误提交。Tab/Shift+Tab 进入和离开标签组遵守内容 Tabs 模式，不把所有标签变成普通页面 Tab 停靠点。
5. 纯文字面板要有可到达的面板焦点入口；面板内有控件时保持合理 Tab 顺序，不建立焦点陷阱。焦点环与选中样式分别表达状态。
6. 父级拒绝切换时，原面板继续挂载并保持原值/校验状态；新标签可以正常获得焦点，但不能先显示另一面板或程序性抢回焦点。再次请求当前活动项不重复发值变更。
7. value 是身份，标签可以重复；对空/重复身份采用明确诊断与排除策略，不用数组下标代替。重排保留身份；活动项被移除或父 value 不存在时，不偷偷显示首项、自动回写父值或保留失效面板，投影为无活动内容，并保留可用的标签入口。
8. disabled 只限制用户发起激活及标签导航；父级 value 仍是显示依据。只要 value 对应有效条目，即使该项已经 disabled（包括初始值、外部赋值或后来禁用），也保留对应面板；这不等于禁用面板内所有字段。全部标签 disabled 时同样遵守此规则；只有 null、失效 value 或空集合才没有活动内容。处理禁用/移除导致的标签焦点失效，回到可用标签或有名称的局部程序性回退；回退只移动焦点，不自动请求激活其他标签。任何状态均不能留下悬空焦点或错误关联。
9. 标签条适应窄容器和长中文/连续英文；采用局部横向滚动等有限策略，键盘焦点项保持可见，不造成整页横向溢出。不要修改现有 TabBar 的换行行为来迁就新 Tabs。
10. 公共 API 不开放任意 className/style，不为底层所有参数都提供透传；选择的首版规则写进组件文档。

三、Tabs 的面板生命周期、表单与焦点

1. 第一版统一卸载非活动面板内容，不同时增加 keepMounted/forceMount。可以保留必要关联容器，但其中的字段、局部查询和 Portal 必须按已承诺的生命周期清理。
2. 已接受的业务字段值由调用方在面板外持有，返回面板后恢复；局部未提交草稿按既有字段行为与卸载边界处理。正常用户点击/Tab 先触发 blur 时，NumberField 保持其现有提交规则；不移动焦点的程序切换应取消旧局部草稿后再回焦，不能先人为 blur 提交。
3. 非活动面板字段不进入原生 FormData/required；父级保留 value 不等于原生提交保留字段。需要提交所有页面参数的业务由调用方构造 payload，组件不复制隐藏 input。使用真实 FormData 与 requestSubmit 验证，避免隐藏无效字段阻止提交且无焦点落点。
4. 用户点击或键盘激活新标签后，保留正常目标焦点。外部程序切换/删除活动项时，若焦点仍在将卸载的旧内容或本轮实际关联浮层中，清理后回到新活动可用标签或局部回退；已在外部或新面板 autofocus 的焦点不抢回。
5. 可复用第五轮“卸载前记录、卸载后回焦”的私有能力或做最小提取，但不把 Tabs 伪装成 Collapsible，不复制一套全局监听。当前真实组合至少含 NumberField 和 Combobox，核对切换后的候选 Portal、查询和指针清理即可，不扩展全浮层排列组合。
6. 在 Lab“排列与分组”加入“内容标签页”：参数、预览、说明三个有实际内容关系的面板及一个禁用入口。参数复用现有控件，预览读取已接受值；演示受控拒绝和外部切换。状态留在 Lab，切分类保留已接受示例值，离开实验室允许按现有生命周期重置，不写真实存档。

四、公共 ConfirmDialog：确认动作由应用决定何时完成

1. 按生成器新增 ConfirmDialog/ConfirmDialogProps，迁移现有组合所需的最小能力。第一版用于需要明确答复的确认提示，采用有 title/description 关联的模态 alertdialog；优先使用 Radix AlertDialog 或对现有共享底层作等价的最小兼容组合。
2. 外观复用现有 Dialog 的遮罩、表面、标题、正文、底部、设计参数和共享 ActionButton；必要时提取小型私有结构。现有普通 Dialog 和 placement="side" 保持原行为，不把普通输入弹窗全部改成 alertdialog。
3. 公开契约至少包括受控 open/onOpenChange、title、description、确认文案/有限语义（普通确认或删除）、onConfirm、busy 和 error。额外正文仅满足目标名称等上下文展示；不为了首版开放任意 footer、任意按钮树或底层所有事件。
4. onConfirm 只请求调用方执行动作，不自行读写存储、删除记录或猜测成功。调用方持有 busy/error 并决定何时把 open 改为 false；确认按钮不能因底层 Action/Close 默认行为先关框再等待业务结果。onOpenChange 仍是请求，父级拒绝后保持实际 props。
5. 普通确认与删除都先聚焦可用的取消操作，危险动作不默认聚焦确认。非忙碌时取消按钮和 Esc 请求关闭；遮罩点击不关闭、不穿透。第一版不额外提供右上角 ×，避免第三条未经统一的关闭路径。
6. busy 时显示明确处理中状态，阻止重复确认及用户取消/Esc/遮罩关闭请求；调用方须在开始异步工作前同步设置 busy，核对真实快速双击/Enter 不重复执行业务。busy 仅约束用户操作，父级仍能通过 open=false 或卸载结束展示。
7. 按钮进入 disabled/loading 后不能把焦点丢到背景；必要时回到可聚焦的当前面板。忙碌结束与失败时恢复可操作的确认/取消入口，不自动执行第二次动作。error 由调用方清除，框内错误持续可见且只播报一次，不能以 Toast 自动消失代替。
8. 不建立全局 Promise confirm() 队列，不把所有异步动作搬进组件。公共组件可以接收普通回调；Lab 演示的异步异常必须在调用方捕获，并用运行代次/目标身份清理迟到结果，避免关闭后重开或切换目标被旧结果覆盖。

五、alertdialog 与现有浮层体系的实际集成

1. 现有共享代码有只识别 role="dialog" 的逻辑。引入 alertdialog 时必须逐一核对实际影响，至少看 menu-focus.ts 的捕获/回焦/新模态判断、Toast.tsx 的宿主选择、components.tsx 的 Select 模态范围，以及 App.tsx 的 Ctrl/Cmd+K 抑制。
2. 对确实表示“活动模态”的判断兼容 dialog 与 alertdialog，继续区分非模态 Popover；可以提取小型私有选择器/辅助函数，不新建模态平台。不要仅为过测试全局取消 pointer-events、aria-hidden、焦点锁或背景保护。
3. 从更多菜单/右键菜单进入确认时，记住菜单背后的实际触发器；菜单退出不能把焦点从新确认框抢走。取消后回到存活入口；确认导致行、详情或入口消失时，回到存活父弹窗或合理页面控件，不能停在 body 或隐藏节点。
4. 详情侧栏内打开删除确认时，取消保留侧栏并正确回焦；确认删除同时移除详情时，按实际存活范围回焦。一次 Esc 只处理最上层的合法关闭，遮罩不把点击传给后方页面。
5. 确认框打开时，已有 Toast 的可访问范围和可操作性、业务成功后 Toast 的宿主转移与剩余计时继续正常。保留菜单/Popover/Select/Combobox 和原 Dialog 的既有取消/回焦契约。
6. 回归选择器按新组件的真实 alertdialog 语义更新，保留标题、动作次数、存储与焦点断言；不能改成模糊“任意弹窗存在”来放松原有检查。

六、迁移两个业务确认流程，并保留持久化保障

1. 把 App.tsx 中“删除这个项目？”和“恢复示例记录？”改为调用公共 ConfirmDialog。目标记录 ID、说明文字、删除、备份/恢复、写入状态和错误仍留在 App/model；不复制第三套确认外观。
2. 删除仍只删除本地示例记录，不删除电脑文件。以稳定 ID 处理当前目标，不能因列表排序/分页/筛选而删除另一行；保留现有选中、勾选、页码收敛和详情处理。
3. 保持现有 persist 的会话状态与持久状态区别。写入失败后，页面持久 Notice 与重试仍存在；原存档处于 invalid/read-error 时，普通删除/重试不能覆盖未知存档。不能仅因确认回调返回就宣称磁盘保存成功，也不顺便改成新的业务事务框架。
4. 恢复继续先备份完整原始内容，再替换示例。备份失败、写失败、原存档在操作期间改变等路径保持原防护和可恢复信息，备份 key 与原内容不丢失，不自动清理恢复材料。
5. 迁移保留既有业务成功/失败处理策略；已经通过页面持久错误交接的失败不能随框关闭消失。若增加框内重试，确保取消之后页面仍能恢复，并避免两处重复播报。公共 error 的保持/重试能力可在下面的隔离 Lab 示例完整验证，不强迫同步本地操作伪装成异步任务。
6. 在 Lab“提示与浮层”增加一个明确标注的模拟确认组合，展示普通/删除语义、取消、受控拒绝、处理中、失败保持及重试。定时器和结果条件由 Lab 管理，关闭/重开不同目标、切分类和卸载作废旧回调，不执行真实记录修改。
7. 保留 R4-1 和第五轮真实存档保护断言；新的 Lab 组合同样不写 mono-preferences 或 mono-records-v1。不要为演示替换主导航、新建表单、设置保存或原模拟加载流程。

七、确定新版本，整理待发布输入

1. 阅读当前 VERSIONING、完整 releases 清单及版本关系。当前基线只有正式0.2.0；兼容新增通常适用新的次版本，0.3.0只是当前可选候选。执行时重新核对未使用版本和实际兼容性，不能预先锁死或覆盖已有版本。
2. packages/core/package.json 是组件版本来源，同步 uiVersion、Lab 对 core 的精确依赖、受影响 workspace 清单和锁文件。根 workspace 若按工程约定同步，其锁字段也应一致；Lab/模板应用的 npm、Cargo、Tauri 产品版本独立管理，不批量替换0.1.0。
3. 仅新增必要 Radix 依赖并锁定，不借版本交付升级无关依赖。先确定接口和版本输入，再执行安装与门禁，避免正式打包后继续改包内源码。
4. 整理 CHANGELOG 的新版本段：核对当前尚未发布的 Notice 手动关闭、Toast 动效、TabBar 换行，以及 NumberField、Slider、Popover、Combobox、Collapsible、Accordion、Skeleton 和本轮两个组件及实际修补。已经进入0.2.0的能力不重复冒充新增；应用生成器等工具改动与 core 包内容分别说明。
5. 同步公开导出、类型、API、组件文档、包内规范输入与必要页面说明。历史研发记录保留当时“未发布”的含义；当前说明改为本轮新固定版本将包含/最终包含哪些能力，明确旧0.2.0不因此改变，独立应用需要显式升级。
6. “版本与交接”页更新实际新版本、创建/升级示例和源码/固定包区别。先完成最终界面和待发布文档，再跑门禁；尚未执行的验证不能预写通过。最终校验值和运行结果留在源码验证记录/元数据，不要求把包自身 SHA 写回已经归档的包内文档。
7. app:create 不传归档时从当前 core 版本查找 releases，生成时重写依赖并记录真实归档。不要新增一套默认版本配置；源模板不需要新增 vendor 或手写 ui-system.json。模板中的示例依赖文本按需要保持说明一致，生成应用的产品版本保持独立。

八、发布前必须完成的门禁

1. 本轮专项覆盖 Tabs 的受控/手动激活/身份/禁用/移除/面板卸载/原生表单/焦点，以及 ConfirmDialog 的初始取消焦点、关闭规则、busy防重、拒绝、错误保持、目标变化与迟到回调。
2. 实际业务回归覆盖行菜单、右键菜单、详情删除、入口删除后的回焦、原存档保护、备份/恢复失败与持久错误。若共享模态判断有改动，保留并运行直接受影响的菜单/Toast/Select/Popover/Combobox/Dialog 回归。
3. 检查两种主题、1280/960、长中文/连续英文、键盘和 reduced-motion；核对实际新组合与代表业务页面，无整页横向溢出、背景点击穿透或退出后指针锁。无需为了报告重复采集整套历史截图。
4. 在最终待发布源码执行：
   - npm.cmd run verify
   - node scripts/check-ui.mjs --strict
   - npm.cmd run test:e2e
   - npm.cmd run test:package
   - npm.cmd run desktop:build
   本轮是前六轮的集成交付，要求完整 E2E。失败先定位修复，不用重试次数掩盖缺陷，也不为凑数量复制断言。
5. test:package 使用当前源码的隔离 consumer-a/b，必须从公开入口实际消费 Tabs/ConfirmDialog、类型/CSS和代表组合，保留前几轮的新接口消费、合成版本安装/升级/回退及三类模板流程；不能只验证Lab源码alias。
6. 正式 Windows 构建按 AGENTS 既有授权处理占用，先核对 PID 和项目路径。核对正式 EXE 的退出码、路径、时间和 NSIS 结果，不能用临时输出或旧 EXE 代替；最终源码集中构建，不在每次小编辑后重复构建。
7. 这些门禁尚未通过时不执行 ui:release。真实 WebView2、中文输入法、DPI、读屏器、安装卸载和签名按实际能力记录，不能用浏览器或模拟事件补写通过；这些既存人工未验证项也不能被误写成自动测试失败。

九、生成本轮新的内部不可变归档

1. 上述门禁通过后，在 mono-ui-kit 工程根执行 npm.cmd run ui:release。当前命令没有版本号参数；版本来自已经对齐的 core 清单，不要写成 ui:release -- 0.3.0。
2. ui:release 内置严格归属、类型、Node测试、core build和npm pack，但不包含完整E2E、真实包消费或Windows构建，所以不能用它代替上一节门禁。
3. 生成 releases/mono-ui-core-X.Y.Z.tgz 与对应 .tgz.json，X.Y.Z 使用实际选定的新版本。任一文件已存在都不覆盖，不删除旧归档来绕过保护，不将合成测试包改名冒充正式归档。
4. 核对包中公开 JS、d.ts、CSS、组件文档、规范快照和依赖；元数据 name/version/SHA-256 与实际字节一致。构建或校验值不代表视觉批准、签名、安全认证或原生安装验收。
5. 正式包后的消费验证仍是完成条件。若发现必须修改包内源码、文档或依赖的问题，保留已生成归档并明确其未就绪，选择新的未用版本重做受影响门禁；不能覆盖同版本掩盖失败。若只是消费探针配置错误，修正探针后可以继续验证同一份未改变的归档。

十、直接验证最终正式归档，不混淆三种证据

A. 正式归档的新公开接口

1. 现有 test:package 固定生成 <core.version>-consumer-a/b，不接受正式归档路径；不要声称在其命令后附一个tgz参数就变成正式包验证。
2. 在隔离consumer中安装本轮最终正式tgz，复用已有公开接口夹具检查本轮Tabs/ConfirmDialog及待发布的前几轮入口、类型、CSS和代表交互。可以最小扩展现有脚本，显式接受并校验archive；或使用独立的小型正式归档消费入口，不大段复制整套测试、不另造发布框架。
3. 核对实际node_modules中的版本、运行uiVersion、file:vendor依赖、锁文件resolved/integrity及归档SHA；无源码alias，不修改正式tgz或元数据。测试结果必须能指出真正安装的是哪一份正式文件。

B. 最终正式归档的完整模板

4. 执行 npm.cmd run test:template -- .\releases\mono-ui-core-X.Y.Z.tgz，使用实际文件名。复用现有隔离普通、中文、含单引号三类模板流程，核对默认查找、首次安装、verify、严格归属、运行版本、vendor与ui-system校验。该脚本输出在独立.local，不向真实projects生成验收应用。
5. 现有模板主要消费旧基础API，模板通过不代替A的新接口验收。ASCII单引号的NSIS上游限制仍如实说明，不把浏览器模板通过等同三类Windows安装包都成功。

C. 真实历史版本升级与回退

6. 用只依赖0.2.0已有API的隔离兼容模板，验证真实固定0.2.0 → 本轮新正式包 → 真实固定0.2.0。前述consumer-a/b来自同份当前源码，不能冒充历史版本回退证明。
7. 使用现有app:upgrade：先预演，再对隔离应用加--apply；随后在该应用npm.cmd install、npm.cmd run verify并检查实际运行版本和代表页面。回退指向保留的0.2.0归档，继续安装与验证；保留.ui-history。依赖文件修改成功只是pending-install-and-review，不等于升级完成。
8. 新Tabs/ConfirmDialog专用consumer单独验证新包，不要求它回退0.2.0后仍能编译，也不为通过回退删掉新接口检查。切换归档更新锁文件用npm install；恢复完整原清单与原锁文件时使用npm ci。
9. 全部验证前后核对旧0.2.0 tgz及元数据字节未变；本轮正式归档自身字节也未变。不操作真实业务项目，不清理vendor、旧归档或恢复备份。

十一、收尾、提交与交付

1. 最终正式归档消费完成后，准确补充VALIDATION、源码提交信息和产物摘要。若打包后修改了会进入包的内容，按不可变版本规则处理；不要只重写源码文档却继续声称旧归档包含该变化。
2. 保证正式EXE对应最终产品源码与组件版本。后续只补源码专属验证记录时不为形式重复构建；若产品源码/版本/前端展示再次变化，重新完成受影响验证和正式构建。
3. 只暂存本轮相关工程源码、必要锁文件/文档及新内部正式tgz和元数据；保留总根实施文档与无关修改。不强制暂存target、临时consumer、探针或本地日志。按当前分支已配置上游提交推送，不强推、不打标签、不做公共发布。
4. 优先命令行、API、文件和项目自动化；Computer Use按既有授权处理。若必需门禁有外部阻碍，完成可独立工作并明确阻塞，不能跳过检查宣告版本就绪，也不因已授权内部交付再增设无依据的审批流程。
5. 最后报告：起始/结束SHA、分支/推送；Tabs激活与卸载/表单契约；ConfirmDialog关闭/忙碌/错误及两处业务迁移；实际新组件版本、tgz/元数据路径和SHA-256；正式包新接口、三类模板、真实0.2.0升级回退的结果；Windows正式EXE/NSIS及未验证事项。
6. 用户验收入口：组件实验室→排列与分组→内容标签页；组件实验室→提示与浮层→确认组合；所有项目→删除/恢复；版本与交接。
7. 第六轮完成后停止，等待源码复核，不进入第七轮PathField/ResizablePanels。
~~~

## 四、简短调用 Prompt

~~~text
请读取 E:\11\SuVenir\SuVenir-Round-06-Tabs-ConfirmDialog-Release.md，按完整实施 Prompt 执行第六轮。完成内容 Tabs、ConfirmDialog 和两处业务迁移；全部门禁通过后生成新的内部不可变组件包，并验证正式包消费及真实0.2.0升级回退。保留已有文件和旧归档，按AGENTS完成Windows正式构建、相关提交推送。最后汇报SHA、版本/归档校验值、验证与未完成项，本轮完成后停止。
~~~

## 五、源码证据与官方参考

源码链接固定在本次复核提交，执行时仍需读取当前分支。下列发布命令和边界来自实际脚本，不是建议引入一套新流程。

- [第五轮提交](https://github.com/suyi-92/SuVenir/commit/7575cb4ee202a1620000005e576d0e7e36e3429b)
- [R4-1 修补](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/tests/e2e/combobox-lab.spec.ts#L75-L85)
- [折叠焦点边界](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/packages/core/src/folding-focus.tsx)
- [Collapsible](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/packages/core/src/extensions/Collapsible.tsx) / [Accordion](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/packages/core/src/extensions/Accordion.tsx)
- [Skeleton](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/packages/core/src/extensions/Skeleton.tsx) / [模拟加载](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/apps/ui-lab/src/SimulatedContent.tsx)
- [现有 TabBar 与 Dialog](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/packages/core/src/components.tsx#L150-L178)
- [两处业务确认](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/apps/ui-lab/src/App.tsx#L186-L189)
- [持久化与恢复业务](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/apps/ui-lab/src/App.tsx#L64-L111)
- [菜单交接与回焦](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/packages/core/src/menu-focus.ts)
- [Toast 模态宿主](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/packages/core/src/extensions/Toast.tsx#L67-L79)
- [版本与交付约定](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/docs/VERSIONING.md)
- [正式发布脚本](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/scripts/release.mjs)
- [应用生成器](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/scripts/create-app.mjs) / [升级与回退](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/scripts/update-app.mjs)
- [合成包消费脚本](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/scripts/check-package-consumer.mjs) / [完整模板消费脚本](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/scripts/check-template-consumer.mjs)
- [当前未发布变更](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/packages/core/CHANGELOG.md) / [仓库验证记录](https://github.com/suyi-92/SuVenir/blob/7575cb4ee202a1620000005e576d0e7e36e3429b/mono-ui-kit/docs/VALIDATION.md)
- [WAI-ARIA Tabs 模式](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)
- [Radix Tabs](https://www.radix-ui.com/primitives/docs/components/tabs)
- [WAI-ARIA Alert Dialog 模式](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/)
- [Radix Alert Dialog](https://www.radix-ui.com/primitives/docs/components/alert-dialog)
