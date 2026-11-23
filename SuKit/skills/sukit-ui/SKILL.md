---
name: sukit-ui
description: 在消费 @sukit/core 的桌面或前端工程中新增、修改与验收界面的标准工作流与所有权门禁闭环。
---

# SuKit 消费端界面开发与验收工作流

本技能适用于所有固定消费 `@sukit/core`（含历史 `@mono-ui/core` 归档）的独立前端或 Tauri 桌面工程。修改或新增界面时，按以下 5 步执行取证、组合、门禁与交付闭环。

## 1. 确认消费端依赖身份（严禁猜版本或混读相邻源码）

动手前先核实目标工程实际安装的 UI 包版本与完整性，**禁止直接拿相邻 `SuKit/packages/core/src` 未发布源码代替消费端已安装合同**：

```powershell
node <SuKit>/scripts/check-ui.mjs --project <目标工程目录> --format json
```

也可直接核对目标工程的 `ui-system.json`、`package.json` 与 `node_modules/@sukit/core/package.json`。重点检查返回的 `targets[0].dependency`：

- `installedVersion` 与 `installedVerified`：确认本地物理安装包、`package-lock.json` 与 `vendor/*.tgz`（及 `.tgz.json` SHA-256）一致，且非未授权符号链接。
- `scrollArea`：确认当前消费版本是否支持公开 `.ui-scroll-area` 滚动控制器（`supported` / `unsupported` / `unknown`）。
- `paths`：直接使用脚本核实存在的包内绝对路径（`paths.apiDoc`、`paths.componentDocsDir`、`paths.declarations`、`paths.guidelinesDir`）。
- 若 `installedVerified === false` 或 `scrollArea === 'unknown'`，先按目标工程锁文件修复依赖安装或报告异常，不得带病猜接口编码。

## 2. 定向阅读已安装版本的公开合同

只从**目标工程自身** `node_modules/@sukit/core/` 读取本次任务涉及的文档与类型声明，不把整套文档一次性塞入上下文：

1. 入口总览与全局约定：`node_modules/@sukit/core/docs/API.md`
2. 目标组件专项说明：`node_modules/@sukit/core/docs/components/<组件名>.md`
3. 精确 Props 与导出类型：`node_modules/@sukit/core/dist/index.d.ts`、`node_modules/@sukit/core/dist/components.d.ts`
4. 视觉与流程边界（按需）：`node_modules/@sukit/core/dist/guidelines/DESIGN.md`、`WORKFLOW.md`

仅使用已安装版本真实导出的组件、变体（`variant`、`size`）、语义动作（`ActionButton`）与公开 CSS 变量；需要新共享能力时，必须走组件库兼容扩展与显式升级流程，不在业务工程内私造平行基础控件。

## 3. 遵守组件所有权与关键交互边界

### 组件与样式所有权红线

- **禁止手写受管原生控件**：业务 `.tsx` 中严禁手写裸 `<button>`、`<input>`、`<textarea>`、`<select>`、`<dialog>`、`<details>`、`<summary>`，也严禁在非共享组件上写 `role="button"` 绕过 `Button` / `IconButton` / `ActionButton`。
- **禁止覆盖共享组件外观与触碰私有结构**：
  - 严禁向 `@sukit/core` 导出的共享组件传入 `className` 或 `style` 覆盖外观；外围间距与网格排布由应用自有父容器承担。
  - 严禁从 `@sukit/core/src/*` 或 `@sukit/core/dist/*` 深层导入内部模块。
  - 严禁在页面 `.css` 中编写匹配私有 `.ui-*` 的选择器，或通过 `querySelector('.ui-...')` 等方式修改组件内部 DOM 属性、焦点与样式。
- **公开滚动标记例外（`.ui-scroll-area`）**：
  - `.ui-scroll-area` 是唯一允许应用主动挂载的 `.ui-*` 类名，且应用根部必须挂载在 `ThemeProvider` 下。
  - 当消费版本 `scrollArea === 'supported'` 时，应用 `.css` 中任何声明了 `overflow: auto | scroll`（含 `overflow-x` / `overflow-y`）的简单类容器，在 JSX 使用时**必须**同时带上 `ui-scroll-area`（例如 `className="session-list ui-scroll-area"`）。

### 两个关键行为合同（架构选型必读）

1. **`Dialog` / `ConfirmDialog` 初始焦点合同**：
   - 弹窗首次打开及关闭重开时，焦点固定落在具名弹窗面板本身，子控件上的 `autoFocus` 会主动让位，随后由用户通过 `Tab` / `Shift+Tab` 进入字段。
   - 因此，需要“点开立即输入过滤/搜索”的高频交互（如命令面板、历史搜索、快速跳转）**应设计为面板内嵌视图或自有受控浮层，不要硬套 `Dialog`**，更严禁通过 `querySelector('.ui-...')?.focus()` 强抢内部焦点。
2. **`LogView` 容量与虚拟化边界**：
   - `LogView` 面向约 500 条以内的有界任务/运行日志阅读，内置跟随控制但**无虚拟化**。
   - 超长对话流（Transcript）、海量终端输出或需按消息块交互的流式视图，应由应用自行组合受控滚动容器（挂载 `ui-scroll-area`）并自行管理分页或虚拟化，不要硬塞进 `LogView`。

## 4. 执行针对性验证门禁（最多自修 2 轮）

编码完成后，在后台命令行串行执行以下门禁；若发现违规，**最多自修 2 轮**，严禁通过修改 `check-ui.mjs` 规则、放大 `ui-ownership-baseline.json` 计数或删除检查脚本来混过门禁：

1. **改动文件零容忍检查**（自动关联项目 `src/` 下 CSS `overflow` 上下文，默认不加载存量基线）：
   ```powershell
   node <SuKit>/scripts/check-ui.mjs --project <目标工程目录> --files <改动文件1> <改动文件2> --strict --format json
   ```
   要求输出 JSON 中 `exitCode === 0`、`status === 'passed'` 且 `targets[0].activeFindingsCount === 0`。
2. **工程级存量棘轮与类型构建验证**：
   在目标工程根目录执行：
   ```powershell
   npm.cmd run ui:check
   npx tsc --noEmit
   ```
   或直接执行目标工程已接入门禁的 `npm.cmd run verify`，确保零新增所有权违规、类型检查与前端构建全部通过。

## 5. 诚实交付表述

- `check-ui.mjs` 通过仅证明**静态组件复用与所有权边界检查通过**，不代表布局观感、明暗对比、极端窄窗表现、键盘可达性或真实宿主交互已获视觉批准。
- 交付汇报必须如实列出：
  1. 核实消费的 `@sukit/core` 精确版本（如 `0.4.29`）；
  2. 新增/修改的业务文件清单；
  3. `--files --strict` 零容忍门禁、工程 `ui:check`（若含基线须如实说明存量基线匹配数而非声称“全工程零存量”）及 `tsc` / `verify` 的实际退出码；
  4. 尚未执行的原生桌面构建、浏览器交互或待人工确认的视觉项。
