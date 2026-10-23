# Desktop app template

此目录是模板，不直接安装；在 Mono UI 工程根运行生成器，输出到 `projects/<机器项目名>/`。已有目录或文件一律拒绝覆盖。

```powershell
npm run app:create -- my-app
npm run app:create -- my-app ./releases/mono-ui-core-0.2.0.tgz --display-name "我的工作台" --identifier cn.example.my-app
```

第一条使用工程当前 core 版本的发布包；也可保留旧用法 `app:create <机器项目名> <包路径>`。第二条是另一种调用方式，不要在已生成同名项目后重复执行。省略显示名称时使用机器项目名；省略应用标识时使用 `com.example.<机器项目名>`，发布前换为自己控制的标识。

| 配置 | 生成位置 |
| --- | --- |
| 机器项目名 | 项目目录、npm `name`、Cargo package name、Tauri `mainBinaryName`；Windows 默认产物 `<机器项目名>.exe`。 |
| 显示名称 | Tauri `productName`、主窗口标题、HTML `<title>`、`src/app-config.ts` 中的 `appName`，供 AppShell 品牌使用。 |
| 应用标识 | Tauri `identifier`，用于应用身份和系统配置；不作为标题或文件名。 |

机器项目名为 2–49 位小写字母、数字或连字符，字母开头，不能是 Windows 保留设备名。显示名称支持中文、空格、`&`、单引号和中文引号；受 Tauri 产品名与 Windows 文件名限制，不接受 `/ \ : * ? " < > |`、控制字符、首尾空白或结尾句点。应用标识使用以点分隔的反向域名形式，仅含字母、数字、连字符和点。Rust 库名将机器项目名中的 `-` 换为 `_` 并加 `_lib`，`main.rs` 同步引用。

已知 Windows 交付限制：当前固定的 Tauri CLI 2.8.4 未正确处理显示名中的 ASCII 单引号。包含 `'` 时，生成器原样保留名称并输出警告；页面和 EXE 可生成，但 EXE 资源中的产品名可能多出转义反斜线，NSIS 安装包的快捷方式宏 `NSISCOMCALL` 会失败。Windows 成品请自行选择不含 ASCII 单引号的显示名，例如 `苏忆“工作台”`。此限制不影响机器名对应的 EXE 文件名，前置检查不表示底层已经修复。

生成项目的 `npm run desktop:build` 使用 Tauri 的 `beforeBuildCommand` 在网页与 Rust 编译前检查 Windows NSIS 名称，不支持时明确拒绝。检查使用模板的 JSON 基础/Windows 配置与 Tauri 已解析的 `--config` 覆盖，并按实际目标平台、`--bundles` 和 `--no-bundle` 判断；配置解析及其他构建参数仍交给 Tauri。仅验证网页使用 `npm run verify`；仅生成 EXE 使用 `npm run desktop:build:exe`，仍会提示 Windows 产品资源名称的限制，不生成安装包。使用这两个 npm 桌面入口传递构建参数；直接运行 Tauri 无法向预检传递 CLI 的 bundle 选择。

生成后进入项目，首次运行 `npm install` 生成锁文件，再执行 `npm run verify` 和 `npm run dev`；已有锁文件的后续安装使用 `npm ci`。Windows 上可运行 `npm run desktop:dev` 或 `npm run desktop:build`，需要 Rust/MSVC、Windows SDK 和 WebView2。网页运行、桌面构建与原生窗口验证分别完成。

业务 UI 来自 `vendor/` 中的固定版本 `.tgz`；保留锁文件、`ui-system.json`、包的校验元数据和旧版包。应用自身的 npm、Cargo 和 Tauri 版本初始均为 `0.1.0`，独立于组件包版本。模板缓存、构建输出和旧锁文件不复制到新项目。
