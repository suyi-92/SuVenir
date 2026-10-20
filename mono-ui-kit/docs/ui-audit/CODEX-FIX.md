# Mono UI 控件状态与视觉一致性修复任务

请在现有 mono-ui-kit 工程修复，不新建替代工程、不更换整体 React/Tauri 技术栈、不增加产品功能。
先阅读根目录、packages/core、apps/ui-lab 的 AGENTS.md，以及本文件同目录 REVIEW.md 和 SOURCE_EVIDENCE.md。
报告基于 mono-ui-kit-source-20261020.zip。若工作区已有后续改动，先检查差异，不要把新代码覆盖回旧版本；已修复项验证后跳过。

## 目标与尺度

用户关心 Dub/Polar 方向的克制、精致、统一视觉，重点是实际显示，不是更多架构和文档。
同类控件通过共享组件实现；页面不复制公共控件样式。局部兼容、可逆的修正自主推进，不为每个间距请求批准。新的基础交互能力可在 core 内扩展。
对已确认的功能和公开接口尽量兼容。不要把所有 DOM button 都强制为一种外形；不同语义封装公开控件，同类实现保持唯一。

## 第一批：先消除可复现的视觉缺陷

1. styles.css：修 .ui-button:hover:not(:disabled) 盖掉 primary 背景的问题。每个变体定义正确的 default/hover/pressed 前景和背景；不靠 opacity 淡化主按钮。
2. TextField/TextArea/SelectField：先建立统一 Field 状态结构和必要 tokens。聚焦为边框增强与贴边轻量 halo，不能出现分离粗轮廓。保留键盘焦点可见性以及 forced-colors 回退。补 error+focus、disabled、适用的 readonly、description、required。
3. IconButton 显式方形尺寸；loading 保持按钮宽度。不要通过 aria-label/:has 推测按钮形态，不要根据固定文案手写宽度。
4. 在组件实验室添加这些控件的适用状态，明暗主题都能实际触发与查看。

## 第二批：真正完成下拉菜单和弹窗

5. 对业务侧保持 SelectField 入口，在 core 内采用一套成熟的无样式行为基础。建议 Radix Primitives Select/Dialog，不引入 Radix Themes 全套外观，不混用多个行为库。
6. 为 trigger、menu、item、selected、highlighted、disabled、scroll 统一样式。默认下方 popper 对齐，处理触发器宽度、窗口边界、长文本与空值。
7. 一起处理 Dialog/Select 的 portal 归属。原生 showModal 是 top layer，不能将 body portal 加超大 z-index 当作已解决。可以在保持公开 API 的前提下统一 Dialog 底层。若保留 native dialog，说明并验证 modal 内浮层容器和裁切方案。
8. 弹窗只让内容区滚动，长内容不应让主要操作难以到达。验证菜单 Esc -> 弹窗 Esc、焦点返回、点击外侧和窗口边缘。

## 第三批：组合界面的视觉整理

9. 统一文字角色、间距/高度参数。保留当前审美方向，不换一套装饰风格，不为了高级而把中文缩小。
10. 列表增加选中反馈与可读的长文字策略；详情出现时采用明确稳定的列/分栏策略，最小窗口不要让详情落在长列表末尾却没有反馈。
11. 当前短设置页留一个主要保存入口；状态提示不突兀挤动布局。统一搜索清除、Tooltip、Toggle 等细节。
12. 让桌面壳和内容区有明确的滚动分工，并检查实际 Windows 最小尺寸与 DPI。没有 Windows 条件时如实说明，不将 Chromium 预览称为 Windows 验证。

## 执行与交付

先完成第一批并运行，不先花整轮拆包或完善发布流水线。格式化和合理拆文件可以做，但不能成为只有重构、没有视觉改善的替代交付。

针对性验证：
- 主按钮两主题 hover 不丢失前景/背景可读性。
- 标准 IconButton 宽高符合约定；按钮从正常进入 loading 不跳宽。
- 字段 focus/invalid/disabled 在两主题清晰且一致。
- Select 在页面和 Dialog 内使用相同外观，键盘、边界与焦点回退正确。
- 列表、详情、设置、Dialog 在标准和最小窗口可用。

执行现有 typecheck/build/test 和可用的 E2E；补充上述缺失断言。测试不存在或未运行必须直说。截图对比是辅助，未获用户确认的新图不自动充当批准基线；不要让非关键视觉差异阻塞其他工作。

最后一次性交付：改了哪些实际文件、关键前后差异、运行命令、已运行及未运行测试、真实明暗截图、待用户判断的少量视觉选择。不能只回复“正在继续检查”，也不能将未实施建议写成完成结果。
