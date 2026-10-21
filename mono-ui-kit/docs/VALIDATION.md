# 当前验证状态

## 2026-10-21 · Select 单击衔接（最新）

接手为 main / 08ad9aa，保留上一轮组件实验室完善的全部未提交修改。用户确认单击衔接规则，并授权本次一并提交、推送和打包源码供 GPT Pro 查看；没有新增依赖或发布组件版本。

### 本轮实际执行

| 检查 | 结果与范围 |
| --- | --- |
| `npm run verify` | 最终通过：UI 复用检查、core / UI Lab 完整类型检查、14/14 Node 测试、组件与完整 Vite 应用构建。 |
| `node scripts/check-ui.mjs --strict` | 通过，不判断审美。 |
| `npx playwright test tests/e2e/select-pointer.spec.ts --workers=2` | 13/13 通过：明暗主题各 6 项，加 1 项触摸操作。 |
| `npm run test:e2e` | 最终 84/84 通过（41.8 秒）：上一轮 71 项 + 本次 13 项。 |
| 当前完整应用截图 | 隔离无界面 Chromium，1280×880、相同默认项目数据；项目、实验室、五色通知、设置、展开 Select 与单击后的文本框焦点各明暗两张，共 12 张真实 PNG。编码签名已检查，console error / pageerror 为 0。 |

先用新增用例确认旧实现的首次点击只关菜单、不会聚焦输入框，再在共享 SelectField 修正。专项验证同一原生点击直接聚焦输入、执行取消/关闭、触发表单校验与单次创建；点击另一 Select 只留一个活动菜单；禁用保持禁用；悬停不改选中值；退场后不抢回焦点。另覆盖页面搜索与导航、空白、Esc、遮罩逐层关闭、不触发背后页面、触摸单击及指针范围清理。按钮监听确认点击来自可信原生事件且没有重复执行。

连续切换检查发现 Radix 层登记顺序可能留下旧菜单，已在另一触发器的 pointerdown 捕获阶段关闭旧菜单；StrictMode 下的范围计数改用 React 19 ref 清理回调，所有范围在卸载后释放。没有模拟 click，也没有更换 Radix 或重写键盘/焦点管理。既有动效、尺寸、滚动、设置持久化与按钮回归仍通过。

### 材料、归档与未验证范围

本地日志与采集材料在 `.local/select-handoff-20261021/`：`verify.log`、`e2e.log`、`targeted.log`、`ui-check-strict.log`、`capture.json` 与 `screenshots/`。源码 ZIP 从提交树生成；额外截图与日志作为独立 `REVIEW_EVIDENCE/` 加入包内，由 `REVIEW_PACKAGE.md` 标明范围，不强制暂存 `.local/`。

本轮未重新生成桌面 EXE，也未启动或操作桌面窗口。WebView2 原生交互、DPI、原生最小窗口及安装卸载均未复验；此前 EXE 不代表此次 Select 修改。没有重跑 npm ci 或 npm audit。Node 弃用与终端颜色提示仍存在，不阻塞上述检查。视觉仍待用户确认。开发与采集服务在检查结束后关闭；启动当前源码仍用工程根的 `npm run dev` 或 `npm run desktop:dev`（二选一）。

## 历史 · 2026-10-21 · 组件交互与实验室完善

这是唯一的当前验证状态入口。接手为 main / 08ad9aa、工作区干净；本轮修改当前共享组件和组件实验室，没有新增依赖、发布、Git 提交或推送。下方此前各轮记录保留为历史。

### 本轮实际执行

| 检查 | 结果与范围 |
| --- | --- |
| `npm run verify` | 通过：UI 复用检查、core / UI Lab 完整类型检查、14 项 Node 测试、组件与完整应用构建。 |
| `node scripts/check-ui.mjs --strict` | 通过；不判断审美。当前 npm 会吞掉 `npm run ui:check -- --strict` 的参数，故直接调用脚本核实 strict。 |
| `npm run test:e2e` | 最终 71/71 通过：原有 56 项 + 本轮 15 项，包含明暗与 reduced-motion。 |
| 完整应用截图 | 隔离的无界面 Chromium 运行实际 Vite / React / Radix 应用；保存修改前 4 张、修改后 16 张真实 PNG。采集 console error / pageerror 为 0。 |
| `npx tauri build --no-bundle`（`apps/ui-lab`） | 成功，生成当前 `src-tauri/target/release/mono-ui-studio.exe`；未构建 NSIS 安装包。 |
| Windows 原生交互 | 为更新构建曾激活、检查并正常关闭旧版实验室窗口；随后按用户要求停止桌面操作。**没有启动或验证本轮新 EXE 的界面、焦点或动画。** |

15 项专项覆盖：TextField/TextArea 标签文字聚焦、标签旁与外侧空白失焦、只读及错误内容保留；实验室与真实项目 SearchField 清除回焦/外侧失焦；Select 指针外侧关闭、Esc/选项确认回焦、弹窗内嵌套行为；菜单、Dialog、侧层进入退出动画及 reduced-motion；Notice 五种语义、标题强调、明暗文本对比度、静态示例不广播；实验室组件入口、25 个 Icon、网格对齐、1280/960px 布局和分类导航；主题即时预览、保留当前状态、重载偏好及过渡标记清理。另以逐帧颜色采样确认主题确有中间颜色，而非只增加 transition 声明。

现有浮层尺寸测试先等待入场动画完成，再比较实际静止布局；原尺寸、滚动及焦点断言保留。开发中修正了选择器歧义、测试初始化反复覆盖主题和动画定位同步问题；分类跳转发现的整页滚动也已修复并增加顶栏/导航保留回归。最终完整套件重新通过。

### 本地材料与入口

一次性日志、采集脚本和截图放 `.local/lab-refinement-20261021/`，不作为构建依赖或提交材料：`verify.log`、`e2e.log`、`ui-check-strict.log`、`desktop-build.log`、`capture.json`。`before/` 为修改前的实验室/设置明暗图；`after/` 为同条件原图，另含列表、字段、五色通知、弹窗 Select、按钮焦点及 960×680 实验室。常规图为 1280×880、相同默认项目数据与主题；PNG 编码签名和尺寸已核对，没有用原生 JPEG 冒充 PNG。

旧 `.local/component-catalog-20261021/output/index.html` 已停用，入口保留为带 closed 标记的本地历史文件；不再提供组件截图列表站点。现在在完整程序左侧进入“组件实验室”，按八类导航查看实际控件；应用页面和模板不混入该页。

启动：工程根 `npm run dev`（浏览器）或 `npm run desktop:dev`（Tauri，二选一）；已编译 EXE 可直接运行，已只读核实桌面快捷方式仍指向该路径。本轮验证用的 5173 服务已关闭，不自动启动程序。

未验证：新 EXE 的 WebView2 交互、原生 DPI、原生最小窗口及安装/卸载。未修改用户真实存储，也不沿用历史原生通过结论。工具链仍有 Node 弃用提示及 STATIC_VCRUNTIME 既有警告；最终 verify/E2E/EXE 构建退出码均为 0。视觉效果待用户确认。

## 历史 · 2026-10-21 · 小范围精修与功能收尾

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
