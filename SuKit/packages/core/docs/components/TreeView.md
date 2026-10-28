# TreeView

状态：第八轮新增，纳入内部固定 `0.4.0`，视觉仍为草案；旧固定 `0.3.0` 不包含此组件，原字节保留。

## 用途与接口

内存树的受控展开与受控单选。公开 `TreeView`、`TreeViewProps`、`TreeViewNode`，只接受文字标签；路径、预览内容、业务动作和持久化留在调用方。首版不提供多选、复选级联、拖拽、重命名、异步文件系统或任意交互节点插槽。

```tsx
import {useState} from 'react';
import {TreeView, type TreeViewNode} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const nodes: readonly TreeViewNode[] = [
  {id:'assets',label:'资源',selectable:false,children:[
    {id:'report',label:'报告'},
  ]},
];
function Example() {
  const [expandedIds,setExpandedIds]=useState<readonly string[]>(['assets']);
  const [selectedId,setSelectedId]=useState<string|null>(null);
  // 只有更新这两个值才接受请求。
  return <TreeView label="资源目录" nodes={nodes}
    expandedIds={expandedIds} onExpandedChange={setExpandedIds}
    selectedId={selectedId} onSelectedChange={setSelectedId}
    emptyMessage="暂无资源"/>;
}
```

`TreeViewNode` 为 `{id:string; label:string; children?:readonly TreeViewNode[]; disabled?:boolean; selectable?:boolean}`。`TreeViewProps` 的 `label/nodes/expandedIds/onExpandedChange/selectedId/onSelectedChange` 必填，`emptyMessage` 可选且默认为“暂无资源”。没有非受控初值、激活回调、通用渲染框架或样式覆盖接口。

整棵树的 ID（包括折叠分支）必须是稳定、唯一的非空字符串；不 trim 或改写 ID，同名标签允许重复，不同实例可复用业务 ID。空 `children` 是叶节点。重复或空 ID 时整树不渲染 treeitem，显示命名的“树数据无效”空态，持续无效期间只诊断一次；数据修复后恢复。不修改任何调用方数组或节点。

## 展开、选择与禁用

展开和选择只由已收到的 props 决定。拒绝或延迟接受请求时，不提前改变结构、图标、选中外观和 ARIA；初始化、外部更新、投影无效值、重排或卸载不发业务回调。展开请求过滤重复、未知和叶节点 ID，收起祖先保留有效后代的展开记忆。

未知或不可选的 `selectedId` 不显示替代选择，不回调清空；折叠隐藏的选中后代仍保留选择，外部改选不自动展开祖先。已选节点后来被禁用仍正常投影。重复激活已选项不再次请求相同值，清空由调用方传入 `null`。

禁用继承祖先。可见禁用项仍可键盘聚焦，但不能请求选择、展开或收起；外部受控值仍有效。`selectable=false` 只作用于自身，不禁用后代，其分支默认激活切换展开，叶节点只聚焦。启用且可选项的行主体、Enter、Space 请求选择，不连带展开；展开图标只请求展开且不另占 Tab。

## 键盘、焦点与名称

采用嵌套 `tree/treeitem/group`、真实 DOM 焦点和唯一 roving Tab 入口。每项名称仅为自身标签，分支才有 `aria-expanded`，不可选项省略 `aria-selected`；禁用项及后代保持正确语义。焦点环与选中背景分别显示。自 0.4.1 起，每两条相邻可见行之间保留 2px 纵向间隔，悬停与选中背景不会贴合；父子、同级及展开子树末行到下一项的边界均只计一次，不叠加嵌套留白。现有缩进、行高、点击范围和键盘行为不变，固定 0.4.0 保持旧外观。

- Up/Down 浏览可见序列，Home/End 到首尾，到边停止，不隐式选择。
- Right 对关闭的启用分支请求展开并原地等待接受；已展开分支进入首个可见子节点，禁用已展开分支也可浏览。
- Left 对已展开启用分支请求收起；关闭分支或叶节点回父项。禁用展开分支不能请求收起。
- Enter/Space 按上述默认动作执行，按住重复不再激活；防止 Space 滚页和隐式表单提交。Escape 交给外层 Dialog。
- 可见标签前缀定位仅移焦点，约 1 秒缓冲、英文忽略大小写、同字符连续输入循环匹配；无匹配保持焦点。Ctrl/Meta/Alt、composition、IME 标记、Dead/Process 忽略；Space 保留激活。失焦、数据替换和卸载清理缓冲/计时。

树内实际焦点独立于选择更新。树外的下次入口按“可见选中项 → 隐藏选中的最近可见祖先 → 首个可见项”决定，不调用 focus、不改选。鼠标直接点击以命中行决定焦点。

更新前树确实拥有焦点，且节点因折叠、删除或换父级的 DOM 移除而失焦时，使用提交前快照保留同 ID；不可见/删除则依次回最近可见祖先（仍存在用当前祖先，删除用旧祖先）、旧序列中之后首个存续项、之前最近存续项。全新替换无旧存续项时到新入口；空树到空态容器。外部控件或新 Dialog 已经获焦时不会抢回，不安排延迟回焦。卸载不回焦。

空树/无效数据使用有名称且关联说明的可聚焦 `group`，不制造假的 treeitem。空态恢复数据时，只有实际焦点仍在该容器才转到新入口。树内部局部滚动；长中文和连续英文在可读最小行宽内换行，过窄时由树自身横向滚动，不撑开页面。键盘移焦只调整树自身的横纵滚动，保证深层行起点与标签进入可见范围，不滚动外层页面或双栏。

## Lab 与验证

“组件实验室 → 排列与分组 → 树形资源浏览”组合 `ResizablePanels` 与只读 `PathField`，预览只由调用方接受的 `selectedId` 得到。分类切换保留展开、选择和分栏比例，临时焦点不跨卸载恢复。

正式回归覆盖键盘/指针、受控拒绝/延迟、无效数据、动态焦点、禁用继承、前缀定位与外围 Dialog；真实源码合成包通过公开入口消费。自动 composition 不代表真实中文输入法、浏览器测试不代表 Windows WebView2/读屏器验收；本轮实际结果见源码仓库验证记录。
