# Collapsible

状态：纳入 0.3.0；固定 `0.2.0` 不包含本组件，视觉尚待确认。

## 当前需求
展示可展开的单块高级选项。Radix Collapsible 1.2.1 提供 Disclosure 语义，共享 Button 和图标负责触发器；页面仍负责字段值和表单业务。现有代码展示的原生 details/summary 不需要替换。

共享折叠触发器保留全宽命中区域，悬停和按下保持透明，通过文字与箭头反馈；键盘焦点有独立轮廓。Accordion 的折叠项复用同一规则。

## 接口
公开 `Collapsible`、`CollapsibleProps`：`title:string`、`open:boolean`、`onOpenChange:(open:boolean)=>void`、`children:ReactNode` 必填，可选 `description:string`、`disabled:boolean`。不开放 className/style、默认值、forceMount 或 keepMounted。

```tsx
const [open, setOpen] = useState(false);
const [copies, setCopies] = useState<number | null>(3);
<Collapsible title="高级选项" open={open} onOpenChange={setOpen}
  description="已接受值由表单上层持有。">
  <NumberField label="份数" name="copies" value={copies} onValueChange={setCopies}/>
</Collapsible>
```

只有交互请求才调用 onOpenChange，最终状态由 props 决定；拒绝请求不会提前隐藏、卸载或程序性回焦。disabled 阻止新的用户切换，但保留已经展开的内容；父级仍可更新 open。

## 关闭、字段和焦点

关闭时立即卸载内容子树，可以保留空的关联容器；不等待退出动画。上层持有的已接受值在重新展开时恢复。关闭字段不进入原生 FormData，也不参加 required 校验；上层持有值不等于原生表单保留字段。业务若始终提交高级参数，应从自己持有的值构造 payload，组件不会复制隐藏 input。

NumberField 的正常失焦/Enter 提交规则继续生效，例如先点击外部按钮产生合法 blur，仍会请求提交。父级直接更新 open 收起时，先卸载再回焦，不人为 blur 提交未完成数值草稿；Combobox 未提交查询同样丢弃，已接受选择由上层恢复。不在字段 unmount 触发提交。

触发按钮支持 Enter/Space、type=button、实际 aria-expanded 和始终有效的 aria-controls。正常点击关闭后保留触发器焦点。父级收起时，只在焦点仍在将卸载内容或其中实际 Combobox 所关联的候选 Portal 时回焦；若焦点已在外部控件，则保留新目标。触发器 disabled 时，聚焦当前组件带名称的 group 容器（tabIndex=-1），提供局部可访问回退，不增加 Tab 停靠点。组件卸载不管理应用后续导航焦点。

本组件没有 Tab 陷阱、全局键盘监听或 Esc 收起；内部浮层继续处理自己的 Esc。Combobox 候选 Portal 和监听随内容一起卸载，重新展开不保留查询或旧列表。不提供任意第三方 Portal 的全局归属系统。

## 验证
Lab：组件实验室 → 排列与分组 → 高级选项。维护中的公共契约夹具为 `tests/visual-fixtures/folding.*`，浏览器回归为 `tests/e2e/folding-contract.spec.ts`；实际执行结果见工程 VALIDATION.md。官方基础参考：[Radix Collapsible](https://www.radix-ui.com/primitives/docs/components/collapsible)、[WAI-ARIA Disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/)。
