# @sukit/core

SuKit 的内部共享 React UI 组件、语义操作、桌面布局模式。0.4.29 起包身份统一为 `@sukit/core`（0.4.28 及更早历史固定归档保留 `@mono-ui/core` 原字节不变）。
导入 `@sukit/core` 和 `@sukit/core/styles.css`，不要深层导入源码文件。
API 见 docs/API.md；构建后的版本规范快照在 dist/guidelines。
此包 private=true；通过内部 .tgz 使用，不向公共注册表发布。

当前版本 **0.4.30**（正式归档 `sukit-core-0.4.30.tgz`）收敛输入模态键盘判定并补齐 `Button`、选择控件、标签与折叠触发器的指针焦点与切窗保焦抑制，消除鼠标点击、修饰键、编辑输入及窗口切换后的异常聚焦框留存；完整保留 0.4.29 的 `@sukit/core` 包身份、0.4.28 的 SelectField `scrollButtons={false}`、Combobox `allowCustomValue` 与菜单淡入，以及 0.4.27 的弹窗具名面板初始焦点。Tab 与 Shift+Tab 可进入控件，已有窗口找回时保留仍有效的用户焦点。

0.4.24 公开 CSS utility `ui-reduced-motion`，应用可在自己拥有的容器上选择局部减少动态效果，覆盖自身、实际 DOM 后代及伪元素。主题切换期间该范围直接更新颜色。通过公开 styles.css 使用，完整合同见 [公共 API](docs/API.md#局部减少动态效果)。

0.4.23 为 Dialog 增加 `dismissOnOutsidePointer`（默认 true），显式 false 保护需要确认结束的模态输入，保留子浮层、显式关闭和非模态背景交互；输入法组合 Escape 不关闭弹窗。0.4.22 的 SelectField 已选长标签继续保持单行省略，候选完整换行，标签、可访问名称与提交原值不截短。0.4.21 的 Dialog 公开激活 ref 继续支持已有非模态工具无损前置和稳定回焦；真实模态优先、拒绝不迟到重放。继续提供 `grip` 六点拖动把手，以及 `columns` 与 `rows` 公共分屏图标，可由 IconButton 以统一方形尺寸和居中图形显示。居中 Dialog 与 ConfirmDialog 默认开启标题拖动，悬停及移动标题时使用普通箭头，双击标题区居中，需要固定位置时传 `draggable={false}`。拖动限制在当前视口内，重新打开时复位。

0.4.17 同时纳入非模态 Dialog 菜单焦点交接及 SelectField 外部表单替换、重置事件期间受控值更新的修复。见 CHANGELOG 的 0.4.17 条目。

0.4.16 修复 SelectField 的原生校验焦点、取消重置与受控值边界，以及 DropdownMenu 入口消失后的备用回焦。保留 0.4.15 的 Dialog/Tooltip 输入方式区分、0.4.14 的日志 progress 类型及整行语义色、0.4.13 的 Checkbox 行内说明和 0.4.12 的非模态 Dialog；完整合同见 API 与 CHANGELOG，旧归档不变。

0.4.11 将 Dialog 的拖动提示限定在标题文字块，关闭按钮不再继承误导说明；关闭、拖动、焦点与尺寸能力保持。

0.4.10 兼容新增 `Dialog size="wide"`（居中 800px，保留视口边界）、`Page fill`（父容器高度内纵向伸展）与 `LogView viewportHeight`（正有限 CSS px，默认 320）；紧凑日志的四种级别使用有文字的语义浅底标记。默认弹窗/Page 布局、日志数据与阅读/跟随合同保持。

0.4.9 兼容新增 `Panel fill`，正文吸收应用布局提供的剩余高度，使同一行拉伸的卡片 footer 靠底；默认自然排版保持，长内容自然增高。应用负责父级及包装容器的 Grid/flex 拉伸，不通过覆盖内部样式补齐高度。

0.4.8 将 Notice 前导图标、文字块及关闭入口上下居中，正文仍左对齐；`settings` 重绘为中心对称的六齿轮廓，沿用原尺寸、描边和色彩。无新增公共参数或图标名。

0.4.7 的 PathField 将选择状态说明保留为辅助技术可读文本，浏览按钮仍在原尺寸内显示 loading 环；busy 不再插入可见说明行改变字段或弹窗大小。状态关联、焦点和表单行为保持，不新增公共参数。

0.4.6 兼容提供 `LogView followControl="icon"` 和 `actions` 工具栏插槽，复用共享 IconButton/Tooltip；应用根提供 TooltipProvider，动作业务由应用接通。默认文字跟随按钮、阅读锚点与受控拒绝/接受合同保持。公开图标新增 `pause`、`arrow-down`，旧固定包不因源码更新获得这些接口。

0.4.1 包含 TaskList 整批替换时的焦点回退、共享弹层退出与字段/滚动组合修补，以及兼容的折叠、布局和正式 ref 参数。内容 Tabs 使用透明底色、选中下划线和独立键盘焦点，相邻 TreeView 可见行保留 2px 间隔；既有受控与键盘合同保留。

0.4.1 的 `Dialog.draggable` 默认为 false，仅居中弹窗可启用标题拖动，双击标题区居中，重新打开时复位；`PathField.onBrowse` 可省略，省略时不显示选择按钮，保留文本输入与清除。原生选择器、权限和路径含义由应用适配。默认字体栈优先 Segoe UI Variable Text / Segoe UI，中文按本机可用字体回退至 Noto Sans CJK SC、Noto Sans SC、Microsoft YaHei；本包不安装或附带这些字体。完整接口与限制见 [公共 API](docs/API.md)。

固定归档以 SuKit 源码工程 `releases/` 中实际 `.tgz`、对应元数据和 SHA-256 为准；源码版本或 EXE 更新不表示归档已经生成或验收完成。已固定 0.4.0 及更早归档和元数据保持原样，独立应用须显式选择、安装并验证新包，不自动升级。

0.3.0 汇总内容 Tabs、ConfirmDialog、数值与搜索字段、小型浮层、受控折叠和装饰占位等兼容能力，具体边界见 [公共 API](docs/API.md) 与 [变更记录](CHANGELOG.md)。旧 0.2.0 归档保持不变，独立应用须显式升级；产品版本与组件版本分别管理。

0.4.0 汇总第七轮 PathField/ResizablePanels、第八轮 [TreeView](docs/components/TreeView.md) 和第九轮 [TaskList](docs/components/TaskList.md)/[LogView](docs/components/LogView.md)。树的展开/单选、任务快照/操作请求与日志数据/自动跟随均有清楚的受控边界。任务执行、500 条等容量策略、筛选、复制、持久化和平台适配由应用管理；本包不包含 scheduler、终端、ANSI 或虚拟化。LogView 的输入须有界，以 500 条代表规模验收，不承诺无限日志性能。

```tsx
import {TaskList, LogView, type TaskListItem, type LogEntry} from '@sukit/core';
import '@sukit/core/styles.css';
// 这些快照由应用持有；接到请求后由应用决定是否接受。
const tasks: readonly TaskListItem[] = [{id:'build', title:'生成预览', status:'running', progress:{value:null}, actions:['cancel','view']}];
const entries: readonly LogEntry[] = [{id:'build:1', timestamp:'10:00:00', level:'info', message:'准备中'}];
<TaskList label="构建任务" tasks={tasks} onAction={requestTaskAction}/>;
<LogView label="构建日志" streamKey="build:attempt-1" entries={entries}
  follow={follow} onFollowChange={setFollow} discardedCount={0}/>;
```

内部归档同版本不可覆盖。0.3.0 仅含前六轮，0.2.0 保持历史能力，旧固定包不因源码或 EXE 更新改变；使用 0.4.0 或 0.4.1 能力的应用须明确采用包含对应能力的归档。包构建不代表原生、读屏器或视觉批准，实际执行结果由源码工程验证记录维护。
