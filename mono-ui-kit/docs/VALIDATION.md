# 实际验证范围

## Rust 安装后原生启动补验

- 已识别 Rust/Cargo 1.99.1，使用 stable-x86_64-pc-windows-msvc；仅为本次启动命令补入 Cargo 的 PATH，无需重启 Codex。
- 复用已运行的 5173 前端服务，以临时 Tauri 配置跳过重复启动 Vite；实际执行 Tauri dev，首次 Rust 编译成功（1m 01s）。
- 已生成并保留 `apps/ui-lab/src-tauri/Cargo.lock`，成功启动 `target/debug/mono-ui-studio.exe`；确认窗口标题为 `Mono · UI Studio`、窗口句柄非零、进程响应正常。
- 日志见 `preview/ui-audit-20261020/desktop-dev-after-rust.log`。CLI 对 Cargo.toml 中 `tauri = "2"` 输出版本解析提示，但未阻止依赖解析、编译和启动。
- 此次补验仅确认 Windows 原生编译及窗口启动；尚未完成 WebView2 内控件交互、原生明暗主题截图、100/125/150% DPI、正式安装包、安装卸载或签名验证。以下缺少 Rust 的记录为安装前结果。

## 2026-10-20 控件审计修复（第一、二批）

- 修改前逐文件比较报告依据的 `mono-ui-kit-source-20261020.zip`：129 个文件字节一致，无后续源码改动；仅缺打包清单 `SOURCE_PACKAGE_MANIFEST.json`。Git 父目录 main 尚无提交，未初始化新仓库或创建替代工程。
- 修改前 `npm run verify` 与原有 8 项 E2E 通过；保留已存在的 5173 端口、autofocus 和长工作区/详情文案修复，原有回归仍通过。
- 第一批完成后先运行 `verify` 与 14 项 E2E，再实现 Select/Dialog；没有拆包或重排工程目录。
- 最终 `npm run verify`：UI 复用检查、完整 typecheck、14 项 Node 测试、core 与 UI Lab 构建通过；`node scripts/check-ui.mjs --strict` 通过。
- 最终 `npm run test:e2e`：22 项通过（原有 8 项 + 明暗主题控件 6 项 + 浮层 8 项）。检查所有按钮变体的 default/hover/pressed 对比、键盘焦点、loading 宽高、IconButton 方形尺寸，以及字段说明/错误/required/禁用/只读/forced-colors；菜单鼠标/键盘高亮、禁用项、空值、长文本、等宽、边界、逐层 Esc/外侧点击、焦点返回、长表单单独滚动和最小窗口。
- 主按钮文字与背景实测对比：浅色 default 16.07、hover 11.69、pressed 18.87；深色 15.01、12.37、10.34。md/sm 图标按钮为 36×36 / 30×30，进入 loading 后尺寸不变。
- `node scripts/check-ui-csp.mjs`：在 5174 的正式构建产物上应用 Tauri production CSP，明暗主题菜单/弹窗/焦点通过，无 CSP violation 或页面异常。这仍是 Chromium 检查；不代表 Tauri/WebView2 验证。Lab 和 desktop 模板允许浮层定位、滚动锁所需的内联样式，脚本策略不变。
- `npm audit`：0 项通告。Radix Select/Dialog 采用 MIT 的无样式 primitives，core 内部封装并保留公开入口；React/Tauri 技术栈保持不变。
- `node scripts/capture-ui-audit.mjs`：从实际 Vite origin 捕获 40 张明暗原图，包含 1280×880 与 960×680、按钮/字段状态、列表/详情/设置、页面菜单与嵌套弹窗菜单；无 console error 或 pageerror。见 `preview/ui-audit-20261020/index.html`、`measurements.json` 和日志，视觉状态仍为 draft。
- `npm run desktop:dev`：本轮实际重试，因找不到 Cargo 而在 `cargo metadata` 失败。未执行 desktop:build；未验证 Tauri 原生窗口、WebView2、100/125/150% Windows DPI、NSIS 安装卸载与签名，没有生成 .exe。
- 未运行发布/打包或生成业务项目的安装构建。第三批列表选择与响应式详情、桌面壳滚动、设置保存入口、Tooltip/搜索清除/Toggle 等尚未处理，页面截图保留这些现状。
- Node 26 的 module.register 与 NO_COLOR/FORCE_COLOR 警告仍存在，不影响上述通过结果。

## 2026-10-19 首轮接手

环境：Windows x64，Node 26.0.0、npm 11.12.1。本轮使用真实 npm 依赖与 Vite origin，没有使用离线快照代替运行验证。

### 已执行
- `npm install`：成功，生成并保留根目录 `package-lock.json`；后续安装使用 `npm ci`。
- `npm run verify`：通过。包括 UI 复用 AST 检查、core/UI Lab 完整 TypeScript 类型检查、14 项 Node 测试、组件库产物与 UI Lab 的 Vite 正式构建。
- `npm audit`：根工作区及其 workspaces 报告 0 项通告。Vite 7.1.5 → 7.3.6；Playwright 1.55.0 → 1.55.1；lockfile 中 esbuild 为 0.28.2。React、TypeScript、Tauri CLI 等保持原声明版本。
- `npm run dev`：运行于 `http://127.0.0.1:5173/`。
- `npm run test:e2e`：真实 Vite origin 下 8 项通过。覆盖搜索、主题、新建校验、记录刷新后持久化、设置刷新后持久化并跨页应用、控件复用、最小桌面宽度、弹窗焦点，以及明暗主题的长文案边界。
- 弹窗初始焦点、30 字符工作区名及 40/200 字符项目名/描述的检查均先复现失败，再在公共组件层修复并通过，未删除或放宽原有检查。
- 在运行中的浏览器查看列表、带详情列表、设置及新建弹窗的明暗主题；检查 1280×880 与 960×680。最小窗口下没有页面级横向溢出，弹窗保持在视口内、焦点位于弹窗内。表格自身仍可在必要时横向滚动。
- 查看组件实验室的实际组合，未新增演示专用基础控件。
- 本轮实拍及观察记录位于 `preview/first-pass/`，与原有离线快照分开保存。视觉状态仍为 `draft`，没有批准记录。

### 修复的问题
- 1420 落入本机 Windows TCP 保留范围 1338–1437，Vite 启动时报 `EACCES`。UI Lab、Playwright、Tauri devUrl/CSP 及模板的开发端口统一改为已验证可绑定的 5173。
- React 在隐藏 dialog 中的 mount-time autoFocus 未在 showModal 时生效。TextField/TextArea 同步原生 autofocus 属性，保留现有公开接口；新建弹窗首次及再次打开均聚焦项目名称，Tab 循环与 Escape 返回触发按钮通过检查。
- 连续英文工作区名、项目详情标题/描述越过容器边界。共享样式增加可收缩文本容器与按需换行，默认页面布局和配色保持原样。
- 模板同步 Vite 安全版本与开发端口，未创建业务项目或执行发布流程。

### 安全通告依据
- Playwright 浏览器下载证书校验：[GHSA-7mvr-c777-76hp](https://github.com/advisories/GHSA-7mvr-c777-76hp)。
- Vite Windows 路径及文件读取问题：[GHSA-93m4-6634-74q7](https://github.com/advisories/GHSA-93m4-6634-74q7)、[GHSA-4w7w-66w2-5vf9](https://github.com/advisories/GHSA-4w7w-66w2-5vf9)、[GHSA-v2wj-q39q-566r](https://github.com/advisories/GHSA-v2wj-q39q-566r)、[GHSA-p9ff-h696-f583](https://github.com/advisories/GHSA-p9ff-h696-f583)、[GHSA-v6wh-96g9-6wx3](https://github.com/advisories/GHSA-v6wh-96g9-6wx3)、[GHSA-fx2h-pf6j-xcff](https://github.com/advisories/GHSA-fx2h-pf6j-xcff)。
- esbuild Windows 开发服务文件读取：[GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr)。

### 原生启动与未验证项
- 实际执行 `npm run desktop:dev`，在 `cargo metadata` 阶段失败：找不到程序。
- `npx tauri info` 确认 MSVC 和 WebView2 155.0.4283.62 已安装，Rust/rustc/Cargo/rustup 未安装。本轮没有修改系统工具链。
- 未完成 Rust 依赖解析/安全审计、Rust 编译、Tauri 原生窗口、WebView2 实际界面、NSIS 构建与安装卸载、签名及 100/125/150% DPI 验证；没有生成 Cargo.lock 或 .exe。
- 未执行 `ui:release`、真实 `npm pack`，也未对生成业务项目执行安装/构建。这些保留给后续阶段；Node 生命周期测试仍只证明版本与文件操作。
- 浏览器持久化测试覆盖同一 origin 的页面重载，未验证浏览器进程完全退出后的恢复或数据迁移。
- Node 26 下 Playwright 会输出 module.register 弃用及 NO_COLOR/FORCE_COLOR 环境警告；不影响上述通过结果，未为消除一般警告升级整套工具链。
- 用户尚未确认字号、密度、明暗层级等视觉效果。

## 交接包的历史验证

原交接环境无法访问 npm，使用同一份源码转译结果、React 19.1.1 与内存 localStorage 替身完成 22 项离线浏览器交互检查，记录在 `preview/browser-validation.json`。原来的 `preview/index.html`、`preview/*.png` 和 source-manifest 保留原状；它们不是本轮源码的验证结果。

类型/构建通过不等于 Windows 原生验证或视觉获批；组件复用检查也不能证明所有业务语义一致。
