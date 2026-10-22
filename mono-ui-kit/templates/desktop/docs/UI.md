# UI 使用入口
本项目由模板生成，组件依赖记录在 ui-system.json，实际依赖固定在 package.json 与 lockfile。
安装后的 node_modules/@mono-ui/core/dist/guidelines 是这个发布包携带的规范快照；API 在其 docs/API.md。
不要从开发仓库复制最新文档覆盖旧版本说明。
修改业务页面使用公开组件。需要共享新能力，回组件库开发/验证/发布，再显式升级本项目。
未经过用户确认的界面仍为草案；不自行记为 approved。
本模板没有真实业务存储、自动升级或签名配置。发布前更换 com.example.* 应用标识。

## 应用名称与版本

机器项目名用于项目目录、npm/Cargo 包名和默认可执行文件名；显示名称用于 Tauri 产品名、主窗口标题、HTML 标题及 AppShell 品牌；`identifier` 是独立的应用身份。生成器支持 `--display-name` 与 `--identifier`，完整命令和字符限制见项目 [README](../README.md)。

AppShell 从 `src/app-config.ts` 读取 `appName`。生成后重命名显示名称时，应同步修改该文件、`index.html` 和 `src-tauri/tauri.conf.json` 的 `productName` 与主窗口 `title`。重命名机器项目名需同步 npm、Cargo、`mainBinaryName` 与 `main.rs` 的 Rust 库引用；不要只更改产品标题后假定 EXE 已更名。更换应用标识可能改变系统配置或 WebView 数据目录，作为独立迁移处理。

应用 npm/Cargo/Tauri 版本从 `0.1.0` 开始自行管理，组件运行版本由 `@mono-ui/core` 的 `uiVersion` 显示在工作台说明中。确认固定依赖时，同时核对 `package.json`、锁文件、`ui-system.json`、vendor 校验元数据与 `.tgz` 的 SHA-256；升级组件不自动提升应用版本。
