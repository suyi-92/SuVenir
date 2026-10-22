# Changelog

## 2026-10-22 — DataTable 单列受控排序（未发布）
Column 兼容新增 sortable；DataTable 配套接收 sort/onSortChange，公开 DataTableSort/DataTableSorting 类型。表头复用 Button，按无排序、升序、降序、无排序循环；切换列从升序开始，仅当前排序 th 带 aria-sort，保留原生 table、键盘、焦点和旧调用。父组件不接受回调时不提前更新，core 不比较数据、不重排 rows、不清空业务勾选。
UI Lab 项目列表支持名称与更新日期，筛选副本整体稳定排序；中文、数字名称与日期比较留在应用，相同值保持原顺序，清除恢复默认，新建恢复置顶，不修改 records 或因排序写存档。可见工具栏保留排序状态与清除入口，兼容窄窗隐藏日期列；详情和两种菜单继续按记录 ID 操作。补充组件示例、受控/键盘/ARIA 与业务顺序回归，并在真实固定包消费中覆盖最小排序契约。未新增依赖、分页或组件发布；实际检查见工程 docs/VALIDATION.md。

## 2026-10-22 — Toast 阴影与弹窗内关闭（未发布）
通知滚动容器为阴影和键盘焦点环留出绘制空间，修复连续通知左右和底部的硬裁切；保持页面卡片宽度、右下位置、既有阴影 token 与长消息滚动。Dialog 内使用相同留白，并保留原有内容滚动额度。
修复已存在通知移入 Dialog 后仍被旧 Radix 层禁用指针的问题：只在当前打开的 Dialog 内恢复通知交互，保留实例与剩余计时；手动关闭时接续 Radix 移到容器的焦点，转向剩余通知或返回来源。补测超长通知滚动后依次关闭、返回焦点与锁清理。公共接口、依赖及锁文件不变。

## 2026-10-22 — 加载、进度与短消息（未发布）
从 Button loading 提取共享 Spinner：正常独立布局、12/16/24px、独立状态说明与装饰类型互斥；按钮尺寸、原文字占位、禁用及 aria-busy 保留。新增 Radix Progress 1.2.1，受控展示有限值/未知进度，处理越界、非有限值及无效 max；减少动态效果时停止圆环和未知进度动画。
新增 Radix Toast 1.3.1、ToastProvider/useToast 与公开类型，统一容器、5000ms、最多三条、活动同文同 tone 合并且不续时、手动/接口关闭及悬停/焦点暂停。通知不抢焦点；稳定容器跟随当前 Dialog 的可访问范围，支持 F8、逐层 Esc、返回来源及卸载清理。锁文件只新增这两个包，未升级原依赖。
UI Lab 状态反馈增加明确标注的模拟任务、尺寸/边界/连续消息及调用示例；任务代次与定时器留在应用，取消/重启/离页使旧回调失效。复制项目名称等待实际写入成功后显示 Toast；失败用可重试 Notice，记录读取/未保存与设置保存失败保持持久提示；成功组合仅播报一次。补齐真实包消费及浏览器回归，保留选择控件、菜单、Select/Dialog 与数据保存检查。实际结果、Windows 构建及原生限制见根 docs/VALIDATION.md；不发布组件或升级真实消费项目。

## 2026-10-22 — 共享右键菜单（未发布）
新增 Radix ContextMenu 2.4.1 及 ContextMenu/ContextMenuProps/ContextMenuItem 公开入口；锁文件只新增该依赖，复用已有 Radix Menu。MenuItem、actionRegistry 映射和项/分隔线/危险/禁用视觉由普通菜单与右键菜单共享，DropdownMenu 旧项类型与接口兼容，触发和焦点机制各自保留。
DataTable 仅增加可选 renderRow 组合真实 tr，UI Lab 每行同一份配置用于更多与右键菜单；名称直接查看、复选与详情独立、原删除确认和异步复制反馈保留。Dialog 从两种菜单捕获明确返回目标，菜单退场不抢新弹窗焦点；目标删除/卸载/禁用后在存活弹窗或主内容中后备聚焦。输入区域保留原生 contextmenu，无全局禁用、合成/重放 click 或 Select 指针补丁。
实验室补状态、长中文、禁用、输入原生操作、Dialog 内菜单与调用代码；新增契约和真实列表回归，真实 tgz 消费加入 ContextMenu 类型/CSS/Portal/原生键盘/弹窗交接。实际执行与 Windows 构建见根 docs/VALIDATION.md；没有组件发布、标签或真实消费项目升级。

## 2026-10-22 — 提示与普通操作菜单（未发布）
新增 Tooltip/TooltipProvider、DropdownMenu 与公开类型；只增加 Radix Tooltip 1.4.1、DropdownMenu 2.2.1 及必要传递依赖。Button 类型支持 React 19 ref，IconButton/ActionButton 继续沿用同一实现。
操作菜单复用 actionRegistry；与 Dialog/Tooltip 的焦点衔接局部处理，不改 Select 底层或复制其指针特例。菜单/提示外观采用现有控件 token。
UI Lab 项目行更多菜单提供详情、复制名称、删除确认，复制结果与未保存状态分别反馈。保留 Checkbox/RadioGroup/DataTable 勾选及直接查看入口。实验室补参数、长中文、禁用/危险、弹窗组合和调用代码。
保留既有回归，新增动作浮层/真实列表测试；真实 tgz 消费检查加入四组件类型、CSS、表单、键盘、Portal 与弹窗衔接。未公共发布，视觉仍待用户判断。

## 2026-10-22 — 第一批选择控件（未发布）
新增 Radix Checkbox / RadioGroup 的共享受控封装、公共类型与导出，复用字段文字、边框、焦点、错误和明暗参数；支持半选、禁用、可点击标签、键盘和 name/value/form/required 表单契约。RadioGroup 分别关联组与选项标签，处理快速方向键后异步焦点仍需选择，以及无名/禁用值的组级必填校验。
DataTable 兼容新增 checkedKeys/onCheckedKeysChange/getRowLabel/isRowCheckable，与 selectedKey 独立；表头只切换传入可选行，保留范围外 key。清空/删除等业务规则留在 UI Lab，新增实验室参数、状态与设置式表单组合。只新增两个 Radix 直接依赖及所需传递依赖，不升级原依赖、不发布组件版本；测试、截图与 Windows 构建结果见根 docs/VALIDATION.md。
为选择控件、字段与表格补充局部定位范围，使隐藏标签、原生校验输入与表格 caption 保留在所属滚动内容内，避免长实验室和窄窗关闭详情后撑出文档滚动；未改字体、布局或全局视觉参数。

## 2026-10-22 — 页面滚动范围（未发布）
独立 Page 使用文档滚动，共享 CSS 不再全局锁定 body。AppShell 在自身视口内限制溢出并保留唯一主内容滚动区，Dialog 仍沿用 Radix 的背景锁定与内容滚动。公共 props、视觉参数和依赖不变；实际验证与 Windows 原生限制见根 docs/VALIDATION.md。

## 2026-10-21 — 公共组件行为与数据保存流程收尾（未发布）
Field 将空白失焦监听移到冒泡阶段，尊重 preventDefault，只对主要指针的普通左键非交互空白主动失焦；外部控件、选区、右键、修饰操作与 Portal 保持原生意图。
Select 退场菜单和定位容器不再拦截后方目标；保留单击衔接、动画、范围计数及 Radix 焦点管理。补测并写清占位/真实空值、required、FormData、form.reset 与 autoFocus 现有契约，未改变公开 props 或既有空值语义。实际执行范围见根 docs/VALIDATION.md。

## 2026-10-21 — Select 单击衔接（未发布）
展开菜单后，点击同一交互范围的文本框、其他 Select 或按钮，关闭当前菜单并正常处理这一次原生指针操作；不合成点击，不把悬停项当成确认。指针范围覆盖退场动画，按挂载生命周期释放，保留 Esc/确认回焦、禁用行为与弹窗遮罩边界。公开 props 不变；回归与原生限制见根 docs/VALIDATION.md。

## 2026-10-21 — 组件交互与实验室完善（未发布）
字段标签缩到文字范围，点击旁边或外侧空白退出焦点；SearchField 增加可选 label，清除与键盘行为保留。Select 按关闭来源区分焦点返回：Esc/确认返回触发器，外侧指针关闭不残留高亮。
菜单、Dialog/侧层增加轻量进入退出动效，主题改变平滑过渡语义颜色，均适配 reduced-motion。按钮图标描边与箭头字形更清楚，原尺寸、加载占位和截断规则保留；SettingRow 标签与控件按行对齐。
Notice 兼容新增 info/warning、title 和 announce，五种语义在实验室展示，静态示例不广播。未新增依赖或发布版本；实际检查与原生限制统一见根 docs/VALIDATION.md。

## 2026-10-21 — 局部精修与边界修复（未发布）
增加仅影响列表行间距的 data-list-density，保留显式控件密度能力；Button 单行文字可省略，图标、React children、导航计数与 loading 占位保持原语义。
ItemIdentity 名称维持原字号与字重，说明复用 small 字号/行高并增加 2px 间隔；Select 以勾号表达已选中、背景表达当前活动，禁用优先；Toggle 使用独立语义圆点颜色改善深色关闭态。
公共 props 保持兼容。实际验证与未验证范围见根 docs/VALIDATION.md，视觉待用户确认。

## 2026-10-21 — 现有界面视觉校准（未发布）
统一页面标题 22/30、分组标题 15/22、主要内容和正文 14/22、辅助内容 12–13px；保留现有字体，移除名称的局部 13px 覆盖。
协调 216px 侧栏、48px 顶栏、64px 双行列表、控制区及列宽；设置保持平整分组与单一保存入口。共享控件的菜单、状态、边框和浮层分别校准明暗主题，公共接口不变。
该阶段检查与同条件截图见根 docs/VALIDATION-HISTORY.md；保留既有交互和本地数据，视觉仍待用户评估。

## 0.1.1 — 当前页面与控件打磨（源码草案）
统一中性主题、文字/容器比例、焦点和展开状态；完善受控布局、标签内容宽度、搜索清除、列表选中及长文本；详情复用 Dialog side 形态；设置平整分组和单一保存入口。
本机补验修正顶栏不受支持的图标尺寸；该阶段完整类型、构建、14 项 Node 测试与 42 项全应用 E2E 通过，保留当前布局和 2px 焦点设计。当时 Windows 仅确认 dev 编译与启动；历轮范围见根 docs/VALIDATION-HISTORY.md，当前限制见 docs/VALIDATION.md。


## 未发布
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
