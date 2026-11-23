# SuDex

SuDex 是 Windows 原生双协议智能对话与工作台助手，同时产出独立桌面应用 `sudex.exe` 与可无缝嵌入 `SuTerm` 360px 侧栏的共享界面包 `@sudex/ui`。

## 核心特性（Stage 1）

- **双协议族流式适配与同会话切模型**：原生支持 OpenAI Responses（`/v1/responses`）、Anthropic Messages（`/v1/messages`）与 OpenAI Chat Completions 兼容协议（DeepSeek / OpenRouter / Ollama 本地）。同一次对话中可随时切换 Claude、GPT、DeepSeek 或本地模型；流式生成途中切换自动预约为“下一轮生效”。
- **可移植事实与私有续接物理隔离**：SQLite 中将用户/助手/动作可见事实（`items`）与厂商私有续接状态（`provider_continuations`）物理分表，绑定 `segment_id` 与 `history_prefix_hash`，彻底杜绝跨模型切换时的 400 协议污染与私有推理外泄。
- **中文历史毫秒级秒搜**：基于 SQLite FTS5 `trigram` 索引结合 1～2 字中文短词参数化 `LIKE ... ESCAPE '\'` 回退，点开历史视图（或按 `Ctrl+H`）搜索框立即获焦，输入“证书”“端口”“锁”等短词实时定位并跳转高亮对应消息。
- **系统凭据箱密钥保管与外发确认**：API Key 存入 Windows 凭据管理器并使用 `Zeroizing` 擦除内存；公网地址强制 `https://`，`http://` 仅放行本地回环；含本地模型历史的会话首次切往公网服务商时执行一次性外发确认拦截。
- **零债务消费 `@sukit/core@0.4.29`**：严格遵守 SuKit 组件所有权边界，安全纯 React Markdown 代码块渲染（零 `dangerouslySetInnerHTML`），完整适配中文输入法 `compositionstart/end` 与宽屏 / `360px` 窄侧栏双形态零横向溢出。

## 目录结构

- `crates/protocol/`：纯 DTO 协议层（`sudex-protocol`）
- `crates/runtime/`：多协议流式运行时、SQLite 历史检索、Windows 凭据箱与三阶段 `ToolProvider` 接口（`sudex-runtime`）
- `packages/ui/`：宿主无关的 React 对话、历史秒搜与模型配置组件（`@sudex/ui`）
- `apps/desktop/`：独立桌面应用前端壳与 Tauri 宿主（`sudex-desktop` -> `sudex.exe`）
- `vendor/`：固定消费的 `sukit-core-0.4.29.tgz` 归档及 SHA-256 校验文件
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
