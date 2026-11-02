# Popover

状态：纳入 0.3.0；视觉草案待确认。已有 0.2.0 固定归档不包含此组件。

## 当前需求
点击打开的小型交互面板，可组合字段、复选框、选择器和按钮。内部封装 Radix Popover（MIT），区别于纯说明 Tooltip 和执行动作的 DropdownMenu。数据、列选择、保存与校验规则仍属于调用方。

## 接口
公开 `Popover` / `PopoverProps`：

| 参数 | 约定 |
| --- | --- |
| `trigger: ReactElement` | 必填，单个可透传 ref/事件的共享 Button 或 IconButton；asChild 不增加按钮嵌套，保留原事件/ref，disabled/loading 不响应打开。 |
| `open: boolean` / `onOpenChange(open)` | 必填受控状态及请求回调。调用方拒绝请求时保持原显示，不自动纠正。 |
| `title: string` | 必填的可见标题和 dialog 可访问名称；关闭按钮名称为“关闭”加标题。 |
| `description?: string` | 可见说明，与面板的 aria-describedby 关联。 |
| `children: ReactNode` | 面板内容，直接组合公共控件。 |
| `side?` / `align?` | `top/right/bottom/left`，默认 bottom；`start/center/end`，默认 end。保留窗口边界避让。 |

```tsx
const [open,setOpen]=useState(false);
const [visible,setVisible]=useState(true);
<Popover title="显示列" open={open} onOpenChange={setOpen}
 trigger={<Button>显示列</Button>}>
 <Checkbox label="状态" checked={visible} onCheckedChange={next=>setVisible(next===true)}/>
</Popover>
```

只提供受控模式，不公开任意 className/style、模态切换或整套底层事件配置。首版固定非模态 `modal=false`，使用 dialog 语义并明确 `aria-modal=false`。

## 焦点与关闭

- 打开逐个尝试内容中标记 autofocus 的可用控件，其后尝试普通交互控件；跳过 hidden、visibility:hidden/collapse、inert、disabled 或无布局框的目标。每次 focus 后核对实际 activeElement，失败继续，最终聚焦面板。标题关闭按钮不抢初始焦点。
- Tab / Shift+Tab 按 Radix FocusScope 在面板内循环（包括关闭按钮）；外部指针或程序焦点可离开并请求关闭，不将背景设为 inert、不独立锁滚动。关闭或再次点击触发器即可返回页面键盘顺序。
- Esc、右上关闭或内容内调用 `setOpen(false)` 通常返回可用触发器。外部点击/焦点关闭保留外部目标；不会合成或重放 click。触发器再次点击切换状态，原 onClick 可以 preventDefault 取消默认切换。
- 触发器移除/禁用时，回焦到仍打开的模态 Dialog 内或主内容区首个可用控件；新 Dialog 已接管焦点时保持它的焦点。父 Dialog 一起关闭时由父层负责回焦。外部关闭请求被拒绝后，Popover 保持非模态，外部控件仍可操作；再次进入面板后正常取消/关闭恢复自身回焦规则。
- Select/Menu 打开时先处理其 Esc；数值字段有草稿、Slider 有操作时，第一次 Esc 先取消内部操作，再按才关闭 Popover，更外层 Dialog 继续逐层关闭。共享取消入口在 Radix document 捕获阶段运行。
- Select 存活指针范围同时覆盖实际 Popover 与合法 body/父模态 Dialog，保持计数及退出卸载清理；同一 Popover 的输入、按钮或其他 Select 一次原生点击可正常操作，父 Dialog 遮罩保护仍生效。
- Dialog 遮罩点击先交给打开的 Popover；同一次指针不会关闭父 Dialog 或点击被遮挡的页面。Select/Menu 自己的模态指针行为仍沿用既有实现。
- 条件卸载由 Radix 清理 Portal、FocusScope 和事件；退出动画内容与定位容器不截获指针。
- 所属 Collapsible 收起或 Dialog/ConfirmDialog/Popover 接受关闭时，本库子 Portal 即时失效并释放自身焦点/指针/ARIA/滚动锁，不能在父层退出期继续输入或执行动作。归属沿 React 组合关系传递，只处理自己的后代；父级拒绝关闭/收起不改变交互。受控 Popover 收到关闭请求；若调用方暂留旧 true，父级重新展开不会复活旧面板，需接受 false 后重新打开或新的触发器打开请求。普通保留子树草稿与临时面板开关分别管理，不改业务值。

## 尺寸与主题

面板宽度 320px，受当前可用宽度与视口约束；最大高度取 480px 与可用高度较小值，长内容内部滚动。使用共享表面、边框、阴影、层级与进出场动效；明暗主题布局相同，减少动态效果沿用公共规则。放在窄容器或滚动容器时通过 Portal 定位，使用者无需覆盖内部样式。

## 验证
Lab“提示与浮层”和“所有项目 → 显示列”展示真实组合。正式浏览器契约在 `tests/e2e/popover.spec.ts`，列表组合在 `project-columns.spec.ts`；当前源码隔离测试包的类型、CSS、交互与嵌套验证纳入 `test:package`，没有用旧归档代替。

基础行为参考 [Radix Popover 官方文档](https://www.radix-ui.com/primitives/docs/components/popover)，安装依赖以精确锁定的 1.3.1 为准。浏览器结果不代表 Windows WebView2、输入法或读屏器人工验收。

0.4.12 起，已接受 open=true 时触发按钮持续使用选中背景与边框；外部焦点或父级拒绝关闭不会提前清除。关闭后恢复原有变体，禁用、加载和键盘焦点指示保留。
