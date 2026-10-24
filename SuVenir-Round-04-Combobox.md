# SuVenir 第 4 轮实施 Prompt：本地可搜索单选 Combobox

复核日期：2026-10-23（Asia/Singapore）

仓库：https://github.com/suyi-92/SuVenir

审查基线：`905ac51f21297860dd8970ed0818ede92b647f39`；上一轮基线为 `696e5a028f5ed93bb731362342031c34cdd93562`。

将本文件放在 `E:\11\SuVenir\SuVenir-Round-04-Combobox.md`。执行时读取实际分支与当前源码，不检出旧基线、不重置工作区。

## 一、第三轮源码复核结论

第二轮遗留的四项数值问题已经按原契约修复：越界草稿先归一化再步进、required 按已提交值校验、Slider 混合输入合并为一次指针操作，以及数值内部取消优先于外层 Esc 关闭。相应测试保留真实按钮、键盘、requestSubmit 和退出动画后的状态断言。

Popover 已完成公开受控接口、非模态面板、Lab 组合及真实包消费。列选择在 Workbench 保持会话状态，只控制 status/kind/updated；隐藏排序列只投影表头状态，真实排序、分页、勾选和详情不变，UI 版本仍唯一由 preferences.showVersion 管理。

额外定向检查确认两项 Popover 组合缺口，见下表。它们适合在第四轮开头局部修补；通过后继续 Combobox，无需另增一轮。

| 编号 | 已确认问题 | 最低预期 |
| --- | --- | --- |
| R3-1 | Select 打开时，同一 Popover 内其他可见输入框第一次点击只关闭 Select，第二次才聚焦；页面和 Dialog 内均复现 | 一次原生点击关闭 Select 并正常聚焦目标；保持 Popover/父 Dialog 的层级和遮罩保护 |
| R3-2 | hidden 区域内的 autofocus 字段、visibility:hidden 的首个字段会让初始焦点停在触发器，跳不过去选择后面的可见字段 | 可用 autofocus 优先；不可聚焦时继续尝试后续可用候选，最终回退到面板 |

R3-1 的探针已将目标滚入视口，使用真实鼠标坐标点击，并记录实际命中元素、焦点及第二次点击的对照。R3-2 使用公共 Popover 和 TextField，对照验证可见 autofocus、hidden 和 visibility:hidden。两项不是根据截图推测，也不等于所有 Popover 操作都失败。

### 本次独立检查

| 检查 | 结果 |
| --- | --- |
| 源码快照 | 205 个本次审查使用的文件与 Git blob SHA 核对一致 |
| verify / 严格 UI 归属 | 通过；95/95 Node、类型检查、core/Lab 构建、26 个包内规范链接 |
| 相关浏览器回归 | 278/278 通过，无失败、跳过或重试；包含数值前置 69 项、Popover 30 项、列选择 14 项及相关浮层/表格/设置回归；未重跑完整 389 项 |
| 当前源码真实包消费 | 隔离 consumer-a/b 安装、升级预演/应用、回退通过；各阶段明暗主题检查通过；普通、中文、含单引号三类完整模板首次安装/verify/严格检查/浏览器消费通过，使用本次测试归档 |
| 真实页面视觉检查 | 已检查“显示列”和 Lab Popover：1280 浅色、960 深色，共 4 个稳定画面；无页面脚本错误或整页横向溢出 |

已有回归通过与上述两个额外复现出的缺口同时成立。本次没有修改或推送正式源码。包检查首次因审查环境未指定已安装的 Chromium 路径而停在浏览器启动，补齐环境后按原流程复测；不将环境问题归为组件缺陷。

本会话无法访问用户本机 E: 盘，未打开 EXE，也未独立执行 Windows Rust/NSIS 构建。第三轮完整 389 项 E2E、正式 Windows 构建与产物信息以用户报告和仓库 VALIDATION.md 为来源。原生 WebView2、Windows 输入法、DPI、读屏器、安装卸载和签名仍未独立验证。

## 二、可直接执行的完整 Prompt

让开发助手读取本文件，执行下面完整代码块。先完成两项前置修补，再做本地可搜索单选 Combobox。

~~~text
请在 E:\11\SuVenir 仓库的 mono-ui-kit 工程中完成第 4 轮：先修复第三轮复核确认的两项 Popover 问题，再实现公共 Combobox 及真实表单组合。

仓库：https://github.com/suyi-92/SuVenir
复核基线：905ac51f21297860dd8970ed0818ede92b647f39。
按实际当前分支与源码工作；若基线之后已经修复，验证后复用，不回退、重置或重复实现。

一、开始前与范围

1. 检查 Git 状态、实际分支、起始 SHA 和远端关系，保留用户已有修改。阅读总根、工程及受影响目录的 AGENTS.md、START_HERE.md，以及当前 API、设计、工作流、页面、测试、版本文档。
2. 仓库根的九轮总计划及各轮实施文档保持原样，不纳入实现提交。一次性探针放所属工程 .local，维护中的回归留在 tests。保留固定归档、生成器恢复材料和用户工作。
3. 公共层只负责显示、交互和字段契约；候选业务含义、示例参数、持久化与真实任务仍在应用层。
4. 本轮首版限定：本地候选数据、文本过滤、单选、中文输入组合事件、表单与 Dialog 组合。候选可由父级更新，但不包含异步请求；不加入异步搜索、多选、分组、创建新选项、虚拟列表或全局命令面板。
5. 常规兼容、可逆的实现细节自主决定。先完成下列两个局部修补及定向回归，通过后直接继续 Combobox；不重做整个浮层体系。

二、前置修补 R3-1：同一 Popover 内 Select 的原生点击

相关源码：packages/core/src/components.tsx 中 Select 的 pointer scope 注册、共享样式，以及 extensions/Popover.tsx。
现有契约：packages/core/docs/API.md 的 Select/Dialog 部分。

复现：
- 在页面或 Dialog 中打开公共 Popover。
- 打开内部 SelectField 的候选列表。
- 把同一 Popover 内另一个可见 TextField 滚入视口，真实点击它。
- 当前第一次只关闭 Select，焦点落到 body；第二次才聚焦输入。

1. 检查 Select 打开后下层 Popover 的 pointer-events，以及 Portal 与逻辑父 Dialog 的关系。当前范围只注册 body/父模态 Dialog，不能覆盖 Popover 自身被 Radix 设置的 pointer-events:none。
2. 让存活的指针范围覆盖 Select 实际所在的 Popover 和合法的页面/父 Dialog 操作范围，保持引用计数、退出期间与卸载时的清理。
3. 一次原生点击应关闭 Select 并让目标正常聚焦/执行；不合成或重放 click，不全局强制所有 Popover 永久 pointer-events:auto。
4. 页面 Popover、Dialog 内 Popover 都补真实点击回归。至少覆盖同级输入框，并选按钮或另一个 Select 补一种切换，检查动作次数与焦点。
5. 保持外部页面/父 Dialog 的既有一次点击行为；模态 Dialog 遮罩仍不能把点击透传到后方页面。同级输入点击不应顺便关闭 Popover 或父 Dialog。
6. 目标先滚入可见区域并核对真实命中；不能用 DOM .click()、仅 dispatchEvent 或无视指针命中的 force 点击证明修复。

三、前置修补 R3-2：Popover 的初始焦点回退

相关源码：extensions/Popover.tsx 的 onOpenAutoFocus。
组件文档约定：可用 autofocus 控件 → 内容内首个可用交互控件 → 面板。

复现：Popover 中先放一个 hidden 容器里的 autoFocus TextField，再放普通可见 TextField；打开后焦点仍在入口。visibility:hidden 的第一字段无论有无 autoFocus，也可能导致同样结果。

1. 保留可见 autofocus 优先，跳过 hidden、visibility:hidden、inert、disabled 等不可用目标。
2. 候选调用 focus 后核对实际 activeElement；失败则继续下一个候选，全部失败时聚焦面板。不要只修 autofocus 分支，遗漏普通候选。
3. 用公共组件验证隐藏 autofocus 后有可见字段、visibility:hidden 的普通第一项、可见 autofocus 优先和无可用内容的回退。已有纯文字回归可复用，不为相同契约重复造一组。
4. 不改变触发器事件/ref、关闭回焦、非模态外部点击和受控拒绝契约；不把初始焦点逻辑复制到业务页面。

四、实现公共 Combobox：先确定有限且一致的接口

1. 按现有组件生成器创建 Combobox，公开 Combobox、ComboboxProps 与必要的选项类型。
2. 建议主接口为受控 value:string|null、onValueChange(next)、只读 options 集合。选项至少含稳定 value、label 和 disabled；null 明确代表未选择。如果根据当前 API 采用等价设计，要在实现前写清空值约定并保持同样行为。
3. label、id、hideLabel、description、error、aria-describedby、required 复用私有 Field；根据实际需要提供 size、disabled、name、form、placeholder、autoFocus 和明确的清除选择入口。若提供 readOnly，定义其可聚焦/可提交但不编辑的行为。
4. 已提交 value 必须受控；搜索 query、活动候选与候选层开关可在组件内部管理，首版不为演示额外扩展多套受控/非受控组合。
5. 不开放任意 className/style 或整套底层事件配置。新增能力使用现有设计参数和共享 Button/IconButton；不要为了输入节点 ref 而无必要扩大 TextField 的公共 API。

五、把三个状态分开，明确提交边界

分别维护：
- 已提交的选项 value：唯一业务选择来源，FormData 与 required 读取它。
- 搜索 query：用户正在编辑的过滤文本，不直接成为选项 value。
- 活动候选：键盘/鼠标当前指向的选项，不因高亮就触发 onValueChange。

最低行为如下：

1. 收起时显示当前有效选项的标签；打开后能找到当前选项，重新搜索不会立即覆盖已提交值。明确“打开时展示完整候选、输入后过滤”或等价清晰规则，写入组件文档。
2. 本地过滤保持原候选顺序，至少支持中文子串及拉丁文字大小写不敏感。只规范化用于比较的 query，不改写原始 ID、标签或用户正在输入的文本；不加入拼音、模糊排序或第三方搜索引擎。
3. 方向键只改变活动候选；真实点击可用候选或非 IME Enter 才请求选择。相同值不重复发选择回调，禁用项不能被提交。
4. 父组件拒绝请求时，以 props 为最终依据，显示和 FormData 恢复/保持实际已提交值，不能显示一项却提交另一项。
5. 输入框清空搜索文本时展示相应候选，不暗中清空已提交值；明确的“清除选择”操作才请求 null。父组件拒绝清除时，已提交值保持不变。
6. Esc 关闭候选并取消未提交查询，恢复已选标签；Tab、Shift+Tab 或真正离开组件时，取消未提交查询、保留已提交值，不自动选择首项或提交恰好同名的文本。
7. 匹配到单个选项也不自动提交；无结果显示可访问的空结果提示，Enter 不提交原始 query 或过期活动项。
8. 父级实际更新 value、禁用状态或移除组件时，不留下旧查询/候选触发迟来的回调。普通 rerender 或创建内容相同的新 options 数组不能每次都清空正在输入的 query。

六、候选身份、动态变化与表单

1. value 是选择身份，label 允许重复。选项值须唯一，空值规则与 null 约定一致；对重复/缺失 value 采用明确、可诊断的策略，不用数组索引伪装稳定身份，不让歧义值提交错误选项。
2. options 过滤、重排或替换后，活动候选按稳定 ID 校正；aria-activedescendant 只能引用当前存在的候选，空列表或关闭后清理。高亮项滚入候选列表可见范围，不滚动整个应用来代替。
3. 当前已提交项被删除时，不自动清空父 value、不挂载回调、不选首项。显示明确的“当前选项不可用”状态，表单将其投影为无有效选择：有 name 且整组未禁用时只输出一个空字符串字段，required 阻止提交；非 required 可提交该空值，禁止输出过期 ID。
4. 当前项 label 改变时更新已选展示；当前项转为 disabled 时，说明是否仍可表示已有值以及是否参与提交/必填。结合现有 RadioGroup/SelectField 的差异选定本组件自己的规则，不能由几个事件分支产生不同结果。
5. 有 name 且整组未禁用时，只提交一个有效的已提交选项值；null 或已失效 ID 按上一条提交一个空字符串字段。搜索框 query 和活动候选不进入 FormData。无 name 不提交，但 required 仍校验；整组 disabled 不参与提交和校验。
6. required 根据有效已提交选项判断，并在失败时聚焦可见输入。有效选择加空查询/非法查询不应产生第二套原生文本 required 判空。用真实 requestSubmit 和普通提交按钮验证。
7. form 支持外部表单关联；form.reset() 请求挂载时的选择，父拒绝仍保持受控值。尊重 preventDefault、随后外部更新与卸载，不让异步 reset 覆盖更晚状态。直接复用当前可用机制，不另造表单框架。
8. 业务 error 继续由调用方控制，说明与错误关联到实际输入。不要把缺少 name 的字段从可访问性或必填检查中排除。

七、交互基础、键盘、输入法与浮层组合

1. 查阅当前 WAI-ARIA Combobox 官方模式及所选基础组件的官方文档，结合已安装依赖确定实现。只添加必要依赖并锁定，不连带升级其他包。
2. 采用适合“可编辑输入 + listbox 单选”的语义与焦点策略：可见输入承担 combobox 角色和可访问名称，关联列表、展开状态与活动候选；选项具有正确语义、选中/禁用状态。
3. 常规编辑时 DOM 焦点保留在输入框，通过活动候选关联提供导航反馈；方向键、Enter、Esc 与原生文字编辑不能冲突。不要劫持普通 Home/End、左右移动、选区和剪贴板快捷键。
4. Tab/Shift+Tab 仍按表单顺序离开，不把候选每一行加入 Tab 顺序，不沿用公共 Popover 的面板内 Tab 循环作为 Combobox 行为。
5. compositionstart/end、isComposing 及必要的兼容状态下，Enter 不确认候选、不提交表单、不关闭外层；输入法使用的方向键/Esc 不应被错误用于选项导航或浮层关闭。处理外部更新、禁用、失焦和卸载后的迟到组合事件。
6. 单独页面及公共 Dialog 中都实际组合验证：候选打开时 Esc 先处理候选/查询，外层保持；候选关闭且无待取消编辑后再按 Esc，外层按正常规则关闭。复用已存在的取消/最上层协调能力，不给每个页面添加 document 监听。
7. 指针选择与滚动不能因输入 blur 先关闭列表而丢失选择；同一次交互只请求一次选择。点击外部正常控件时保留它的原生动作和焦点，不合成点击。
8. 处理可用宽高、长中文标签、窗口边缘、内部滚动及少量/空候选；在明暗主题及 1280/960 下可操作，不留下关闭后遮挡或指针锁。
9. 复用 Field、输入外观、浮层表面和适用的定位/关闭基础。当前公共 Popover 是 Button 触发、dialog 语义、打开转移焦点的面板，不能直接包一层便宣称实现 Combobox；也不要把查询输入硬塞进 SelectField 的现有候选实现。
10. WAI-ARIA 示例用于核对语义与交互，不直接复制示例为完整生产实现；其中允许任意文本成为值的示例，不改变本轮只能选择既有选项的约定。

八、Lab 的最小真实组合

1. 在“组件实验室 → 输入与搜索”加入“本地项目选择”表单，使用 12～20 个本地中文示例候选，含长标签、重复标签但不同 ID、禁用候选和容易产生空结果的查询。
2. 由 Lab 持有选项值和一个简单参数；参数复用 NumberField 或 RadioGroup。ActionButton 提交后显示实际已提交的 ID、标签和参数，不能把查询文本当作结果。
3. 同一类表单在公共 Dialog 中实际使用，验证候选列表、原生输入、Esc 顺序和关闭回焦。组合状态仍归 Lab，不写项目记录、偏好或执行真实任务。
4. 提供清除、受控拒绝、外部重置和当前选项移除/替换的演示入口；把这些参数组织成一个可读示例，不为每个边界新增一整页。
5. 保留现有数值和 Popover 示例、列选择及设置保存行为。不为演示把只有几项的项目类型 SelectField 全部替换为 Combobox，不改项目 CRUD。

九、必要回归与真实包消费

1. 两项 Popover 修补先用上述真实复现通过，并保留相关 Select/Dialog/Popover 回归。原数值 69 项已修复，不重新实现或修改其契约。
2. Combobox 回归围绕实际行为：输入过滤、稳定 ID、键盘高亮与提交分离、真实指针、禁用与空结果、长列表活动项可见、已选后再编辑、清除和拒绝、候选变化、外部更新/卸载。
3. 表单覆盖单字段 FormData、required/null/缺失选项、disabled、外部 form、真实 requestSubmit、点击提交与 reset。不要用 form.submit() 绕过有效性检查。
4. 输入法组合事件与 Dialog 内 Esc 分层有专项；模拟事件只证明对应程序路径，不记录为实际 Windows 输入法或读屏器通过。
5. 在现有 test:package 中，当前源码生成的隔离真实归档须消费 Combobox、公开类型、CSS、表单和 Dialog 组合；不能只验证 Lab 的 Vite alias。保留既有安装/升级/回退与模板流程，已有包含项无需再跑一遍。
6. 同步公开导出、API、组件文档、必要设计/页面说明、CHANGELOG 未发布部分和实际验证记录；明确源代码新增能力尚未进入固定 0.2.0。
7. 执行 npm run verify、严格 UI 归属检查、本轮专项及受影响回归、真实包消费。按具体影响选检查范围，不追求固定测试数，不删除或放松原断言。

十、最终构建、提交与汇报

1. 遵守最新 AGENTS.md 中既有 Windows 正式构建和相关源码提交推送约定；持续授权适用时直接完成，只暂存本轮相关修改，保留其他工程与用户文件。
2. 本轮最终源码集中构建一次正式 EXE，核对退出码、正式路径和修改时间，以及 NSIS 结果。处理占用前核对 PID 与项目可执行路径，按已有授权范围操作。
3. 优先文件、命令行、API 和项目自动化；Computer Use 按仓库与会话的既有授权处理。环境受阻时完成可独立事项并准确记录，不能把旧产物或浏览器构建说成本轮 Windows 构建。
4. 不发布正式组件归档、不覆盖固定 0.2.0、不升级真实消费项目；不进入第五轮 Collapsible/Accordion/Skeleton。
5. 最后报告起始/结束 SHA、分支与推送；两项 Popover 修补；Combobox 的值/查询/清除/缺失选项与表单规则；实际检查和未验证事项；正式 EXE 路径和验收页面。
6. 完成第四轮后停止，等待源码复核。
~~~

## 三、简短调用 Prompt

~~~text
请读取 E:\11\SuVenir\SuVenir-Round-04-Combobox.md，按完整实施 Prompt 执行第四轮。先修复并验证两项 Popover 问题，再完成本地可搜索单选 Combobox、Lab 表单及 Dialog 组合。遵守 AGENTS.md，保留已有修改，完成必要验证、Windows 正式构建及相关提交推送。最后汇报 SHA、验证结果与未完成项，本轮完成后停止。
~~~

## 四、主要源码与参考

- [第三轮提交](https://github.com/suyi-92/SuVenir/commit/905ac51f21297860dd8970ed0818ede92b647f39)
- [Popover 实现与初始焦点](https://github.com/suyi-92/SuVenir/blob/905ac51f21297860dd8970ed0818ede92b647f39/mono-ui-kit/packages/core/src/extensions/Popover.tsx)
- [Popover 现有契约](https://github.com/suyi-92/SuVenir/blob/905ac51f21297860dd8970ed0818ede92b647f39/mono-ui-kit/packages/core/docs/components/Popover.md)
- [Select 指针范围和公共 Dialog](https://github.com/suyi-92/SuVenir/blob/905ac51f21297860dd8970ed0818ede92b647f39/mono-ui-kit/packages/core/src/components.tsx#L91-L104)
- [公共 API 与一次原生点击契约](https://github.com/suyi-92/SuVenir/blob/905ac51f21297860dd8970ed0818ede92b647f39/mono-ui-kit/packages/core/docs/API.md#L38-L46)
- [共享 Field](https://github.com/suyi-92/SuVenir/blob/905ac51f21297860dd8970ed0818ede92b647f39/mono-ui-kit/packages/core/src/field.tsx)
- [共享 Esc 取消入口](https://github.com/suyi-92/SuVenir/blob/905ac51f21297860dd8970ed0818ede92b647f39/mono-ui-kit/packages/core/src/escape-cancellation.ts)
- [列选择与设置保存](https://github.com/suyi-92/SuVenir/blob/905ac51f21297860dd8970ed0818ede92b647f39/mono-ui-kit/apps/ui-lab/src/App.tsx)
- [仓库验证记录](https://github.com/suyi-92/SuVenir/blob/905ac51f21297860dd8970ed0818ede92b647f39/mono-ui-kit/docs/VALIDATION.md)
- [WAI-ARIA Combobox 模式](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/)
- [WAI-ARIA 可编辑 Combobox 示例](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/)
- [Radix Popover 官方文档](https://www.radix-ui.com/primitives/docs/components/popover)


