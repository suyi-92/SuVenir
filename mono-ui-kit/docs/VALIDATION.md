# 当前验证状态

## 2026-10-21 · 小范围精修与功能收尾（最新）

这是唯一的当前验证状态入口；AGENTS.md、START_HERE.md 与 CURRENT-POLISH.md 指向这里。接手时为 main / 0f15b80，Git 工作区干净。本轮直接修改当前源码，未恢复旧 ZIP、提交 Git、升级依赖或发布。

### 本轮实际执行

| 检查 | 结果与范围 |
| --- | --- |
| 完整应用运行 | npm run dev，实际 Vite / React / Radix 应用，http://127.0.0.1:5173/。无离线 HTML、伪控件或存储替身。 |
| npm run verify | 通过：UI 复用检查、core / UI Lab 完整 TypeScript 检查、14 项 Node 测试、core 组件包与 UI Lab 正式构建。 |
| npm run test:e2e | 56/56 通过：原有 42 项与新增 14 项明暗主题回归。 |
| 新增专项 | 14/14 通过。随后将深色 Toggle 的颜色检查改为解析实际 surface 令牌，两主题相关 2 项再次通过。 |
| node scripts/check-ui.mjs --strict | 通过；只验证可定位的复用边界，不判断审美。 |
| Windows Tauri dev | Rust dev 编译、实际窗口启动，以及下述部分原生交互已执行。 |
| Windows Release | Rust release 编译成功；生成的 mono-ui-studio.exe 已实际启动并显示内嵌前端列表。不是仅验证 Vite 页面。 |
| npm run desktop:build（完整命令） | **未通过**：可执行文件构建完成后，下载 NSIS 工具包超时；未生成安装包。 |

本轮复用已安装依赖（Node 26.0.0 / npm 11.12.1），没有重跑 npm ci 或依赖审计；不继承历史安装/审计通过的结论。

日志：[verify](../preview/finish-20261021/verify.log)、[E2E](../preview/finish-20261021/e2e.log)、[专项](../preview/finish-20261021/regression.log)、[Toggle 补查](../preview/finish-20261021/toggle-regression.log)、[严格复用](../preview/finish-20261021/ui-check-strict.log)、[Tauri dev](../preview/finish-20261021/desktop-dev.log)、[Release / NSIS](../preview/finish-20261021/desktop-build.log)。工具链有 Node 弃用提示与既有 STATIC_VCRUNTIME 弃用警告；未为本轮局部修复升级工具链。

### 六项回归覆盖

- 紧凑列表：常规 64px / 紧凑 56px；列表外按钮、输入、Select 与新建弹窗控件保持 36px，设置控件高度不变。行内操作为 30×30px，两行内容、状态及操作完整容纳。保存后重载保留列表偏好。原有显式控件 data-density 规则保留；旧持久化测试改为检查列表范围的状态，并增加实际尺寸回归。
- 设置持久化：成功后禁用保存；注入失败时保留已应用值，最后成功写入值不变；当前页及跨页返回可重试。普通通知被替换/清除不影响失败状态；失败后再次编辑或回到持久化基线，都提交当前草稿。重试成功后重载恢复最新工作区、密度和版本列偏好。注入只在隔离浏览器会话，未破坏实际用户存储。**失败且未写入的设置不保证重启恢复。**
- Button：220px 内的中文、连续英文、中英混合、React strong 子节点、图标文字、text 与 fullWidth；完整可访问名称、固定图标、可见键盘焦点、loading 前后宽高不变；IconButton 方形、导航/Tab 计数和原有控件状态回归。额外悬停提示沿用调用方 title，不新增 Tooltip，也不把复杂 children 转成字符串。
- 名称/说明：名称保持 14/22 与原字重，说明 13/20、间隔 2px。明暗、常规/紧凑、中英文长名称/说明，以及 1280 / 960px 范围已检查；未改全局字重或字体。尺寸是本轮方案，不是永久审美标准。
- Select：已选勾号、另一鼠标活动项、键盘活动项、已选同时活动、禁用项、明暗主题、长表单/新建弹窗中的菜单；Esc 关闭顺序、焦点返回与选择反馈通过浏览器行为回归。未重写 Radix。
- Toggle：明暗可用关闭/开启、禁用关闭/开启、Space 与焦点反馈；保持尺寸和位移。深色关闭圆点使用独立语义颜色，开启态仍有更强的轨道强调。

### 截图与格式

[本轮对比入口](../preview/finish-20261021/index.html)：修改前 20 张、修改后 28 张，共 20 组同条件对比和 8 张边界补充。主要对比使用同一 7 条示例数据、主题与 1280×880 / 960×680 视口；补充长文本仅在隔离会话增加两条探针，原有记录未改写。全部是完整应用截图；实验室画面也来自完整 Workbench，没有隔离组件画面替代。

48 张本轮截图均校验真实 PNG 签名和视口尺寸，浏览器采集 console error / pageerror 为 0；对比页 48 张图全部加载、无脚本或控制台错误，[加载检查](../preview/finish-20261021/gallery-check.json)。全 preview 目录 293 张 .png 的编码签名也已检查；前一轮 8 张原生有损 JPEG 只更正为 .jpg、同步引用并修正 JPEG 尺寸读取。与 Git 原文件逐字节相同，没有重编码或恢复字体细节。[格式检查日志](../preview/finish-20261021/image-check.log)。

### Windows 原生边界与接手步骤

使用本轮 dev 可执行文件，在实际 WebView2 窗口查看明暗列表、明暗设置页、可用关闭/开启开关；点击紧凑开关能进入未保存状态，未提交原生会话设置或修改项目数据。新建弹窗内展开 Select，Down 移动到另一项，勾号与活动背景分开；Esc 先关菜单并保留触发器焦点反馈，再关弹窗。dev 会话原有 6 条记录保持不变，临时主题已恢复。Release 会话为独立 origin 的 7 条默认记录。

正式可执行文件：apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe，已启动并实际加载内嵌界面及设置页导航。[本轮原生观察记录](../preview/finish-20261021/native-check.json)。工具提供的原生观察图为有损 JPEG，仅用于本轮交互观察，未将其伪装成新 PNG 交付；对比入口交付的是浏览器真正 PNG。

完整 desktop:build 在下载 https://github.com/tauri-apps/binary-releases/releases/download/nsis-3/nsis-3.zip 时失败：timeout: global。网络可访问后，在根目录重新执行 npm run desktop:build；成功标准是出现 NSIS 安装包而不是仅出现 release exe。打包器还提示未找到 __TAURI_BUNDLE_TYPE；本轮未引入或验证更新器，不宣称安装/更新链路通过。

未验证：Windows 系统 100% / 125% DPI 切换、原生最小窗口专项、WebView2 实际字体归因、原生存储故障注入的完整自动化套件、NSIS 安装卸载、签名及发布。浏览器尺寸/焦点/故障注入结果不能替代这些原生专项。

### 启动与历史

根目录 npm run dev 启动完整浏览器应用；npm run desktop:dev 启动完整 Windows 开发程序。两者择一占用 5173；也可直接打开已生成的 release exe，不依赖 Vite 服务。新环境先 npm ci；E2E 缺浏览器时 npx playwright install chromium。

本轮六项源码问题均已处理，尚未完成的是上述原生/安装验证；视觉由用户查看真实页面后确认。历史通过/失败记录保留于 [VALIDATION-HISTORY.md](VALIDATION-HISTORY.md)，前轮截图保留原目录，不视为本轮复验。
