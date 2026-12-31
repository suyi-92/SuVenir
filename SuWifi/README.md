# SuWifi

<p><img src="public/suwifi.png" alt="SuWifi 图标" width="84" height="84"></p>

SuWifi 是 Windows x64 单窗口 WLAN 守护工作台。管理窗口按网卡维护已保存配置的白名单，显示链路与守护状态，支持手动检测、部署和日志查询。独立服务使用指定网卡探测目标并在持续离线时尝试恢复。关闭窗口后服务继续运行。

[使用说明](docs/使用说明.md) · [构建与双 EXE 交付](docs/BUILD.md) · [自动化和隔离验收](docs/ACCEPTANCE.md) · [维护约定](AGENTS.md)

## 本地运行

使用根 workspace 的依赖，Node.js 版本至少为 22.12。以下命令从 SuVenir 总根运行。

| 命令 | 用途 |
| --- | --- |
| `npm run suwifi:dev` | 在 `127.0.0.1:5210` 启动开发页 |
| `npm run suwifi:build` | 类型检查并生成 `SuWifi/dist/web` |
| `npm run suwifi:preview` | 在 `127.0.0.1:4210` 预览已有 Web 构建 |
| `npm run build:desktop-ui -w suwifi` | 生成 `SuWifi/dist/desktop` |
| `npm run suwifi:verify` | UI 边界、TS 测试、Web 构建、服务依赖守卫和 Rust workspace 测试 |
| `npm run suwifi:test:e2e` / `npm run suwifi:test:preview` | 用无头 Chromium 检查开发页、生产预览、桌面静态资源与模拟 IPC |
| `npm run suwifi:desktop:build` | 联编并静态检查两个 EXE，默认不打包 |
| `npm run suwifi:desktop:bundle` | 联编并生成 NSIS 安装包 |
| `node SuWifi/scripts/check-service-deps.mjs` | 检查服务依赖隔离 |

`SuWifi/target/release/` 中的 `suwifi.exe` 与 `suwifi-service.exe` 需要一起分发。构建不会启动窗口或安装服务。桌面资源只接受 Tauri 宿主，浏览器直接加载时会显示启动错误。实际 UAC、SCM、Session 0、WLAN 和网络恢复行为需在授权的隔离 Windows 测试机上验收。

## 原生模块

| 目录 | 职责 |
| --- | --- |
| [src-tauri](src-tauri/src/lib.rs) | 同会话单实例、22 项本地主窗口命令（含 `connect_profile`、`add_wifi_profile`、`forget_wifi_profile`、`sync_tray_state`、`hide_to_tray`、`close_window`、`read_lifecycle_state`）、无边框窗口几何守卫、任务取消、原生托盘、提权桥接 |
| [suwifi-core](crates/suwifi-core/src/lib.rs) | 规则校验、探测调度、恢复状态机、三态读盘与逆序回滚 |
| [suwifi-win32](crates/suwifi-win32/src/lib.rs) | 动态 WLAN API、双栈绑卡传输、Schannel、文件 ACL、SCM 与电源事件 |
| [suwifi-service](crates/suwifi-service/src/main.rs) | 无界面服务入口、部署器、服务工作线程与启动校验 |

## 浏览器预览

在开发或预览地址后加 `?fixture=installed` 可查看已部署场景。默认场景有两张模拟网卡，白名单为空。[场景列表](src/runtime/fixtures/scenarios.ts) 包含 20 组固定输入。页面内的刷新保留编辑，浏览器重载重置模拟状态，主题偏好单独保存。

用方向键、Home、End 或翻页键定位行，空格勾选。拖动手柄、按 Alt + ↑ / ↓ 或 Alt + Home 调整顺序。锁定行可聚焦查看原因。强信号优先仅影响故障时的选择。

跨卡草稿、请求失效与部署确认由 [窗口控制器](src/state/controller.ts) 管理。行内“连接”按当前用户权限切换到已保存的网络，不改变白名单、草稿或系统优先级。开放网络需单独确认风险。浏览器中的切网、安装、卸载、检测和日志均在内存中模拟，不访问无线设备或探测目标。

高级参数支持 China、Global 和 Custom。自定义模式可编辑 1–8 个 TLS、HTTPS 或 TCP 端点。作用域随主机自动推导，手动点击当前选项也会固定选择。确定后写入当前网卡草稿，取消或关闭会放弃弹窗中的更改。

“查看日志”默认打开状态摘要。当前事件、历史事件与部署诊断提供独立的日志阅读工具。部署失败时可直接查看对应事务。首次启动使用人文纸墨并跟随系统亮度。桌面优先读取 `%LOCALAPPDATA%\SuWifi\ui.xml`，读取异常时使用有效的浏览器缓存 `suwifi-theme-v2`。标题栏颜色与页眉同步，强制颜色模式下恢复系统配色。

桌面点 × 默认隐藏到系统托盘并保留草稿。单击图标或同会话再次打开程序可唤醒窗口。“主题”与托盘右键菜单可切换为“直接退出”。退出界面前会保护各网卡草稿，后台服务独立运行。浏览器保留离开页面前的草稿提示。

窗口按显示器工作区调整最小尺寸。窄屏的“检测网络”在网卡栏直接显示结果，点击“详情”可定位到列表下方的检测卡。图标资源源自共享图标库 `SuIcons` 的 `suwifi` 条目，运行 `node SuWifi/scripts/generate-icons.mjs` 可从同级 `SuIcons` 同步校验 32/256px PNG 与 16、24、32、48、64、128、256px 七层 ICO。

## 配置合同

- [前端 DTO](src/runtime/contracts.ts) 使用 camelCase。候选按数组顺序保存，开放授权独立于身份指纹。切换到新网卡时清空候选。
- [Rust 核心](crates/suwifi-core/src/lib.rs) 以 `<SuWifi>` 编解码配置。提交时以 `create`、`repair` 或 `generation` 表达基线。有效旧文件的空代次与缺失文件分开处理。落盘时传入新 UUID。
- 新路径上限为 256 个 UTF-16 单位。从 IPC 收到编辑结果后，用 `restore_legacy_paths` 对照已部署快照，再执行校验。提交 XML 解码由 `DecodeMode::Submission` 接收同一份已部署配置。
- [共享向量](tests/fixtures/domain-vectors.json) 固定提交 XML、字节长度、端点与状态边界。[TS 测试](tests/domain.test.ts) 和 [Rust 测试](tests/native/domain.rs) 均使用合成数据。
