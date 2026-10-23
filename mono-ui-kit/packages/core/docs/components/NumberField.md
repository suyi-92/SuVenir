# NumberField

0.3.0 交付能力；既有 `0.2.0` 固定归档不包含此组件。视觉仍等待实际页面确认。

NumberField 是可空、受控的精确数值输入。它使用文本输入保存编辑草稿，以免原生 `type=number` 删除负号或尾随小数点；公共 Field 提供标签、说明与错误，按钮复用 Button。业务校验、存储和昂贵操作由调用方负责。

## 接口与组合

从 `@mono-ui/core` 导入 `NumberField`、`NumberFieldProps`，同时加载公开 `@mono-ui/core/styles.css`。

必填 `label: string`、`value: number | null`、`onValueChange(value: number | null): void`。可选 `min/max/step`、`size: 'sm' | 'md'`（默认 md）、`showStepper`（默认 false）、`description/error/hideLabel/id/required/aria-describedby`、`disabled/readOnly/name/form/placeholder/autoFocus`。不开放任意样式覆盖，不提供格式化货币、地区分隔符或单位换算。

```tsx
const [value, setValue] = useState<number | null>(0.3);
<NumberField label="混合比例" value={value} onValueChange={setValue}
  min={0} max={1} step={0.1} showStepper name="ratio" />
<Slider label="拖动调整比例" value={value ?? 0} onValueChange={setValue}
  min={0} max={1} step={0.1} disabled={value === null}
  description={value === null ? '未设置，请先输入数值。' : undefined} />
```

null 映射由调用方明确决定。示例只给禁用 Slider 一个显示用占位，挂载不提交 0；已提交值应另外显示“未设置”。

## 草稿和提交

| 操作 | 行为 |
| --- | --- |
| 输入、粘贴、选择、光标移动 | 保留原始草稿，允许空串、负号、小数点及临时越界；不逐键格式化，不通知调用方。Home/End 保留文本首尾定位。 |
| 失焦、非输入法组合中的 Enter | 空串/纯空白请求 null；有限十进制数归一化后请求；非法文本恢复受控值并显示“请输入有效数值”错误。Enter 阻止默认表单提交，调用方使用明确的提交按钮，不依赖同一次 Enter 再次提交。 |
| ArrowUp/ArrowDown、加减按钮 | 以有效草稿或当前值为基础先归一化、再增减一个 step，并立即请求；非法草稿回退当前值。越界草稿仍可编辑，朝范围内部的按钮可用，例如 −1..1、step=0.1 时，2.7 减少得到 0.9，−2.7 增加得到 −0.9。空值首次步进落在 min 或 0 附近的有效格点。修饰方向键保持原生行为。 |
| Escape | 有草稿时取消草稿并阻止同一次 Esc 关闭外层弹窗；无草稿时保留外层处理。 |
| 外部 value / min / max / step / disabled / readOnly 改变 | 放弃草稿，显示新的受控值；不触发纠正回调。禁用、只读和卸载不提交未完成编辑。 |

父组件可以接受或拒绝 `onValueChange`；请求结束立刻显示本轮 props 对应的值，不保持未被接受的新值。异步接受时先恢复当前值，随后显示父组件的新值。内置非法文本错误在下一次编辑、成功提交、外部参数变化或 reset 时清除，调用方 `error` 优先显示。

IME 组合期间不解释 Enter/方向键；组合结束只更新草稿，之后明确提交。组合中失焦或外部更新取消未完成草稿，迟到的组合结束不能写回旧值。组件不会拦截剪贴板、文本选择和左右键；数值语法为普通带符号十进制（也接受科学记数法），不接受 `NaN`、`Infinity`、十六进制、分组逗号或局部数字前缀。

## 与 Slider 相同的数值规则

step 默认 1，必须有限且大于 0；min/max 可省略，但指定时必须有限且 min ≤ max。非法组合显示说明并禁用，不抛出异常或自动回写。min=max 是合法固定值。非有限受控 value 按空值显示；仅由用户下一次合法操作请求有限值。

格点以 min（没有 min 时为 0）为锚；选择最近的格点，正负半步均向较大的值取整，然后限制在范围内的有效格点。max 不对齐时最高值为其下方最近格点：`min=0,max=1,step=0.3` 的最高值是 0.9，0.45 提交为 0.6。受控有限值同样按规则显示和提交表单，但不会在挂载或渲染中请求父组件修改它。

两组件共享内部纯数值模块，按 JS 数值的十进制表示用整数运算定位格点，连续 0.1 步进显示 0.3，不显示常见的二进制尾差；返回值仍是 JavaScript number。超出 number 可表达精度的极小变化可能仍得到原数，不产生无意义回调；不承诺任意精度业务计算。

## 语义与表单

参照 [WAI-ARIA Spinbutton](https://www.w3.org/WAI/ARIA/apg/patterns/spinbutton/)：可访问名称、范围、有限当前草稿数值、说明与错误均关联到真实输入。非法/越界/不对齐草稿设置 aria-invalid，但不阻断编辑；空或非法草稿没有 aria-valuenow，分别提供“未设置”/“正在编辑”的值说明。为保留文本编辑，Home/End 在此组件中执行光标首尾定位，没有覆盖为 APG 描述的范围跳转；ArrowUp/Down 提供无指针步进。

name 通过单个隐藏输入提交**受控已提交值**，不提交草稿；null 提交空字符串，未指定 name 不提交。disabled 或无效范围不参与 FormData，readOnly 正常提交但不允许编辑、步进或 reset 请求。required 通过可见输入的自定义约束校验检查已提交值，同时提供 aria-required；不让原生 required 再按文本草稿判空。已提交值有效时，空草稿或非法草稿下的 `form.requestSubmit()` 均提交已提交值；已提交 null 时阻止原生提交并聚焦可见输入。只读和禁用不参与必填校验。form 支持表单外关联。普通点击提交会先失焦，因而仍遵循上表的草稿提交边界。

`form.reset()` 在完整事件结束后清除草稿，并通过 onValueChange 请求挂载时的初值（按当前范围归一化）；父组件拒绝时保持当前 props，阻止默认 reset 的表单不触发请求。排队期间外部值或配置改变会使旧 reset 请求失效；卸载时清除任务。reset 不执行表单提交。

## 验证位置

`tests/number-rules.test.mjs` 检查共享数值规则；`tests/e2e/numeric-controls.spec.ts` 验证真实输入、剪贴板、键盘、IME 事件、受控拒绝、表单和布局；`tests/e2e/numberfield-review.spec.ts` 检查越界草稿的双向按钮/键盘步进、已提交值必填校验与真实 `requestSubmit()`。`test:package` 安装当前源码生成的隔离测试包后验证公开入口、类型、样式与受控组合。UI Lab 的组件实验室 → 输入与搜索 → 数值参数设置展示实际组合。实际执行结果以工程 `docs/VALIDATION.md` 为准；浏览器 IME 事件回归不等同于 Windows 实际输入法验收。
