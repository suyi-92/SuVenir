# 共享组件开发入口

先读仓库根 AGENTS.md，再读本目录 docs/API.md 和 ../../docs/DESIGN.md、../../docs/WORKFLOW.md。
公共视觉规则只在根 docs 维护；发布时会把快照放入 dist/guidelines，供固定版本项目读取。

这里只放显示/交互能力，不依赖业务项目、网络服务或桌面系统 API。
Button 是唯一手写按钮基础实现；语义操作在 actionRegistry 统一登记。
新能力优先兼容扩展；新组件用 scripts/create-component.mjs，而不是拷一份已有组件改名。
组件接口不开放任意 className/style 覆盖，布局组合留在页面；需要变体就明确新增语义参数。
可以自主修正小范围视觉与交互问题，不为每个状态请求批准。
公共 API 不兼容或明显全局视觉方向变化需说明影响再确认。

修改后在 UI Lab 查看实际组合，不只检查单个控件。不要为了通过检查把业务页面整个搬进此包。
更新 API/CHANGELOG 与相关验证；不要虚构 Windows 或 npm 构建已通过。
