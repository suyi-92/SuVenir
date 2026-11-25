# SuTerm 开发约定

本文件适用于 `SuTerm` 工程目录，继承总根 [../AGENTS.md](../AGENTS.md) 全部约定。本文路径除注明绝对路径外均相对 `SuTerm` 工程根；功能说明、架构入口与检查命令见 [README.md](README.md)。

## 稳定版目录封存（硬性约束）

- `src-tauri/target/stable/`（含 `src-tauri/target/stable/suterm.exe`）为受 Git 跟踪的封存稳定版程序。**除非用户当次明确要求修改或更新 `stable`，否则任何代理、子代理、脚本或构建任务严禁修改、覆盖、删除或替换 `src-tauri/target/stable/` 下的任何文件，也不得修改 `.gitignore` / `.gitattributes` 中针对 `src-tauri/target/stable/` 的跟踪与二进制保护规则。**
- 日常执行 `npm.cmd run desktop:build` 仅输出并核验 `src-tauri/target/release/suterm.exe`；构建前关闭本工程 `SuTerm` 进程时必须核对 `Path`，**严禁关闭 `D:\SuMeshing\SuVenir\SuTerm\src-tauri\target\stable\suterm.exe` 实例**（除非用户当次明确要求更新 `stable`），以免中断用户正在使用的日常稳定版 SSH 会话。

## 日常构建、进程管理与工程边界

- **构建与进程关闭范围**：源码或界面修改需要桌面构建时，在 `SuTerm` 目录执行 `npm.cmd run desktop:build`，核对 `src-tauri/target/release/suterm.exe` 的退出码、修改时间与替换结果。关闭运行中 `SuTerm` 实例前，必须先检查进程 PID 与可执行文件绝对路径（`Path`），仅允许关闭 `src-tauri/target/release/`、`src-tauri/target/debug/` 及临时开发构建实例，优先正常关闭并等待所属 SSH 子进程退出。
- **桌面快捷方式区分**：用户桌面快捷方式 `SuTerm Stable.lnk` 指向封存稳定版 `src-tauri/target/stable/suterm.exe`，`SuTerm.lnk` 指向日常构建版 `src-tauri/target/release/suterm.exe`。日常开发与构建不得擅自改动稳定版快捷方式或其目标文件。
- **依赖边界与本地材料**：本工程通过总根 npm workspace 消费 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 与 `lucide-react`（遵循 `../SuKit/AGENTS.md` 三条硬红线，门禁命令 `node ../SuKit/scripts/check-ui-boundaries.mjs --project .`）；Rust 侧通过 `vendor/` 保留内置 OpenSSH/SFTP 补丁与运行依赖，一次性验证脚本与输出放在本工程 `.local/<任务名>/`。未经明确任务要求，不清理 `vendor/` 或 `patches/`。
- **验证与文档修改**：按总根 [../AGENTS.md](../AGENTS.md) 最小范围与验证约定执行（界面与交互改动默认在内置浏览器中完成实机验收）；纯文档修改仅核对目标文件、定向 diff、编码（UTF-8 无 BOM + `CRLF`）和必要引用，不启动无关构建或测试。
