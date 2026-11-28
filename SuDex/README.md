# SuDex

SuDex 是基于 Rust + Tauri v2 + SuKit v2 构建的 Windows 原生多协议智能编程与运维工作台，同时产出独立桌面应用 `sudex.exe` 与可嵌入 `SuTerm` `360px` 右侧栏的宿主无关组件包 `@sudex/ui`。

## 核心能力概览

- **多步 Coding Agent 循环与分级安全审批**：
  - 内置「检索观察 → 计划制定 → 受控改码 → 编译验证 → Git 交付」多步工具循环（上限 16 拍防死循环，支持中途 `Steer` 插话纠偏、`Alt+Enter` 下一轮排队与一键中断）。
  - 支持 `请求批准`、`自动批准改码 (WorkspaceAuto)`、`完全访问权限` 与 `规划只读模式 (PlanOnly)` 四档策略（`Shift+Tab` 快捷切换），以及工作区级只读/构建命令前缀白名单（拦截管道、重定向、命令拼接与高危解释器）。
- **原子文件修改与全量可回退账本**：
  - 提供单文件乐观锁编辑 `file_edit`、跨文件原子补丁 `apply_patch`（支持 V4A Patch 与结构化 JSON，含增/改/移/删、四级渐进模糊上下文匹配与 TOCTOU 二次 SHA-256 校验，中途失败全量回滚）及回复代码块一键「预览并应用」。
  - SQLite `thread_file_changes` 持久账本支持按单步撤销、按文件净变更聚合（Unified / Split 并排对比）回退及整轮多文件原子回退。
- **Git 工作树隔离与结构化审阅交付**：
  - 支持一键创建独立 Git Worktree 分支并行改码、右侧抽屉实时查看工作树增删改状态与差异、勾选文件填写中文信息本地提交（硬拦截 `.env` / 私钥提交）及一键合入主分支回收临时工作树。
  - 内置 `/review`（自动采集真实 Git Diff 结构化审阅）、`/init`（生成或更新 `AGENTS.md`）、`/compact`（上下文无损摘要压缩）与 `$skill-name` 技能规范显式直注。
- **子智能体委派、后台进程管控与受控网页提取**：
  - 内置只读上下文隔离的 `delegate_subagent`（`explore` / `review`）、结构化澄清卡片 `ask_user_question`、大于 `16 KiB` 工具输出自动落盘按行翻阅 `SpillStore` / `tool_output_read`。
  - `command_run` 支持 Windows Job Object + `CREATE_NO_WINDOW` 受管子进程树、流式终端输出、后台常驻服务脱离运行与右侧栏实时日志查看及一键终止。
  - 内置只读 `web_fetch` 网页文档提取，强制 `https://`、DNS 解析结果全量公网 IP 校验与固定（拦截环回、私网、云元数据 `169.254.169.254` 及 IPv4-mapped IPv6 重绑定）并按域名粒度发起内联授权。
- **三协议原生续接、长程韧性自愈与高频键盘工作流**：
  - 原生适配 OpenAI Responses（`/v1/responses`）、Anthropic Messages（`/v1/messages`）与 OpenAI Chat Completions 兼容接口；`items` 与 `provider_continuations` 物理分表，同会话跨模型切换自动轮换 `segment_id` 安全降级。
  - 长程运行韧性：达到有效窗口 `90%` 水位线自动触发无损摘要压缩（`Auto-Compact`），上游返回 `context_length_exceeded` 时同轮自动压缩并无感重发；瞬态 `429` / `502` / `503` / `504` 与网关连接抖动支持解析 `Retry-After` 指数退避自动重连（上限 3 次，等待期间点击停止毫秒级立即中断）；同拍只读工具批次最高 `6` 路并发执行并按确定性顺序入库。
  - 多源输入与日常会话管理：支持纯文本/报错日志拖拽与选择附加（硬拦截 `.env`/私钥，`> 12 KiB` 大日志自动落盘 `SpillStore` 折叠首尾并支持 `tool_output_read` 按行检索）、`@目录/` 两层受界目录树摘要引用、会话内联重命名（同步更新 FTS5 全文检索索引）及会话导出为本地 `.md` 文件。
  - 支持 API 真实 Token 锚定、KV 缓存命中率、预估费用与缓存节省金额核算（支持网关自定义计费倍率及本地回环免计费识别）。
  - 内置 `Ctrl+K` 全局命令面板、`Ctrl+F` 会话内全文查找（自动展开折叠执行组定位匹配项）、`Ctrl+H` SQLite FTS5 `trigram` + 中文 1～2 字短词毫秒级历史秒搜，以及沙箱化 HTML / SVG / GFM 表格产物预览。
- **双宿主严格隔离与 SuKit v2 零债务边界**：
  - 独立端挂载 `sudex-local-tools`（内置物理路径边界与 `target/stable`、`.git`、`.ssh`、`.env` 写保护）；`SuTerm` 宿主挂载专属 `SuTermToolProvider`（仅开放只读终端观察与受权 SFTP 传输，零任意本机命令注入），共享 Windows 凭据管理器 `SuDex/provider-key/v1/*` 密钥箱。
  - 统一通过根 npm workspace 消费 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 与 `lucide-react`，零 `.sk-*` 私有类覆盖、零 `!important`、零 `dangerouslySetInnerHTML`。

## 目录结构

- `crates/protocol/`：纯传输 DTO 与事件载荷协议层（`sudex-protocol`）
- `crates/runtime/`：多协议 Agent 运行时、子智能体、受控 `web_fetch`、SQLite 历史/编辑账本与 Windows 凭据箱（`sudex-runtime`）
- `crates/local-tools/`：工作区边界守卫、`file_edit` / `apply_patch`、Git Worktree 协作、SuKit 门禁与受管子进程工具集（`sudex-local-tools`）
- `packages/ui/`：宿主无关的 React 工作台对话、命令面板、并排 Diff、产物预览、Git 面板与设置组件库（`@sudex/ui`）
- `apps/desktop/`：独立桌面应用前端壳与 Tauri v2 原生宿主（`sudex-desktop` → `sudex.exe`）
- `tests/`：前端单元测试与 Playwright 无头隔离浏览器 E2E 回归测试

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
