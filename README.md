# SuVenir

<p><img src="docs/assets/suvenir.png" alt="SuVenir 图标" width="96" height="96"></p>

SuVenir 是桌面工程与共享 UI 系统的统一 npm Workspace 根目录（单一 Git 仓库，工作分支为 `main`）。当前包含 **SuKit v2** 共享设计系统、**SuDex** 三协议智能工作台、**SuTerm** SSH 桌面工作台、**SuMemo** Windows 便签与任务工作台、**SuWifi** WLAN 守护工作台，以及 `awesome-design-md` 设计参考子模块。

开发行为与安全约束见 [AGENTS.md](AGENTS.md)。

## 隔离页面检查与 Computer Use

默认允许通过已有自动化检查本地隔离页面（Playground、测试夹具、无头浏览器上下文），包括布局、交互、截图与视觉检查，无需逐次确认；`computer-use` 技能及其 CUA 桌面控制入口仅在用户明确要求时使用。具体范围见 [开发约定](AGENTS.md#共享-ui-与隔离验收)。

## 目录结构

| 位置 | 用途 |
| --- | --- |
| [SuKit/](SuKit/README.md) | **SuKit v2** 共享设计系统：`@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench`、独立 Vite Playground、[DESIGN.md](SuKit/DESIGN.md) 与极简边界门禁 [check-ui-boundaries.mjs](SuKit/scripts/check-ui-boundaries.mjs)。 |
| [SuDex/](SuDex/README.md) | 原生智能对话与工作台助手，支持 OpenAI Responses、Anthropic Messages 和 OpenAI Chat Completions 三种协议。提供共享 UI 包 `@sudex/ui` 和无边框一体化标题栏 Windows 桌面端 `sudex.exe`，默认 `paper + light`，支持 5 套正交主题实时切换。 |
| [SuTerm/](SuTerm/README.md) | SSH 桌面工作台（OpenSSH 终端、多会话分屏、SFTP、主机监控、端口转发与常用指令），默认 `paper + dark`，保留 Windows 原生标题栏，支持 5 套正交主题并实时同步至独立子窗口。 |
| [SuMemo/](SuMemo/README.md) | Windows 原生桌面贴片便签、待办清单、日历排期与艾森豪威尔四象限工作台（`sumemo.exe`），默认 `pure + light`（无界纯白），支持无边框桌面贴片、Win32 贴桌面/置顶/穿透及 5×2 主题跨窗同步。 |
| [SuWifi/](SuWifi/README.md) | Windows WLAN 守护工作台。Tauri 管理窗口 `suwifi.exe` 与无界面的守护服务 `suwifi-service.exe` 配套交付，浏览器使用合成场景。 |
| [awesome-design-md/](awesome-design-md/README.md) | Git 子模块，提供 `DESIGN.md` 视觉参考（无需安装运行依赖）。 |
| `.local/<任务名>/` | 按需创建的本地临时验证材料与输出（Git 忽略）。 |

首次克隆后拉取子模块并安装根 Workspace 依赖：

```powershell
git submodule update --init --recursive
npm install
```

## 根 Workspace 常用命令

```powershell
# SuKit v2
npm run sukit:playground   # 组件与 5×2 主题实时验收台
npm run sukit:typecheck
npm run sukit:test
npm run sukit:build

# SuDex
npm run sudex:dev
npm run sudex:typecheck
npm run sudex:test
npm run sudex:build

# SuTerm
npm run suterm:dev
npm run suterm:typecheck
npm run suterm:test
npm run suterm:build

# SuMemo
npm run sumemo:dev
npm run sumemo:typecheck
npm run sumemo:test
npm run sumemo:build

# SuWifi
npm run suwifi:dev
npm run suwifi:verify
npm run suwifi:test:e2e
npm run suwifi:test:preview
npm run suwifi:desktop:build
npm run suwifi:desktop:bundle  # 可选 NSIS 打包

# UI 边界门禁
node SuKit/scripts/check-ui-boundaries.mjs --project SuDex
node SuKit/scripts/check-ui-boundaries.mjs --project SuTerm
node SuKit/scripts/check-ui-boundaries.mjs --project SuMemo
node SuKit/scripts/check-ui-boundaries.mjs --project SuWifi
```

## 维护入口

- [总根开发约定](AGENTS.md)：扫描/遍历硬约束、Workspace 协作与 Git 规范。
- [SuKit 入口](SuKit/README.md) · [SuKit 设计规范](SuKit/DESIGN.md) · [SuKit 约定](SuKit/AGENTS.md)
- [SuDex 入口](SuDex/README.md) · [SuDex 约定](SuDex/AGENTS.md)
- [SuTerm 入口](SuTerm/README.md) · [SuTerm 约定](SuTerm/AGENTS.md)
- [SuMemo 入口](SuMemo/README.md) · [SuMemo 约定](SuMemo/AGENTS.md)
- [SuWifi 入口](SuWifi/README.md) · [SuWifi 约定](SuWifi/AGENTS.md) · [构建](SuWifi/docs/BUILD.md) · [验收](SuWifi/docs/ACCEPTANCE.md)
