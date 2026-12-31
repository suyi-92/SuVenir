# SuKit v2 Design System (`DESIGN.md`)

> SuKit v2 是面向 SuVenir 桌面应用生态（SuDex、SuTerm 及后续工具）的轻量、开放、现代桌面组件设计系统。

## 1. Visual Philosophy & Unified Geometry

- **默认基调（`paper` · 人文纸墨）**：参考现代高质感 AI/编辑桌面工具（Claude / Codex / Cursor），以低噪、温润的暖纸浅色与暖炭深色作为默认长时间阅读与协作表面，辅以克制的陶橙单点强调。
- **统一微方圆角几何（Micro-Squircle Controls）**：
  - 所有操作按钮与输入控件**严禁使用全圆大胶囊（`9999px`）**；统一采用沉稳克制的微方圆角（`sm: 7px`、`md: 9px`、`lg: 10px`），容器卡片 `14px`，弹窗/浮层 `18px`。
  - 9999px 仅保留给切换开关滑轨（Toggle）、状态圆点与计数徽标。
- **统一桌面尺寸阶梯与交互零位移（Zero Layout Shift）**：
  - 控件高度锁定：`xs: 24px`、`sm: 28px`、`md: 34px`、`lg: 40px`。
  - 5 套主题共享同一套布局与组件尺寸，切换预设仅切换色彩、材质、阴影、边框与局部微毛玻璃，不引起任何重排抖动。
  - **交互几何锁定（除非用户明确要求例外）**：点击按钮、表头排序、手动探测、刷新加载、勾选复选框/开关与悬停高亮等一切交互态切换，必须保持已排好控件、列标题文字、工具栏与相邻侧栏卡片的几何坐标恒定（`0 px` 偏移）；排序指示符、状态圆点、按钮加载态与结果展示区必须预留固定尺寸槽位并保持恒定字重，严禁条件插入/卸载节点导致文字横跳、工具栏换行或侧栏模块上下跳动。
  - **非必要不使用常驻状态（瞬态反馈浮层化）**：保存成功、连接切换、增删配置、复制或取消授权等一次性操作回执严禁做成常驻状态条或插入文档流挤压主工作区/列表高度，一律采用轻量浮层 Toast / 浮动通知（自动消退 + `×` 手动关闭）；仅阻塞性故障或需用户显式处理的风险项才保留提示，且同样不得挤压既有布局。
- **图标规范**：统一使用 `lucide-react`（默认 `strokeWidth={1.65}`），所有组件图标插槽开放为 `React.ReactNode`。

## 2. Orthogonal 5 × 2 Theme Matrix

正交双维度：**预设 `preset`** × **亮度 `mode: 'light' | 'dark' | 'system'`**。

| Preset | 中文名 | 浅色画布 / 卡片 / 侧栏 | 深色画布 / 卡片 / 侧栏 | 强调色 | 材质性格 |
| --- | --- | --- | --- | --- | --- |
| `paper` *(默认)* | 人文纸墨 | `#f6f3ec` / `#faf7f0` / `#ece6db` | `#181715` / `#201e1b` / `#121110` | 暖陶橙 `#c96442` / `#e07d59` | 暖纸画布、暖炭深色 |
| `pure` | 无界纯白 | `#ffffff` / `#ffffff` / `#fafafa` | `#0b0c0e` / `#121417` / `#08090b` | 薄荷青 `#0f766e` / `#2dd4bf` | 纯白画布、细线分区 |
| `silk` | 水银柔紫 | `#f3f5fa` / `#fafbfe` / `#eaeef6` | `#11121d` / `#181a29` / `#0c0d16` | 靛紫 `#4f46e5` / `#7c7aff` | 浅色白卡无边框、双层柔影 |
| `botanical` | 大地青瓷 | `#f3f0e8` / `#f8f6ef` / `#e9e4d8` | `#131714` / `#1a201b` / `#0e120f` | 青瓷绿 `#1d7a66` / `#4ec4a7` | 亚麻燕麦、深墨橄榄 |
| `glass` | 空气玻璃 | `#eef3fa` / `#f6faff` 72% / `#f2f7fe` 82% | `#0d111a` / `#181f2e` 78% / `#101521` 80% | 冰蓝 `#0071e3` / `#3b9eff` | 1px 顶边高光，窗口栏与浮层局部磨砂 |

### Default App Modes & Standard Desktop Window Size
- **统一默认桌面窗口尺寸规范**：SuVenir 生产力工作台（SuDex / SuTerm / SuMemo）默认采用 **3:2 高生产力桌面规范 `1680 × 1120`**（逻辑像素，居中启动；小屏环境按主显示器工作区自动安全钳制，避免越界）；系统级轻量守护控制台（如 SuWifi）按单屏总览信息密度采用紧凑例外尺寸（`1280 × 820`，最小 `920 × 640`）。
- **SuDex**：默认 `paper` + `light`（暖纸阅读工作台），无边框一体化顶栏。
- **SuTerm**：默认 `paper` + `dark`（暖炭终端工作台），保留原生窗口壳。
- **SuMemo**：默认 `pure` + `light`（无界纯白桌面便签与效率工作台），无边框顶栏 + 可拖动左右边栏。
- **SuWifi**：默认 `paper` + `system`，紧凑桌面窗口（`1280 × 820`，最小 `920 × 640`），无边框一体化自绘标题栏（`WindowTitlebar`）与业务页眉同色并共用单一 WebView 全窗模态遮罩，强制颜色模式以系统颜色令牌自绘高对比边界与焦点环。
- 各端设置页均提供完整的 5 主题 × 亮/暗/跟随系统实时切换。

## 3. Architecture & Boundaries

- **`@sukit/tokens`**：CSS `@layer` 声明（`sukit.tokens, sukit.reset, sukit.primitives, sukit.workbench`）、全部语义变量、`ThemeProvider` / `useTheme()`。
- **`@sukit/primitives`**：22 个高频开放原语（全部转发 `className`、`style`、`ref`）+ 5 大底层交互引擎（键鼠输入模态、嵌套浮层所有权、模态焦点陷阱与回焦、弹窗拖拽、IME 组合态 Escape 防误触）。
- **`@sukit/workbench`**：6 个现代桌面复合骨架（`WindowTitlebar`、`WorkbenchShell`、`ComposerCard`、`StepTimeline`、`CommandPalette`、`CodeCard / DiffView`）。

### Hard Guardrails (checked by `check-ui-boundaries.mjs`)
1. 禁止消费端私自引入第二套完整通用 UI 组件库（如 antd / mui / chakra / element-plus）。
2. 禁止跨包深层导入 `@sukit/*/src/...` 私有源码，一律走公开包入口。
3. 禁止业务 CSS 直接覆写 `.sk-*` 内部私有类名（定制通过语义 CSS 变量、组件 `className` 或 props 完成）。
4. 禁止使用 `cursor: grab` / `cursor: grabbing`（在 Windows WebView2 下会退化为低分辨率锯齿像素掌型位图），所有可拖拽标题栏与条目统一使用 `var(--sk-cursor-drag, pointer)` / `pointer` 系统原生矢量手型光标。
5. **禁止交互引发非预期布局位移**：除非用户明确要求，所有组件与消费端页面在点击、排序、探测、加载、勾选及悬停前后严禁发生既有文字、按钮、列边界或相邻卡片的位置偏移与字宽抖动。
