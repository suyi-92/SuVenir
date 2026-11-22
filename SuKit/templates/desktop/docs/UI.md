# UI 使用入口
本项目由 SuKit 模板生成，组件依赖记录在 ui-system.json，实际依赖固定在 package.json 与 lockfile；0.4.29 起公共组件包身份统一为 `@sukit/core`（回退或显式使用 0.4.28 及更早历史归档时兼容 `@mono-ui/core`）。
安装后的 node_modules/@sukit/core/dist/guidelines 是这个发布包携带的规范快照；API 在其 docs/API.md。
不要从开发仓库复制最新文档覆盖旧版本说明。
修改业务页面使用公开组件。需要共享新能力，回组件库开发/验证/发布，再显式升级本项目。
未经过用户确认的界面仍为草案；不自行记为 approved。
本模板没有真实业务存储、自动升级或签名配置。发布前更换 com.example.* 应用标识。

## 固定版本与 0.4.1 能力

0.4.1 包含共享弹层退出、字段/滚动组合、保留折叠、布局与正式 ref 参数修补；内容 Tabs 使用透明底色与选中下划线，TreeView 相邻可见行保留间隔。`Dialog.draggable` 为可选的居中弹窗标题拖动，默认关闭；`PathField.onBrowse` 可省略，未提供时不显示选择按钮，应用仍可直接编辑完整路径。原生文件/目录选择由应用的桌面适配实现，组件不会自行读取文件或请求平台权限。

默认字体栈优先 Segoe UI Variable Text / Segoe UI，中文按本机可用字体回退至 Noto Sans CJK SC、Noto Sans SC、Microsoft YaHei；字体不随组件包安装。具体 API、样式与回退以实际安装包为准，旧固定包不会因模板文档或检查工具更新获得 0.4.1 能力。

源归档以 SuKit 发布工程 `releases/` 的实际文件、对应元数据和 SHA-256 为准；本项目消费副本在自己的 `vendor/`。使用新能力前显式选择归档、安装依赖并验证，核对 `package.json`、锁文件、`ui-system.json`、实际安装版本和 vendor 摘要一致。源码版本或桌面 EXE 更新不等于本项目已升级。

## 接入检查边界

`node scripts/check-ui.mjs --strict` 扫描本项目 src 下 TSX/CSS：原生控件与 details/summary、直接 core 导入/覆盖、可追踪的私有 DOM 修改，以及简单 CSS overflow 类与字面量 JSX 的滚动接入。滚动规则读取本项目声明、已有锁文件与本地实际安装身份，并核对该包 API/CSS/ThemeProvider 控制器；不沿父目录查找相邻开发库，不仅按版本大小猜能力。

- 确认支持 `ui-scroll-area` 的当前源码/安装包：提示需要 ThemeProvider 的漏标；正确标记后诊断消失。
- 固定 0.3.0/0.4.0：新自有 overflow 不因添加无效 class 而通过，应选该版本已有的适用 Page/Dialog 或其他公共滚动组件，或显式升级到已生成并校验、包含所需能力的固定归档。本地安装清单确实不存在（ENOENT）时，仍可按明确的旧固定声明判断不支持，并注明未安装。不使用新能力的正常旧页面继续通过。
- 未知版本未安装、安装清单解析/读取失败、身份冲突或能力证据不足：保持“能力未确认”，列出需核实的消费依赖/安装信息；清单损坏或读取失败保留具体原因，不误报未安装。版本无关的边界规则仍执行。

成功只表示这些有限规则未命中，不能证明任意动态布局、语义或视觉一致。新增滚动区还须用实际内容检查真实 scroll owner、嵌套滚动、键盘和显隐；不要靠复制内部 .ui-* 样式接入。

公开 CSS 行为标记和主题变量以安装包自己的 API 为准，页面自己的 class/id/ref 和布局可正常使用。0.4.1 的新参数仅在实际安装包含对应能力的固定包后使用；检查工具同步不改变模板或已有项目的固定组件依赖。

## 应用名称与版本

机器项目名用于项目目录、npm/Cargo 包名和默认可执行文件名；显示名称用于 Tauri 产品名、主窗口标题、HTML 标题及 AppShell 品牌；`identifier` 是独立的应用身份。生成器支持 `--display-name` 与 `--identifier`，完整命令和字符限制见项目 [README](../README.md)。

AppShell 从 `src/app-config.ts` 读取 `appName`。生成后重命名显示名称时，应同步修改该文件、`index.html` 和 `src-tauri/tauri.conf.json` 的 `productName` 与主窗口 `title`。重命名机器项目名需同步 npm、Cargo、`mainBinaryName` 与 `main.rs` 的 Rust 库引用；不要只更改产品标题后假定 EXE 已更名。更换应用标识可能改变系统配置或 WebView 数据目录，作为独立迁移处理。

含 ASCII 单引号的显示名会原样保留并在生成时警告。当前 Tauri CLI 2.8.4 的 Windows NSIS 快捷方式宏仍不支持该名称；`npm run desktop:build` 在前端/Rust 编译前拒绝这类完整安装包构建。网页使用 `npm run verify`，仅编译 EXE 使用 `npm run desktop:build:exe`，但 EXE 的 Windows 产品资源名仍可能有额外反斜线。这些提示没有修复底层限制，也不代表安装或原生窗口已验收。需要完整 Windows 交付时，由应用维护者自行选择支持的显示名并同步上述位置；机器名和应用标识无需随显示名修改。

应用 npm/Cargo/Tauri 版本从 `0.1.0` 开始自行管理，组件运行版本由 `@sukit/core` 的 `uiVersion` 显示在工作台说明中。确认固定依赖时，同时核对 `package.json`、锁文件、`ui-system.json`、vendor 校验元数据与 `.tgz` 的 SHA-256；升级组件不自动提升应用版本。
