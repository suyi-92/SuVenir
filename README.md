# SuVenir

SuVenir 是项目与共享库的总根目录。当前包含 Mono UI 共享组件工程，后续业务应用和其他库可以作为同级目录加入。各工程分别承担自己的业务、接口、依赖、构建与测试；总根负责导航和跨工程约定。

开发行为见 [AGENTS.md](AGENTS.md)。本文路径相对 SuVenir 总根；工程内部命令以对应工程 README 为准。

## Computer Use 使用限制

非必要情况下，不使用 Computer Use 技能，优先使用文件、命令行、API 和项目已有的自动化检查。确需使用时，必须先通过弹窗向用户申请，说明必要性、目标应用或窗口及拟操作范围；获得用户明确同意后，才能在批准范围内使用。

构建、截图或原生验证任务本身不视为 Computer Use 授权。未获同意或当前环境无法弹窗申请时，不执行该操作，继续处理可独立完成的工作，并如实说明未执行部分。

## 当前结构与后续位置

| 位置 | 用途 |
| --- | --- |
| [mono-ui-kit/](mono-ui-kit/README.md) | 共享 UI 工程；真正供应用引用的组件包是 `@mono-ui/core`，另含 UI Lab、桌面模板及发布、升级工具。 |
| `mono-ui-kit/packages/core/` | UI 的唯一公共实现：组件、语义动作、主题参数与页面模式。 |
| `mono-ui-kit/apps/ui-lab/` | 组件的开发与实际组合验证应用，包含自己的 Tauri 桌面宿主。 |
| 后续同级应用或库目录 | 有实际工程时再创建，分别维护职责和入口；当前没有预建这些项目。 |
| `.local/<任务名>/` | 按需创建的跨工程本地验证材料与输出，Git 忽略。单工程任务放回该工程自己的 `.local/`。 |
| `.git/`、`.gitignore` | 当前总仓库的历史和跟踪规则，目录整理时保留。 |

目前这里是一个 Git 仓库，`mono-ui-kit` 是普通子目录；npm workspace 仅覆盖其内部配置的 `packages/*` 和 `apps/*`。把另一个工程放在总根下，不会自动使其加入 npm workspace、共享依赖或源码联动。

## 组件如何供其他项目使用

Mono UI 的开发应用通过 Vite alias 引用组件源码；独立应用通过自己的 `vendor/` 引用明确版本的内部 `.tgz`，保存对应校验信息和锁文件。应用维护业务与平台集成，组件包维护公共显示和交互；同类控件共用同一实现。

组件升级由消费项目显式执行，先检查影响再安装、验证和构建。相同 Git 根不意味着所有项目必须同步升级。详细边界见 [Mono UI 架构](mono-ui-kit/docs/ARCHITECTURE.md)，打包与回退见 [版本管理](mono-ui-kit/docs/VERSIONING.md)。

当前 `app:create` 脚本仍生成到 `mono-ui-kit/projects/<名称>/`。这是现有脚手架的输出位置；后续同级应用的组织方式不改变这个已实现的行为，也不表示 `projects/` 可以当作缓存清理。

## 启动 Mono UI

在总根的 PowerShell 中执行：

```powershell
Set-Location .\mono-ui-kit
npm ci
npm run dev
```

浏览器开发页为 `http://127.0.0.1:5173/`。Windows 桌面开发可改用 `npm run desktop:dev`，所需环境和其他命令见 [Mono UI README](mono-ui-kit/README.md)。总根没有 npm 启动脚本。

## 文件与维护入口

正式测试、被文档引用的截图、固定组件包和用户数据各有用途。一次性探针放 `.local/`；工具默认的 `node_modules`、`dist`、Rust `target` 和测试输出按所属工程规则管理，不能仅凭忽略状态删除。

- [总根开发约定](AGENTS.md)：职责、复用、本地文件、清理与 Git 授权。
- [Mono UI 入口](mono-ui-kit/README.md)：工程目录、运行和文档导航。
- [Mono UI 文件与清理](mono-ui-kit/docs/FILES.md)：正式测试、缓存、截图、发布包和回退材料的具体区别。
- [Mono UI 当前交接](mono-ui-kit/START_HERE.md)、[实际验证记录](mono-ui-kit/docs/VALIDATION.md)：阶段信息与已执行范围；总根不重复维护测试通过状态。
