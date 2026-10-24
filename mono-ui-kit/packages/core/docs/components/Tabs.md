# Tabs

水平内容标签页，视觉仍待真实页面确认。基于 Radix Tabs，触发器复用共享 Button。现有 TabBar 继续用于普通页面导航与筛选，保留其换行与逐项 Tab 行为。

选中内容使用文字与细底线，触发器保持透明；悬停、按下与键盘焦点分开表达，保留清晰焦点轮廓。横向标签条共用公共滚动区行为。

## 接口与身份

从 `@mono-ui/core` 导入 `Tabs`、`TabsProps` 和 `TabsItem`，并加载公开 CSS。

```tsx
const [value,setValue]=useState<string|null>('parameters');
<Tabs label="导出内容" value={value} onValueChange={setValue} items={[
 {value:'parameters',label:'参数',content:<Parameters/>},
 {value:'preview',label:'预览',content:<Preview/>},
 {value:'description',label:'说明',content:'预览读取调用方已接受的参数。'},
 {value:'later',label:'稍后提供',disabled:true,content:'父级可明确显示这个面板。'},
]}/>
```

`label:string`、受控 `value:string|null`、`onValueChange:(value:string|null)=>void`、`items:readonly TabsItem[]` 必填。条目为 `{value:string,label:string,content:ReactNode,disabled?:boolean}`。没有任意 className/style、垂直模式、关闭/排序、keepMounted 或底层事件透传。

非空唯一 value 是稳定身份，label 可以相同。空、缺失、重复身份的全部歧义项被排除，并显示诊断；不用数组下标补身份。重排不会改变活动身份。`null`、失效父值或空集合不显示活动内容，不自动选择首项、不发挂载纠正请求。正常初始项由调用方指定。

disabled 只阻止用户激活及标签导航；只要父 value 对应有效条目，该面板仍显示，内部字段继续可用，全部标签禁用也适用。标签被禁用/移除而仍持有焦点时，只将焦点移到当前可用标签、首个可用标签或有名称的局部根容器，不请求激活。

## 键盘、受控与布局

固定水平、手动激活。左右键/Home/End 仅移动标签焦点，跳过 disabled 并循环；上下键保留浏览器行为。Enter、Space 或完成的主按钮点击才请求切换，悬停、焦点与 rerender 不切换；请求当前活动项不重复回调。触发器 type=button，不提交外层 form。Tab/Shift+Tab 进入和离开一个游标式标签组，纯文字面板有 tabIndex=0 入口，含可聚焦控件的面板直接进入字段；没有焦点陷阱。

tablist 用 label 命名；tab 的 selected/controls、tabpanel 的 labelledby 与实际父值一致，DOM 关联编码身份，支持含空格的原始 value。父级拒绝时保留旧子树与校验状态，新标签的正常焦点保留，不提前显示新面板。面板通过局部子树观察同步自身焦点入口，即使子组件独立增删或禁用最后一个控件，也能在纯文字与字段顺序之间更新；卸载时观察一同清理。

标签条在局部横向滚动，长中文或连续英文标签省略显示但保留完整可访问名称；键盘聚焦项自动进入可视范围。面板文本换行，不改变 TabBar 或造成整页横向滚动。选中状态与焦点环分别表达状态。

## 卸载、表单与焦点

非活动面板只保留空的关联容器，内容立即卸载；字段、局部查询及实际 Combobox 候选 Portal 一同清理。已接受值由调用方放在面板外持有，返回时恢复；组件不复制隐藏字段。原生 FormData/required 只处理当前挂载字段，业务要提交各页值时自行构造 payload。

用户真实点击先使 NumberField 正常 blur 时，沿用其提交规则；不移动焦点的父程序切换先卸载再回焦，丢弃未提交草稿。复用第五轮私有 snapshot 焦点边界，不增加全局监听。仅焦点仍属于被卸载内容或其实际关联 Combobox Portal 时，清理后回新活动可用标签或局部后备；已在外部或新面板 autofocus 的焦点保留。切换拒绝时不清理查询或草稿。

## 验证
Lab 入口：组件实验室 → 排列与分组 → 内容标签页。模拟参数与已接受值仅留在 Lab，不写真实偏好或记录。

正式回归：`tests/e2e/tabs-contract.spec.ts` 和 `tests/visual-fixtures/tabs.html`，涵盖真实 React/Radix 的键盘/受控、身份/禁用、内容卸载、FormData/requestSubmit、草稿/Portal/回焦及明暗窄布局。执行结果以源码验证记录为准。
