# 从这里接手 Mono UI

这是当前工程唯一的接手入口。SuVenir 是 Git 总根，`mono-ui-kit` 是共享 UI 工程；目录、职责和常用命令见 [README.md](README.md)，开发边界见 [AGENTS.md](AGENTS.md)。

先读 [最新实际验证与限制](docs/VALIDATION.md)，再读目标目录的 AGENTS 和专题文档。历史执行结果只在 [VALIDATION-HISTORY.md](docs/VALIDATION-HISTORY.md) 查阅；不要把旧截图、报告或包清单当成当前状态。

第七轮源码已完成 **PathField、ResizablePanels 与模拟资源预览**，属于 **Unreleased**。固定 **0.3.0** 继续保持前六轮内容（含 Tabs、ConfirmDialog），不含本轮两个新接口；旧 **0.2.0** 与所有归档/元数据保留。版本关系仍为 0.3.0，app:create 消费原固定包。实际自动门禁、包消费和正式 EXE 结果见最新验证记录。最终 623/623 E2E、真实合成包消费与正式 Windows EXE/NSIS 已通过。当前停在第七轮完成，等待复核，不进入第八轮 TreeView。

## 运行当前源码

Node.js >=22.12；在本工程根执行，已有依赖可以直接启动：

```powershell
npm ci
npm run dev
```

打开 http://127.0.0.1:5173/ 。现有组件在左侧“组件实验室”，项目、设置、模板和弹窗也在同一完整程序中。浏览器检查用隔离会话，不操作用户真实存储。

Windows 源码运行用 `npm run desktop:dev`，需要 Rust/MSVC、Windows SDK 和 WebView2；它自带 Vite，与 `npm run dev` 择一启动。已有 EXE 可能早于当前源码，不能代替本轮原生验收。

检查入口为 `npm run verify`、`node scripts/check-ui.mjs --strict`、`npm run test:e2e`。缺少浏览器时先 `npx playwright install chromium`；隔离真实包消费可按 [TESTING.md](docs/TESTING.md) 执行。

## 接着验收什么

- Windows 当前源码的真实 WebView2 交互、DPI、最小窗口、安装卸载及签名；已执行和未覆盖范围以验证记录为准。
- 用户对完整程序明暗主题、列表、设置、实验室和弹窗的视觉确认；当前仍为草案。

查看证据从 [预览总入口](preview/index.html) 开始：新行为证据、仍有效的历史视觉对比和原生 JPEG 分开标注。预览不是完整应用，也不代表最新全量截图。

文件生命周期、外部清理备份与恢复方法见 [FILES.md](docs/FILES.md)。源码交接 ZIP 是工作区快照，包含应保留的未提交和新增文件；它与组件发布、EXE 和安装包分别管理。
