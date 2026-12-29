# Windows x64 构建与交付

## 环境

使用 Windows x64、Node.js 22.12 或更高版本、npm、Rust stable MSVC x64 工具链、Visual Studio C++ 构建工具和 Windows SDK（含 `rc.exe`）。静态版本校验使用 Windows PowerShell。管理窗口运行需要 WebView2。服务静态链接 VC 运行库，使用 Windows 系统的通用 C 运行库。Playwright 无头测试需要 Chromium。

从 SuVenir 总根执行。首次准备依赖可运行 `npm install`，按需安装 Playwright Chromium。Rust 依赖版本由 `SuWifi/Cargo.lock` 固定。无需任何外部无线管理项目的源码、程序或配置。首次获取依赖及可选 NSIS 工具可能需要网络。

## 构建命令

| 总根命令 | 作用 |
| --- | --- |
| `npm run suwifi:build` | 构建合成数据 Web 预览到 `SuWifi/dist/web/` |
| `npm run build:desktop-ui -w suwifi` | 构建 Tauri 专用静态资源到 `SuWifi/dist/desktop/` |
| `npm run suwifi:desktop:build` | 默认不打包，生成同版本双 EXE |
| `npm run suwifi:desktop:bundle` | 执行相同联编并请求 Tauri NSIS 打包 |

[联编脚本](../scripts/build-desktop.mjs) 先用 `--release --locked` 构建服务，检查依赖图和 PE，再将服务复制到忽略的 `src-tauri/staged/`。随后编译桌面资源，通过 Tauri 的构建配置将暂存文件映射为同级配套程序。最终复制独立的服务文件，避免保留 Cargo 到 `deps/` 的硬链接。

两个 PE 均检查 x64、Windows 无控制台子系统和静态导入表，禁止静态导入 `wlanapi.dll`。脚本核对产品版本及服务原始文件名，打印路径与体积。桌面资源构建遇到 Mock 模块或合成场景会失败。联编不会打开前台窗口或执行服务安装。

## 分发与部署边界

将下列文件从 `SuWifi/target/release/` 一起交付。可选 NSIS 产物位于该目录下的 `bundle/nsis/`。

| 文件 | 职责 |
| --- | --- |
| `suwifi.exe` | 普通权限桌面管理窗口，内嵌桌面前端 |
| `suwifi-service.exe` | 同版本部署器与 SCM 服务入口，独立于 Tauri 和 WebView |

应从可信、受控的分发目录运行。桌面端只解析当前 EXE 的同级服务程序，持有目录与文件句柄检查最终路径、重解析点、版本和原始文件名。版本核对不能证明发布者身份。正式发布需要另行签名和验证签名。

部署由 Rust 根据类型化请求生成参数并检查 30000 个 UTF-16 单位的命令长度限制，使用 `ShellExecuteExW` 的 `runas` 请求 UAC。图形窗口不暴露可执行文件路径、编码参数、任意服务名或无线连接命令。授权后部署器持有全局互斥量，复核磁盘代次与候选，执行安装或分步回滚。

服务注册名为 `SuWifiKeeper`。安装副本放在系统 Known Folder 解析的 `%ProgramFiles%\SuWifi\` 下，以 LocalSystem 运行，SCM 镜像参数为 `--service`。该目录还保存 `settings.xml`、`status.txt`、`events.log`、`events.log.1`、`setup.log` 和需要保留的事务备份。应将窗口分发目录与服务安装目录分离。

桌面端生成的部署协议为 `--apply <Base64> <事务ID>` 或携带基线的 `--remove`。普通窗口不传 `--verify`。服务部署与 GUI 打包独立，验证边界见 [验收说明](ACCEPTANCE.md)。
