# SuDex 开发约定

本文件细化 [SuVenir 总根开发约定](../AGENTS.md)，约束 `SuDex/` 工程内的协议层、运行时内核、可嵌入 UI 组件包与独立桌面端开发。

## 目录与职责边界

| 位置 | 职责 |
| --- | --- |
| `crates/protocol/` (`sudex-protocol`) | 纯传输 DTO 与事件载荷定义，仅依赖 `serde` / `serde_json`，统一 `camelCase` JSON 合同，支持向后兼容反序列化，绝不包含明文密钥字段。 |
| `crates/runtime/` (`sudex-runtime`) | Agent 会话运行时：OpenAI Responses / Anthropic Messages / OpenAI Chat Completions 多步工具循环（`MAX_TOOL_ROUNDS = 16`）与流式 SSE 适配、三协议原生工具调用续接与跨模型切换自动降级、可移植产品事实与原生续接块物理分表、内联审批（允许一次 / 本会话允许 / 拒绝）与随时中断、SQLite + FTS5 trigram + 中文 1～2 字短词回退搜索、Windows 凭据箱密钥保管及启动崩溃收口。 |
| `crates/local-tools/` (`sudex-local-tools`) | 宿主级本地 Coding 工具集（`LocalCodingToolProvider`）：工作区规范化路径边界校验、封存目录 `target/stable` 与 `.git`/`.ssh`/`.env` 硬拒绝写保护、SHA-256 乐观锁 + TOCTOU 双重校验 `file_edit` + Unified Diff 生成、`sukit_context` 组件合同知识库、`sukit_check` 无头门禁执行及 Windows Job Object + `CREATE_NO_WINDOW` 受管命令子进程树清理。 |
| `packages/ui/` (`@sudex/ui`) | 纯 `SuDexClient` 驱动的极简对话、可展开动作轨迹、Unified Diff 着色视图、内联审批卡片、面板内历史秒搜与模型/API 设置组件库。严禁直接导入 `@tauri-apps/api`，便于独立桌面端与后续 `SuTerm` 360px 侧栏同源复用。 |
| `apps/desktop/` (`sudex-desktop`) | Vite + React 前端壳与 `src-tauri` 独立桌面应用（`sudex.exe`），提供本地工作区目录绑定、工作区宽屏与 `360px` 窄侧栏同源预览。 |
| `vendor/` | 固定消费的 `@sukit/core` 发布归档（`0.4.30`）与校验元数据。 |
| `tests/` | 前端单元检查与 Playwright 无头隔离浏览器回归测试。 |

## UI 所有权门禁（零基线债务）

- 开发或修改界面前必须遵循 `../SuKit/skills/sukit-ui/SKILL.md`，仅读取本工程 `node_modules/@sukit/core/` 公开合同。
- 本工程不设立 `ui-ownership-baseline.json` 豁免文件，所有 `.tsx` / `.css` 必须零违规通过：
  `node ../SuKit/scripts/check-ui.mjs --project . --strict --format json`
- 严禁手写裸 `<button>`、`<input>`、`<textarea>`、`<select>`、`<dialog>`、`<details>`、`<summary>` 或非受管 `role="button"`；严禁向 `@sukit/core` 组件传递 `className` / `style`；任何声明 `overflow: auto | scroll` 的简单类容器必须挂载 `ui-scroll-area`。

## 安全与可靠性红线

1. **凭据隔离**：API Key 仅进出 Windows 凭据管理器（`SuDex/provider-key/v1/*`），SQLite `providers`、`items`、`history_fts` 与前端 DTO 绝不存储或回显明文密钥。
2. **协议续接隔离**：`items`（可移植产品事实）与 `provider_continuations`（Anthropic 签名 `thinking`、OpenAI `response_id`、DeepSeek `reasoning_content`）物理分表；跨模型切换自动轮换 `segment_id` 并校验 `history_prefix_hash`，绝不跨协议混发私有推理块，且私有推理块绝不进入全文检索索引。
3. **半截流与崩溃安全**：SSE 按 `\n` 字节缓冲完整行后再做严格 UTF-8 解码；流式工具调用未收口前绝不触发 `ToolProvider::prepare` / `execute`；启动打开 SQLite 时自动将残留 `running` 轮次与操作收口为 `interrupted` / `unknown`，不自动重放网络请求。
4. **后台验收**：所有自动化测试、构建与回归默认在后台无头执行，不抢占用户前台窗口焦点。
