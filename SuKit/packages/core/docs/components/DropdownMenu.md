# DropdownMenu

状态：首版普通动作菜单；外观沿用共享参数，尚未获用户审美确认。

## 当前需求
执行查看、复制、删除等动作，与 SelectField 的选值行为分开。内部使用 Radix DropdownMenu；菜单项本身承担 menuitem 语义，不嵌 Button/ActionButton。

## 接口
`DropdownMenuProps`：`trigger: ReactElement`、`items: readonly DropdownMenuItem[]` 必填；可选 `side`（默认 bottom）、`align`（默认 end）、受控 `open/onOpenChange`、`tooltip`。触发器采用已有 Button/IconButton，支持 ref 与事件；图标触发器须有独立 label。传 tooltip 时应用根需要 TooltipProvider。

每项使用唯一 `id`：

- 普通动作：`{id,label,icon?,danger?,disabled?,onSelect}`。
- 语义动作：`{id,action: ActionKind,label?,disabled?,onSelect}`，图标与危险色由唯一 actionRegistry 取得，不另传 icon/danger。label 只在需要具体对象时覆盖，例如“复制项目名称”。
- 分隔线：`{id,type:'separator'}`。

```tsx
<DropdownMenu trigger={<IconButton label="更多操作" icon="more"/>}
  tooltip="查看、复制名称或删除" items={[
    {id:'view',label:'查看详情',icon:'arrow',onSelect:openDetails},
    {id:'copy',action:'copy',label:'复制项目名称',onSelect:copyName},
    {id:'line',type:'separator'},
    {id:'delete',action:'delete',onSelect:openDeleteConfirmation},
  ]}/>
```

默认模态菜单，方向键循环并跳过禁用项，Home/End 定位，文字查找、Enter/Space 执行，Esc 关闭并返回触发器。选择后菜单关闭；onSelect 在原选择事件中直接调用，不伪造或重放 click。回调负责业务、异步错误与确认流程，库不写剪贴板、不删除记录、不提供 Toast。

菜单动作同步打开共享 Dialog 时，菜单关闭不抢走新弹窗焦点；Dialog 记录菜单的触发器而非即将卸载的菜单项作为返回位置。触发器已卸载/禁用时，优先在存活的外层 Dialog 内返回，否则在主内容区选择可用控件。Tooltip 共享触发器的返回焦点不会重新打开提示；后续悬停/键盘访问继续可用。使用 Radix 默认指针锁和卸载机制，没有复制 Select 特例或全局指针补丁。

当前 Unreleased 源码将上述焦点交接覆盖到 `Dialog modal={false}`：新工具窗实际拥有焦点时，菜单退出或同时卸载不会将焦点移回背景，输入与 Escape 可继续使用；普通菜单关闭和模态回焦边界保持。固定 0.4.16 归档尚不含这项修复。

`DropdownMenuItem` 现在是共享公开类型 `MenuItem` 的兼容别名，与 [ContextMenu](ContextMenu.md) 共用项类型、actionRegistry 映射和视觉规则；各自保留触发与焦点机制。当前不包含子菜单、多选/单选菜单、命令面板；不以菜单代替必需的直接入口。

## 验证
UI Lab → 所有项目：名称直接查看，更多菜单调用详情、剪贴板和现有删除确认。复制反馈等待写入成功；失败使用 Notice，未保存警告保持可见。组件实验室 → 提示与浮层：标准/图标/禁用触发器、图标/无图标/长中文/禁用/危险项、分隔线、Dialog 内菜单与代码。

`action-overlays.spec.ts`、`project-actions.spec.ts` 覆盖键盘、单次回调、焦点衔接、嵌套 Esc/背景保护、卸载、边缘和明暗主题。`dropdown-focus.spec.ts` 检查键盘卸载后的实际回焦与继续 Tab、存活外层 Dialog、新 Dialog 和父 Dialog 关闭。原 Select/Dialog 与选择控件测试保留，现有 tgz 消费检查涵盖四个新组件。实际执行见工程 docs/VALIDATION.md。

展开期间实际触发器保留选中背景与边框，直到调用方接受关闭；移入菜单、键盘焦点和拒绝关闭不撤销该状态。原有 primary/danger 语义、禁用/加载、焦点指示保持，关闭后恢复原变体。

0.4.13 区分返回焦点的输入来源：鼠标选项或点击空白关闭后仍按原机制返回触发器，但不继承菜单的键盘焦点边框；下一次键盘操作立即恢复焦点指示。Escape/键盘选项继续显示焦点指示，展开选中状态与几何不变。
