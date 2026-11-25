# SuKit v2

SuVenir 根 Workspace 下的共享桌面 UI 设计系统，采用轻量三层架构（`@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench`）与独立 Vite Playground，供 `SuDex`、`SuTerm` 及后续桌面/Web 应用通过 npm workspaces 直接联动源码消费。

视觉规范见 [DESIGN.md](DESIGN.md)，开发约定见 [AGENTS.md](AGENTS.md)，上层总纲见 [SuVenir README](../README.md)。

## 架构分层

| 包 / 目录 | 职责 |
| --- | --- |
| `packages/tokens/` (`@sukit/tokens`) | `@layer sukit.tokens` 与 `@layer sukit.reset`；提供 **5 套正交风格 × 浅色/深色/跟随系统**（`paper` 默认、`pure` 纯白、`silk` 水银柔紫、`botanical` 大地青瓷、`glass` 空气玻璃）、微方圆角几何（`7 / 9 / 10px`）与 `ThemeProvider` / `useTheme()`。 |
| `packages/primitives/` (`@sukit/primitives`) | 基于 Radix UI 与 `lucide-react` 的桌面级基础控件，保留输入模态、模态焦点环、弹窗拖拽/非模态激活栈、IME 安全的 Escape 分层取消与滚动槽位引擎；全样式位于 `@layer sukit.primitives`，零 `!important`。 |
| `packages/workbench/` (`@sukit/workbench`) | 高层桌面工作台组合件：`WindowTitlebar`、`WorkbenchShell`、`ComposerCard`、`StepTimeline`、`CommandPalette`、`CodeCard` / `DiffView`。 |
| `apps/playground/` (`@sukit/playground`) | 轻量独立 Vite 组件与主题实时验收台，支持一键切换 5×2 主题与 `Ctrl+K` 命令面板。 |
| `scripts/check-ui-boundaries.mjs` | 精简边界校验脚本（<100 行），仅守护 3 条硬边界：不引入第二套完整 UI 库、不深层导入 `@sukit/*/src/`、消费端 CSS 不覆盖 `.sk-*` 私有类。 |
| `tests/` | 令牌层、零 `!important` 契约与边界门禁回归测试。 |

## 常用命令（在 `SuVenir` 根目录执行）

```powershell
npm run sukit:playground   # 启动 Vite Playground (http://127.0.0.1:5174)
npm run sukit:typecheck    # 校验 tokens / primitives / workbench / playground 类型
npm run sukit:test         # 运行 SuKit v2 契约单测
npm run sukit:build        # 构建 Playground 生产包
node SuKit/scripts/check-ui-boundaries.mjs --project SuDex
node SuKit/scripts/check-ui-boundaries.mjs --project SuTerm
```
