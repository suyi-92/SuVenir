# 核对来源与授权边界

核对日期：2026-10-19。以下是实现参考，不表示依赖全部经过安全或法律审计。

- Codex AGENTS.md 官方入口：https://developers.openai.com/codex/guides/agents-md/
  工程主动链接相关文件，不假设任意 docs 目录会自动注入上下文。
- Tauri Vite 配置：https://v2.tauri.app/start/frontend/vite/
- Tauri Windows 前置条件：https://v2.tauri.app/start/prerequisites/
- Vite 起步与 Node 要求：https://vite.dev/guide/
- npm workspaces：https://docs.npmjs.com/cli/v11/using-npm/workspaces/

视觉方向：Dub（https://github.com/dubinc/dub）、Polar（https://github.com/polarsource/polar）。
本包没有复制其产品代码、Logo、品牌素材或字体；不据此推断未来任何具体文件的可用许可。

## 本包依赖
React/ReactDOM、TypeScript、Vite 等通过 package.json 声明；开发机安装后需核对实际锁定依赖的许可和安全公告。
Rust 依赖以 Cargo.toml 和已有 Cargo.lock 为准，不为接手或清理重新生成锁文件。
内部私有标记不免除第三方许可义务；成品发布前检查 notices、实际依赖、素材和签名。

## 历史离线样板的来源
早期环境无法连接 npm；当时为验证同一份源代码，使用安装环境中已有的 React/ReactDOM 19.1.1 MIT 运行时代码，配合 TypeScript 5.8.3 转译。
运行时从 Playwright 自带前端 bundle 的 React/Scheduler/ReactDOM 片段取出，不包含其业务页面。
旧样板与运行时已随清理前源码快照外部归档，原声明仍保留在 preview/THIRD-PARTY-NOTICES.txt；现有 preview/index.html 只索引截图和日志，不加载该运行时。正式工程通过 npm 解析 React 依赖。
没有随包分发系统字体。
