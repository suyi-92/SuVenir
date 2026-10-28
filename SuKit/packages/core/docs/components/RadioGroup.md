# RadioGroup

状态：已纳入内部固定版本 0.2.0，视觉待用户确认。类型与完整契约见 [公共 API](../API.md)。

## 当前需求
纵向表单选项需要单选组、独立选项标签和键盘选择，现有 Toggle/SegmentedControl 不承担该语义。本组件封装 Radix RadioGroup，只提供首批需要的纵向外观，复用 core 的字段参数。

## 接口
`RadioGroupProps` 必须包含 label、受控 value/onValueChange 与 options；`RadioOption` 包含 value/label 及可选 description/disabled。组可传 description/error/disabled/name/form/required/id。
组标题通过 aria-labelledby 关联 radiogroup，不使用指向整个 div 的 htmlFor；每项拥有自己的可点击 label 与说明。未匹配的 value 表示未选；required 要求选中可用项。原生校验与提交细节见公共 API；业务校验和保存留在调用方。

```tsx
<RadioGroup label="示例展示方式" value={mode} onValueChange={setMode}
  name="display" required description="只用于实验室，不保存业务设置。"
  options={[
    {value: 'summary', label: '只显示摘要', description: '快速查看内容。'},
    {value: 'detail', label: '显示完整名称与说明'},
    {value: 'locked', label: '暂不可用', disabled: true},
  ]} />
```

## 验证
UI Lab → 组件实验室 → 选择与切换包含参数、长中文、选项说明、单项/整组禁用与调用代码；下一组设置式示例将 RadioGroup 与 TextField、说明、错误和提交按钮组合，不保存真实设置。正式回归在 `tests/e2e/selection-controls.spec.ts` 和 `selection-appearance.spec.ts`；实际执行见工程 `docs/VALIDATION.md`。
