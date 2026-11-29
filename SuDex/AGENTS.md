# SuDex 开发约定

本文件细化 [SuVenir 总根开发约定](../AGENTS.md)，约束 `SuDex/` 工程内的协议层、运行时内核、可嵌入 UI 组件包与独立桌面端开发。

## 目录与职责边界

| 位置 | 职责 |
| --- | --- |
| `crates/protocol/` (`sudex-protocol`) | 仅依赖 `serde` / `serde_json`，定义可向后兼容的 `camelCase` DTO、事件与会话作用域 `WorkspaceScopeInput`。 |
| `crates/runtime/src/` (`sudex-runtime`) | `lib.rs` 管理会话生命周期、主工具循环、内联审批与中断。`context.rs` 编译三种协议请求，按 4 轮阶梯折叠历史。`compaction.rs` 为手动与自动压缩复用当前会话的请求前缀。 |
| 运行时管理接口 | `providers_api.rs` 管理供应商配置与外部目的地授权。`extensions_api.rs` 管理技能、提示词与 MCP 配置。`workspace_ops.rs` 管理工作区、Git Worktree、后台进程及文件修改账本的撤销和回退。 |
| 运行时规则与工具 | `skills.rs` 有界扫描技能，沿访问路径按需加载子目录 `AGENTS.md` / `CLAUDE.md`，展开 `.agents` / `.claude` 自定义斜杠命令。`mcp.rs` 提供按轮冻结的工具目录与路由，可用外部工具超过 16 个时改用检索和调用入口。`codex_import.rs` 有界只读解析本地多源 MCP 配置。 |
| 运行时观测与委派 | `thread_memory.rs` 观测已接触文件与 Git 分支的变化，比较请求前缀并记录缓存诊断。`subagent.rs` 执行只读探索与审阅。`history.rs` 管理 SQLite 历史和 FTS5 检索。 |
| `crates/local-tools/src/` (`sudex-local-tools`) | `LocalCodingToolProvider` 提供 `file_edit`、`apply_patch`、`sukit_context` 与 `sukit_check` 等工具。`path_guard.rs` 的 `PinnedWriteTarget` 在 Windows 固定非重解析点父目录句柄直至原子写入完成。`file_edit` 与 `apply_patch` 提交前复核目标哈希。`patch.rs` 依次按原文、去行尾空白、去首尾空白、归一化 Unicode 标点与空格四级定位。`worktree.rs` 在删除或成功合入后的回收阶段配合后台进程管理释放目录锁。 |
| `packages/ui/src/` (`@sudex/ui`) | `SuDexPanel.tsx` 持有会话状态与回调，通过 `SuDexClient` 调用宿主。文件补全、技能查询与启停、提示词和 MCP 导入均传当前 `WorkspaceScopeInput`。显式 `workspaceRoot` 优先，空串 `""` 表示无工作区。按 `threadId` 查询时直接使用会话持久化的绑定目录（含 Worktree），通用会话保持无目录。仅未传作用域时使用全局工作区。组件包不得直接导入 `@tauri-apps/api`。 |
| `packages/ui/src/panel/` | `ComposerFrame.tsx` 渲染输入区、补全菜单及底部浮层，`PanelHeader.tsx` 渲染工作区与会话顶栏。`TranscriptRows.tsx` 渲染消息、工具动作与审批行，流式思考自动展开，在正文开始或流结束时收起，连续命令由 `CommandCluster` 二级折叠。`ModelReasoningControls.tsx` 提供模型与推理控件。`ChangesDrawer.tsx` 组装变更与源码预览抽屉，`GitWorkingTreePane.tsx` 展示 Git 工作树，`ArtifactPreviewPane.tsx` 预览产物。`SettingsSubView.tsx` 组装设置页，`CommandPalette.tsx` 渲染命令面板。 |
| `apps/desktop/` (`sudex-desktop`) | Vite + React 前端壳与 `src-tauri` 独立桌面应用（`sudex.exe`），提供本地工作区目录绑定、工作区宽屏与 `360px` 窄侧栏同源预览。 |
| `tests/` | 前端单元检查与 Playwright 无头隔离浏览器回归测试。 |

工作区写入须拦截 `.git`、`.ssh` 和 `.env*` 等敏感路径。Windows 命令使用 Job Object 管理子进程树，以 `CREATE_NO_WINDOW` 离屏启动。`command_run` 与 `command_bg_start` 共用 `OnceLock` 无窗口探测结果，优先选用 `pwsh.exe`（PowerShell 7+），探测失败回退至 `powershell.exe`（5.1）。两者均静默进度流并使用 UTF-8。只读 Cmdlet 可按前缀授权，含管道、链式操作或重定向的命令须单独审批。

SuDex 对其打开的任何工作区实施 `target/stable` 保护，包括嵌套路径。规范化路径后拒绝写入、覆盖、删除及用该目录运行命令，命令入口同样检查。运行时硬拦截与回归用例持续适用，与 SuTerm 的产物布局无关。

## UI 边界与验收门禁

- 统一通过根 npm workspace 消费 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 与 `lucide-react`（遵循 `../SuKit/AGENTS.md` 三条硬红线：不引入第二套完整 UI 库、不深层导入 `@sukit/*/src/`、不在消费端 CSS 覆盖 `.sk-*` 私有类或使用 `!important`）。
- 在 SuDex 根运行边界门禁 `node ../SuKit/scripts/check-ui-boundaries.mjs --project .` 必须零违规通过。
- 涉及界面、样式或交互改动时，遵循总根 `../AGENTS.md` 在隔离 Web 预览中验收页面，原生宿主另列，并辅以现有单测与 Playwright 回归。

## 安全与可靠性红线

1. **凭据隔离**　供应商 API Key 通过 Windows 凭据管理器（`SuDex/provider-key/v1/*`）持久化。设置和测试可接收临时密钥输入，返回的供应商配置仅标记是否已配置密钥。SQLite 的 `providers`、`items`、`history_fts` 禁止存入明文密钥。
2. **协议续接隔离**　产品历史 `items` 与私有续接块 `provider_continuations` 分表。跨模型切换轮换 `segment_id` 并核对 `history_prefix_hash`，私有推理块仅在匹配的段内续接，禁止进入全文索引。Anthropic 按原序回放签名 `thinking` 和加密 `redacted_thinking` 块；加密载荷只保存在私有续接记录中。Anthropic Messages 合并相邻同角色内容，保持 `user` 与 `assistant` 严格交替。OpenAI Chat Completions 的 `role: "system"` 仅限首条。最后一条 `user` 消息之前的所有 `assistant` 消息须剥离 `reasoning_content` 和 `reasoning_details`。
3. **半截流与崩溃安全**　SSE 按换行缓冲完整行后严格解码 UTF-8。半截工具调用不得进入准备与执行阶段。启动时将残留运行中的轮次与动作分别收口为 `interrupted` 与 `unknown`，禁止自动重放请求。
4. **后台验收**　自动化测试、构建与回归默认在后台无头执行。纯文档改动只核对目标文件、差异、编码、路径和命令。
5. **本地 MCP 导入**　工作区 `.mcp.json`、`~/.codex/config.toml` 与 `~/.claude.json` 只读打开普通非重解析点配置文件，每个文件上限 8 MiB。忽略 `env` 和 `headers` 中的明文密钥，导入记录一律为 `enabled: false`、`AlwaysAsk`。
6. **轮末复验**　Stop Gate 仅核对本轮工具写过的文件和本轮启动的后台句柄。文件被外改、最近验证失败、验证通过后又有写入，或仍有本轮进程运行时，在有剩余步数时合并为一条同轮 `SystemNotice`，最多提醒一次。
7. **受管 Worktree 回收**　删除工作树或成功合入后回收目录前，先终止归属该工作树的后台进程并释放句柄。合入冲突回退时保留工作树及运行中的进程。
