# SuMemo

<p><img src="public/sumemo.png" alt="SuMemo 图标" width="84" height="84"></p>

**SuMemo** 是 `SuVenir` 生态下的 Windows 原生桌面便签与个人效率工作台（`sumemo.exe`），统一承载**多标签桌面大贴条、便签卡片墙、待办清单、艾森豪威尔四象限、月历排期与中文毫秒秒搜**。

## 当前已实现范围

- **双形态桌面应用**：
  - **主工作台（`index.html`）**：基于 `@sukit/workbench`（`WorkbenchShell`、`WindowTitlebar`、`CommandPalette`），提供今日聚焦、便签卡片/列表双视图、待办未完成/已完成分组、艾森豪威尔四象限拖拽、月历与选中日程面板、自定义清单分组、标签计数筛选、子项互动勾选及回收站只读预览；右侧配备**圆角纸张便签卡片式编辑侧栏**（支持 6 色顶边彩带与纸面渐变、行内色卡、清单/四象限/日期/标签互动胶囊及一键贴桌面）。
  - **双模桌面贴片体系（`sticky.html`）**：
    - **极简独立贴片（无多标签栏干扰）**：支持一键新建或贴出「单张便签贴（`Alt+N`）」、「今日待办贴」、「待办清单贴」、「便签速记贴」、「四象限贴」、「日程月历贴」以及任意「清单贴 / `#标签`贴」；
    - **全能多标签大贴条**：保留聚合贴条模式，支持自由挂载与切换所有视图标签，并可随时将当前页拆为独立极简贴片；
    - **纯背景独立透明（文字 100% 清晰）**：基于 Tauri 原生像素级透明窗口与 `--sm-bg-alpha`，支持 `0%（全透悬浮）–100%（实底）` 仅调节底色不透明度，文字、图标与勾选框始终保持 100% 锐利不透明。
  - **无工具栏实时所见即所得 Markdown 编辑画布**：主工作台与桌面贴片共用纯标准 `content_md` 双向无损存储，支持 `#`–`###` 标题、`- ` / `1. ` 列表、`[] ` / `- [ ] ` 正文直点复选框与回车续行、`**加粗**` / `*斜体*` / `~~删除线~~` / `==荧光高亮==` / `` `代码胶囊` ``、`> 引用`、代码块、`---` 分割线、选中悬浮样式气泡菜单及 `Ctrl+V` / 拖入截图自动压缩粘贴。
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
npm run desktop:build      # 产出 target/release/sumemo.exe
```
