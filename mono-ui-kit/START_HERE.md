# 先从这里开始

这是第一版可交接源码，不是已完成 Windows 验证的商业发行版。
名称 Mono 是临时工程名，可后续统一更换，不必在接手时先做品牌重构。

## 先看效果，不需要安装
打开 `preview/index.html`；它是由同一份 React 页面源码转译生成的离线快照。
如果浏览器限制本地文件存储，执行 `node scripts/serve-preview.mjs`，打开显示的本地地址。
预览可以切换明暗模式、搜索筛选、新建/删除示例记录、调整设置、查看组件和模板。
它不会在磁盘上真正创建项目，也不是代码编辑器；创建工程使用脚本。
修改源码不会自动更新这个静态快照。开发时请运行下面的 Vite 调试台。

## 在开发机运行
要求 Node.js >=22.12；建议选择仍受支持的 Node LTS 并固定团队版本。
在工程根目录运行：
```powershell
npm ci
npm run dev
```
启动后打开终端显示的地址，默认是 http://127.0.0.1:5173/。
2026-10-19 首轮已执行 npm install 并生成 package-lock.json；后续安装使用 npm ci，变更依赖时才用 npm install。
本轮按安全通告对 Vite、Playwright 及 esbuild 做了兼容修补，npm audit 报告 0 项通告。实际检查范围见 docs/VALIDATION.md。
本轮真实页面截图在 preview/first-pass/；preview/index.html 仍是交接时的旧离线快照。

## Windows 桌面
安装 Tauri 官方要求的 Rust/MSVC 工具链、Windows C++ Build Tools 和 WebView2，再运行：
```powershell
npm run desktop:dev
npm run desktop:build
```
原生窗口使用系统标题栏；不做假窗口按钮。NSIS 打包配置已提供。
首次 Rust 解析后保留 Cargo.lock。更换 `com.example.monoui.studio` 后再分发；签名、安装卸载、DPI、WebView2 行为均需 Windows 实机确认。
本轮机器已有 MSVC 和 WebView2，但缺少 Rust/Cargo；desktop:dev 在 cargo metadata 阶段失败，尚未启动原生窗口。

## 交给 Codex
在此工程根目录启动 Codex，粘贴 `prompts/00-first-pass.md` 的内容。
它的第一任务是安装/检查/运行当前工程，不是另建一套 UI、不扩展产品范围。
确认能跑之后，再按你的视觉反馈迭代；你没确认前不要把截图当正式视觉基准。

## 最常用命令
```powershell
npm run ui:check
npm run verify
npm run test:e2e
npm run component:create -- ImportSummary
npm run ui:release
npm run app:create -- my-desktop-app
```
`ui:release` 会真实构建并生成固定版本 .tgz，未实际执行前不应声称已发布。
检查边界与已做验证见 `docs/VALIDATION.md`；源码与脚本的使用方式见 `docs/WORKFLOW.md`。
