# Progress

基于 Radix Progress 的受控进度显示；不启动任务、读写文件或管理业务存储。

## 接口

`ProgressProps`：`label: string` 必填（可见标题及 progressbar 可访问名称）；可选 `value?: number | null`、`max?: number`（默认 100）、`description?: string`（可见说明，通过 aria-describedby 关联）。无 onChange，不保存自己的进度。

| 输入 | 显示与可访问值 |
| --- | --- |
| 有限 value，max 有限且大于 0 | value 限制在 `[0,max]`；显示四舍五入的百分比，aria-valuenow 为限制后的实际值。 |
| 0 / value 等于或超过 max | 0% / 100%；达到 max 时 Radix 状态为 complete。 |
| 负数 / 超过 max | 分别限制为 0 / max。 |
| value 省略、null、NaN、正负 Infinity | 不确定状态；显示“进度未知”，不提供 aria-valuenow，不虚构百分比。 |
| max 为 0、负数、NaN 或正负 Infinity | 使用 100，再按以上规则处理 value。 |

```tsx
<Progress label="准备内容" value={null} description="尚未获得可计算的总量。" />
<Progress label="正在转换" description="转换器尚未提供完成量与总量。" />
<Progress label="处理进度" value={completed} max={total} />
```

确定值通过位移显示，不确定状态使用移动条；减少动态效果时停止移动与过渡。没有可计算总量的转换可省略 value 或传 null，不能根据经过时间估造百分比。进度条自身不是 live region，不逐点打断播报。完成、失败、取消等文字由调用方使用 Text/Notice 与操作按钮组合；任务结束后移除等待条，TaskList 已按终态执行此规则。同一结果使用 Toast 播报时，对应 Notice 设 `announce={false}`。

## 归属与检查

UI Lab → 状态与反馈展示受控输入、未知、0 和完成状态，以及没有真实文件操作的模拟任务。任务定时器和失效代次仅在 UI Lab；core 不感知任务含义。`feedback.spec.ts` 在真实 DOM 检查边界、ARIA 和减少动态效果，`simulated-task.spec.ts` 检查组合的取消/重启/失败/离页；真实包消费同时使用 Progress/ProgressProps。实际结果见工程 docs/VALIDATION.md。
