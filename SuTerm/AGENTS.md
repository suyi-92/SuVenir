# SuTerm 开发约定

本文件适用于 `SuTerm` 工程目录，继承总根 [../AGENTS.md](../AGENTS.md) 全部约定。本文路径除注明绝对路径外均相对 `SuTerm` 工程根；功能说明、架构入口与检查命令见 [README.md](README.md)。

## 日常构建、进程管理与工程边界

- **构建目录不纳入 Git 追踪**：`src-tauri/target/` 全目录（含 `release`、`debug` 等构建产物）统一由 `.gitignore` 忽略，不再在仓库中跟踪 `target/stable/` 二进制文件。
- **构建与进程关闭范围**：源码或界面修改需要桌面构建时，在 `SuTerm` 目录执行 `npm.cmd run desktop:build`，核对 `src-tauri/target/release/suterm.exe` 的退出码、修改时间与替换结果。关闭运行中 `SuTerm` 实例前，必须先检查进程 PID 与可执行文件绝对路径（`Path`），仅关闭本工程允许范围内的构建实例，优先正常关闭并等待所属 SSH 子进程退出。
- **依赖边界与本地材料**：本工程通过总根 npm workspace 消费 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 与 `lucide-react`（遵循 `../SuKit/AGENTS.md` 三条硬红线，门禁命令 `node ../SuKit/scripts/check-ui-boundaries.mjs --project .`）；Rust 侧通过 `vendor/` 保留内置 OpenSSH/SFTP 补丁与运行依赖，一次性验证脚本与输出放在本工程 `.local/<任务名>/`。未经明确任务要求，不清理 `vendor/` 或 `patches/`。
- **验证与文档修改**：按总根 [../AGENTS.md](../AGENTS.md) 最小范围与验证约定执行（界面与交互改动默认在内置浏览器中完成实机验收）；纯文档修改仅核对目标文件、定向 diff、编码（UTF-8 无 BOM + `CRLF`）和必要引用，不启动无关构建或测试。
