# SuDex

SuDex 是基于 Rust、Tauri v2 与 SuKit 的 Windows 编程工作台。独立端提供 `sudex.exe`，宿主无关的 React 组件包 `@sudex/ui` 支持宽屏与 360px 窄栏布局。

## 核心能力概览

- **会话与审批**　常规工具循环上限为 16 拍，Ultra 为 32 拍，同拍只读工具最多 6 路并发。`Shift+Tab` 切换审批模式，支持规划只读、写入确认、工作区自动和完全访问。工作区可配置命令前缀白名单。`Steer` 可中途插话，`Alt+Enter` 将消息排到下一轮。插话的引用与规则按消息 ID 分段保存在既有轮次上下文中，无需迁表，也不会改写首条消息的上下文。
- **轮末复验与截断重试**　Stop Gate 在自然结束前核对本轮写过的文件和启动的后台进程。遇到文件外改、验证失败、验证后再次写入或进程仍在运行，有剩余步数时只提醒一次，可停止临时进程或说明保留原因。遇到输出上限（`OutputLimit`）时丢弃半截工具调用，有余量则提示拆小输出并在同轮自动重试一次。
- **协议、压缩与缓存**　支持 OpenAI Responses、Anthropic Messages 和 OpenAI Chat Completions，产品历史与协议私有续接块分开存储。Anthropic 在同一模型段内按原序回传签名 `thinking` 与加密 `redacted_thinking` 块，加密内容仅用于 API 续接。手动 `/compact` 与自动压缩复用原 `system`、有序 `tools` 和工具调用已闭合的历史前段，仅在末尾追加摘要请求。达到有效上下文窗口的 90% 或收到上下文超限错误时可触发自动压缩。瞬态网络错误支持限次退避重试。旧 Spill 工具输出自第 5 轮起折叠，旧图自第 7 轮起卸载，两个切点均每 4 轮推进一次。
- **过程时间线**　流式思考自动展开，正文开始或流结束时自动收起，也可手动展开。连续命令归入二级命令束（`CommandCluster`），展开后可逐条查看输出与失败标记。已完成的过程组默认折叠，标题显示耗时和步骤统计。
- **用量诊断**　Usage 浮层在上游提供缓存计数时显示最近一步命中率，并指出请求前缀首先变化的层级，同时展示预估费用与缓存节省金额。
- **规则、技能与命令**　成功访问工作区路径或引用 `@文件`、`@目录/` 时，按祖先目录从浅到深加载 `AGENTS.md` / `CLAUDE.md`，每份规则在同一工作区、同一会话段只注入一次。项目与用户目录均支持 `.agents/skills`、`.codex/skills`、`.claude/skills`。在 `.agents/commands/*.md` 或 `.claude/commands/*.md` 定义的命令可从 `/` 或 `Ctrl+K` 选择，调用时才展开正文并替换 `$ARGUMENTS`。内置 `/commit [范围说明]` 采集当前会话工作区的 Git 状态与差异，核对范围并拟定中文提交信息。只读模式仅给出方案，执行模式可经审批工具或右侧 Git 工作树完成本地提交。同名自定义 `commit.md` 优先。内置 `/review` 采集 Git 差异，`/init` 生成或更新项目规则，`$skill-name` 可显式引用技能。
- **MCP 扩展**　按工作区 `.mcp.json`、Codex 的 `~/.codex/config.toml`、`~/.claude.json` 的顺序只读导入。Claude 配置内当前项目条目优先于全局同名条目。每个配置文件限 8 MiB，导入项默认禁用并逐次审批（`AlwaysAsk`），忽略环境变量和请求头中的密钥。工具目录在每轮开始时固定。可用外部工具不超过 16 个时直调，超过 16 个时先用 `mcp_tool_search` 查定义，再用 `mcp_tool_call` 调用，沿用原审批策略。
- **文件修改与撤销**　`file_edit` 按 SHA-256 校验单文件修改，`apply_patch` 支持 V4A 和结构化 JSON 补丁，以四级上下文匹配定位跨文件增、改、移、删。Windows 的 `PinnedWriteTarget` 固定非重解析点父目录句柄直至原子写入结束。回复中的代码块可预览后应用。修改账本支持按动作、文件净变更或整轮回退，支持 Unified 和 Split 差异视图。
- **多项目与 Git Worktree**　可创建隔离工作树并行开发，在变更抽屉查看差异、选择文件提交、合入主分支。从 UI 经宿主到运行时，文件补全、技能、自定义命令、提示词及 MCP 导入共享当前会话的工作区作用域。切换会话后，这些入口随之切换目录。删除工作树或成功合入后回收目录前，先终止所属后台进程并释放句柄。合入冲突时保留工作树和进程。
- **工具与会话操作**　`delegate_subagent` 支持只读探索与审阅，`ask_user` 显示结构化提问，`web_fetch` 按域名授权读取公网 HTTPS 文档。验证命令用 `command_run`，驻留服务用 `command_bg_start` 启动、`command_bg_stop` 停止。Windows 通过 `OnceLock` 缓存一次无窗口探测，优先使用 `pwsh.exe`（PowerShell 7+），失败时回退至 `powershell.exe`（5.1）。命令静默进度流并保留 UTF-8 输出；`Get-ChildItem`、`Get-Content` 等只读 Cmdlet 支持按前缀授权。超过 24 KiB 的普通工具输出转存后可用 `tool_output_read` 按行读取。支持文本与日志附件（超过 12 KiB 时保留首尾预览）、HTML / SVG / Markdown 产物预览、会话重命名和 Markdown 导出。`Ctrl+F` 查找当前会话，`Ctrl+H` 搜索历史。

## 目录结构

| 位置 | 主要职责 |
| --- | --- |
| `crates/protocol/` | 共享 DTO、工作区作用域与事件载荷。 |
| `crates/runtime/` | 会话与主工具循环、三协议请求编译与压缩、供应商与扩展管理、持久历史与工作区接口。 |
| `crates/local-tools/` | 路径保护、文件修改、Git Worktree、SuKit 门禁及后台进程管理。 |
| `packages/ui/src/` | `SuDexPanel.tsx` 持有面板状态，`panel/` 分工渲染消息行、模型控件、变更抽屉、设置与命令面板。 |
| `apps/desktop/` | Vite 前端入口与 Tauri 原生宿主。 |
| `tests/` | 前端单测与 Playwright 无头 E2E。 |

模块级职责和协议、安全约束见[工程开发约定](AGENTS.md)。

## 常用验证与构建命令

在 `SuDex/` 目录下执行（PowerShell 调用 Cargo / Tauri 时确保 `PATH` 含 `$env:USERPROFILE\.cargo\bin`）：

```powershell
# SuKit v2 UI 边界门禁 (0 violations) + TypeScript 类型检查 + 前端单测 + Vite 生产构建
npm.cmd run verify

# Playwright 无头隔离浏览器全量 E2E 回归（宽屏 + 360px 侧栏 + 明暗双主题 + 中文 IME）
npx.cmd playwright test

# Rust 全工作区单元测试与本地模拟联调回归
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
cargo test --workspace

# 构建独立桌面端发行程序 apps/desktop/src-tauri/target/release/sudex.exe
npm.cmd run desktop:build
```
