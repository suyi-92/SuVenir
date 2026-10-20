# Changelog

## 未发布
修复所有按钮变体的 hover/pressed 对比；IconButton 显式方形尺寸，loading 不改变按钮宽高，加载状态保留变体配色。
字段共用标签、说明、错误与 required 结构，增加贴边焦点 halo、错误聚焦、禁用与只读状态及 forced-colors 回退。
SelectField/Dialog 内部统一 Radix Primitives；保持公共调用兼容，补齐菜单状态、边界避让、空值/禁用选项、嵌套关闭及焦点返回。长弹窗仅滚动内容区。
验证与真实明暗截图：见 preview/ui-audit-20261020 及根 docs/VALIDATION.md，视觉仍待用户确认。

修正 TextField/TextArea 的 autoFocus 在原生 Dialog 打开时失效的问题；保持现有接口与外观。
长工作区名、项目详情标题和描述按容器宽度换行，避免连续英文或标识符溢出。
验证：在实际 Vite origin 补充初次打开、重新打开及 Escape 返回触发按钮的端到端焦点检查。
补充明暗主题下最长合法工作区名、项目名与描述的布局回归检查。

## 0.1.0 — 初始交接源码
共享控件、语义动作、桌面页面模式、明暗主题、交互调试台、模板与版本脚本。
视觉：初始草案，尚未得到用户确认。
验证：见根 docs/VALIDATION.md；不能将源码交付记为 Windows 发行通过。
