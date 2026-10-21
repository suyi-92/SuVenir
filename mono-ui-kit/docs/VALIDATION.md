# 当前验证状态

## 2026-10-21 · 源码交接复验

按当前工作区提交并打包源码，未调整业务实现或重做界面。

- npm run verify 通过：UI 复用检查、完整 TypeScript 检查、14 项 Node 测试及 core/UI Lab 正式构建。
- npm run test:e2e：42/42 通过，实际 Vite 应用与浏览器运行时。
- node scripts/check-ui.mjs --strict 通过。
- 本次日志：preview/handoff-20261021/verify.log、e2e.log。当前视觉与上一轮原生检查记录见 docs/CURRENT-POLISH.md 和 preview/polish-20261021/。
- 本次复用现有依赖，未重跑 npm ci、依赖审计、截图采集或 Windows 原生检查。尚未完成 DPI 切换、原生最小窗口与实际字体验证，以及 desktop:build、NSIS 安装卸载和签名。
- 原生截图的 .png 后缀与 JPEG 实际编码不一致；preview/polish-20261021/review.json 的原生尺寸字段读取错误，不作为尺寸验证依据。

下方 2026-10-20 内容保留为历史；原生后续进展以 docs/CURRENT-POLISH.md 顶部 2026-10-21 记录为准。


## 2026-10-20 · 0.1.1 完整应用本机补验

本轮在现有工程运行实际 Workbench，保留新侧边详情、列表列宽和单一设置保存入口。没有新增库、应用页面或替代控件。

- `npm ci` 成功，安装 117 个包，依赖审计为 0。首次因该工程旧 Vite/preview 进程占用 esbuild/Rollup 而失败，停止这些进程后重试成功。
- `npm run dev`：真实 Vite 应用运行于 `http://127.0.0.1:5173/`，没有使用隔离 fixture、内存 localStorage 或 Select/Dialog 替身。
- 首轮 `verify` 因顶栏图标传入不支持的 size=15 而在类型检查失败；改为现有 size=16。首轮 E2E 为 30/32，通过项目保留；两项失败来自旧的 3px 焦点像素断言，与本版明确采用的 2px 光晕不符。断言改为检查焦点反馈和错误边框语义，没有回退视觉规则或删除功能检查。
- 最终 `npm run verify` 通过：UI 复用检查、完整 TypeScript 检查、14 项 Node 测试、core 和 UI Lab 正式构建。`node scripts/check-ui.mjs --strict` 通过。
- 最终 `npm run test:e2e`：42/42，通过。除原有 32 项外，新增两主题下共 10 项检查：窄窗口滚动行的详情焦点返回与底部操作；嵌套确认的 Tab、Escape、外侧点击关闭顺序；确认删除后两层关闭、可用焦点与重载持久化；设置错误聚焦与主题切换保留草稿；本地写入失败后的重试和持久化。保存失败通过定向抛出 QuotaExceededError 触发，其余存储与控件仍为实际实现。
- `node scripts/capture-ui-audit.mjs`：56 张真实 Chromium 明暗原图，覆盖完整列表、侧边详情、嵌套删除确认、设置初始禁用/校验/dirty/失败/重试成功，以及弹窗内菜单展开和选择；含 1280×880 与 960×680。捕获期间 console error/pageerror 均为 0。没有把截图标记为 approved。
- Windows：以临时配置跳过重复启动 Vite，实际执行 Tauri dev；Rust 编译通过并启动 `mono-ui-studio.exe`，确认标题 `Mono · UI Studio`、非零窗口句柄、进程响应正常。仅验证 dev 编译和窗口启动。

日志和完整截图：[preview/full-app-20261020](../preview/full-app-20261020/index.html)。其中 `verify-before.log`、`e2e-before.log` 保留首轮失败，`verify.log`、`e2e.log` 是最终通过结果；截图与测量见 `measurements.json`，Windows 启动见 `desktop-dev.log`。

## 仍未验证

Windows Computer Use 初始化和重置后重试均报 `failed to write kernel assets: 系统找不到指定的路径 (os error 3)`。因此本轮没有完成 WebView2 原生交互、原生界面截图、100/125/150% Windows DPI；浏览器截图和 960px 视口不能替代这些检查。未执行 desktop:build、NSIS 安装卸载、签名、发布或真实组件包发行。

`preview/current/` 是接手前的部分源组件组合检查；旧日志保留于 `VALIDATION-HISTORY.md`，它们不作为本轮完整应用通过的依据。视觉仍待用户确认。
