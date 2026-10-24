# TaskList

受控任务快照列表。公开 `TaskList`、`TaskListProps`、`TaskListItem`、`TaskStatus`、`TaskAction`；不执行任务、不管理执行尝试或复制业务状态。外观沿用共享 Progress、装饰 Spinner、ActionButton、Button 与不播报的 Notice，仍待真实页面确认。

## 接口

`label` 为列表名称；`tasks: readonly TaskListItem[]` 是唯一任务来源；`onAction?(taskId, action)` 只请求操作，`emptyMessage` 默认为“暂无任务”。每条任务必填稳定唯一非空 `id`、`title`、`status`，可选 `description`、`progress: {value: number | null, max?: number}`、`error`、`actions`、`disabled`、`pendingAction: 'cancel' | 'retry' | null`。同名任务可以并存。重试沿用原任务 ID，调用方另外维护尝试身份。

状态为 `queued/running/succeeded/failed/cancelled`，动作为 `cancel/retry/view`。实际入口取状态允许动作与 `actions` 的交集：等待/运行可以取消，失败/取消可以重试，所有状态可查看。没有 `onAction` 则没有操作入口；`actions` 省略则不生成按钮。`disabled` 禁用全部动作；`pendingAction` 禁止取消和重试重复操作，查看仍可用。按钮只请求，不推测 Promise 代表的结果、不清错误、不改变任务或隐式加锁。调用方接受请求时须先同步占用操作身份，再提交 pending；明确拒绝后独立点击可再次请求。

进行中的未知进度使用共享 Progress；有限值、越界值、无效 max 的规则与 Progress 一致。100% 不自动完成；终态仅保留有限的最后进度，未知时显示任务已结束，不播放不确定动画，也不编造 100%。持续错误使用 `Notice announce={false}`。调用方提供一处离散任务结果的状态摘要，普通进度 tick 不播报；列表不设 live region 或整表 busy。

空或重复 ID 时整个身份列表替换为命名的可恢复无效数据说明，并在每次进入无效状态时警告一次；不会修写 ID 或调用业务回调。修正输入后恢复。输入数组和对象不会被修改。

## 焦点

列表采用正常按钮 Tab 顺序，`li tabIndex={-1}` 是稳定命名的程序回退容器，不实现 listbox 或树导航。更新前快照仅在焦点属于本行按钮且按钮将禁用/移除时回到同一行；整行消失且焦点属于行容器或按钮时，按旧顺序选下一条存续任务、再前一条；没有旧任务存续但新列表非空时，回到第一条新任务，列表为空时回到命名空态。提交中已有其他控件获焦则不回收焦点。拒绝保持按钮，进度更新、重排、其他任务变化不移焦；卸载无延迟回焦。整批替换回退自 0.4.1 源码提供，固定 0.4.0 归档保持原有行为。

## 最小消费

```tsx
import {TaskList, type TaskListItem} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const tasks: readonly TaskListItem[] = [
  {id:'batch-a', title:'合成批处理', status:'running',
   progress:{value:35}, actions:['cancel','view']},
];
<TaskList label="批处理任务" tasks={tasks}
  onAction={(id,action) => requestTaskAction(id,action)}/>;
```

业务函数 `requestTaskAction`、请求接受/拒绝、日志查看、异步代次和持久化归调用方。本组件不开放任意 className/style。

## 验证
专项位于 `tests/e2e/task-list.spec.ts` 及其真实 React 夹具，覆盖状态/动作、共享进度、受控请求与焦点失效。Lab 入口为“状态与反馈 → 模拟批处理任务与日志”。自动化浏览器 DOM/键盘/焦点检查不代表原生 WebView2、读屏器或真实中文输入法验收；实际结果见源码验证记录。
