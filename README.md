# SuVenir

<p><img src="docs/assets/suvenir.png" alt="SuVenir 图标" width="96" height="96"></p>

SuVenir 是项目与共享库的总根目录。当前包含 SuKit 共享组件工程、SuTerm SSH 桌面工作台和 awesome-design-md 设计参考子模块，后续业务应用和其他库可以作为同级目录加入。各工程分别承担自己的业务、接口、依赖、构建与测试；总根负责导航和跨工程约定。

开发行为见 [AGENTS.md](AGENTS.md)。本文路径相对 SuVenir 总根；工程内部命令以对应工程 README 为准。

## 隔离页面检查与 Computer Use

默认允许通过已有自动化检查本地隔离页面，包括布局、交互、截图与视觉检查，无需逐次确认；`computer-use` 技能及其 CUA 桌面控制入口仅在用户明确要求时使用。具体范围见 [开发约定](AGENTS.md#隔离页面检查与-computer-use)。

## 当前结构与后续位置

| 位置 | 用途 |
| --- | --- |
| [SuKit/](SuKit/README.md) | 共享 UI 工程；真正供应用引用的组件包是 `@sukit/core`（`0.4.28` 及更早历史归档保留 `@mono-ui/core`），另含 UI Lab、桌面模板及发布、升级工具。 |
| [SuTerm/](SuTerm/README.md) | SSH 桌面工作台，包含主机管理、真实 OpenSSH 终端、通用与专用密钥登录、多会话与分屏、SFTP 传输，以及右侧 360px 嵌入式 SuDex 智能助手侧栏（只读终端上下文观察与受权 SFTP 队列联动），提供浏览器配置页和 Windows 桌面入口。 |
| [SuDex/](SuDex/README.md) | 原生双协议智能对话与工作台助手，包含多协议流式会话内核、中文历史秒搜、可嵌入 `SuTerm` 侧栏的共享 UI 包 `@sudex/ui` 与 Windows 独立桌面端。 |
| [awesome-design-md/](awesome-design-md/README.md) | Git 子模块，来自 [suyi-92/awesome-design-md](https://github.com/suyi-92/awesome-design-md)，提供网站 DESIGN.md 设计参考；内容位于 `design-md/`。 |
| `SuKit/packages/core/` | UI 的唯一公共实现：组件、语义动作、主题参数与页面模式。 |
| `SuKit/apps/ui-lab/` | 组件的开发与实际组合验证应用，包含自己的 Tauri 桌面宿主。 |
| 后续同级应用或库目录 | 有实际工程时再创建，分别维护职责和入口；当前没有预建这些项目。 |
| `.local/<任务名>/` | 按需创建的跨工程本地验证材料与输出，Git 忽略。单工程任务放回该工程自己的 `.local/`。 |
| `.git/`、`.gitignore` | 当前总仓库的历史和跟踪规则，目录整理时保留。 |

目前这里是一个 Git 仓库，`SuKit` 是普通子目录；npm workspace 仅覆盖其内部配置的 `packages/*` 和 `apps/*`。把另一个工程放在总根下，不会自动使其加入 npm workspace、共享依赖或源码联动。

`awesome-design-md` 由总仓库记录具体提交，作为文档与设计资源参考使用，无需安装运行依赖，也没有接入本地构建或测试。首次克隆总仓库后，在总根执行以下命令拉取已记录版本的子模块：

```powershell
git submodule update --init --recursive
```

## 组件如何供其他项目使用

SuKit 的开发应用通过 Vite alias 引用组件源码；独立应用通过自己的 `vendor/` 引用明确版本的内部 `.tgz`，保存对应校验信息和锁文件。应用维护业务与平台集成，组件包维护公共显示和交互；同类控件共用同一实现。

组件升级由消费项目显式执行，先检查影响再安装、验证和构建。相同 Git 根不意味着所有项目必须同步升级。详细边界见 [SuKit 架构](SuKit/docs/ARCHITECTURE.md)，打包与回退见 [版本管理](SuKit/docs/VERSIONING.md)。

当前 `app:create` 脚本仍生成到 `SuKit/projects/<名称>/`。这是现有脚手架的输出位置；后续同级应用的组织方式不改变这个已实现的行为，也不表示 `projects/` 可以当作缓存清理。

## 启动 SuKit

在总根的 PowerShell 中执行：

```powershell
Set-Location .\SuKit
npm ci
npm run dev
```

浏览器开发页为 `http://127.0.0.1:5173/`。Windows 桌面开发可改用 `npm run desktop:dev`，所需环境和其他命令见 [SuKit README](SuKit/README.md)。总根没有 npm 启动脚本。

## 文件与维护入口

正式测试、被文档引用的截图、固定组件包和用户数据各有用途。一次性探针放 `.local/`；工具默认的 `node_modules`、`dist`、Rust `target` 和测试输出按所属工程规则管理，不能仅凭忽略状态删除。

- [总根开发约定](AGENTS.md)：职责、复用、本地文件、清理与 Git 授权。
- [SuTerm 入口](SuTerm/README.md)、[SuTerm 开发约定](SuTerm/AGENTS.md)：SSH 桌面工作台说明、`src-tauri/target/stable/` 稳定版封存约束与日常构建边界。
- [SuDex 入口](SuDex/README.md)、[SuDex 开发约定](SuDex/AGENTS.md)：双协议对话助手、协议续接隔离与 `@sudex/ui` 组件边界。
- [SuKit 入口](SuKit/README.md)：工程目录、运行和文档导航。
- [SuKit 文件与清理](SuKit/docs/FILES.md)：正式测试、缓存、截图、发布包和回退材料的具体区别。
- [SuKit 当前交接](SuKit/START_HERE.md)、[实际验证记录](SuKit/docs/VALIDATION.md)：阶段信息与已执行范围；总根不重复维护测试通过状态。
