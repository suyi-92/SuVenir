# 给 GPT Pro 的源码阅读入口

先读包内 `REVIEW_PACKAGE.md`（若存在）确认快照范围、基础提交和未提交成果，再从 [START_HERE.md](START_HERE.md) 接手。

建议依次阅读：

1. [工程边界](AGENTS.md)、[架构](docs/ARCHITECTURE.md) 与 [实际验证](docs/VALIDATION.md)。
2. [core 入口](packages/core/AGENTS.md)、[公共 API](packages/core/docs/API.md)、公共源码与样式。
3. [UI Lab 入口](apps/ui-lab/AGENTS.md)、[页面职责](apps/ui-lab/docs/PAGES.md) 与正式测试。

请以当前实现和回归为依据，区分源码发现、截图观察与仍需原生实测的事项。重点行为包括 Field 默认事件取消与选区、设置和项目持久化失败跨页重试及最新值、本地日期、Select 单击衔接、退场清理与表单契约。

[历史验证](docs/VALIDATION-HISTORY.md) 和 [旧审计](docs/ui-audit/REVIEW.md) 仅作背景，不能直接当作当前缺陷。测试数量、日志和截图范围只在验证入口维护；构建或浏览器通过不表示 Windows、安装或用户视觉确认通过。
