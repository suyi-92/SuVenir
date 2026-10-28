> 历史审计：仅针对 2026-10-20 上传包；问题是否仍存在应核对当前源码和 [实际验证](../VALIDATION.md)。原 CSS 复现、源码摘录与任务副本已进入外部恢复备份，见 [FILES.md](../FILES.md)。

# Mono UI：源码审计与修改建议

## 范围与结论

审计对象：用户上传的 `mono-ui-kit-source-20261020.zip`。没有把此前未交付的“修订工程”当成已完成版本。

本轮实际执行：解压原包；阅读核心组件、样式、布局、调试台、检查脚本与 E2E 测试；查看包内 first-pass 截图；用包内未经修改的 tokens.css/styles.css 在独立 Chromium 页面复核 CSS 状态。

未执行：安装并运行完整 React 工程；完整 E2E；Windows/Tauri/WebView2 测试；完成整个组件库修复。

**结论：存在可复现的控件缺陷、缺失的状态设计和不理想的页面组合。继续强化“必须复用”无法自动修正共享实现中的问题。应该保留现有项目结构，先修公共控件，再调整页面。**

行号以原始包为准。其 styles.css 只有 16 行，但许多规则被压在同一行；以下同时列出选择器，避免行号难以检索。

## 1. 主按钮 hover 实际变成低对比（已独立浏览器复现）

位置：`packages/core/src/styles.css:3`。

通用 `.ui-button:hover:not(:disabled)` 设置 `background:var(--ui-hover)`；它比默认 primary 变体规则优先级高。primary 自己的 hover 只写了 opacity，没有恢复背景。

测量：

| 主题 | 默认背景 / 文字 | hover 背景 / 文字 |
|---|---|---|
| light | #202126 / #ffffff | #f0f0f2 / #ffffff |
| dark | #ededf0 / #19191c | #26262c / #19191c |

修改：用变体自己的 default/hover/pressed 前景背景参数；不要由一个通用 hover 背景决定所有按钮。移除 primary 通过整体 opacity 表达 hover 的做法。避免用 !important 堆叠修复。

验收：所有变体在两种主题下默认、悬停、按下、键盘焦点、禁用、加载的文字都清晰；状态改变不影响尺寸。

## 2. 输入框焦点是显式外扩双层边缘（源码与独立浏览器复现）

位置：`styles.css:2,6`；`components.tsx:47-62`。

全局 :focus-visible 是 2px、offset 3px；ui-input:focus 又显式设为 2px、offset 2px。输入框本身仍有 1px 边框。不是浏览器偶发异常，也不是所有 outline 同时叠加，而是输入框规则覆盖全局规则后主动产生外侧分离描边。

修改：为文本输入、文本域、选择触发器建立共同的 field 边框/焦点状态。普通聚焦建议边框增强加贴边柔和 halo，具体颜色与厚度作为待确认视觉草案。错误+聚焦要有明确组合状态。按钮等非文本控件保留清晰键盘焦点。不能简单全局 outline:none；文本框即使用鼠标点击也可能匹配 :focus-visible，不能把它理解成纯键盘开关。forced-colors 下保留系统 outline 回退。

验收：自动聚焦、鼠标聚焦、Tab 聚焦、错误聚焦、只读、禁用、明暗主题都展示实际效果。

## 3. Select 只有原生 select，没有统一的展开层（源码确认）

位置：`components.tsx:60-62`；`styles.css:6` 的 .ui-select。

当前只设置 padding-right/min-width；展开菜单依赖原生控件。接口没有 disabled、error、description、placeholder、option.disabled 等统一支持。

修改：保持 SelectField 作为业务侧唯一入口，内部封装一个无样式交互基础组件。建议小范围采用 Radix Primitives Select，同时评估 Dialog 统一底层；不引入 Radix Themes 整套外观，也不同时混多个行为库。

需要设计的不是只有箭头：trigger、菜单表面、选中标记、hover/highlight、禁用项、滚动区域、空值、最长文本。建议默认 popper 下方对齐，支持边界避让和最大可用高度。菜单通常与触发器等宽，宽度不足时有明确可读策略。样式都来自本库 tokens。

验收：页面筛选器、表单选择器、弹窗中的选择器共同使用同一实现；键盘与鼠标高亮一致；菜单不被裁切；第一次 Esc 关闭菜单并恢复到触发器，再次 Esc 关闭弹窗。上述验收是待执行任务，不是本轮已通过结论。

## 4. 三种表单字段的能力不对称（源码确认）

位置：`components.tsx:47-62`。

TextField 支持 description/error；TextArea 与 SelectField 没有同等封装。ui-input 也没有完整的 hover/disabled/readonly 外观。独立浏览器中 disabled input 的背景、文字、边框和正常输入相同。

修改：增加内部 Field 基础结构，集中处理 label/id、description/error、required、aria-invalid/aria-describedby 和状态样式。三个公开组件按控件语义暴露适用属性，不要求把只读等不适用属性硬塞给每一种控件。帮助说明与错误可各有 ID，不必一个 helpId 相互替换；输入字号、左右内边距、默认高度共用参数。

错误提示区域按表单场景合理预留或布局，避免点击提交时整组控件大幅跳动，不强制每个字段永久占一个空白提示行。

## 5. 图标按钮与加载按钮的几何布局不稳定（源码与独立浏览器复现）

位置：`components.tsx:9-13,26-28`；`styles.css:3`。

普通 IconButton 使用文本按钮横向 padding，仅用 aria-label 和 :has 猜测大小。16px 图标的标准按钮实际为 42x36px。详情区又使用 .ui-detail-heading .ui-button 覆盖 padding，造成上下文差异。

无图标的“继续”按钮在加载时新增 14px spinner 和 8px gap，独立测试变宽 22px；原本有 16px 图标的按钮换成 14px spinner 也可能改变宽度。

修改：IconButton 显式标记 icon-only，规定宽高相等且 padding=0；尺寸通过 sm/md 参数确定，不通过 aria-label 推测形态。loading 和 icon 使用稳定占位，或叠层 spinner 且保留原内容的布局占位，不靠固定中文文案宽度。loading 与 disabled 不应一律变成同样低透明度的灰态。

验收：短文案、长文案、无图标、有图标、纯图标进入 loading 后不跳宽；不同页面相同 IconButton 尺寸一致。

## 6. 弹窗与未来菜单的层级要一起设计（源码风险，未完整运行复现）

位置：`components.tsx:73-92`；`styles.css:9`。

Dialog 使用原生 showModal 并手写 Tab 边界，整个弹窗 overflow:auto。长内容下标题与操作区也会进入同一个滚动区域。没有共享浮层容器或子层关闭模型。

重要：原生 modal dialog 位于浏览器 top layer；把新 Select portal 到 body 后仅增大 z-index，不保证能显示在 modal 之上，也可能不在可交互区域。

修改：Select/Dialog 一起确定浮层归属。优先单一行为基础库内部封装；若继续保留原生 dialog，需要合适的 modal 内 portal container 与避免裁切的滚动结构，不能只改 z-index。弹窗根布局固定，body 单独 overflow:auto、min-height:0，header/footer 独立。保留 autofocus、焦点返回和背景交互限制。

验收：菜单与弹窗嵌套 Esc、点击外侧、选项选择、焦点返回、最小窗口、长表单。不能根据当前普通 Dialog 的 Esc 测试就宣称嵌套菜单已通过。

## 7. Tokens 尚未覆盖状态，数值仍大量散落（源码确认）

位置：`tokens.css:2-36`；`styles.css:3-12`。

现有语义颜色和部分间距是有价值的，但 hover/pressed/disabled/field focus/menu 状态没有完整参数。字号包括 8、9、10、10.5、11、12、13、14、16、18、24、27 等散落数值，按钮/表单/表头常用很小字号。

修改：保留 tokens 的单一来源，增加少量实际需要的 component/state tokens。统一正文、控件、标签、说明、表头、标题的角色映射；不是强制全部 14px，也不是为了“高级”把文字一律缩小。优先在 Windows 中文字体、100/125/150% 缩放查看真实效果。

先把压缩的一行样式格式化为可维护规则，再按 controls/overlays/patterns 等职责分组；首轮可仅格式化原文件，保持 packages/core 公共导出不变。没有必要为这件事拆多个新 package。

## 8. 列表与详情缺少选择状态及稳定布局（源码确认）

位置：`patterns.tsx:23-31`；`App.tsx:31-46`；`styles.css:12,15`。

DataTable 没有 selectedKey 等选择展示接口；打开详情后 App 直接移除类型、版本、日期列；小于 1150px，详情又排到整个列表下方。table 为全局 nowrap，名称没有表格级可靠截断策略。

修改：定义选中行的视觉反馈；对列宽、长名称、说明给出截断/换行策略。先明确打开详情后的列策略，必要隐藏列应是受控、预期的响应式布局，而不是不可解释跳动。小窗口详情建议侧层/独立详情页或明确可见的切换，不直接掉到长列表底部。

不为这件事重做数据网格框架；保留当前 DataTable API，并向后兼容地增加必要参数。

## 9. 桌面壳仍然是整页滚动布局（源码确认，视觉方向建议）

位置：`styles.css:2,11,15`；`apps/ui-lab/src-tauri/tauri.conf.json`。

shell 使用 min-height:100vh，sidebar 固定，main 随内容推动页面。全局样式 min-width:760px，而 Tauri 窗口最小尺寸与浏览器验收使用 960px，需要明确目标，不要把浏览器窄窗结果与 Windows 窗口约束混为一谈。

建议：桌面工作台采用明确的可用高度，标题栏/导航/底栏与内容滚动区分工，避免整页滚动改变窗口结构。此为推荐布局，不是所有应用的唯一正确做法。保留浏览器预览模式；同时检验最小高度与长列表。

## 10. 页面组合太像“组件目录”，设置页有重复主按钮（源码与包内截图）

位置：`App.tsx:78-82`；`patterns.tsx:10-15,17-20`；`styles.css:8,11`。

设置页顶部和底部同时展示强主按钮，卡片边界和标题/说明较多；主区域偏大留白，而控件/辅助文字偏小。把“界面简洁”理解成小字号加很多留白，并不能保证接近用户认可的 Dub/Polar。

建议：当前较短的设置页留一个明确的保存入口；只有长表单确有必要才重复或粘性展示。状态反馈避免突然把整个页面向下顶。减少非业务必要的英文眉题和说明性装饰，让主要文字与控件更集中。界面调试台中的版本/验证信息可保留，但不要硬编码进所有业务 AppShell。

## 11. 还有小控件泄漏系统风格（源码确认）

位置：`IconButton:26-28` 的 title；`SearchField:54-56` 的 type=search；`Toggle:63-65`。

IconButton 的 title 使用系统提示，不属于自家 Tooltip；搜索输入的清除装饰未做统一处理；Toggle 的 disabled 只有轨道透明度，指针仍表示可点击，暗色关闭态的圆点分层偏弱。

建议：需要 Tooltip 的位置走一个共享 Tooltip，不能嵌套浏览器原生 title 与自定义提示；搜索清除按钮统一实现且有名称与焦点行为。Toggle 明确 off/on/hover/focus/disabled，扩大可交互区域时不必同时增大视觉轨道。不要为了这类小修补重新设计全部开关。

## 12. “所有 button 都带 ui-button”不是视觉验收（源码确认）

位置：`tests/e2e/workbench.spec.ts:22-24`；`scripts/check-ui.mjs:16-29`；`App.tsx:85-96`。

已有功能测试有价值，但未断言 primary hover 对比、loading 宽度、Select 展开状态、字段错误与禁用外观；组件实验室主要展示 Button、颜色和 Badge。即使所有测试通过，也不等于状态一致或符合审美。

“同一种控件只能有一份实现”应保留；但不应该将其等同于“所有语义控件内部必须是同一个 Button 加 CSS 后代选择器”。导航、切换、选择触发器、操作按钮分别有公共封装，底层复用适当能力即可。无样式行为库生成的内部元素应有明确来源，不以是否存在 .ui-button 当作唯一标准。

修改：把实验室增加为有限的状态验收面板，每种基础控件展示 default/hover/keyboard-focus/pressed/invalid/disabled/readonly/loading 中适用的状态，再验证菜单嵌套等少量组合。不要要求所有控件支持所有状态，也不为每个间距审批。截图未获用户确认前只生成对比，不作为审美阻塞条件。

## 修改顺序

1. 修 primary hover、Field 焦点/错误/禁用、IconButton/Loading 的可复现问题。
2. 在 core 内统一 Select/Dialog 的交互底层、菜单样式和层级。
3. 整理文本角色、布局密度、列表详情、设置页与桌面滚动。
4. 将上述状态加入调试台与针对性测试，再给用户看真实明暗主题。

首批完成标准不是“所有组件都拆了文件”，而是：输入框聚焦不出现不喜欢的分离粗框；菜单展开仍属于同一套视觉；主按钮 hover 可读；操作过程中控件不跳宽；正常与错误/禁用状态能区分。

## 技术依据

- Radix Select（状态、键盘、portal、尺寸）：https://www.radix-ui.com/primitives/docs/components/select
- Radix Dialog（焦点、portal、Esc 等）：https://www.radix-ui.com/primitives/docs/components/dialog
- MDN focus-visible：https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Selectors/:focus-visible
- MDN top layer：https://developer.mozilla.org/en-US/docs/Glossary/Top_layer

来源是行为机制参考，不构成“引入它就自动变好看”的承诺。
