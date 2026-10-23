# Accordion

状态：纳入 0.3.0；固定 `0.2.0` 不包含本组件，视觉尚待确认。

## 当前需求
展示垂直分组说明，仅单项展开且允许全部收起。Radix Accordion 1.3.1 提供标题和方向键语义，共享 Button 负责触发器；不替换主导航、TabBar 或现有代码展示的 details/summary。

## 接口
公开 `Accordion`、`AccordionProps`、`AccordionItem`。必填 `value:string|null`、`onValueChange:(value:string|null)=>void`、`items:readonly AccordionItem[]`，条目为 `{id:string,title:string,content:ReactNode,disabled?:boolean}`。`headingLevel?:2|3|4|5|6` 默认 3（运行时异常值也回退 3）。不开放 multiple、orientation、className/style、keepMounted 或 forceMount。

```tsx
const [value, setValue] = useState<string | null>(null);
<Accordion value={value} onValueChange={setValue} headingLevel={3} items={[
  {id:'form', title:'参数提交规则', content:<p>关闭字段不参加原生表单。</p>},
  {id:'scope', title:'使用边界', content:<p>保存和业务校验由应用处理。</p>},
]}/>
```

打开另一项请求其 ID，关闭当前项请求 null。最终展开由 props 决定，拒绝请求保留原内容。ID 必须稳定、非空且唯一（纯空白视为空）；空、缺失、重复 ID 的所有歧义项排除，显示可见诊断，不按下标认身份。未知父 value 显示全收起，不挂载纠正回调或自动选首项；重新出现相同 ID 后仍由父 value 决定。

条目 disabled 阻止用户切换及方向导航进入，但保留当前父值对应的已展开内容；父级仍可打开或关闭它。heading 内只有对应触发按钮，无嵌套 button 或其他交互控件；内容不额外堆叠 region landmark。

## 关闭、表单与键盘

关闭时立即卸载子树，上层保存已接受字段值，FormData、required、NumberField 草稿和 Combobox 查询规则与 [Collapsible](Collapsible.md) 相同。父级收起、切到另一项或有效项变未知值时，在 DOM 删除前判断焦点归属，再在卸载后恢复有效旧触发器；旧触发器 disabled 则聚焦对应局部 group，旧项被移除则退回存活的 Accordion 根容器（tabIndex=-1）。新标题、外部字段或其他 autofocus 已获焦点时不抢回。没有页面级 Esc 或 Tab 陷阱。

Enter/Space 请求开关。ArrowUp/ArrowDown、Home/End 在可用标题间移动焦点并跳过 disabled，首尾循环；导航只移动焦点，不自动展开。Tab/Shift+Tab 保留正常顺序，包括各个可用标题和展开内容。标题/内容 ID、aria-controls、aria-expanded 和 aria-labelledby 随受控实际状态关联；关闭字段不可 Tab 到达或当作可见内容访问。

## 验证
Lab：组件实验室 → 排列与分组 → 分组说明。公共契约夹具和回归为 `tests/visual-fixtures/folding.*`、`tests/e2e/folding-contract.spec.ts`；实际执行见工程 VALIDATION.md。官方基础参考：[Radix Accordion](https://www.radix-ui.com/primitives/docs/components/accordion)、[WAI-ARIA Accordion](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/)。
