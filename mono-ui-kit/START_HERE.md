# 从这里开始 · 0.1.1 当前源码交接

这是 2026-10-21 当前工作区的源码快照：现有页面与控件已打磨，视觉仍为草案，等待用户评估。没有增加另一套组件库或无关页面。

本次打包前重新运行 npm run verify、npm run test:e2e 和 strict UI 复用检查，均通过。源码检查、浏览器检查与 Windows 原生检查的边界见 docs/VALIDATION.md。

## 给 GPT Pro 评审

先读 FOR_GPT_PRO.md、AGENTS.md、docs/CURRENT-POLISH.md 和 docs/DECISIONS.md。当前源码是评审依据；docs/ui-audit/ 与早期截图保留历史背景，不能直接当作当前缺陷。

最新视觉对比：preview/polish-20261021/index.html，包含同条件的修改前后原图、明暗主题、1280×880 / 960×680 浏览器视口、字体证据及单独标记的 Windows 原生截图。

preview/index.html 是截图总入口；preview/full-app-20261020/ 是上一轮完整应用证据；preview/current/ 是早期部分源组件组合；preview/history/ 是旧离线样板。它们都不是已批准设计。

SOURCE_PACKAGE_MANIFEST.json 提供归档文件的 SHA256；docs/CHANGED-FILES.json 记录相对上一 Git 提交的变更。同级 mono-ui-polish-20261021/baseline/ 保存视觉校准前的源码和工作区差异。

## 本机运行

Node.js >=22.12。在 mono-ui-kit 根目录执行：

```powershell
npm ci
npm run verify
npm run test:e2e
npm run dev
```

首次 E2E 若缺少浏览器，执行 npx playwright install chromium。开发页为 http://127.0.0.1:5173/。

本次交接复用现有依赖，未重新安装或审计依赖；14 项 Node 测试与 42 项浏览器 E2E 均通过，日志见 preview/handoff-20261021/。

## Windows

需要 Rust/MSVC、Windows SDK 和 WebView2：

```powershell
npm run desktop:dev
npm run desktop:build
```

Tauri dev 自带 Vite，与 npm run dev 共用 5173 端口，请择一启动。

前一轮已记录 dev 编译、窗口启动和部分原生交互；本次打包没有重跑。Windows 100% / 125% DPI 切换、原生最小窗口、WebView2 实际字体、正式构建、NSIS 安装卸载和签名仍未完整验证。浏览器截图不能代替这些检查。
