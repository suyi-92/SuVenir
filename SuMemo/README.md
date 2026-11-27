# SuMemo

<p><img src="public/sumemo.png" alt="SuMemo 图标" width="84" height="84"></p>

**SuMemo** 是 `SuVenir` 生态下的 Windows 原生桌面便签与个人效率工作台（`sumemo.exe`），统一承载**桌面贴片便签、待办清单、艾森豪威尔四象限、日历排期（规划中）与中文毫秒秒搜**。

## 当前已实现范围（M1 · MVP）

- **双形态桌面应用**：
  - **主工作台（`index.html`）**：基于 `@sukit/workbench`（`WorkbenchShell`、`WindowTitlebar`、`CommandPalette`），提供今日聚焦、收集箱、全部便签、待办清单、四象限视图、回收站、自定义清单分组、标签筛选与实时编辑器。
  - **无边框桌面贴片（`sticky.html`）**：支持单条便签贴片、待办清单贴片与迷你四象限贴片；提供 6 组护眼语义纸色卡、透明度调节、窗口折叠与一键回归主工作台。
- **Rust 统一数据内核（`sumemo-core`）**：
  - `rusqlite`（SQLite WAL + `foreign_keys = ON`）统一 `Item` 模型，便签与待办可一键互转；
  - SQLite FTS5 `trigram` + 1～2 字中文短词参数化 `LIKE` 混合秒搜；
  - 软删除回收站、自动默认引导数据、持久化贴片窗口布局。
- **Windows 原生桌面层（`sumemo-win32` + Tauri 2 宿主）**：
  - 四档窗口贴附：`desktop_embed`（贴桌面底层、`WS_EX_TOOLWINDOW` 隐藏任务栏并探测 `WorkerW`）、`normal`、`always_on_top`（全局置顶）与 `click_through`（鼠标穿透锁定）；
  - 系统托盘常驻（唤出主工作台 / 新建桌面便签 / 显示全部贴片 / 取消全部穿透 / 退出）与多窗口增量事件同步总线（含 5×2 主题跨窗实时同步）；
  - 全局快捷键：`Alt+N` 闪念新建桌面贴片、`Ctrl+Shift+M` 切换主工作台显隐。

## 常用命令

在 `D:\SuMeshing\SuVenir\SuMemo` 或总根 `D:\SuMeshing\SuVenir` 下执行：

```powershell
# 总根快捷入口
npm run sumemo:dev         # 启动 Vite 双入口开发服务 (http://127.0.0.1:5200)
npm run sumemo:typecheck   # TypeScript 严格类型检查
npm run sumemo:test        # 运行前端核心单测
npm run sumemo:build       # 生产构建 (index.html + sticky.html)

# SuMemo 目录内完整验证
npm run verify             # SuKit UI 边界门禁 + 单测 + 类型检查 + Vite 生产构建

# Rust 内核与 Windows 桌面构建
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
cargo test --workspace
npm run desktop:build      # 产出 src-tauri/target/release/sumemo.exe
```
