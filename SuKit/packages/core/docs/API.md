# 公共 API 与复用登记

## 基础控件

- [TaskList](components/TaskList.md)：公开 `TaskList/TaskListProps/TaskListItem/TaskStatus/TaskAction`。必填 `label/tasks`，可选 `onAction/emptyMessage`；稳定唯一非空任务 ID，快照包含 `title/status/description?/progress?/error?/actions?/disabled?/pendingAction?`。状态为 queued/running/succeeded/failed/cancelled，动作 cancel/retry/view。空或重复 ID 呈现可恢复的命名无效空态，不改输入、不发业务回调。
  只有有回调且状态允许并被 actions 授予的动作可用：等待/执行可取消，失败/取消可重试，全部状态可查看；disabled 全禁用，pending 只禁取消/重试，查看仍可用。点击只请求，不推测 Promise 或更新任务、不内锁；调用方先同步占用操作身份再公布 pending。错误由调用方持续保留。Progress 复用有限值/max/夹取规则，等待/进行中未知进度有不确定指示，终态未知不动画、不编造 100%，100% 不自动完成。
  命名原生列表/稳定行，普通 Tab 操作；行 `tabIndex=-1` 仅程序回退。只有更新前本行操作拥有焦点且该动作失效/移除时回同行；整行删除按旧顺序下一存续、上一存续回退，无旧任务存续时回到第一条新任务，列表为空时回到命名空态，外部新焦点优先。普通 tick/重排/受控拒绝不移焦，卸载不延迟回焦。内部 Spinner 装饰、Notice 不播报，列表无整块 live/busy；应用提供一处离散任务摘要。组件纳入内部 0.4.0，整批替换回退修补自 0.4.1 源码提供，旧归档不变。

- [LogView](components/LogView.md)：公开 `LogView/LogViewProps/LogEntry`。必填 `label/streamKey/entries/follow/onFollowChange`，可选 `discardedCount/emptyMessage/density/followControl/actions/viewportHeight`。`density=standard` 保留原排版，`compact` 将时间、级别与等宽正文同行显示并使用紧凑行距，共用默认 320px 视口及阅读/跟随合同；`viewportHeight?: number` 可指定正有限 CSS px 高度，缺省、非正或非有限值回退 320，不改变容量、锚点或跟随。`followControl='text'|'icon'` 默认 text；icon 复用 IconButton/Tooltip，仍以“暂停跟随”或“回到最新”命名，图标模式应用根提供 TooltipProvider。`actions?: ReactNode` 将调用方动作置于工具栏右侧，与跟随按钮同组、按需换行；不执行或推断动作业务。0.4.14 两种密度均使用整行语义浅底、左色标和等级文字；progress 由调用方提供真实进度类型，不按正文推断或代替成功状态。条目为 `{id,timestamp,level:'debug'|'info'|'progress'|'warning'|'error',message}`；同流非空唯一稳定 ID，顺序和时间字符串照传，正文为保留换行的纯文本，不解释 HTML/ANSI/链接。输入应由应用有界维护，以 500 条代表规模；无第二份历史缓存、虚拟化或隐式显示裁剪。无效 ID 显示可恢复说明，不发 follow 清理请求。
  `follow` 允许自动跟随，内部阅读暂停保护历史位置。初次 true 测量到底、false 顶部暂停；正常追加只在更新前近底（固定 4px）、follow=true 且无阅读暂停时到底。真实用户上翻立即暂停并只请求一次 false；父级拒绝并继续重传 true 不解除、不反复请求。稳定“回到最新”按钮在 true 时显式解除内部暂停，在 false 时只请求 true，接受前不跳；已接收 false→true 才是外部恢复。手动滚到底本轮仍暂停。暂停按钮仅请求 false，拒绝时不假装已接受。
  暂停锚点为第一条部分可见 ID 与顶部相对偏移；同 ID 保持、移除后按旧序后继/前驱回退、全替换顶部、空列表归零。resize/换行尽量保同 ID 并夹取可见偏移，不触发用户暂停回调。切流清旧锚点/阅读暂停并按当前 follow 初始化，旧测量失效；同流清空再追加保留暂停规则。只修改本区滚动、无程序 focus；正文是命名可聚焦 region，无逐条 live 出口。筛选/清空/复制/过滤计数由应用组合，组件仅显示当前 entries 数与容量丢弃数。纳入内部 0.4.0。

- [TreeView](components/TreeView.md)：内存树的受控展开与单选，公开 `TreeView/TreeViewProps/TreeViewNode`。必填 `label/nodes/expandedIds/onExpandedChange/selectedId/onSelectedChange`，可选 `emptyMessage`；节点 `{id,label,children?,disabled?,selectable?}`，标签只接收文字。整棵树（含折叠分支）ID 必须为稳定、唯一的非空原始字符串；空或重复 ID 时不渲染冲突树，显示有名称的“树数据无效”空态及适量诊断，修复数据后恢复，不发业务回调。`children: []` 为叶节点，不修改输入。
  展开、选择与焦点分离：props 决定结构、图标与 ARIA，用户只请求；拒绝/延迟接受不提前显示。展开请求基于去重的有效分支 ID，收起祖先保留后代展开记忆；无效选择投影为空，不替选、不回调清理。隐藏的有效选择保留，外部改选不自动展开；已选节点后来禁用仍可显示选中，同值选择不重复回调。
  有效禁用继承祖先，禁用节点及后代仍可聚焦发现但不请求状态变化；外部受控状态正常显示。`selectable=false` 仅影响当前节点并省略 `aria-selected`；启用不可选分组的行/Enter/Space 切换展开，可选节点则只选择。展开命中区只切换展开，不连带选择、无额外 Tab 入口；不可选叶仅聚焦。
  LTR、真实 DOM roving `tabIndex`，非空树恰有一个可见入口。↑/↓/Home/End 仅浏览，→ 请求展开关闭分支或进入已可见首子项，← 请求收起已展开分支或移到父项；禁用仅阻止状态修改。Enter/Space 防止表单提交/滚动与重复激活，Escape 留给外层，Ctrl/Meta/Alt 与组合输入不转作快捷键。约 1 秒标签前缀缓冲只在可见标签定位，忽略大小写，重复同字符循环；失焦、数据替换及卸载清理。
  树内焦点不随外部选择跳动；树外下次入口按可见已选项、隐藏选择最近可见祖先、首可见项确定。动态隐藏/删除仅在树更新前拥有实际焦点且外部未获焦时回退：最近存活可见祖先 → 原位置之后首存续项 → 前方最近存续项 → 空态。换父级/重排按稳定 ID 保焦，外部按钮/字段/Dialog 不被抢焦。空树切换为有名称、关联说明且可聚焦的 group；恢复数据仅在空态仍拥有焦点时移到入口。节点名称只含自身标签，焦点与选择外观区分。自 0.4.1 起相邻可见行保留 2px 纵向间隔，父子、同级及展开子树末行到下一项均只计一次；缩进、行高与键盘合同不变，固定 0.4.0 保持旧外观。详细示例见组件说明；纳入内部 0.4.0，旧固定 0.3.0 不包含。

- Button：普通点击/导航；variant=primary|secondary|ghost|danger，size=sm|md，disabled/loading。
  文字使用统一的系统字体回退与原有行盒，不对汉字逐字定位；保留图标、按钮尺寸、行高与加载占位。
  默认单行，受限宽度下文字省略，icon 固定尺寸；保留 React children 和完整可访问名称，不裁切按钮焦点。额外说明可用共享 Tooltip，复杂 children 不自动转成字符串。React 19 的 ref 直接透传到真实 button，IconButton/ActionButton 同样支持，可作为 Radix asChild 触发器。
  自 0.4.15 起共享层按当前文档的真实指针/键盘输入区分按钮焦点外观，鼠标操作后的程序回焦保留实际焦点。键盘导航恢复可见焦点环，forced-colors 仍显示系统轮廓。ThemeProvider、TooltipProvider 与 Dialog 焦点会话共用输入跟踪和生命周期清理。
- ActionButton：action=create|save|delete|cancel|confirm|refresh|copy，label 可改变文案，onClick/type/form 由调用方提供。
- IconButton：统一 icon 与 label；必须提供可访问名称。0.4.20 起 `icon` 支持 `grip`，以三列两行六点表示拖动入口。0.4.19 起支持 `columns`（左右分屏）与 `rows`（上下分屏），采用共享方形尺寸与居中图形。公共 `settings` 自 0.4.8 使用中心对称的六齿轮廓，保持原图标名、尺寸、继承颜色和装饰语义。
  显式方形尺寸随 sm/md 与明确请求的 data-density 变化；Button/IconButton loading 保留原内容占位和可访问名称，不改变宽高。data-list-density=compact 仅调整后代列表的行高/边距，不改变控件规格；UI Lab 的“紧凑列表”使用此范围。
- TextField/TextArea/SelectField：统一标签、输入外观、描述与校验显示。
  单行字段使用字体的自然行盒，让原生输入区域与 Select 文字保持相同基线；SearchField、NumberField、Combobox、PathField 共用此规则。TextArea 保留多行阅读行高，不加文字位置偏移。
  共用 description/error/required/hideLabel/id，说明与错误同时关联；TextField/TextArea 支持 disabled/readOnly。
  标签文字保留原生聚焦；未取消的主要指针普通左键点击非交互空白时退出当前字段焦点，不清空内容。按钮、链接、标签、其他字段、可编辑或可聚焦元素及 Portal 交互保留原生行为；调用方 onPointerDown.preventDefault() 可以保留输入焦点和选区。右键、修饰操作不触发主动失焦。键盘焦点、输入和尾部操作保持可用。
  TextField/TextArea 的 autoFocus 保留原生属性。在 Dialog 内打开时，面板接收初始焦点。
  SelectField 保留 value/onValueChange/options 调用方式，支持 disabled、placeholder、option.disabled、name/form/autoFocus；空字符串可表示占位或 options 中的真实空值，提交值保留原字符串。
  `scrollButtons` 默认开启候选区的上下自动滚动按钮。传 `scrollButtons={false}` 可隐藏这两个按钮，滚轮、滚动条、方向键及 Home/End 仍可滚动或导航。
  已选长标签在入口内单行省略，展开候选显示可换行的完整文本。省略只影响绘制，不截短 `option.label`、候选可访问名称或原始提交值；触发器仍由字段标签命名，`hideLabel` 只隐藏可见标签。父组件设 `value=""` 时，按真实空值候选是否存在显示该候选或占位。
  鼠标/触控选项确认后仍将焦点返回触发器，但关闭状态恢复普通外观；键盘确认、Esc、Tab 返回保留可见焦点环。菜单打开时仍显示展开状态，错误边框与高对比模式保留；此规则在共享 SelectField 中统一实现。
  SelectField 的界面 / 内部 / 提交关系：没有空值选项且 value="" 时显示占位、内部值为空、FormData 提交原始空串；options 含 value="" 时它是已选中的真实选项，内部编码为 JSON 字符串，提交仍为空串。其他值内部同样编码，对外 value/onValueChange 和有 name 的提交均是原始字符串，不重复提交编码值。
  required 表示必须有选项：占位不通过原生表单校验，真实空值选项视为有效选择（如“全部类型”），保持现有调用语义。如果业务还要求非空内容，由业务层校验或不提供空值选项。disabled 字段不参与 FormData 和必填校验；option.disabled 不可正常选择。
  name 指定提交字段，form 支持表单外关联；无 name 不提交，但 required 仍参与关联表单的原生校验。提交校验按原生顺序选择首个无效字段，Select 获得校验焦点时转到可见触发器；单独 checkValidity() 不移焦。form.reset() 在事件完成且未被 preventDefault() 取消后，经 onValueChange 请求挂载时的值，调用方应更新受控 value；取消不发重置请求，调用方拒绝更新时显示和提交继续由 value 决定。卸载或更新值/禁用状态使待处理的旧重置失效。0.4.17 起按实际关联表单节点处理重置。同 ID 表单替换后响应新节点，旧节点及替换前待处理的重置均失效。事件捕获或冒泡阶段同步更新受控值后，同一次 reset 保留原始事件身份与版本。页面上的 autoFocus 继续生效。Dialog 初次和再次打开均聚焦面板。
- [Combobox](components/Combobox.md)：本地可搜索单选，公开 Combobox/ComboboxProps/ComboboxOption；受控 `value:string|null/onValueChange/options`，null 表示未选择。复用 Field 标准属性，支持 `size/disabled/name/form/placeholder/autoFocus/clearable`，无 readOnly 或任意样式覆盖。打开显示完整候选，输入后按中文/大小写不敏感子串过滤并保留顺序。默认模式下查询、活动候选与已选值分开，方向键只高亮，Enter/点击才请求既有可用 ID。同值不重复回调，清空搜索不清选择，明确清除才请求 null；拒绝后显示和提交仍读取 props，Esc/Tab/失焦取消查询。
  非空唯一 value 是身份，label 可重复；空/缺失/重复 value 的歧义项全部排除并显示诊断。options 重排校正活动 ID，普通 rerender/相同内容新数组保留查询。默认模式当前项缺失时显示“当前选项不可用”，有 name 提交一个空串，required 阻止提交；已选项 disabled 仍表示/提交原值，但不能新选。整组 disabled 不提交/不校验，无 name 仍校验。required 在可见输入校验，form 外部关联与挂载初值 reset 支持拒绝、preventDefault、晚更新和卸载。输入保留焦点，listbox/活动后代语义，列表行不进入 Tab；IME Enter/方向键/Esc 与 Dialog 分层取消复用共享机制。详见组件文档；纳入 0.3.0 交付范围，旧固定 0.2.0 不包含。
  `allowCustomValue` 默认 false。开启后输入原样文本即时请求新值，空串请求 null，输入法文本在组合完成后请求。输入显示受控值；候选显示 label，选中时请求其 value。没有高亮候选时 Enter 可照常提交表单；仍可用方向键和点击选择候选。`maxLength` 使用原生输入长度限制。自由文本参与有 name 的表单提交及 required 校验。
- SearchField：TextField 的受控组合，value/onValueChange；可选 label（默认“搜索项目”）、placeholder、shortcut。清除后回到输入框，点击外侧空白退出焦点。
- [NumberField](components/NumberField.md)：可空受控数值，必填 `label/value: number | null/onValueChange`；支持 `min/max/step`、`size=sm|md`、可选 `showStepper`、`description/error/hideLabel/id/required/aria-describedby`、`disabled/readOnly/name/form/placeholder/autoFocus`。`NumberFieldProps` 公开导出；复用私有 Field 和 Button，不将业务逻辑带入 core。
  草稿与已提交值分离：保留空串、负号、小数点、越界和输入法文本，失焦或非 IME Enter 请求提交；空串请求 null，非法文本恢复受控值并显示可清除错误。Enter 阻止默认表单提交；Home/End、选区和剪贴板保留文本操作，ArrowUp/Down 或按钮立即步进，Escape 取消草稿。父组件拒绝时恢复 props；外部值/范围/禁用/只读变化丢弃草稿，不自动回写，卸载不提交。
  非空草稿先归一化为合法格点，再步进；例如 min=-1/max=1/step=0.1 时，草稿 2.7 可减少到 0.9，-2.7 可增加到 -0.9，按钮与方向键一致。空值首次步进规则保持不变。公共 Dialog/Popover 内有待取消草稿时，第一次 Escape 只恢复已提交值，闲置后的 Escape 才请求关闭当前浮层。
  step 默认 1 且须有限正数，min/max 若指定须有限且有序；无效配置显示说明并禁用。两数值组件共用以 min（省略时 0）为锚的最近格点、平局向较大值、范围内有效格点规则，小数步进避免可见尾差；max 非格点时最高值向下取有效格点，min=max 是合法固定值。非有限 NumberField value 按空值显示。有限但越界/不对齐的 props 仅归一化显示，不发挂载纠正请求；number 的精度上限仍适用。
  name 提交一个隐藏字段中的受控已提交值，null 为空串，草稿不进入 FormData；disabled/无效配置不提交，readOnly 提交但不可编辑。required 使用已提交值校验并保留 aria-required，不让可见文本草稿触发另一套原生判空；有效值加空草稿可经 requestSubmit 提交，已提交 null 仍阻止提交并聚焦输入，form 支持表单外关联。reset 在完整事件结束后请求挂载初值，父拒绝保持当前值，preventDefault、随后外部更新或卸载会阻止迟来请求。
- [Slider](components/Slider.md)：原生单值水平 range，必填 `label/value: number/onValueChange`，可选 `onValueCommit/min=0/max=100/step=1/unit/description/error/hideLabel/id/aria-describedby/disabled/name/form`。`SliderProps` 公开导出，无新增依赖。当前数值与单位可见，标签/说明/错误、范围、键盘焦点和 forced-colors 使用共享规则。
  右/上增加、左/下减少、Home/End 跳有效端点、PageUp/PageDown 增减十步。变化请求 onValueChange；对应 pointerup、调整键 keyup 或活动中失焦完成一次 onValueCommit，仅在父接受且最终值异于起点时触发。拒绝、无变化、普通失焦不完成；pointercancel、活动 Escape、窗口失焦、外部变值/范围变化、禁用或卸载取消完成，不回滚已接受值。真实取消后独立辅助技术输入仍可用。有限范围内的单格点禁用调整；无效参数/非有限值禁用且不纠正调用方。
  指针仍按下时的方向键调整并入同一次指针操作，不独立完成；继续移动后在最终释放时至多完成一次。取消后尚未结束的旧物理指针仍受抑制，旧移动、pointerup 或 keyup 不补发完成回调。公共 Dialog/Popover 内的活动操作优先消费 Escape，取消完成回调并保留浮层；后续闲置 Escape 才关闭当前浮层。
  与 NumberField 组合时由调用方持有同一值；null 时明确显示“未设置”并禁用 Slider，显示占位不等于挂载提交 min。name 提交受控有限值；reset 请求挂载初值且不调用完成回调。两组件纳入 0.3.0，旧 0.2.0 归档不包含。
- [Collapsible](components/Collapsible.md)：单块 Disclosure，公开 Collapsible/CollapsibleProps；`title/children` 必填，可选 `description/disabled/open/onOpenChange/defaultOpen/keepMounted`。提供 open 时受控，省略时由 defaultOpen（默认 false）初始化内部开关。共享 Button 提供 type=button、Enter/Space、实际 aria-expanded/aria-controls。只发切换请求，props 决定是否接受；拒绝不提前隐藏、卸载或程序回焦，disabled 阻止用户切换但保留父级已展开内容。
  默认关闭立即卸载子树；keepMounted=true 则从挂载起保留并用 hidden 隐藏，保留局部草稿、计时器与原生 FormData/校验参与，适合代码和实验控制。默认卸载模式下，已接受值由上层保存，关闭字段不进入原生 FormData/required，组件不复制隐藏字段；NumberField 先正常 blur 则沿用提交，程序直接收起先卸载再回焦以丢弃未提交草稿。这一卸载规则不套给保留子树。
  两种模式接受收起后，所属 Select/Popover/Combobox/菜单及嵌套模态 Portal 立即停止交互并释放自身锁；保留模式只撤销临时浮层，不卸载普通字段。受控子浮层收到关闭请求，拒绝后仍被所属隐藏范围抑制，重新展开不会复活旧浮层，需一次新的显式打开或接受 false 后重新打开；不修改业务选择值。焦点仅在内容或本库所属 Portal 时回可用触发器，disabled 则回本地 tabIndex=-1 group；外部已有焦点不抢。父级拒绝收起则交互不变。无 Tab 陷阱或 Esc 整块收起，不管理任意第三方 Portal。
- [Accordion](components/Accordion.md)：垂直受控单开且可全部收起，公开 Accordion/AccordionProps/AccordionItem；必填 `value:string|null/onValueChange/items`，条目 `{id,title,content,disabled?}`，可选 `headingLevel=2|3|4|5|6`（默认 3）。另一项请求它的 ID，当前项关闭请求 null；拒绝保留原项。非空唯一稳定 ID 负责身份，空/缺失/重复 ID 全部歧义项排除并可见诊断；未知父 value 显示全闭，无挂载纠正或自动首选。disabled 不自行改父展开值。
  标题 heading 内只有共享触发按钮，内容关联完整且不为每项添加 region landmark；Enter/Space 切换，↑/↓/Home/End 在可用标题间移动焦点而不展开，跳过 disabled，Tab 保留页面和已展开内容顺序。关闭卸载、表单、草稿与焦点规则同 Collapsible；切项保留已获焦点的新标题，父程序收起内容时回旧标题或局部回退，旧项移除则回存活根容器。以上能力纳入 0.3.0，旧固定 0.2.0 不包含。
- Toggle：受控 checked/onCheckedChange。SegmentedControl/TabBar：受控值与选项。
  TabBar 使用下划线与 aria-pressed 表达选中项，窄容器中的多项自然换行；键盘通过 Tab 逐项聚焦、Enter/Space 请求切换。页面负责当前内容和区域名称，不在页面重写页签皮肤。
  Toggle 的轨道/圆点使用 --ui-toggle-track/--ui-toggle-thumb 及对应 -checked 语义颜色，按主题映射，不依赖页面 surface 充当关闭态圆点。
- [Checkbox](components/Checkbox.md)：唯一复选框实现，内部使用 Radix Checkbox。`label`、受控 `checked: boolean | 'indeterminate'` 与 `onCheckedChange` 必填；另有 `hideLabel/description/descriptionLayout/error/disabled/required/name/value/form/id`。`CheckboxState`、`CheckboxProps` 从公共入口导出。`descriptionLayout` 默认 `below`，`inline` 让说明在标签右侧使用剩余宽度、窄处自然换行；描述关联、错误及标签点击行为不变。
  `label` 通过 htmlFor 关联具体复选框，点击一次只请求一次变化，Space 切换；半选点击后请求 true，具体集合由调用方管理。隐藏可见标签时仍须提供有意义的 label。禁用不改变值；说明与错误同时关联，错误使用现有字段样式。
  有 name 且 checked=true 时提交一次 value（默认 `on`）；未选、半选、禁用或无 name 不提交。required 仅在 true 时有效，disabled 不参与校验；form 可关联外部表单。原生必填失败聚焦可见复选框。业务校验由调用方通过 error 展示。
- [RadioGroup](components/RadioGroup.md)：唯一纵向单选组实现，内部使用 Radix RadioGroup。`label/value/onValueChange/options` 必填，options 为 `{value,label,description?,disabled?}[]`；支持组级 `description/error/disabled/required/name/form/id`。`RadioOption`、`RadioGroupProps` 从公共入口导出。
  组用 aria-labelledby 关联组标题，每项用独立 htmlFor 关联选项；组说明/错误与选项说明各自关联。Tab 进入组的活动项，↑/↓ 移动并选择、跳过禁用项、首尾循环，Space 选择当前项；快速按键和持续按键均保留单次选择。长标签与说明自然换行，不提供页面覆盖皮肤或卡片变体。
  有 name 时只提交选中的可用项原始 value 一次；整组禁用、单项禁用、无匹配项或无 name 不提交。required 要求匹配一个可用选项，包括未指定 name 时；组内使用一个不提交的原生校验输入，避免无名 radio 无法成组、禁用已选项被浏览器算作有效等问题。必填失败聚焦首个可用项。空字符串可以是实际选项值；没有对应选项时表示未选。form 支持外部表单，整组 disabled 不参与校验。
- Dialog：open/onOpenChange、title/description、children/footer；与 SelectField 一起内部封装 Radix Primitives（MIT），不包含 Radix Themes。
  0.4.21 公开 `DialogHandle`、`DialogActivationOptions` 与可选 `ref`。`handle.activate({returnFocus?: HTMLElement | null, fallbackFocus?: HTMLElement | null})` 仅激活已打开的顶层非模态 Dialog，接受返回 true；真实模态存在、当前为模态或祖先不可交互时返回 false，拒绝不排队、不改变焦点与目标。未打开/未挂载内容时 ref 为 null，由调用方管理 open。激活与正常点击/键盘进入保持视觉前置、焦点及 Escape 层一致，不重挂载、不重置位置、输入或选区；已在此窗口内的焦点不移走。显式 returnFocus 固定本次返回身份，入口失效时用 fallbackFocus；用户已选择其他有效控件时保留新焦点。公共层不解释主机或任务。新模态撤销其他所有者分支的临时浮层，拒绝受控关闭也不留下旧交互，模态结束后须再次显式打开；模态内自身浮层仍可用。
  公开 `DialogProps`；0.4.10 可选 `size='default'|'wide'`，默认居中宽度 480px，wide 为 800px，均受视口减 40px 限制；仅居中形态生效，不改变 side 的 384px。0.4.17 起可选 `draggable` 默认 true，仅 `placement="center"` 生效，需要固定位置时显式传 `draggable={false}`。按住标题/说明区域可拖动，双击标题区回到中央。抓手限于标题区的非交互内容。0.4.18 起标题区在悬停和拖动时使用普通箭头。位置仅保留本次打开，关闭时保持原位退场，再打开居中；窗口和内容尺寸变化会重新限制到可见边界。拖动保留原字段焦点、选区、草稿及模态键盘操作；指针释放/取消、丢失 capture、窗口失焦、关闭或卸载会结束操作。所有表单和关闭动作仍可直接通过键盘完成。0.4.1 至 0.4.16 的该参数默认 false，固定 0.4.0 不支持。
  0.4.12 新增 `modal?: boolean`，默认 true。顶层 `modal=false` 为非模态工具：无遮罩、不锁背景/滚动、不困住焦点，点击外部保持打开；只有工具仍拥有焦点时 Escape 请求关闭，关闭按钮始终按受控回调请求，关闭不抢已经进入主区的新焦点。可组合 size/draggable，仍局限当前 Web 视口，不负责原生跨窗口。嵌在实际模态祖先内时继续按模态呈现，以保留父级边界；需要自由操作主区的工具应挂在顶层。
  0.4.23 新增可选 `dismissOnOutsidePointer?: boolean` 默认 true，保留模态遮罩/内容外指针按下请求关闭；false 时，模态外部指针不请求关闭，适用于必须显式结束的认证或确认输入。子 Popover/Select/Menu 仍先处理外部按下；关闭叉、普通 Escape、取消按钮及父级受控关闭不受此参数影响。顶层非模态工具继续保持外部点击不关闭、背景原生交互与焦点可用。输入法组合期间的 Escape（compositionstart/end、isComposing 或 keyCode 229）留给输入法，组合结束后普通 Escape 按原规则关闭；编辑字段失焦也会结束其组合标记。
  0.4.25 起，鼠标或键盘首次打开及关闭后重开 Dialog、侧层或 ConfirmDialog，初始焦点只进入由标题命名的面板。子控件挂载期间的 autoFocus 让位于面板。Tab 和 Shift+Tab 从模态面板进入首个和末个可用控件，鼠标点击可直接编辑。已打开的非模态窗口再次激活时保留其有效焦点。
  SelectField、Combobox 的候选和 DropdownMenu/Popover 的面板展开时，其实际入口保持选中背景，按钮保留选中边框；受控拒绝关闭不提前清状态，关闭后恢复原变体，错误、禁用与键盘焦点优先。
  两者 portal 到 body，共用浮层层级；菜单 Esc 或确认选项后返回触发器。点击同一页面或弹窗内其他控件，关闭菜单并由该次原生点击正常聚焦、打开另一菜单或执行按钮动作，不合成或重放 click；悬停项不会自动确认为选中值。
  点击空白只关菜单并退出触发器高亮；弹窗遮罩与 Esc 逐层关闭，不穿透到弹窗后页面。取消、关闭或提交按钮直接执行自身动作。菜单退场期间保留点击目标，卸载时释放其内部指针范围，支持 React StrictMode 和连续切换 Select。默认模态 Dialog 仅 body 滚动，保留初始焦点、焦点循环和关闭后焦点返回。
  退场菜单及其定位容器不截获指针；当前页面/弹窗与 Select 实际所在 Popover 的范围计数仍保留到真正卸载，防止退场期间吞掉原生点击。保持 Radix 的键盘异步聚焦与模态遮罩管理。
  Dialog 与 ConfirmDialog 共用退出呈现保留：打开时公共显示输入实时更新，接受关闭后保持最后一次已提交的打开输入直至真实卸载（含 placement、children/footer，确认框另含 busy/error/文案）。父级可同步清空目标或选择；无需延时清理，不延迟业务回调。退出面板 inert，普通 Dialog 额外阻断旧点击/提交，ConfirmDialog 确认回调只在打开且非忙碌时执行；重开立即使用新输入。该快照不冻结后代自己的 state/effect/context/异步响应；业务身份与迟到响应仍归应用，见 ConfirmDialog 说明。菜单、居中弹窗与侧层使用共享进入/退出动效；prefers-reduced-motion 时减少动画，不依赖动画结束来执行业务操作。
  所属呈现作用域独立读取当前已接受的 open，不随退出快照冻结；父层关闭后，其 Select/Popover/Combobox/菜单及嵌套模态 Portal 立即撤销交互、焦点与自身指针/ARIA/滚动锁，兄弟或独立区域不受影响。父级拒绝关闭不提前撤销。Dialog/ConfirmDialog 共用焦点会话：退出反转复用内容时也从面板开始；关闭期的 body/退出节点不覆盖真实返回入口。新真实入口取代旧入口，失效入口回到存活父模态/页面可用控件；已进入其他有效浮层或外部控件的焦点优先。
  退出期间通过真实键盘激活入口并被接受重开时，焦点进入当前面板，最终关闭仍回该入口。入口激活身份只覆盖本次打开提交与内部焦点修复；未产生打开或被拒绝时随本次事件派发结束失效，新的有效外部焦点选择立即优先。仅选择外部字段后的程序重开继续保留外部焦点，不用业务延时或页面焦点补丁。
  Tauri CSP 需允许生成的内联样式（Popper 定位及滚动锁）；调试台和 desktop 模板已同步 style-src，script-src 约束不变。
- [Tooltip / TooltipProvider](components/Tooltip.md)：唯一补充说明提示实现，使用 Radix Tooltip。根部 Provider 统一 500 ms 悬停/300 ms 连续浏览延迟；content 为纯字符串，children 为可透传 ref/事件的单个 Button/IconButton。支持 side/align/delayDuration/disabled，键盘聚焦立即显示，Esc 与避让沿用 Radix。自 0.4.15 起，最后一次真实输入为指针时，程序回焦（含浮层关闭或外部工具窗口返回）保持提示关闭。重新悬停与后续键盘聚焦按正常规则显示。名称仍由触发器 label 提供，必读说明/错误保持可见。
- [Popover](components/Popover.md)：可组合字段、Checkbox、SelectField 和按钮的小型非模态交互浮层，内部封装 Radix Popover；`title/trigger/children/open/onOpenChange` 必填，可选 `description/side/align`，默认 bottom/end。`PopoverProps` 从公开入口导出。单个 trigger 复用 Button/IconButton，保留 ref、原事件、disabled/loading 与展开语义，不嵌套 button；title 提供可见标题和 dialog 名称，内置共享“关闭{title}”按钮。
  仅受控：打开、触发器再次点击、外部交互、Esc 和关闭按钮都请求 onOpenChange；调用方拒绝时保持当前 open。首次打开优先 autoFocus 字段，其后是内容内首个可聚焦控件或面板；Tab/Shift+Tab 按 Radix 在面板中循环，外部可交互控件仍可正常点击。长内容在受限面板中滚动，窗口边缘自动避让，不锁定页面滚动。
  Esc/显式关闭通常返回触发器，外部点击或焦点离开保留新目标；触发器禁用、移除或新 Dialog 接管时使用存活弹窗/页面的有效后备，不抢新弹窗焦点。Dialog 内 Popover、Popover 内 Select/Menu 逐层处理关闭，第一次遮罩点击只关闭上层浮层，不触发被父模态 Dialog 遮挡的页面操作；数值控件待取消操作先于浮层 Escape。它不替代 Tooltip 或操作菜单，不保存应用选择与偏好。
- [DropdownMenu](components/DropdownMenu.md)：唯一普通操作菜单实现，使用 Radix DropdownMenu；trigger/items 必填，支持 side/align、受控 open/onOpenChange、集成 tooltip。DropdownMenuItem 为普通项（label/icon?/danger?/disabled?/onSelect）、语义项（action/label?/disabled?/onSelect）或 separator，均有唯一 id。语义项复用 actionRegistry 标签/图标/危险规则，不在 menuitem 中嵌按钮。Portal、键盘、禁用、焦点返回、Dialog 衔接由共享层负责；回调中的剪贴板、反馈、确认与持久化属于调用方。TooltipProps、TooltipProviderProps、DropdownMenuProps、DropdownMenuItem 公开导出。消费项目根需配置 TooltipProvider 并加载共享 CSS，完整示例见组件文档。
- [ContextMenu](components/ContextMenu.md)：唯一右键动作菜单，使用 Radix ContextMenu。`trigger: ReactElement`、`label: string`（菜单名称）、`items: readonly ContextMenuItem[]` 必填，可选 `disabled/onOpenChange`。asChild 复用真实元素，默认 tabIndex=0，可保留调用方显式 tabIndex；触发器须透传 ref/事件，禁用/loading 的按钮不能打开。鼠标右键、浏览器原生 Shift+F10 / 菜单键入口、方向键/Home/End、禁用跳过、Enter/Space、Esc 和窗口避让沿用 Radix，不伪造 click。输入框、select、可编辑区域的原生右键保留，只绑定指定区域。
  `MenuItem` 是两种菜单共享的公开项类型，`DropdownMenuItem`、`ContextMenuItem` 是兼容别名；只共享类型、actionRegistry 映射和视觉规则，两种触发/焦点机制独立。普通项可提供 icon/danger，语义项从 actionRegistry 取标签、图标和危险色，分隔线不承担动作。ContextMenuProps、ContextMenuItem 从公共入口导出。不包含子菜单、勾选菜单或快捷键系统。
  两种动作菜单打开时使用共享动效参数淡入，可响应系统减少动态效果设置。关闭立即进入原有卸载与焦点恢复流程。
  两种菜单打开共享 Dialog 时，新弹窗的初始焦点优先。Dialog 记住真实菜单触发器；右键菜单关闭回到具体行/区域，弹窗关闭也返回该目标。目标被删除/卸载/禁用时优先留在仍打开的外层 Dialog，否则回到主内容区首个可用控件；菜单所在 Dialog 一同关闭时由该 Dialog 返回其入口。无需菜单项存活，也不重放点击。
- Badge/EmptyState：状态标签与空内容。
- [Pagination](components/Pagination.md)：独立受控分页，`page/pageSize/totalItems/onPageChange` 必填，page 从 1 开始；`pageSizeOptions?: readonly number[]` 与 `onPageSizeChange?` 同时提供时显示公共 SelectField，`label?` 为 nav 名称（默认“分页”）。`PaginationProps` 从公共入口导出。上一页/下一页复用 Button，支持键盘、焦点、禁用且不提交表单；范围与页码使用 polite 状态。零条显示“共 0 条 / 暂无数据”，两按钮禁用，单页两按钮禁用，末页范围不超过总数。
  有限 totalItems 向下取整并限制到 `[0, Number.MAX_SAFE_INTEGER]`，非有限按 0；pageSize 有限且至少 1 时取整并限制到最大安全整数，其余回退 10；page 有限时取整并限制到有效页（零条按 1），非有限按 1。选项过滤为正安全整数、保持顺序去重并补入当前有效数量，不修改输入。归一化仅用于显示和交互请求，不触发纠正回调或更新父状态；父组件拒绝时 UI 不提前改变。每页数量回调不隐式发出页码重置。core 不取数、切割记录、存储或清理勾选；调用方负责筛选 → 完整结果排序 → 分页及自己的页码/选择策略。
- [Notice](components/Notice.md)：tone=neutral|info|positive|warning|danger；可选 title 强调标题，children 为正文。默认 announce=true，danger 使用 alert、其他使用 status；静态展示用 announce=false，避免无意义广播。`NoticeProps` 与 `NoticeTone` 从公共入口导出。
  可选 `onDismiss` 显示右侧共享 IconButton，`dismissLabel` 默认为“关闭提示”。只请求关闭，由调用方决定是否卸载并处理关闭后的焦点；回调未被接受时继续显示。不计时、不自动关闭、不抢焦点，也不监听全局 Esc。旧调用不显示关闭按钮。自 0.4.8 起前导图标、文字块和关闭按钮上下居中；多行及标题加正文保持文字左对齐、自然高度。Notice 承载持续的页面上下文，Toast 用于短暂操作结果；关闭提示不代表问题已解决，必须持续可见的错误可不传 onDismiss。
- [Skeleton](components/Skeleton.md)：装饰性文本/列表行/内容块占位，公开 Skeleton/SkeletonProps；`variant=text|list|block` 默认 text、`size=sm|md|lg` 默认 md、`lines` 默认 3，有限值向下取整并夹在 1–6，非有限回退 3，block 忽略 lines。无任意宽高/className/style、数据读取、生命周期或结果判断。整体 aria-hidden，无交互/Tab/逐行播报；调用方有名称内容区负责 aria-busy，并在区外保留唯一加载状态，成功/空/失败均清除 busy。减少动态效果明确 animation:none；调用方用相近结构替换占位，失败 Notice 持续可见，任务重启和卸载清理由 Lab 管理。纳入 0.3.0，旧固定 0.2.0 不包含。
- [Spinner](components/Spinner.md)：唯一加载圆环，Button loading 复用装饰形式并保留尺寸、占位、禁用及 aria-busy。独立使用必须提供 label，生成 status；`decorative={true}` 时禁止 label、不播报。size=sm|md|lg（12/16/24px），默认 md；独立布局不绝对定位，减少动态效果时停止旋转。SpinnerProps 公开导出。
- [Progress](components/Progress.md)：Radix 受控进度，label 必填，可选 value/max/description。max 默认 100，无效时回退 100；有限 value 限制在 [0,max]，null/省略/非有限值为未知，不显示百分比或 aria-valuenow。确定值显示百分比和实际 ARIA 值；不执行任务或保存业务状态。ProgressProps 公开导出。
- [Toast / ToastProvider / useToast](components/Toast.md)：统一 Radix 短消息及容器。根配置 ToastProvider，duration 默认 5000ms；`toast(message,{tone?:'neutral'|'positive'})` 返回 id，`dismiss(id)` 关闭。最多 3 条，超出淘汰最旧；活动相同文本+tone 合并，不续时/重播，空白忽略。通知轻微上移淡入，Provider 管理的手动、接口与自动关闭淡出后移除；退出项立即不可交互，减少动态效果时无动画。悬停/聚焦/窗口失焦暂停，出现不移焦点；F8 进入通知，聚焦通知时 Esc 只关当前条。与 Dialog 共存时稳定容器移入当前焦点范围，不重建消息；计时清理由 Radix 管理。ToastProps/ToastProviderProps/ToastOptions/ToastApi 均公开。
  容器为阴影和焦点环留白，长消息保持换行与受限滚动；移入 Dialog 的已有通知仍可通过关闭按钮操作，保留原有实例和剩余计时。
  关闭最后一层 Dialog 时，通知容器保留到面板退出动画结束再迁回页面，避免面板高度瞬间收缩；其他打开的模态层优先接管通知的焦点范围。
- ThemeProvider/useTheme/ThemeToggle：light/dark/system；实际明暗改变时短暂过渡语义颜色，初始加载与 reduced-motion 不播放主题过渡。Text/Stack/Inline/Divider：基础组合；[Panel](components/Panel.md) 支持 title/description/children/footer、surface=card|plain。自 0.4.9 兼容新增 `fill?: boolean`，默认 false；启用时根元素纵向 flex，正文吸收父布局给予的剩余高度，使 footer 靠底。应用负责 Grid/flex 拉伸及中间包装容器的高度传递；不固定高度、裁剪长内容或创建内部滚动区。

## 内容切换与确认

- [Tabs](components/Tabs.md)：公开 Tabs、TabsProps、TabsItem；必填 `label/value:string|null/onValueChange/items:readonly TabsItem[]`，条目 `{value,label,content,disabled?}`。固定水平、手动激活，左右/Home/End 只移焦，Enter/Space/点击才请求新值；不自动初选或回写，父级拒绝保留原面板。空/重复身份全部排除并诊断，重排按身份处理；无效/null 值无活动内容，disabled 只约束用户导航/激活，有效父值仍显示其面板。
  非活动内容卸载，不提供 keepMounted/forceMount；字段退出 FormData/required，已接受业务值放在调用方。程序切换先卸载取消局部草稿和本库所属 Portal，通过相同呈现归属按旧焦点回新可用标签或有名称局部回退；外部或新内容已获焦点不抢回。纯文字面板可聚焦，标签采用单一 roving Tab 入口与局部横向滚动，TabBar 的导航/筛选用途及换行保持。完整身份、禁用和焦点细节见组件文档。
- [ConfirmDialog](components/ConfirmDialog.md)：公开 ConfirmDialog/ConfirmDialogProps；受控 `open/onOpenChange/title/description/onConfirm` 必填，可选 `confirmLabel/intent='confirm'|'delete'/busy/error/children/draggable`。0.4.17 新增 `draggable?: boolean`，默认 true，标题/说明区支持拖动及双击居中，显式 false 固定位置，关闭后重新打开复位。复用 Dialog 的拖动与可见边界实现，0.4.18 起标题区在悬停和拖动时使用普通箭头。使用模态 alertdialog 与共享 Dialog 外观、ActionButton；首次和重新打开均聚焦标题所命名的面板，非忙碌取消/Esc 请求关闭，遮罩不关闭，无关闭叉。确认仅调用 onConfirm，不自动关闭、存储或判断成功；父级决定 open，拒绝关闭保持展示。
  调用方开始异步动作前同步占用 busy；busy 阻止重复确认和用户取消/Esc，保留模态焦点，父级仍可关闭/卸载。错误框内持续显示且单次播报，清除、重试、目标身份和迟到结果防护归调用方。菜单入口、存活父 Dialog、Toast 宿主及 Select 模态范围识别 alertdialog；非模态 Popover 保持独立。业务删除及恢复由 App/model 执行，页面持久错误与备份不会因框关闭丢失。

## 页面模式

- [PathField](components/PathField.md)：公开 PathField/PathFieldProps。受控 `value:string/onValueChange`，`onBrowse?:()=>void` 自 0.4.1 起可省略；未提供时不渲染选择按钮，手动输入、清除及原生表单合同保留，固定 0.4.0 仍要求回调。复用 Field 的 label/description/error/id/required，支持 name/form/placeholder/disabled/readOnly/busy。原生 type=text 保存完整原串，清除仅请求空串；选择只请求适配，不读取路径。busy 暂只读并禁用动作但不禁用实际 input，因此保留 FormData；readOnly/busy 遵循原生只读字段不参与 required 校验的规则，调用方决定任务中是否允许整表提交。
  自 0.4.2 起空值隐藏清除按钮，路径内禁用图标按钮保持透明背景和边框；清除后仍回到可用输入。选择进入 busy 不主动聚焦输入；由选择按钮发起的 busy 结束时，仅在该次选择仍拥有焦点或因按钮禁用暂失焦、且按钮仍可用时回到选择按钮。外部新焦点、禁用/只读、入口移除或卸载优先；外部直接设置 busy 不建立回焦请求。自 0.4.7 起“正在选择…”status 说明仅辅助技术可读，仍被输入描述关联；浏览按钮的 loading 环保留，busy 不增加正常排版高度或改变弹窗尺寸。取消和失败由应用保留原值，成功仍通过受控 value 接受；旧固定包行为不变。
- [ResizablePanels](components/ResizablePanels.md)：公开 ResizablePanels/ResizablePanelsProps/ResizablePanelsSize。`primary/secondary/primaryLabel` 为左右槽和主栏名称；受控 `primarySize/onSizeChange` 与非受控 `defaultPrimarySize` 互斥。所有尺寸为扣除分隔条的可分配宽度百分比，默认 20–80；LTR 物理左右，键盘步长 1%。最终已接受显示值改变且正常结束才请求一次 onSizeCommit；取消不回滚父值，两槽始终挂载。

以上两组件为第七轮新增，纳入内部固定 **0.4.0**，旧固定 0.3.0 不含它们。Lab 使用源码，独立应用须明确选择或升级固定归档。
AppShell、Page、PageHeader、Toolbar、DataTable<T>、ItemIdentity、SplitView、DetailHeader、DetailList、SettingRow。AppShell.navigationRef 是可选 RefObject<HTMLElement|null>，指向核心拥有的具名导航（程序可聚焦，不增加 Tab 入口），挂载绑定/卸载清空；仅供正常聚焦，不授权改写属性/样式。ItemIdentity.buttonRef 指向真实 Button，用于返回具体名称入口；Button 的原有 ref 继续可用。Toolbar.spacing=default|compact|none 只决定纵向留白，wrap 允许整组折行；字段宽度放页面自有包装容器。SettingRow.appearance=row|standalone，后者去除行分隔与留白；控件与标签对齐仍由公共实现负责。
Page 公开 `PageProps`，0.4.10 可选 `fill?: boolean` 默认 false；启用后纵向 flex、最小块高度为父容器的 100%，由调用方提供确定高度并在自有子容器传递伸展；长内容自然增高，不裁切或添加内部滚动。Page 默认随文档内容滚动，单独导入共享 CSS 不会锁定 body。AppShell 是明确的桌面宿主：自身限制在视口内，由 `.ui-main` 滚动长 Page，顶栏与侧栏保持原位；消费页面无需再给 body 添加 overflow:hidden。Dialog 继续由 Radix 在打开期间锁定背景，长内容仅在弹窗 body 中滚动，关闭后恢复原滚动方式。应用吸顶内容需要留白时，可在页面拥有的祖先设置公开 CSS 变量 `--ui-content-scroll-padding-start`（长度，默认 0px），仅设置 AppShell 主内容区的 scroll-padding-block-start；不改变 overflow 或控件样式，不作为任意内部 CSS 覆盖入口。
共享滚动区使用同一控制器和原生皮肤：AppShell/导航、TreeView、LogView、ResizablePanels 两栏、Dialog/ConfirmDialog、Popover/Combobox、Tabs 标签条、DataTable、CodeBlock、Toast、TextArea 和操作菜单均接入；Page 与 ThemeProvider 同时处理独立文档滚动。自 0.4.4 起，静止悬停滚动内容区不显示滚动条；鼠标须命中实际原生滚动槽位（竖向边线或底部横槽），或正在按住该滚动条拖动时才由指针交互显示。仅存在相应方向实际溢出的原生槽位可命中，单纯保留的空槽不触发；嵌套区域独立命中，子区内容悬停不点亮自身或祖先。实际滚动的区域仍独立以 160ms 淡入，最后一次滚动后 500ms 且不再命中/拖动槽位时以 160ms 淡出，新滚动可反向恢复。保留原生滚轮、键盘、拖动、编辑和既有 overflow/布局，高对比使用系统样式，减少动态效果直接切换。SelectField 的 Radix Viewport 同样绑定共享控制器和原生滚动条；核心内部适配第三方的隐藏规则，上下滚动按钮、方向键、禁用跳过、定位和 Portal 保留。
页面自有滚动容器须在 ThemeProvider 内追加公开 CSS 行为标记 `ui-scroll-area`，例如 `<div className="result-preview ui-scroll-area">…</div>`；尺寸与 overflow 由原布局决定，页面复用共享计时与皮肤。独立 core 组件自行绑定，不要求额外 Provider。多区域、多个 Page/Provider 及 Portal 共用一份文档监听，释放时按实际绑定清理。此行为自当前 0.4.1 维护源码提供，旧固定归档不变。新 overflow 区域在同一元素上标记；ThemeProvider 单独即可启用，无须碰巧存在其他 viewport。漏接由有限 TSX/CSS 检查和真实布局 scroll-owner 回归共同发现。门禁只在消费方实际身份及 API/CSS/Provider 控制器确认支持后提示漏标；固定 0.3.0/0.4.0 加 class 不能获得此能力，应使用其版本已有的适用滚动组件，或待新固定包可用后显式升级。身份未知/安装与锁不一致保持“能力未确认”，不借相邻源码推断。静态检查覆盖简单 overflow 类与字面量 className；动态 class/复杂选择器、条件尺寸和未知内容仍需审查及渲染验证。
高对比度下共享滚动区和 Select Viewport 同样采用系统颜色与 thin 原生滚动条；第三方隐藏规则适配不压过公共高对比度策略。
Chrome/WebView2 的普通、悬停、按下和拖动状态使用相同灰度，避免系统交互态自动压黑；其他引擎保留标准滚动条颜色实现。
PatternCard 是模板入口的结构缩略图，不是产品截图。CodeBlock/SwatchGrid 用于调试展示。

## 局部减少动态效果

0.4.24 起，导入公开 `@mono-ui/core/styles.css` 后，可在应用拥有的容器添加 `ui-reduced-motion`，为该元素、实际 DOM 后代及其 `::before` / `::after` 使用共享的减少动态效果规则。范围内的 transition 关闭，animation-duration 缩短为 `.001ms`，scroll-behavior 为 auto。Spinner、不确定 Progress、Toast 和 Skeleton 停止动画。静态颜色、尺寸、状态、焦点与交互合同继续由共享组件提供。

```tsx
<section className="ui-reduced-motion">
  <Checkbox label="选择记录" checked={selected} onCheckedChange={value => setSelected(value === true)} />
  <Button disabled={busy} onClick={submit}>处理所选记录</Button>
</section>
```

调用方根据交互与控件数量选择标记，使用公开 CSS 入口和应用拥有的容器。系统 `prefers-reduced-motion` 与兄弟区域的动效规则继续生效。主题切换期间该范围立即更新颜色。标记作用于实际 DOM 范围，Portal 内容可在所属宿主显式添加标记。应用负责业务状态、操作计时和接受取消策略。

## 相同功能，唯一实现
保存入口 → ActionButton action="save"；删除入口 → action="delete"；新建 → action="create"。
动作菜单中的语义项 → MenuItem.action → 同一 actionRegistry；menuitem 使用 Radix Item，不在其中嵌套按钮。DropdownMenu / ContextMenu 各自负责普通触发 / 右键触发，页面生成一次动作配置供二者使用。
加载图形 → Spinner；受控进度 → Progress；短暂成功/普通反馈 → ToastProvider + useToast。持久错误及必要重试 → Notice + ActionButton；同一结果由 Toast 播报时，对应可见 Notice 使用 announce=false。模拟任务的状态、计时器与失效回调清理属于 UI Lab，不进入 core。
文案可以“保存设置”“保存记录”，业务函数可以不同，但不能另做控件视觉实现。
导航/一般开关面板等非业务动作 → Button 或已有页面模式。

```tsx
<ActionButton action="save" loading={saving} onClick={savePreferences}/>
<ActionButton action="delete" label="删除文件" onClick={openConfirmation}/>
<DataTable rows={items} columns={columns} getKey={item => item.id}/>
```

完整类型以 src 的 Props 和构建后 dist/*.d.ts 为准。
组件库不执行 savePreferences/openConfirmation 对应业务；只接收回调。
不能用通用 Button 重新拼已登记动作，也不要为每种业务建一个平行 SaveButton。

## 检查边界
AST 检查能发现原生控件、直接 source 导入、共享控件 style/className 覆盖。
它无法证明不同命名的业务动作语义完全相同，也无法判定美丑。仍需审查接口与实际页面。

## 公共兼容能力与接口约定
Button.treatment=control|text；ActionButton.emphasis=default|subtle。
Stack.align=stretch|start|center|end；Panel.surface=card|plain。
Dialog.placement=center|side，仍是同一交互实现。
DataTable.selectedKey/caption；Column.width/hideBelow（medium|small）。
DataTable 兼容增加受控行勾选：`checkedKeys: readonly string[]`、`onCheckedKeysChange(keys: string[])` 与 `getRowLabel(row): string` 配套传入；可选 `isRowCheckable(row)`（默认全部可选）。不传这些参数时保持原调用和列结构。`DataTableProps<T>` 与 `DataTableChecking<T>` 从公共入口导出。
表头仅统计和切换传入 rows 中的可选行，部分勾选显示半选；没有可选行时禁用全选。回调保留 rows 之外的已有 key，不擅自清理调用方的其他分页或记录；复选框单元格隔离点击冒泡。`selectedKey` 仍仅用于当前详情高亮，与勾选集合互不替代；组件不读取存储、不修改记录、不执行批量业务。
UI Lab 自己规定：已归档项目不可勾选，表头仅操作当前页可选行；换页/每页数量/排序/搜索/状态/类型筛选变化立即清空，删除后清理失效 key，重新读取/恢复示例时清空。搜索/筛选/排序/每页数量变化回第一页，新建清除筛选与排序并回第一页，删除后页码收敛到最后一个有效页。展示数量与清除按钮，不包含批量删除或导出。

DataTable 兼容增加可选的单列受控排序：`Column<T>.sortable?: boolean` 声明列可排序，同时配套传入 `sort: DataTableSort | null` 与 `onSortChange(next)` 才显示排序按钮。`DataTableSort` 为 `{ columnKey: string; direction: 'asc' | 'desc' }`，`null` 表示默认顺序；`DataTableSorting` 定义成对的受控参数或不传参数的兼容分支，均从公开入口导出。列 key 必须唯一，sort 应引用当前 sortable 列；无匹配或不可排序的 key 不会给其他表头标记排序。只声明 sortable、未传排序配置的旧调用仍显示原文字表头。

点击当前列按「无排序 → 升序 → 降序 → 无排序」产生下一状态，切换列从升序开始。表头复用原生 Button，支持鼠标、Enter/Space 和公共焦点样式；只有当前排序列的原生 `th` 带 `aria-sort="ascending" | "descending"`，按钮名称包含列名及下一动作，可见箭头表示当前方向。core 只发出回调，父组件未接受时不会提前更新 UI 或推进循环，不排序/修改 rows，不清理 checkedKeys，也不改变 selectedKey。

比较、筛选与数据转换由调用方负责：UI Lab 对筛选结果的副本整体稳定排序，名称使用支持中文与数字的比较，日期按时间值比较，相同值保留输入相对顺序；清除排序恢复 records 的默认顺序，不写入存档。新建后恢复默认排序以保留新记录置顶。隐藏可排序列时，调用方须在可见区域持续提供当前状态及清除入口，UI Lab 的列表工具栏负责这一点；空 rows 仍沿用 EmptyState，清除入口也保留在表格外。

```tsx
import {DataTable, type Column, type DataTableSort} from '@mono-ui/core';

const [sort, setSort] = useState<DataTableSort | null>(null);
const columns: Column<Project>[] = [
  {key: 'name', heading: '名称', sortable: true, cell: row => row.name},
  {key: 'updated', heading: '更新日期', sortable: true, cell: row => row.updated},
];
// stableSortProjects belongs to the application and returns a sorted copy.
const visibleRows = stableSortProjects(filteredRows, sort);
<DataTable rows={visibleRows} columns={columns} getKey={row => row.id}
  sort={sort} onSortChange={next => {setSort(next); setCheckedKeys([]);}} />
```

DataTable 兼容新增 `renderRow?(row, element): ReactElement`：element 是组件已构建的单个 `<tr>`，包含原有 td、勾选与详情状态。调用方可通过不新增 DOM 包裹的 asChild 组件组合整行；必须保留合法 tbody/tr/td，不将 div/span 放进 tbody，也不重建表格。默认不传时完全保留旧调用。ContextMenu 默认使行可 Tab 聚焦；行焦点不表示 checked 或 selected，名称按钮仍是直接查看入口。该插槽不携带动作、存储或批量业务逻辑。

```tsx
<DataTable rows={visibleRows} columns={columns} getKey={row => row.id}
  selectedKey={detailKey}
  checkedKeys={checkedKeys} onCheckedKeysChange={setCheckedKeys}
  getRowLabel={row => `选择 ${row.name}`}
  isRowCheckable={row => row.status !== 'archived'} />
```

TextField.trailing 为组合用尾部插槽；SearchField.shortcut 可选，清除操作使用共享 IconButton。
公共样式的视觉变化是有意修改；完整测试状态以根 docs/VALIDATION.md 为准。
