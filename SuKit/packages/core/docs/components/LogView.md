# LogView

状态：第九轮公共文本日志视图；视觉仍待真实页面确认。

## 数据与边界

`LogEntry` 为 `{id, timestamp, level, message}`，其中 `level` 是 `debug | info | progress | warning | error`。`timestamp` 原文显示，顺序沿用 `entries`。公开 `LogViewProps` 包含必填 `label`、`streamKey`、`entries: readonly LogEntry[]`、`follow`、`onFollowChange`，可选 `discardedCount`、`emptyMessage`、`density?: 'standard' | 'compact'`、`followControl?: 'text' | 'icon'`、`actions?: ReactNode`、`viewportHeight?: number`。不开放任意 `className/style`，不解析时间、HTML、ANSI、链接或终端命令。

同一 `streamKey` 内 ID 必须稳定、唯一且非空；不同流可以复用 ID。过滤和裁剪不能重新编号。输入无效时显示“日志数据无效”，不渲染冲突条目、不请求清理、不改写调用方日志；修正数据后恢复，诊断仅在进入无效状态时输出一次。正文保留换行，长词局部换行。

应用负责生成、过滤、清空、持久化、复制与有界缓存。组件渲染全部给定条目，只保存 ID/偏移等视口信息，不暗存被裁剪日志、不再加显示窗口裁剪。要求传入有界数据；Lab 与验收的代表规模为每流最近 500 条，不承诺无限日志性能。摘要只显示当前 `entries.length` 与传入的容量丢弃数，不猜测过滤前数量。

`density` 默认 `standard`，保留两行元数据/正文。需要连续阅读转换日志时显式选择 `compact`：时间、级别与等宽正文同行，长消息仍局部换行，使用紧凑行距；级别保留文字并用语义色区分。紧凑工具栏将跟随状态与条数排成一行，容量丢弃为 0 时不重复显示该项。0.4.14 的两种密度均使用整行语义浅底、左侧色标和有边框的文字级别：调试中性、信息强调、进度正向、警告及错误。新增 progress 必须由调用方根据实际日志类型提供，组件不按正文猜测；进度日志不代表任务成功。明暗主题同构，高对比保留边线与文字，不只依赖颜色识别。两种密度共用默认 320px 视口、同一条目 ID、跟随和阅读锚点规则，密度仅改变排版，不过滤或删改正文，也不扩大缓存。

`viewportHeight` 自 0.4.10 起指定正文阅读区的 CSS px 高度；仅接受正有限数，省略、非正、NaN 或 Infinity 均使用 320px。工具栏不计入该高度。调用方按自有布局计算可用高度，组件不测量其他窗口区域、不设置外层布局；改变高度复用原阅读锚点与跟随规则，不发送跟随请求或移动焦点。

## 跟随和阅读暂停

`followControl` 默认 `text`，保留文字按钮；0.4.6 的 `icon` 选择同一 Button 基础实现的 IconButton 与 Tooltip，暂停使用 `pause`、回到最新使用 `arrow-down`。可访问名称与提示仍是“暂停跟随”/“回到最新”，左侧可见摘要说明实际状态；模式仅改变呈现，不提前接受请求。图标模式由消费应用根提供 `TooltipProvider`，组件不建立第二份全局 Provider。

`actions` 默认空，应用可传入已有 Button/IconButton/Tooltip，将导出、复制等动作排在工具栏右侧、跟随控件之前；整组按可用宽度换行。组件不克隆传入动作、不增加业务回调或共享 loading 状态。动作的名称、禁用、操作身份、反馈及异步请求由应用负责；重要错误仍需可见展示，不能只放 Tooltip。切换文字/图标模式可能替换跟随按钮呈现，不应依赖模式切换时的节点身份；同一模式下暂停/恢复继续保留同一按钮节点。

`follow` 表示允许自动滚动，日志始终接收、渲染和裁剪。正常追加只有在更新前距底部 **4px** 以内、`follow=true` 且没有内部阅读暂停时滚到底。初次显示按 `follow` 到底或从顶部开始；不移动焦点。使用 React 更新前快照，不在追加后的新 `scrollHeight` 上猜测此前位置。

- 用户真实滚轮、阅读键或滚动条滚离底部时立即进入内部阅读暂停；若 `follow=true`，每次暂停周期仅请求一次 `false`。父级拒绝后仍保护位置，普通重传 `true`、追加或手动滚到底都不解除暂停。
- “暂停跟随”按钮只请求 `false`。父级拒绝时继续跟随，不创建一个假装已接受的内部暂停；之后独立点击可再次请求。
- 暂停且 `follow=true` 时，“回到最新”明确解除内部阅读暂停并到底，不要求父级重传同值。
- 暂停且 `follow=false` 时，“回到最新”只请求 `true`，接受前不提前跳动；父级已收到的 `false → true` 变化才作为外部恢复指令到底。

暂停和恢复共用同一按钮节点，文案依据实际阅读状态显示。程序滚动、追加/裁剪、浏览器滚动范围夹取、ResizeObserver 修正都不产生新的用户暂停请求。仅本滚动区使用 `overflow-anchor:none`，避免与浏览器补偿叠加。

焦点在阅读区域本身时，方向键、Home/End、PageUp/PageDown、Space 与 Shift+Space 执行即时局部阅读滚动，避免 Chromium 原生阅读键的平滑滚动动画在切流后继续移动新日志。组合输入、Ctrl/Meta/Alt、其他 Shift 组合及子控件事件保留原行为；Escape 交给外围 Dialog。

## 同流更新与阅读锚点

暂停时按第一条至少部分可见日志的 **ID + 相对滚动容器顶部偏移** 保存阅读位置。追加、同流替换或过滤不重置跟随规则。原锚点存续时恢复偏移；被删时按旧序列找后方首个存续条目，再找前方最近条目，并置于顶部；完全无交集则从新列表顶部开始。结果夹在合法滚动范围。

容器缩窄、分栏拖动或内容换行时保留同一 ID 和尽可能接近的偏移；条目变短时夹取偏移，保证它仍至少部分可见，不承诺相同字符位置。实际跟随只执行底部跟随，不同时恢复历史锚点。

同流清空归零但保留暂停/跟随规则；再次追加不擅自恢复。`streamKey` 改变时丢弃旧锚点和内部暂停，按当前 `follow` 初始化；不强制重挂组件、不改父值、不发清理请求。观察器和阅读输入帧均携带流代次，切流/卸载后旧回调不能修正新内容。

## 可访问与组合

正文使用有 `label` 名称、可 Tab 聚焦的 `role="region"`，默认高度 320px（可通过 `viewportHeight` 明确调整）、局部滚动。工具栏位于滚动区外；只有本区域滚动，不调用 `focus` 或滚动外层 Page。状态、时间与级别均有文字；正文没有隐式 live、逐行 alert 或 `role="log"` 的高频播报。任务离散结果由应用的一处稳定 `role="status"` 统一宣布，复制成功由 Toast 反馈。

```tsx
import {LogView, type LogEntry} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

// entries/stream/follow 来自应用；调用方将缓存限制到最近500条。
const entries: readonly LogEntry[] = [
  {id: 'attempt-1-line-1', timestamp: '10:30:00', level: 'info', message: '合成任务开始\n等待结果'},
];
<LogView label="当前任务日志" streamKey="task-a:attempt-1" density="compact"
  entries={entries} follow={follow} onFollowChange={setFollow}
  discardedCount={discardedCount} />;
```

仅图标工具栏组合使用已有公共组件：

```tsx
import {IconButton, LogView, Tooltip, TooltipProvider} from '@mono-ui/core';

<TooltipProvider>
  <LogView label="当前任务日志" streamKey={attemptId} density="compact"
    entries={entries} follow={follow} onFollowChange={setFollow} followControl="icon"
    actions={<Tooltip content="导出完整日志"><IconButton icon="download"
      label="导出日志" size="sm" disabled={exportPending} onClick={exportLogs}/></Tooltip>} />
</TooltipProvider>;
```

## 验证

持续回归为 `tests/e2e/log-view.spec.ts` 的真实 React 夹具；包含真实滚轮/键盘阅读与追加、受控接受/拒绝/延迟、同值恢复、裁剪/过滤/替换/清空锚点、真实分栏拖动和宽度换行、切流/卸载、无效输入、500条和外部 Dialog 焦点。Lab 入口为“组件实验室 → 状态与反馈 → 模拟批处理任务与日志”。执行结果以源码验证记录为准，自动化 DOM/ARIA 不能代表真实读屏器或 Windows 原生验收。
