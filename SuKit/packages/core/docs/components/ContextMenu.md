# ContextMenu

状态：首版右键动作菜单，视觉沿用普通菜单，尚未获用户审美确认。

## 当前需求
项目行既保留名称直接查看和更多按钮，也能右键执行相同的单行操作。内部使用 Radix ContextMenu；不扩展成通用浮层系统，不增加子菜单、勾选项、命令面板或全局快捷键。

## 接口
`ContextMenuProps`：`trigger: ReactElement`、`label: string`、`items: readonly ContextMenuItem[]` 必填；可选 `disabled`（默认 false）、`onOpenChange(open)`。label 是菜单的可访问名称。trigger 是支持 ref/事件的单个真实元素，通过 asChild 组合，不额外创建 span/div；默认 tabIndex=0，调用方可以明确提供其他 tabIndex。禁用/loading 的按钮触发器同样不能打开菜单。

`MenuItem` 是与 DropdownMenu 共享的公开项描述，`ContextMenuItem` / `DropdownMenuItem` 保留各自名称：

- `{id,label,icon?,danger?,disabled?,onSelect}`：普通动作。
- `{id,action: ActionKind,label?,disabled?,onSelect}`：从 actionRegistry 取得默认标签、图标、危险状态。
- `{id,type:'separator'}`：分隔线。

每项有唯一 id；业务动作在原选择事件直接执行一次，然后关闭菜单。异步剪贴板、反馈、详情和删除确认由页面负责，不在菜单项中嵌 Button/ActionButton。

```tsx
const items: MenuItem[] = [
  {id:'view',label:'查看详情',icon:'arrow',onSelect:openDetails},
  {id:'copy',action:'copy',label:'复制项目名称',onSelect:copyName},
  {id:'line',type:'separator'},
  {id:'delete',action:'delete',label:'删除项目',onSelect:openDeleteConfirmation},
];
<DropdownMenu trigger={<IconButton label="更多操作" icon="more"/>} items={items}/>
<ContextMenu label="此项目的操作" items={items}
  trigger={<div>右键或聚焦后按 Shift+F10 / 菜单键</div>}/>

// DataTable 已创建合法 tr/td，菜单的 asChild 不产生表格内包裹元素。
<DataTable rows={projects} columns={columns} getKey={row => row.id}
  renderRow={(row,element) => (
    <ContextMenu trigger={element} label={`项目操作：${row.name}`}
      items={actions.get(row.id)!}/>
  )}/>
```

鼠标右键在原生 contextmenu 坐标打开；聚焦区域或其按钮后，浏览器原生 Shift+F10 / 菜单键提供键盘入口。方向键循环、跳过禁用、Home/End、文字查找、Enter/Space、Esc 及边缘避让由 Radix 管理。区域内 input/textarea/select/contenteditable 保留原生编辑菜单，区域外不受影响；不全局禁用 contextmenu，不合成或重放 click。

菜单 Esc 或普通动作结束回到具体触发区域，右键不会靠之前偶然聚焦的其他行推测返回位置。共享 Dialog 会捕获该触发区域，菜单关闭不抢新弹窗焦点；关闭弹窗返回原行。目标卸载/删除/禁用后先在存活的外层弹窗中寻找可用控件，否则回到 main 内可用控件（无 main 的独立页面使用 body 内控件）。区域所在 Dialog 也关闭时，由 Dialog 返回其原入口。使用 Radix 自身锁定及卸载清理，不复制 Select 指针特例或全局解锁补丁。

消费根加载 `@mono-ui/core/styles.css`，主题入口沿用 ThemeProvider。两种菜单共享项类型、语义映射和样式，分别保留自身 Trigger/Content、打开方式及焦点管理。

## 验证
UI Lab → 所有项目：每行生成一份动作配置，供更多/右键菜单共同使用；右键不修改 checkedKeys、不直接打开详情、不扩大到批量操作。组件实验室 → 提示与浮层：禁用区域、长中文、图标/禁用/危险/分隔项、原生输入、调用方式，以及 Dialog 内右键菜单打开内层详情。

`context-menu.spec.ts` 验证原生键盘入口、单次动作、禁用、取消、Dialog 层级、目标移除、锁清理、输入原生操作和最小窗口四角；`project-context-menu.spec.ts` 验证完整应用明暗、同配置、勾选独立、单行删除、复制等待/失败、合法表格与实验室。真实物理 tgz 消费检查包含公开类型、CSS、Portal、键盘和 Dialog 焦点交接。实际执行结果见工程 docs/VALIDATION.md；浏览器检查与 Windows 原生验收分别记录。
