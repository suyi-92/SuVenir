# SuKit v2 Design System (`DESIGN.md`)

> SuKit v2 是面向 SuVenir 桌面应用生态（SuDex、SuTerm 及后续工具）的轻量、开放、现代桌面组件设计系统。

## 1. Visual Philosophy & Unified Geometry

- **默认基调（`paper` · 人文纸墨）**：参考现代高质感 AI/编辑桌面工具（Claude / Codex / Cursor），以低噪、温润的暖纸浅色与暖炭深色作为默认长时间阅读与协作表面，辅以克制的陶橙单点强调。
- **统一微方圆角几何（Micro-Squircle Controls）**：
  - 所有操作按钮与输入控件**严禁使用全圆大胶囊（`9999px`）**；统一采用沉稳克制的微方圆角（`sm: 7px`、`md: 9px`、`lg: 10px`），容器卡片 `14px`，弹窗/浮层 `18px`。
  - 9999px 仅保留给切换开关滑轨（Toggle）、状态圆点与计数徽标。
- **统一桌面尺寸阶梯（切主题零抖动）**：
  - 控件高度锁定：`xs: 24px`、`sm: 28px`、`md: 34px`、`lg: 40px`。
  - 5 套主题共享同一套布局与组件尺寸，切换预设仅切换色彩、材质、阴影、边框与局部微毛玻璃，不引起任何重排抖动。
- **图标规范**：统一使用 `lucide-react`（默认 `strokeWidth={1.65}`），所有组件图标插槽开放为 `React.ReactNode`。

## 2. Orthogonal 5 × 2 Theme Matrix

正交双维度：**预设 `preset`** × **亮度 `mode: 'light' | 'dark' | 'system'`**。

| Preset | 中文名 | 浅色画布 / 侧栏 | 深色画布 / 侧栏 | 强调色 | 材质性格 |
| --- | --- | --- | --- | --- | --- |
| `paper` *(默认)* | 人文纸墨 | `#faf9f5` / `#f2efe8` | `#181715` / `#131210` | 暖陶橙 `#c96442` / `#e07d59` | 温润暖纸、柔和层级、久盯护眼 |
| `pure` | 无界纯白 | `#ffffff` / `#fafafa` | `#0b0c0e` / `#08090b` | 极净黑 + 薄荷 `#0c8c5e` / `#34d399` | 100% 纯白画布、极细发丝线、高锐度 |
| `silk` | 水银柔紫 | `#f6f7fb` / `#eef0f6` | `#11121d` / `#0c0d16` | 靛紫 `#4f46e5` / `#7c7aff` | 零边框柔影丝绸白卡、墨紫夜空 |
| `botanical` | 大地青瓷 | `#f5f2eb` / `#ebe6dc` | `#131714` / `#0e120f` | 深森绿 `#214231` / `#3e8560` | 亚麻燕麦白、深墨橄榄、静谧矿物色 |
| `glass` | 空气玻璃 | `#f1f5fb` / 半透明霜白 | `#0d111a` / 半透明夜幕 | 冰蓝 `#0071e3` / `#3b9eff` | 1px 顶边高光 + 局部轻磨砂（仅限顶栏/浮层） |

### Default App Modes & Standard Desktop Window Size
- **统一默认桌面窗口尺寸规范**：SuVenir 全系列桌面工作台统一采用 **3:2 高生产力桌面规范 `1680 × 1120`**（逻辑像素，居中启动；小屏环境按主显示器工作区自动安全钳制，避免越界）。
- **SuDex**：默认 `paper` + `light`（暖纸阅读工作台），无边框一体化顶栏。
- **SuTerm**：默认 `paper` + `dark`（暖炭终端工作台），保留原生窗口壳。
- **SuMemo**：默认 `pure` + `light`（无界纯白桌面便签与效率工作台），无边框顶栏 + 可拖动左右边栏。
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
