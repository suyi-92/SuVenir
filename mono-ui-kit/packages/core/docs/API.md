# 公共 API 与复用登记

## 基础控件
- Button：普通点击/导航；variant=primary|secondary|ghost|danger，size=sm|md，disabled/loading。
  默认单行，受限宽度下文字省略，icon 固定尺寸；保留 React children 和完整可访问名称，不裁切按钮焦点。完整文案的额外悬停展示可用已有 title 属性；复杂 children 不自动转成字符串，也未增加 Tooltip。
- ActionButton：action=create|save|delete|cancel|confirm|refresh|copy，label 可改变文案，onClick/type/form 由调用方提供。
- IconButton：统一 icon 与 label；必须提供可访问名称。
  显式方形尺寸随 sm/md 与明确请求的 data-density 变化；Button/IconButton loading 保留原内容占位和可访问名称，不改变宽高。data-list-density=compact 仅调整后代列表的行高/边距，不改变控件规格；UI Lab 的“紧凑列表”使用此范围。
- TextField/TextArea/SelectField：统一标签、输入外观、描述与校验显示。
  共用 description/error/required/hideLabel/id，说明与错误同时关联；TextField/TextArea 支持 disabled/readOnly。
  TextField/TextArea 的 autoFocus 同步保留 autofocus 属性；在 Dialog 初次打开与重新打开时均可作为初始焦点。
  SelectField 保留 value/onValueChange/options 调用方式，支持 disabled、placeholder、option.disabled、name/form/autoFocus；空字符串可表示占位或 options 中的真实空值，提交值保留原字符串。
- SearchField：TextField 的受控组合，value/onValueChange。
- Toggle：受控 checked/onCheckedChange。SegmentedControl/TabBar：受控值与选项。
  Toggle 的轨道/圆点使用 --ui-toggle-track/--ui-toggle-thumb 及对应 -checked 语义颜色，按主题映射，不依赖页面 surface 充当关闭态圆点。
- Dialog：open/onOpenChange、title/description、children/footer；与 SelectField 一起内部封装 Radix Primitives（MIT），不包含 Radix Themes。
  两者 portal 到 body，共用浮层层级；菜单 Esc/外侧点击先关菜单并返回触发器，再次操作才关闭弹窗。弹窗仅 body 滚动，保留初始焦点、焦点循环和关闭后焦点返回。
  Tauri CSP 需允许生成的内联样式（Popper 定位及滚动锁）；调试台和 desktop 模板已同步 style-src，script-src 约束不变。
- Badge/Notice/EmptyState：状态、提示与空内容。
- ThemeProvider/useTheme/ThemeToggle：light/dark/system。Text/Stack/Inline/Divider/Panel：基础组合。

## 页面模式
AppShell、Page、PageHeader、Toolbar、DataTable<T>、ItemIdentity、SplitView、DetailHeader、DetailList、SettingRow。
PatternCard 是模板入口的结构缩略图，不是产品截图。CodeBlock/SwatchGrid 用于调试展示。

## 相同功能，唯一实现
保存入口 → ActionButton action="save"；删除入口 → action="delete"；新建 → action="create"。
文案可以“保存设置”“保存记录”，业务函数可以不同，但不能另做控件视觉实现。
导航/一般开关面板等非业务动作 → Button 或已有页面模式。

```tsx
<ActionButton action="save" loading={saving} onClick={savePreferences}/>
<ActionButton action="delete" label="删除文件" onClick={openConfirmation}/>
<DataTable rows={items} columns={columns} getKey={item => item.id}/>
```

完整类型以 src 的 Props 和构建后 dist/*.d.ts 为准。
组件库不执行 savePreferences/openConfirmation 对应业务；只接收回调。
不能用通用 Button 重新拼已登记动作，也不要为每种业务建一个平行 SaveButton。

## 检查边界
AST 检查能发现原生控件、直接 source 导入、共享控件 style/className 覆盖。
它无法证明不同命名的业务动作语义完全相同，也无法判定美丑。仍需审查接口与实际页面。

## 0.1.1 兼容扩展
Button.treatment=control|text；ActionButton.emphasis=default|subtle。
Stack.align=stretch|start|center|end；Panel.surface=card|plain。
Dialog.placement=center|side，仍是同一交互实现。
DataTable.selectedKey/caption；Column.width/hideBelow（medium|small）。
TextField.trailing 为组合用尾部插槽；SearchField.shortcut 可选，清除操作使用共享 IconButton。
公共样式的视觉变化是有意修改；完整测试状态以根 docs/VALIDATION.md 为准。
