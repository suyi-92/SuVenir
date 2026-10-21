# 交给 GPT Pro 的当前源码评审入口 · 2026-10-21

这是当前工作区的 Mono UI 0.1.1 源码快照，已完成现有页面与控件打磨及 2026-10-21 视觉校准。请以本包源码为准，旧审计报告只作为历史线索。视觉仍为草案，尚未得到用户确认。

## 建议阅读顺序

1. 本文件、AGENTS.md、START_HERE.md、docs/CURRENT-POLISH.md、docs/DECISIONS.md、docs/VALIDATION.md。
2. packages/core/AGENTS.md、packages/core/docs/API.md，以及 src/components.tsx、patterns.tsx、styles.css、tokens.css。
3. apps/ui-lab/AGENTS.md、docs/PAGES.md，以及 src/App.tsx、src/lab.css。
4. preview/polish-20261021/index.html：最新完整应用前后对比、字体证据、控件状态与 Windows 原生截图。preview/full-app-20261020/ 是上一轮完整应用证据；preview/current/ 仅为早期部分源组件组合。
5. SOURCE_PACKAGE_MANIFEST.json 与 docs/CHANGED-FILES.json 是先前归档的文件 SHA256 与变更记录。旧压缩包及同级临时基线目录已清理；视觉校准前的源码与当时工作区差异仍可从 Git 提交 0f15b80 的 mono-ui-polish-20261021/baseline/ 读取。当前验证入口为 docs/VALIDATION.md。

## 当前实现

- React / TypeScript / Vite + Tauri 2；@mono-ui/core 为共享入口，业务数据与本地存储留在 UI Lab。
- 统一字体角色、明暗表面与控件状态；侧栏 216px、顶栏 48px、常规双行列表 64px。
- 列表保留列宽、长文本截断与选中反馈；详情复用 Dialog side 形态；嵌套删除确认逐层关闭并返回焦点。
- 设置使用平整分组与单一保存入口，包含 dirty、校验、保存失败和重试状态；搜索清除复用公共 IconButton。
- 保留 Radix Select/Dialog；公共接口以兼容的可选参数扩展，没有增加整套 UI 框架或无关页面。

## 本次打包前的真实复验

- npm run verify 通过：UI 复用检查、完整 TypeScript 检查、14 项 Node 测试、core 与 UI Lab 正式构建。
- npm run test:e2e：42/42 通过，使用实际 Vite 应用、Radix 控件和浏览器 localStorage。
- node scripts/check-ui.mjs --strict 通过。以上日志见 preview/handoff-20261021/。
- 本次复用现有依赖，未重跑 npm ci、npm audit、截图采集或 Windows 原生验证。
- 前一轮已记录 Tauri dev 编译启动及部分原生页面/菜单/弹窗交互。Windows DPI 切换、原生最小窗口、WebView2 实际字体、desktop:build、NSIS 安装卸载与签名仍无完整通过结论。
- 证据细节：native/ 下后缀为 .png 的 8 张原生截图实际编码为 JPEG；review.json 的原生尺寸读取不正确，请按图像实际尺寸判断，不把该字段作为尺寸验证。

## 请重点评审

请先核实当前实现与回归覆盖，再评估项目列表、设置、新建弹窗、详情侧层的明暗视觉、信息密度、键盘与焦点、长内容和窄窗口。检查共享控件复用、公共 API 兼容性及 Tauri CSP。区分源码发现、截图观察和仍需原生实测的事项；给出少量有依据、可定位的改进建议。不要直接复用旧审计结论，不新增成套组件库、页面或无关架构。

## 运行与包内边界

在 mono-ui-kit 目录执行 npm ci、npm run verify、npm run test:e2e；首次 E2E 若缺浏览器，运行 npx playwright install chromium。浏览器运行 npm run dev；Windows 桌面运行 npm run desktop:dev。两种开发方式均使用 5173 端口，请择一启动。

压缩包来自本地提交，包含源码、模板、测试、锁文件、截图、日志、历史审计、基线以及已纳入提交的 Tauri schema。排除 .git、node_modules、target、dist、测试临时输出和被忽略的本地环境文件。没有推送或发布。
