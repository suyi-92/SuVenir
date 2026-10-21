# 交给 GPT Pro 的当前源码评审入口 · 2026-10-21

请以包内当前源码为准。SuVenir 是 Git 总根，mono-ui-kit 是其中的共享 UI 工程，未来应用和其他库会作为同级工程加入。最新工作为组件实验室完善与 Select 单击衔接；旧审计报告只作为历史线索。视觉仍待用户确认。

## 建议阅读顺序

1. 本文件、AGENTS.md、START_HERE.md、docs/CURRENT-POLISH.md、docs/DECISIONS.md、docs/VALIDATION.md。
2. packages/core/AGENTS.md、packages/core/docs/API.md，以及 src/components.tsx、patterns.tsx、styles.css、tokens.css。
3. apps/ui-lab/AGENTS.md、docs/PAGES.md，以及 src/App.tsx、src/ComponentsPage.tsx、src/lab.css。
4. tests/e2e/select-pointer.spec.ts、lab-refinement.spec.ts 和既有浮层、设置及控件回归。preview/ 保留各轮历史截图；最新实际截图范围以 docs/VALIDATION.md 为准，不把旧实验室画面当作本轮结果。
5. SOURCE_PACKAGE_MANIFEST.json 与 docs/CHANGED-FILES.json 是先前归档的文件 SHA256 与变更记录。旧压缩包及同级临时基线目录已清理；视觉校准前的源码与当时工作区差异仍可从 Git 提交 0f15b80 的 mono-ui-polish-20261021/baseline/ 读取。当前验证入口为 docs/VALIDATION.md。

## 当前实现

- React / TypeScript / Vite + Tauri 2；@mono-ui/core 为共享入口，业务数据与本地存储留在 UI Lab。
- 统一字体角色、明暗表面与控件状态；侧栏 216px、顶栏 48px、常规双行列表 64px。
- 列表保留列宽、长文本截断与选中反馈；详情复用 Dialog side 形态；嵌套删除确认逐层关闭并返回焦点。
- 设置使用平整分组与单一保存入口，包含 dirty、校验、保存失败和重试状态；搜索清除复用公共 IconButton。
- 保留 Radix Select/Dialog；公共接口以兼容的可选参数扩展，没有增加整套 UI 框架或无关页面。
- 实验室按八类展示当前组件、状态和组合；模板保留原模板页，旧临时组件截图站已停用。
- Select 展开后，点击同一页面或弹窗内其他控件，应关闭菜单并正常处理这次原生点击：文本框直接聚焦，其他 Select 打开，按钮执行自身动作。悬停项不自动确认为选中值。
- 空白只关菜单并退出触发器高亮；Esc/确认返回触发器。弹窗遮罩与 Esc 逐层关闭，点击不穿透到背后页面。关注菜单退场、连续切换及 StrictMode 下的清理。

## 验证与证据边界

具体执行结果、日志和截图位置统一见 docs/VALIDATION.md，不在多处重复维护通过数量。浏览器回归来自当前完整 Vite / React / Radix 应用的隔离会话，不代替原生 WebView2、DPI 或安装验证；测试不修改用户实际存储。

旧有损原生截图已更正为 .jpg 及对应引用、尺寸读取，没有重编码或恢复字体细节。SOURCE_PACKAGE_MANIFEST.json 与 docs/CHANGED-FILES.json 是历史归档，不能充当本次提交的清单和校验值。

本次用户要求提交推送并打包源码；提交标识以源码包文件名和附带 REVIEW_PACKAGE.md 为准。额外评审证据单独标注，不冒充该提交跟踪文件。本轮不操作桌面窗口；新 EXE 原生交互、DPI 和安装链路仍须另行验证。

## 请重点评审

请先核实当前实现与回归覆盖，重点检查 Select 单击衔接、退场焦点、嵌套遮罩、公共组件复用与 API 兼容性，再评估明暗视觉、长内容和窄窗口。区分源码发现、截图观察和仍需原生实测的事项，给少量有依据、可定位的建议。不要直接复用旧审计结论，不新增成套组件库、页面或无关架构。

## 运行与包内边界

在 mono-ui-kit 目录执行 npm ci、npm run verify、npm run test:e2e；首次 E2E 若缺浏览器，运行 npx playwright install chromium。浏览器运行 npm run dev；Windows 桌面运行 npm run desktop:dev。两种开发方式均使用 5173 端口，请择一启动。

源码快照来自本次 Git 提交，包含 SuVenir 总根约定与 mono-ui-kit 的源码、模板、测试、锁文件、已跟踪的截图、日志和 Tauri schema。排除 .git、node_modules、target、dist、临时输出和被忽略的环境文件。组件没有发布新版本；源代码归档与 EXE、NSIS 安装包分别管理。
