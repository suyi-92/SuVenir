# SuDex

SuDex 是 Windows 原生双协议智能对话与工作台助手，同时产出独立桌面应用 `sudex.exe` 与可无缝嵌入 `SuTerm` 360px 侧栏的共享界面包 `@sudex/ui`。

## 核心特性（Stage 2 & Stage 3）

- **多步 Coding Agent 循环与内联审批闭环**：运行时内置「观察 → 行动 → 验证 → 交付」多步工具编排（上限 16 拍防死循环），支持动作前生成精确 Unified Diff 或传输计划并在对话内发起「允许一次 / 本会话允许 / 拒绝」确认，等待审批与执行途中均可一键停止并清理后台子进程树。
- **双宿主架构与能力严格隔离（独立端 `sudex.exe` + `SuTerm` 右侧 `360px` 侧栏）**：独立端挂载 `sudex-local-tools` 提供本地受管代码工作区工具链；`SuTerm` 宿主通过 `sudex_host` 挂载专属 `SuTermToolProvider`（绝不依赖 `sudex-local-tools`，不开放任意本机文件读写或本机命令执行），仅提供只读终端输出观察（零 `ssh_write` 命令注入）与基于 `LocalWorkspace` `Grant` 句柄及内联审批的受权 SFTP 上传/下载任务入队及后台 `Operation` 终态实时回写，两端通过 Windows 凭据管理器共享 `SuDex/provider-key/v1/*` 密钥命名空间。
- **本地安全工具链与 SuKit 原生自举能力（独立端）**：`sudex-local-tools` 提供 `workspace_list`、`workspace_search`、`file_read`（含全文 SHA-256）、`sukit_context`（自动加载 `@sukit/core` 公开合同与 `sukit-ui` Skill）、`file_edit`（SHA-256 乐观锁 + TOCTOU 二次校验 + Unified Diff）、`sukit_check`（无窗口调用真实 `check-ui.mjs --strict --format json` 门禁自愈）与 `command_run`（`CREATE_NO_WINDOW` + Windows Job Object 进程树管控），内置工作区物理路径边界与 `target/stable`、`.git`、`.ssh`、`.env` 硬拒绝保护。
- **三协议原生工具续接与同会话切模型**：原生支持 OpenAI Responses（`/v1/responses`）、Anthropic Messages（`/v1/messages`）与 OpenAI Chat Completions 兼容协议（DeepSeek / OpenRouter / Ollama 本地）的工具调用及结果对齐；跨模型切换自动轮换 `segment_id` 并将旧协议工具动作无损降级为可移植文本摘要，彻底杜绝 400 协议污染与私有推理外泄。
- **中文历史毫秒级秒搜**：基于 SQLite FTS5 `trigram` 索引结合 1～2 字中文短词参数化 `LIKE ... ESCAPE '\'` 回退，点开历史视图（或按 `Ctrl+H`）搜索框立即获焦，输入“证书”“端口”“延迟”“锁”等短词实时定位并跳转高亮对应消息。
- **系统凭据箱密钥保管与外发确认**：API Key 存入 Windows 凭据管理器并使用 `Zeroizing` 擦除内存；公网地址强制 `https://`，`http://` 仅放行本地回环；含本地模型历史的会话首次切往公网服务商时执行一次性外发确认拦截。
- **零债务消费 `@sukit/core@0.4.30`**：严格遵守 SuKit 组件所有权边界，纯 React Markdown 代码块与 Unified Diff 着色视图（零 `dangerouslySetInnerHTML`），完整适配中文输入法 `compositionstart/end` 与宽屏 / `360px` 窄侧栏双形态零横向溢出。

## 目录结构

- `crates/protocol/`：纯 DTO 协议层（`sudex-protocol`）
- `crates/runtime/`：多协议多步 Agent 运行时、内联审批协调、SQLite 历史检索与 Windows 凭据箱（`sudex-runtime`）
- `crates/local-tools/`：工作区安全边界、SHA-256 乐观锁文件补丁、SuKit 知识库/门禁与受管子进程工具集（`sudex-local-tools`）
- `packages/ui/`：宿主无关的 React 对话、动作/Diff 视图、内联审批、历史秒搜与模型配置组件（`@sudex/ui`）
- `apps/desktop/`：独立桌面应用前端壳与 Tauri 宿主（`sudex-desktop` -> `sudex.exe`）
- `vendor/`：固定消费的 `sukit-core-0.4.30.tgz` 归档及 SHA-256 校验文件
- `tests/`：前端单元测试与 Playwright 隔离浏览器交互测试

## 常用命令

在 `SuDex/` 目录下执行（PowerShell 调用 Cargo / Tauri 时确保包含 `~/.cargo/bin`）：

```powershell
# SuKit 所有权门禁 + TypeScript 类型检查 + 前端单测 + Vite 生产构建
npm.cmd run verify

# Playwright 无头隔离浏览器 E2E 回归（宽屏 + 360px 侧栏 + 明暗主题 + 中文 IME + 短词历史秒搜）
npm.cmd run test:e2e

# Rust 全工作区静态检查与本地 HTTP SSE 模拟联调测试
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
cargo test --workspace

# 构建独立桌面端程序 apps/desktop/src-tauri/target/release/sudex.exe
npm.cmd run desktop:build
```
