# SuMemo 开发约定

本文件细化 [SuVenir 总根开发约定](../AGENTS.md) 在 `SuMemo/` 工程下的具体要求。总根中的扫描/遍历硬约束、分支约束（仅在 `main` 开发）、内置浏览器实机验收与 Git 提交规范同样生效。

## 定位与技术栈

- `SuMemo` 是 `SuVenir` 生态下的 Windows 原生桌面便签、待办清单、日历排期与艾森豪威尔四象限效率工作台（可执行文件 `sumemo.exe`，标识 `com.suvenir.sumemo`）。
- 前端采用 React 19 + TypeScript 5.8 + Vite 7 双入口构建（`index.html` 主工作台 + `sticky.html` 轻量桌面贴片壳，开发端口 `5200` / 预览端口 `4200`）。
- 后端采用 Rust Cargo Workspace（`crates/protocol`、`crates/core`、`crates/win32`、`src-tauri`）与 Tauri 2.12.4，以 `rusqlite`（SQLite WAL + FTS5 trigram）作为唯一数据真相源。

## UI 与边界约定

- 统一通过根 workspace 消费 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 与 `lucide-react`；不引入第二套完整 UI 库，不深层导入 `@sukit/*/src/`，不在业务 CSS 覆写 `.sk-*` 私有选择器，零 `!important`。
- 默认主题为 `pure + light`（无界纯白），完整支持 SuKit v2 5×2 正交主题切换并同步至所有桌面贴片窗口；便签纸张语义色卡通过 `--sumemo-tint-*` 变量按明暗模式独立扩展。
- 所有业务改动完成后须通过门禁：`node SuKit/scripts/check-ui-boundaries.mjs --project SuMemo`。

## 图标来源

- 图标资产源自 `SuIcons` 仓库的 `sumemo` 条目（`assets/windows/sumemo.ico` 与 `assets/png/{32,128,256}/sumemo.png`），不要在应用目录内手绘不一致的替代图标。

## 验证清单

- 前端与边界：`npm run verify`（含 `ui:check`、单测、TS 类型检查与双入口 Vite 生产构建）。
- Rust 内核与宿主：`cargo test --workspace` 与 `npm run desktop:build`（在 PowerShell 中确保 `~/.cargo/bin` 位于 `PATH`）。
- 涉及界面或交互改动时，默认通过内置浏览器实机验收 `main` 主工作台与 `sticky.html` 桌面贴片页，结束后清理临时预览服务进程。
