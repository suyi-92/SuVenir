# Checkbox

状态：已纳入内部固定版本 0.2.0，视觉待用户确认。类型与完整契约见 [公共 API](../API.md)。

## 当前需求
在表单与 DataTable 中表达独立勾选和半选。Toggle 的 switch 语义、SegmentedControl 的按压按钮语义不适用；本组件封装 Radix Checkbox，沿用 core 的文字、边框、焦点和错误参数。

## 接口
`CheckboxProps` 必须包含 label、checked 和 onCheckedChange，checked 使用公开的 `CheckboxState = boolean | 'indeterminate'`。hideLabel 只隐藏可见标签，保留关联；description/error/required/name/value/form 按需传入。0.4.13 新增可选 `descriptionLayout?: 'below' | 'inline'`，默认 below 保持；inline 让说明在标签右侧使用可用宽度，空间不足自然换行，不强制不换行或裁剪文字；说明和错误的 ID/aria-describedby 关联、标签点击及原状态合同不变。组件不推断半选所代表的记录、不读写存储、不接受 className/style 覆盖。

```tsx
const [checked, setChecked] = useState<CheckboxState>(false);
<Checkbox label="包含说明" checked={checked} onCheckedChange={setChecked}
  name="includeDescription" value="yes" description="仅用于此示例。" />
```

## 验证
UI Lab → 组件实验室 → 选择与切换包含参数、未选/选中/半选、错误、三种禁用状态与调用代码；所有项目列表实际复用同一组件。正式回归在 `tests/e2e/selection-controls.spec.ts`、`selection-appearance.spec.ts` 和 `table-checking.spec.ts`，实际结果见工程 `docs/VALIDATION.md`。
