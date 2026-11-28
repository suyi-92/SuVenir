# SuTerm 开发约定

继承 [SuVenir 约定](../AGENTS.md)。以下路径相对 SuTerm 工程根，功能、架构与命令见 [README](README.md)。

## 桌面构建与占用保护

- 日常开发包位于 `src-tauri/target/release/suterm.exe`（或对应 debug 构建），整个 `src-tauri/target/` 由 Git 忽略，不跟踪 `target/stable/` 二进制。
- 明确需要构建、更新或替换开发 EXE 时，先核对 PID、可执行文件绝对路径、工程归属、任务及 SSH 会话状态。持续授权仅覆盖已确认空闲的本工程构建实例。其他安装、其他路径或任务的进程留在原处。
- 活动或状态未知的 SSH／SFTP 会话、所属不明的子进程及未确认空闲的窗口均保护，保留现场并报告占用。不得因进程同名、EXE 路径相符或构建失败便关闭。
- 对已核实空闲的目标先正常关闭，等待所属 SSH 子进程退出。正常退出受阻或文件持续占用时，重新核实 PID、路径、空闲状态及父子关系，仅可终止该构建实例与仍归属它的空闲子进程。期间状态变化或不明即停。
- 允许的实例退出后，从 `SuTerm/` 执行 `npm.cmd run desktop:build`。核对构建退出码、Release EXE 的绝对路径、修改时间和实际替换结果，交付新版 EXE 路径。

## 依赖与验证

- 通过根 workspace 消费 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 及 `lucide-react`。遵循 [SuKit 边界](../SuKit/AGENTS.md)，从 SuTerm 根执行 `node ../SuKit/scripts/check-ui-boundaries.mjs --project .`。
- `vendor/`、`patches/` 保存内置 OpenSSH/SFTP 补丁与运行依赖，未经明确要求不得清理。一次性验证脚本与输出归 `.local/<任务名>/`。
- Web 界面变更按父规则在隔离预览中验收。SSH 会话、宿主进程或原生行为另列。纯文档只核对目标、差异、编码（UTF-8 无 BOM + CRLF）及必要引用。
