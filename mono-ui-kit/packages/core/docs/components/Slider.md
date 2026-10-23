# Slider

0.3.0 交付能力；既有 `0.2.0` 固定归档不包含此组件。首版仅水平、单值、单拇指，使用原生 `input type="range"`，无新增交互依赖；Field 和设计参数与 NumberField 一致。

## 接口

从 `@mono-ui/core` 导入 `Slider`、`SliderProps` 并加载公开样式。必填 `label: string`、`value: number`、`onValueChange(value: number): void`。可选 `onValueCommit(value: number): void`、`min=0/max=100/step=1`、`unit: string`、`description/error/hideLabel/id/aria-describedby`、`disabled/name/form`。始终显示当前数值及可选单位；unit 仅参与展示与可访问值说明，不换算数值。

只接受有效 number，与可空 NumberField 的映射由调用方负责，参见 [NumberField](NumberField.md) 的受控组合。空值时显示“未设置”并禁用滑块是示例策略；渲染不把 null 转成 0 通知父组件。

## 变化与完成

`onValueChange` 只请求新数值，父组件持有唯一已提交值。原生指针拖动过程中按实际变动请求；父组件拒绝时拇指、文字、表单值继续显示 props，组件不长期保留另一个拖动值。

`onValueCommit` 表示本次交互完成，适合调用方安排较昂贵的工作，不是第二次数值保存。只有父组件接受、且最终值不同于本次起点时才调用一次；拒绝、无变化、到达边界或回到起点不会调用。

| 操作 | 变化与完成规则 |
| --- | --- |
| 指针拖动 | 变化时请求 onValueChange；对应 pointerup 完成一次，释放到控件外仍有效。 |
| 指针仍按下时调整键盘 | 方向键、Home/End、PageUp/PageDown 的变化并入当前指针操作；释放这些键不单独完成，继续拖动仍属于同一次操作，最终 pointerup 至多完成一次。 |
| 方向键 | 右/上增加一个 step，左/下减少；连续按住可多次变化，启动该次键盘操作的键释放时完成一次。 |
| Home/End | 跳到最小/最大有效格点，keyup 完成。 |
| PageUp/PageDown | 增减 10 个 step，范围内归一化，keyup 完成。 |
| 失焦 | 若仍有活动操作，完成一次；之后的 keyup/pointerup 不重复完成。普通聚焦/失焦没有提交。 |
| pointercancel、活动操作中的 Escape、窗口失焦 | 取消本次完成回调，不回滚父组件已经接受的变化；活动 Esc 不继续关闭外层弹窗。 |
| 外部 value 改变、范围/步长改变、禁用、卸载 | 取消活动操作，不把旧操作的 pointerup/keyup 当成完成；仍按下的旧指针保留对应结束监听，卸载时清理全部监听；外部更新不发变化请求。 |
| 辅助技术发出的独立原生 change | 请求变化，父组件接受后作为单次操作完成。 |

“外部 value 改变”指非本次请求的 props 更新；本次请求的同步回传是正常接受。异步接受可以更新展示，但不会追认已经取消/结束的操作；需要异步业务确认时由调用方管理自己的工作队列。

指针身份独立于完成回调：取消、失焦完成或暂时禁用不会把仍按下的旧指针输入当成新的辅助输入。组件保留该指针的结束监听，在对应 pointerup/pointercancel 后恢复独立输入；卸载清理监听。取消后的闲置 Esc 可正常交给外层浮层，不必等旧指针释放。

## 数值边界和表单

与 NumberField 共用十进制格点、最近值平局向较大值、有效范围及有限 number 的规则，详见 [NumberField 数值规则](NumberField.md)。max 不对齐时原生 range 的 max 和可访问上界采用最高有效格点，保证 End 与精确输入一致。

非法 min/max/step 禁用并显示配置错误；非有限 value 禁用，值说明显示“未设置”，原生 input 只保留有限占位值且不发纠正请求。min=max 或 step 大于范围导致只有一个有效格点时，显示该固定值并禁用调整。有限但越界/不对齐的 props 按规则展示，不回写父组件。

name 提交一次归一化后的受控数值；disabled、无效范围、非有限值或无 name 不提交。单格点但未显式 disabled 的合法固定值仍参与表单。form 支持表单外关联；reset 请求挂载时初值（按当前范围归一化），不调用 onValueCommit，父组件拒绝则保持当前值，preventDefault 的 reset 不产生请求。

## 可访问性与外观

参照 [WAI-ARIA Slider](https://www.w3.org/WAI/ARIA/apg/patterns/slider/)：真实原生滑块提供范围及当前值，标签、description/error 与输入关联；水平从左到右，单位随 aria-valuetext 读取。Keyboard focus 使用公共焦点参数，禁用态及 forced-colors 有明确外观。长标签/说明/单位允许换行，轨道可缩短，不加入页面皮肤、装饰渐变或额外浮层。

## 验证位置

共享规则见 `tests/number-rules.test.mjs`；真实键盘、指针、取消、外部更新、禁用与卸载回归见 `tests/e2e/numeric-controls.spec.ts`；混合输入的物理指针生命周期、取消后继续移动、临时禁用、回到起点和失焦见 `tests/e2e/slider-review.spec.ts`。真实测试 tgz 消费包含公开类型、CSS、NumberField 组合与拒绝/完成回调检查。实际执行与 Windows 原生限制以工程 `docs/VALIDATION.md` 为准。
