# 从这里开始 · 0.1.1 当前源码交接

这是当前 Mono UI 工作区的入口：最新工作为组件实验室完善与 Select 单击衔接，视觉仍等待用户评估。没有增加另一套组件库或无关页面。

SuVenir 总根的项目组织见 [上层 README](../README.md)；本工程目录与依赖方式见 [README.md](README.md)，本地探针、测试、产物和清理规则见 [docs/FILES.md](docs/FILES.md)。

**最新实际检查与未验证范围只在 [docs/VALIDATION.md](docs/VALIDATION.md) 维护。** 改动说明见 [docs/CURRENT-POLISH.md](docs/CURRENT-POLISH.md)，请先看最新记录，再看历史材料。

## 给 GPT Pro 评审

先读 FOR_GPT_PRO.md、AGENTS.md、docs/CURRENT-POLISH.md 和 docs/DECISIONS.md。当前源码是评审依据；docs/ui-audit/ 与早期截图保留历史背景，不能直接当作当前缺陷。

当前组件直接运行完整程序，打开左侧“组件实验室”；不再使用 `.local/component-catalog-20261021/output/index.html` 临时图库。最新实际检查及本地截图位置见 [docs/VALIDATION.md](docs/VALIDATION.md)。

上一轮视觉对比：[preview/finish-20261021/index.html](preview/finish-20261021/index.html)，保留精修收尾当时的同条件 PNG；不是最新组件实验室截图。视觉未经用户确认。

preview/index.html 是截图总入口；preview/polish-20261021/ 与 preview/full-app-20261020/ 是前两轮完整应用记录；preview/current/ 是早期部分源组件组合；preview/history/ 是旧离线样板。

SOURCE_PACKAGE_MANIFEST.json 与 docs/CHANGED-FILES.json 属于先前归档，不枚举后续修改。旧压缩包与同级临时基线目录已清理；需要历史基线时，可从 Git 提交 0f15b80 的 mono-ui-polish-20261021/baseline/ 读取。当前状态以实际源码、Git 日志和工作区差异为准；源码提交与组件发布分别管理。

## 本机运行

Node.js >=22.12。在 mono-ui-kit 根目录执行：

```powershell
npm ci
npm run verify
npm run test:e2e
npm run dev
```

首次 E2E 若缺少浏览器，执行 npx playwright install chromium。开发页为 http://127.0.0.1:5173/。

各轮测试日志由 docs/VALIDATION.md 指向；preview/handoff-20261021/ 是先前源码交接的记录。

## Windows

需要 Rust/MSVC、Windows SDK 和 WebView2：

```powershell
npm run desktop:dev
npm run desktop:build
```

Tauri dev 自带 Vite，与 npm run dev 共用 5173 端口，请择一启动。

Windows 原生、DPI、正式构建及安装验证的实际执行范围也统一查 docs/VALIDATION.md；浏览器截图不能代替这些检查。
