# Mono UI — 项目入口

## 作用域与职责

本目录是 SuVenir 总根下的共享 UI 工程，继承 [总根约定](../AGENTS.md)。本文中的工程根、`docs/` 和 npm 命令均指 `mono-ui-kit`；Git 总根在上一层。后续业务项目可以放在总根的同级目录，不默认加入本工程的 npm workspace。

目录导航见 [README.md](README.md)，详细分层见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。`packages/core` 维护公共显示与交互，`apps/ui-lab` 负责开发组合验证及自己的示例业务，`templates/desktop` 提供固定版本的应用骨架。新产品的业务逻辑不放进 core 或 UI Lab。

## 目标与已确认范围

内部共享 UI 库 + Windows 桌面界面调试台 + 可复用项目模板。
采用 React / TypeScript / Vite + Tauri 2。Dub、Polar 是视觉参照，不直接搬用产品源码。
第一阶段不做拖拽编辑器、低代码平台、手机适配、云服务、插件市场。
组件库内部使用；成品未来可能闭源商用。

## 接手与验证

当前接手方式见 `START_HERE.md`，实际检查与限制统一见 `docs/VALIDATION.md`，历轮结果从其历史入口查阅。按当前任务检查受影响行为；只有需要视觉证据时才采集新截图，不把旧精修任务当作每轮必做事项。

## 先看什么

开始接手：`START_HERE.md`、`docs/DECISIONS.md`、`docs/VALIDATION.md`。
调整外观：`docs/DESIGN.md`、`docs/VISUAL_REVIEW.md`，查看 `preview/` 的实际渲染截图。
修改公共组件：再读 `packages/core/AGENTS.md` 和 `packages/core/docs/API.md`。
修改调试台：再读 `apps/ui-lab/AGENTS.md` 和 `apps/ui-lab/docs/PAGES.md`。
修改项目模板：再读 `templates/desktop/AGENTS.md`。
发布或升级：`docs/VERSIONING.md`。
不要假定工具自动加载任意 docs 文件夹；从仓库根目录跨目录工作时，主动读目标目录入口。

## 工作方式：适度约束，不要过敏

- 默认复用。相同控件用同一份实现；业务页面不另写按钮、输入框和弹窗。
- 一致性按相同组件版本、变体、尺寸和状态判断，覆盖鼠标、键盘、焦点、加载、禁用及浮层行为。既有 `variant`、`size` 等公开能力继续保留，不为统一外观抹掉有意的语义差异。
- 新建/保存/删除等已登记动作通过 ActionButton；业务函数由调用方传入。
- 组件缺能力就小范围扩展；确实是新交互才新增。不要用 Button2、LocalButton 等绕过公共实现。
- 局部、兼容、可逆的调整自主推进，不为每个间距/对齐问题请求批准。
- 缺口和非关键警告不是停工理由。修正局部问题，不顺便重构无关页面。
- 只有明显改变视觉方向、破坏公共接口/行为，或出现不可同时满足的需求时才确认。
- 不为了通过检查而把业务逻辑移进 UI 库、修改测试预期或删除真实检查。
- 不添加装饰渐变/玻璃效果/多套基础组件库。用户要求改变方向时可以讨论，不把当前草案当永久禁令。

## 视觉原则

以真实页面为准。截图对比提示变化，不决定美丑。
本包截图是初始草案，用户尚未确认，不能称为已批准设计。
先修明显溢出、焦点和状态问题，再展示给用户确认整体效果。
规范从用户认可的页面中提炼，不靠不断加禁令替代设计。

## 本地文件、测试与清理

具体位置和保留规则统一见 [docs/FILES.md](docs/FILES.md)。一次性探针和输出使用工程根 `.local/<任务名>/`；正式回归保留在 `tests/`，维护中的工具保留在 `scripts/`，被交接引用的截图和日志保留在 `preview/`。不默认每轮新增源码树副本、阶段报告或截图归档。

`node_modules`、`dist`、`target` 等遵循现有工具布局，不为文档约定迁移它们。`projects/` 中可能有真实应用，`releases/`、消费项目的 `vendor/` 和 `.ui-history/` 可能是固定依赖或回退材料；不能当作普通缓存删除。清理 Rust `target` 前还要检查运行程序、桌面快捷方式与打包入口的实际目标。

文档与目录整理不附带升级依赖、改应用行为或创建发布包。发布、升级和回退按 [docs/VERSIONING.md](docs/VERSIONING.md)；当前任务未要求时不提交、推送或发布。

## 命令与完成说明

已有锁文件使用 `npm ci`；仅在明确调整依赖或首次没有锁文件时使用 `npm install` 并保留锁文件。
`npm run dev` / `npm run verify` / `npm run test:e2e`。
Windows: `npm run desktop:dev` / `npm run desktop:build`。
`npm run ui:check` 默认报告；`--strict` 仅把可定位的复用边界问题设为失败，不检查审美。
如实区分源码检查、浏览器验证、Windows 原生验证；不能把离线 HTML 预览当成 .exe 构建通过。
纯文档修改只核对路径、链接、命令与 diff，不默认重跑构建、E2E 或采集截图。
结束只汇报：改了什么、检查了什么、未验证什么、需要用户看哪一页。
