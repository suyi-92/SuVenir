# SuMemo 开发约定

继承 [SuVenir 约定](../AGENTS.md)。以下路径与命令除标注总根外，均相对 SuMemo 工程。

## 定位与技术栈

- `SuMemo` 是 `SuVenir` 生态下的 Windows 原生桌面便签、待办清单、日历排期与艾森豪威尔四象限效率工作台（可执行文件 `sumemo.exe`，标识 `com.suvenir.sumemo`）。
- 前端采用 React 19 + TypeScript 5.8 + Vite 7 双入口构建（`index.html` 主工作台 + `sticky.html` 轻量桌面贴片壳，开发端口 `5200` / 预览端口 `4200`）。
- 后端采用 Rust Cargo Workspace（`crates/protocol`、`crates/core`、`crates/win32`、`src-tauri`）与 Tauri 2.12.4，以 `rusqlite`（SQLite WAL + FTS5 trigram）作为唯一数据真相源。

## UI 与边界约定

- 统一通过根 workspace 消费 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 与 `lucide-react`；不引入第二套完整 UI 库，不深层导入 `@sukit/*/src/`，不在业务 CSS 覆写 `.sk-*` 私有选择器，零 `!important`。
- 默认主题为 `pure + light`（无界纯白），完整支持 SuKit v2 5×2 正交主题切换并同步至所有桌面贴片窗口；便签纸张语义色卡通过 `--sumemo-tint-*` 变量按明暗模式独立扩展。
- 从 **SuVenir 根目录**运行消费端边界门禁 `node SuKit/scripts/check-ui-boundaries.mjs --project SuMemo`。

## 图标来源

- 图标资产源自 `SuIcons` 仓库的 `sumemo` 条目（`assets/windows/sumemo.ico` 与 `assets/png/{32,128,256}/sumemo.png`），不要在应用目录内手绘不一致的替代图标。

## 验证清单

- 在 **SuMemo 包目录**执行 `npm run verify`（含 `ui:check`、单测、TS 类型检查与双入口 Vite 生产构建）。
- Rust 内核与宿主：`cargo test --workspace` 与 `npm run desktop:build`（在 PowerShell 中确保 `~/.cargo/bin` 位于 `PATH`）。
- 界面或交互改动时，在隔离浏览器预览 `index.html` 主工作台和 `sticky.html` 贴片页，结束后清理本次服务。
- 原生贴片窗口、Tauri/Win32 宿主、窗口焦点、层级和跨窗口主题同步须在对应宿主单列验收。前台操作按本次授权，未覆盖时记录缺项。

## 桌面正式包更新与实例关闭

- 正式可执行包位于 `target/release/sumemo.exe`。完成功能修改或验证并更新正式包时，先核对运行中 `sumemo` 进程的 PID 与可执行文件绝对路径；确认归属本工程 `target/release/sumemo.exe`（或 `target/debug/sumemo.exe`）后默认关闭该实例（因托盘常驻拦截窗口关闭，核实路径后直接结束该进程，其他路径进程保留不动）。
- 待进程退出并释放文件句柄后，在 `SuMemo` 目录执行 `npm.cmd run desktop:build`，核验构建退出码以及新版 `target/release/sumemo.exe` 的修改时间与文件大小。
