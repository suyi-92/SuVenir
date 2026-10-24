# SuVenir 第 3 轮实施 Prompt：Popover 与表格列选择

复核日期：2026-10-23（Asia/Singapore）

仓库：https://github.com/suyi-92/SuVenir

审查基线：`696e5a028f5ed93bb731362342031c34cdd93562`，上一轮基线为 `607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1`。

建议将本文件放在 `E:\11\SuVenir\SuVenir-Round-03-Popover-ColumnVisibility.md`。执行时读取实际当前源码与分支，不重置到上述审查基线。

## 一、第二轮复核结论

第二轮主体能力已经实现：组合短参数补丁、NumberField、单值 Slider、公开 Props、共享数值规则、Lab 组合、真实测试包消费与未发布版本边界均已落实。已有 0.2.0 固定归档未被更新，Progress 的越界演示保留。

定向审查额外确认了 4 项局部交互/契约问题。它们需要修复，不能因为既有套件通过而标记为不存在。本文件将它们作为第三轮的前置修补；修补通过后继续 Popover 与列选择，不另增一整轮。

### 本次独立复测

| 检查 | 实际结果 |
| --- | --- |
| `npm run verify` | 退出 0；94 项 Node 测试通过，类型检查与 core / Lab 构建通过 |
| 严格 UI 归属检查 | 通过 |
| 包内规范链接 | 26 个通过 |
| 相关浏览器回归 | 115/115 通过，包含 37 项数值专项及 78 项字段、选择、分类、工作台回归；这不是完整 E2E 套件 |
| 当前源码真实包消费 | 隔离 consumer-a / consumer-b 包安装、升级预演/应用、回退通过；每阶段明暗主题检查通过 |
| 三类完整模板消费 | 使用本次隔离测试归档，普通、中文、含单引号名称均完成首次安装、verify、严格检查及浏览器消费 |
| 数值参数设置页面 | 明暗主题、1280 / 960 宽度检查通过；长说明、错误和下部内容可滚动查看，无整页横向溢出或页面脚本错误 |

上述套件通过，与下列定向复现出的缺陷同时成立；这些组合此前没有被既有断言覆盖。本次只读审查，没有修改或推送正式源码，没有发布组件包。

当前会话无法访问用户本机 E: 盘，未打开正式 EXE，未独立执行 Windows Rust/NSIS 构建、原生 WebView2、Windows 输入法、DPI、读屏器或安装卸载。Windows 构建成功来自用户报告与仓库验证记录。

### 需要修补的四项

| 编号 | 已确认现象 | 最低预期 |
| --- | --- | --- |
| R2-1 | NumberField 范围 −1..1、step 0.1，未提交草稿 2.7 或 −2.7 时，加减按钮同时禁用；方向键只到边界 | 按现有文档先归一化，再步进；2.7 可减少到 0.9，−2.7 可增加到 −0.9 |
| R2-2 | required、已提交 0.2、空草稿时，真实 `form.requestSubmit()` 被原生 valueMissing 拦截；同值的非法非空草稿却能提交 0.2 | 必填校验、FormData 与文档约定统一按已提交值判断，同时保留必填可访问语义 |
| R2-3 | Slider 鼠标保持按下时按方向键，再继续移动，完成回调随每次移动重复触发 | 保持清楚的物理指针生命周期与混合输入策略，不能把仍在拖动的 input 误判成独立辅助输入 |
| R2-4 | NumberField 有草稿或 Slider 有活动操作时按 Esc，外层公共 Dialog 同时关闭 | 第一次 Esc 先取消内部编辑/操作；闲置后再按 Esc 才执行外层正常关闭 |

R2-4 是两个组件共同的浮层协调缺口，计为一项。实际安装的 Radix DismissableLayer 在 document 捕获阶段处理 Esc，当前 React 冒泡阶段的 stopPropagation 来不及阻止外层关闭。四项均经真实 Chromium 定向复现；没有将尚未验证的原生行为列为源码缺陷。

## 二、可直接执行的完整 Prompt

复制下面整个代码块，或让开发助手读取本文件并执行这一节。

```text
请在 E:\11\SuVenir 仓库的 mono-ui-kit 工程中完成第 3 轮：先修补第二轮复核确认的 4 个局部问题，再实现 Popover 与表格列选择。

仓库：https://github.com/suyi-92/SuVenir
复核基线：696e5a028f5ed93bb731362342031c34cdd93562。实际分支若已前进，按当前源码工作，不检出旧基线、不重置工作区。

一、开始前与本轮边界

1. 检查实际分支、Git 状态、起始 SHA 和远端关系，保留用户已有修改。阅读总根、工程及受影响目录的 AGENTS.md、START_HERE.md、API、组件、设计、页面、测试与版本文档。
2. 核对下面的问题和 Popover 是否已被后续提交解决。已经完成的部分验证后复用，只补实际缺口。
3. 仓库根的九轮总计划、第二轮实施文档及本第三轮调用文档保持原样，不纳入实现提交。一次性探针按仓库约定放所属工程 .local；正式回归留在已有 tests 体系。
4. 公共组件只负责显示与交互；列状态、排序、分页、记录和偏好保存仍由应用负责。继续使用公开入口、共享 Button/Checkbox/字段和设计参数。
5. 常规兼容、可逆的实现选择自主完成，不为属性名称和间距逐项申请确认。先完成下列四项修补及定向回归，通过后直接继续本轮 Popover；前置问题未解决时不把新组件堆上去。

二、前置修补 R2-1：越界草稿步进

相关位置：packages/core/src/number-rules.ts、extensions/NumberField.tsx、docs/components/NumberField.md，以及数值逻辑与浏览器测试。

复现：范围 min=-1/max=1/step=0.1，已提交值 0.2；输入未提交草稿 2.7 或 -2.7。当前两个加减按钮同时禁用，2.7 按 ArrowDown 只得到 1，-2.7 按 ArrowUp 只得到 -1。

1. 依照既有文档，让非空步进基值先归一化到合法格点，再加减一个 step。不要通过禁止输入越界草稿来掩盖问题。
2. 修正边界按钮判断，使朝范围内部的方向可用：2.7 的减号可用并得到 0.9；-2.7 的加号可用并得到 -0.9。
3. 按钮与 ArrowUp/ArrowDown 使用一致规则。保留空值首次步进、非对齐 max、有限极值和受控拒绝的既有语义。
4. 补必要纯数值与真实浏览器回归，覆盖两个方向及按钮实际点击。

三、前置修补 R2-2：required 与已提交值

相关位置：NumberField.tsx 的 setCustomValidity、可见文本输入 required 属性及单个隐藏表单字段。

复现：required=true，已提交值 0.2，清空草稿但不失焦/Enter，调用真实 form.requestSubmit()。当前 valueMissing=true 阻止提交；同一已提交值、草稿为 invalid 时却提交 0.2。

1. 保持当前文档约定：FormData 与 required 判断以受控已提交值为依据，草稿仅在既定提交边界请求变更。
2. 统一校验来源，避免可见文本输入的原生 required 再按草稿判空；保留正确的必填可访问语义、提示和可见输入聚焦。
3. 有效已提交值加空草稿，requestSubmit 应按已提交值提交；已提交 null 的 required 字段仍必须阻止提交并聚焦输入。
4. 同时保留非法文本草稿、只读、禁用、外部 form 关联与普通点击提交的行为。回归用 requestSubmit，不用绕过约束校验的 form.submit() 代替。

四、前置修补 R2-3：Slider 混合输入的完成回调

相关位置：extensions/Slider.tsx 的 pointer 操作、keyboard 接管、finish 与独立辅助输入路径。

复现：拖到 0.6 保持鼠标按下，按并释放 ArrowRight 到 0.7，再继续拖到 -0.6，最后释放鼠标。当前释放鼠标前 onValueCommit 已记录 [0.7,0.3,0,-0.3,-0.6]；普通拖动对照只在最终释放后记录一次。

1. 明确混合输入策略，例如指针拖动期间的键盘调整并入同一次 pointer 操作，或暂不启动独立 keyboard 操作；写清选择。
2. 保留尚未结束的物理指针身份和生命周期。不能在鼠标仍按下时清空识别状态，使后续原生 input 被当成每次独立完成的辅助输入。
3. 覆盖保持按下→方向键→继续移动→释放的真实交互，并验证取消后尚未结束的旧指针不会重新产生完成回调。
4. 保留普通拖动、键盘长按、受控拒绝、回到起点不完成、取消/禁用/卸载，以及真正独立辅助输入的既有语义；无需新增通用手势框架。

五、前置修补 R2-4：内部取消与浮层 Esc

相关位置：NumberField.tsx、Slider.tsx、components.tsx 的公共 Dialog，以及现有 Radix DismissableLayer 的事件顺序。

复现：把两个公共组件分别放入公共 Dialog。NumberField 输入未提交草稿 0.8，或者 Slider 按住方向键/正在拖动时按真实 Esc，当前都会收到 Dialog 的 onOpenChange(false)。

1. 让当前浮层执行 Esc 默认关闭前，与内部尚待取消的编辑/操作协调。保留“先取消内部，再关闭外层”的文档契约。
2. 不要只把 React onKeyDown 换成 onKeyDownCapture；当前 document 原生捕获处理仍早于元素事件。也不要永久禁止聚焦数值控件时关闭 Dialog。
3. NumberField 有草稿时第一次 Esc 恢复已提交值，Dialog 保持打开；第二次 Esc 正常关闭。
4. Slider 活动键盘/指针操作第一次 Esc 取消完成回调并保留 Dialog；后续旧 keyup/pointerup 不补发完成回调；闲置时 Esc 正常关闭。
5. 用最小共享机制处理，避免每个页面自行监听 document。继续保护既有 Select/Menu 的最上层关闭顺序，并将同一机制用于本轮 Popover 的真实组合。
6. 这些回归必须使用公共 Dialog、公共数值控件和真实键盘事件，等待退出动画后核对状态，不能只验证单独控件的 stopPropagation 被调用。

六、实现公共 Popover

目标：补齐点击打开、可放输入与选择控件的小型交互浮层。继续现有 Radix 封装方式，阅读当前官方 Popover 文档和依赖锁文件，增加实际需要的依赖并保持安装可复现。

1. 根据当前 API 风格提供单触发器、受控 open/onOpenChange、明确的内容名称、合理默认 side/align 与边界避让。若支持非受控模式，保持受控拒绝行为清楚；不扩展成万能浮层配置器。
2. trigger 复用共享 Button/IconButton，保留 ref、原有事件、禁用/loading 与必要的展开语义，避免嵌套 button。面板内容可组合现有 TextField/NumberField、Checkbox、SelectField 和 Button。
3. 首版优先采用明确的非模态行为；说明打开时初始焦点、Tab/Shift+Tab、外部点击、Esc、显式关闭以及触发器再次点击的规则。
4. 区分关闭后的焦点去向：Esc 或显式关闭通常回触发器；用户点击其他可聚焦控件时，不无条件把焦点抢回。触发器禁用、被移除或新 Dialog 已接管焦点时，采用可解释的后备行为。
5. 对没有可聚焦内容、长内容、窗口边缘、窄容器和滚动容器给出可用结果；约束面板尺寸并允许内部滚动，明暗主题与既有浮层一致。
6. 验证 Dialog 内的 Popover，以及 Popover 内 SelectField 等实际会用到的组合。处理最上层 Esc 和外部点击，避免同一次操作关闭两个浮层，或穿透模态 Dialog 触发被遮挡的页面动作。非模态 Popover 外对当前可交互控件的正常点击应保留原行为，关闭时不强行抢回焦点。
7. 特别检查现有 Dialog Overlay 的手写 onPointerDown：它目前只避让打开的 Select/Menu。新增 Popover 后，不能因这个旧处理直接关闭父 Dialog。局部协调它与 Radix 的关闭顺序，不另造整个浮层框架。
8. 在 Popover 中复用已修好的数值控件验证 R2-4：有草稿/活动操作时先取消内部，再关闭 Popover；更外层 Dialog 继续遵守最上层关闭规则。
9. 检查受控拒绝打开/关闭、外部更新、条件卸载、关闭后重新打开。清理监听、焦点保护和实际涉及的滚动/指针锁；不能留下透明遮挡或让页面无法点击。
10. 不把 Popover 当成 Tooltip 或操作菜单；遵守所选基础组件的语义、可访问名称和键盘规则，外观由共享参数控制。

七、在现有列表接入列选择

当前源码已有 preferences.showVersion 及完整的设置保存、失败重试机制。本轮采用以下最小方案，避免为列选择重做偏好系统。

1. 在“所有项目”页增加“显示列”入口，以 Popover＋Checkbox 控制状态(status)、类型(kind)、更新日期(updated)三个可选列；勾选后面板保持打开，支持连续调整。
2. 状态由 Workbench 持有，本轮只需会话级状态，关闭面板或切换导航不重置。ProjectList 的新可选参数须兼容旧用法，未传时保持现有默认列集合。
3. 项目名称(name)、更多操作(actions)始终保留；行勾选列继续由 DataTable 的 checking 接口管理。
4. UI版本列继续唯一读取 preferences.showVersion，由现有设置页保存流程管理。Popover 内简短说明其设置入口，可只读展示当前状态；不要新增 versionVisible 再与 showVersion 隐式叠加。
5. 列显隐只在应用层过滤已有 columns。公共 DataTable 不认识 Lab 的字段名，不新增 AdvancedTable，也不要求为了数量增加公共 ColumnPicker。
6. 显隐不改变 rows、排序、页码、页大小、checkedKeys、selectedKey 或菜单记录 ID，不调用 changeSort/resetListPosition，不写项目存档或偏好存储。
7. 隐藏正在排序的 updated 列时，保留 Workbench 的真实排序与现有排序说明/清除入口。按当前 DataTableSorting 契约投影可见表头状态：例如隐藏活动列时仅给表头传 null，不回写真实 sort；恢复后恢复正确 aria-sort。用户明确清除排序时才按原规则重置分页/勾选。
8. 保留 hideBelow：复选框表示用户允许显示，不代表当前宽度必定可见。窗口变窄时不自动取消勾选，回到宽窗口后允许的列自然恢复；面板给出简短说明。
9. 保留设置页未保存草稿、已应用值与持久化值分离、失败提示跨导航保留、当前最新草稿重试等既有行为。列选择不改变 preferenceSaveFailed，不新增静默保存路径。

八、示例与必要验收

1. 在 Lab“提示与浮层”类别提供 Popover 的基本交互、受控示例和 Dialog 内组合。复用现有字段与按钮，示例状态留在 Lab。
2. 完成真实列表组合：第二页勾选记录后隐藏/恢复列，页码、顺序、勾选 ID 与详情保持；按更新日期排序后隐藏日期列，排序说明和清除入口仍可用。
3. 1280→960→1280 时保持用户列选择，响应式隐藏/恢复符合现有规则；主题切换、长文案和键盘操作正常。
4. 设置页保存 showVersion=false 后，列 Popover 的其他调整不能让版本列重新出现；保存为 true 后按原布局规则恢复。模拟偏好保存失败，使用列 Popover 后返回设置仍能重试。
5. 定向复测 Popover 与 Dialog/Select/Menu 的关闭顺序、回焦、受控拒绝、触发器移除、卸载清理和 R2-4。先修本轮实际组合所暴露的问题，不扩建任意嵌套矩阵。
6. 同步公开导出、Props、样式、API/组件说明、必要设计说明、Lab 示例和 CHANGELOG 未发布部分；保留源码与旧 0.2.0 归档的区别。
7. 按仓库组件生成约定创建 Popover。在既有 test:package 流程中从当前源码的隔离真实测试包消费 Popover、类型、样式和交互组合，不能只验证 Vite alias 下可渲染。
8. 执行 npm run verify、严格归属检查、四项数值修补回归、受影响的浮层/表格/设置回归及真实包消费。保留原断言，不追求固定测试数量；已有流程包含的检查无需重复执行。

九、最终构建、提交与汇报

1. 遵守最新 AGENTS.md 的既有 Windows 正式 EXE 构建、相关源码提交与推送约定。有持续授权时直接完成，只暂存当前任务相关修改，保留用户其他工程与文件。
2. 正式构建基于本轮最终代码，核对实际退出码、EXE 修改时间/路径与 NSIS 结果。处理占用时先核对进程 PID 与项目可执行路径，保持既有授权边界。
3. 优先命令行、项目自动化和 API。Computer Use 按仓库与会话既有授权规则处理；环境受阻则继续独立可完成事项，准确记录未完成检查。
4. 本轮不发布正式组件归档、不覆盖 0.2.0，不开始 Combobox、其他后续组件、列拖拽、虚拟表格或新的持久化框架。
5. 最后汇报起始/结束 SHA、分支与推送状态；四项修补结果；Popover 主要接口与关闭/焦点行为；列选择边界；实际检查和未验证事项；正式 EXE 路径及用户应查看的页面。
6. 不把模拟事件、浏览器截图或旧产物写成本轮 Windows 原生、输入法、DPI、读屏器、安装卸载通过。完成第三轮后停止，等待源码复核。
```

## 三、简短调用 Prompt

```text
请读取 E:\11\SuVenir\SuVenir-Round-03-Popover-ColumnVisibility.md，按其中的完整实施 Prompt 执行第三轮。先修复并验证第二轮复核的四项问题，再完成 Popover 与表格列选择；遵守 AGENTS.md，保留已有修改，完成文档要求的验证、Windows 正式构建及相关提交推送。最后汇报提交 SHA、验证结果与未完成项，本轮完成后停止。
```

## 四、主要源码与交互参考

- [本次复核提交](https://github.com/suyi-92/SuVenir/commit/696e5a028f5ed93bb731362342031c34cdd93562)
- [NumberField 实现](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/packages/core/src/extensions/NumberField.tsx#L69-L125)
- [共享数值规则与步进](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/packages/core/src/number-rules.ts#L34-L51)
- [NumberField 契约](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/packages/core/docs/components/NumberField.md)
- [Slider 操作与回调](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/packages/core/src/extensions/Slider.tsx#L86-L125)
- [Slider 契约](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/packages/core/docs/components/Slider.md)
- [公共 Dialog](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/packages/core/src/components.tsx#L140-L160)
- [项目列配置与偏好保存](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/apps/ui-lab/src/App.tsx)
- [现有数值回归](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/tests/e2e/numeric-controls.spec.ts)
- [真实包消费流程](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/scripts/check-package-consumer.mjs)
- [仓库中的验证记录](https://github.com/suyi-92/SuVenir/blob/696e5a028f5ed93bb731362342031c34cdd93562/mono-ui-kit/docs/VALIDATION.md)
- [Radix Popover 官方文档](https://www.radix-ui.com/primitives/docs/components/popover)

