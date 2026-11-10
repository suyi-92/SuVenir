# SuTerm

SuVenir 下独立维护的 SSH 工作台交互原型，供检查主机列表、多终端标签、分屏和连接表单的实际使用体验。

默认进入主机连接页，通过卡片管理主机、搜索与分组筛选；打开主机后进入终端页。侧栏保留已打开的会话，在主机页与终端页之间切换时保留终端缓冲区。终端支持分屏和按需展开的命令片段面板，连接信息通过侧边对话框查看。新版首次使用深色外观，之后保存用户选择的主题，Windows 标题栏跟随主题。

## 当前范围

当前终端使用 xterm.js 和本地模拟命令，连接状态与主机输出均为演示数据。添加真实地址也只创建本地配置。真正的 SSH、认证、主机指纹校验、SFTP 和远端任务恢复仍待接入。

主机配置与界面偏好保存在当前浏览器或桌面应用的本地存储中。终端会话和输出仅在本次运行中保留。演示主机使用保留的示例地址。

主机配置仅在明确保存时写入。首次使用显示示例配置；已有存档读取失败或格式异常时暂停保存，保留原文。读取失败可重新读取；格式异常可导出原文，修复 JSON 后使用“导入修复存档”并确认恢复。恢复前校验完整列表，在本地保留原始存档的独立备份；原文在确认期间变化或备份失败时拒绝替换。保存失败会保留表单草稿与持续提示，可在存储恢复后再次保存；关闭表单会放弃草稿。

同源标签页通过存储事件同步列表，并使用 Web Locks 串行保存，按主机 ID 合并修改。其他主机的修改会保留，同一主机在编辑期间被修改或删除时拒绝覆盖；可复制草稿后载入最新配置再编辑。不支持 Web Locks 的环境会明确拒绝保存。运行中的终端保持连接时的配置快照，新建会话（含分屏）与重连重新读取主机配置；重连保留旧输出，重置模拟目录和未提交输入。

## 工程与依赖

- `src/` 负责工作台页面、主机与会话状态、模拟终端。
- `src-tauri/` 负责 Windows 桌面宿主，程序名为 `suterm.exe`。
- `vendor/` 固定使用 `@mono-ui/core` 0.4.16 发布包与校验元数据，版本身份见 `ui-system.json`。本次显式升级接入 Dialog/Tooltip 的鼠标与键盘焦点修复，以及 SelectField 的表单行为修复。
- 通用控件从 `@mono-ui/core` 的公开入口复用，终端由 xterm.js 渲染。
- 本应用维护自己的 npm 锁文件与 Cargo 锁文件，未加入 SuKit 的 npm workspace。

保留旧 0.4.14 归档及 `.ui-history/` 中的升级前依赖、锁文件和版本记录，用于组件依赖回退；备份路径见 `ui-system.json`。恢复备份中的 `package.json`、`package-lock.json` 和 `ui-system.json` 后执行 `npm ci`，再验证并重建桌面程序。该回退不修改主机存档，也不恢复终端会话；`history` 中的 pending 状态记录升级脚本执行当时的阶段，安装及验收另行执行。

## 运行与检查

以下命令在本目录执行。需要 Node.js >= 22.12，桌面构建还需要 Rust/MSVC、Windows SDK 与 WebView2。

```powershell
npm ci
npm run dev
```

浏览器入口为 `http://127.0.0.1:5180/`。

```powershell
npm run verify
npm run test:e2e
npm run desktop:dev
npm run desktop:build
```

`verify` 执行主机存档逻辑测试、TypeScript 检查和前端生产构建；`test:e2e` 在隔离的 5187 端口启动 Vite，用合成数据验证存档保护、多标签并发、失败重试、会话配置生命周期、终端输入重绘与缩窗后光标定位、空会话焦点与长名称布局，并覆盖固定组件包的 Tooltip 清理、弹窗鼠标/键盘回焦、分组选择保存、主题切换及最小窗口（920×620），首次缺少浏览器时执行 `npx playwright install chromium`。`desktop:dev` 启动桌面开发窗口。`desktop:build` 生成 `src-tauri/target/release/suterm.exe`，仅生成 EXE。需要 NSIS 安装包时另执行 `npm run desktop:bundle`。

正式回归放在 `tests/` 与 `tests/e2e/`。一次性脚本、合成输入与检查截图放在 `.local/<任务名>/`，Playwright 输出位于 `.local/playwright-results/`，均不属于运行或构建输入。

浏览器检查、Windows 原生窗口检查和安装包验证分别记录，具体本轮已执行范围以交付说明为准。
