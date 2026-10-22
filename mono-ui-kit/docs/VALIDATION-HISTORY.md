# 历史验证记录

此页只保存各阶段当时实际执行的结果，不代表当前工作区已经复验。当前入口为 [VALIDATION.md](VALIDATION.md)。

2026-10-21 收尾清理将早期重复截图站、旧源码清单和离线探针移到工作树外的恢复备份；原路径与哈希见 [FILES.md](FILES.md) 的恢复说明。下文出现的旧命令、`.local` 路径和截图数量是执行时的事实，不能据此认为那些临时目录仍存在。保留的视觉和行为证据从 [预览总入口](../preview/index.html) 查阅。

## 收尾清理前的记录

## 2026-10-21 · 公共组件行为与数据保存流程收尾（该阶段）

接手为 main / 9f65427，工作区干净；直接修改当前源码，未恢复旧 ZIP。未找到包含 SOURCE-EVIDENCE.md / NEXT-STEPS.md 的当前审查包；仅有历史 docs/ui-audit/REVIEW.md 和上一轮源码包，不视为本轮审查证据。本轮没有提交、推送、升级正式依赖或发布。

### 实际修改与前后复现

| 范围 | 修改前复现 → 修改后结果 |
| --- | --- |
| Field（`packages/core/src/components.tsx`） | 真实 TextField 设置选区后点击外部共享 Button，调用方 preventDefault 仍丢焦；右键取消默认行为也被主动 blur。改为冒泡监听，尊重 defaultPrevented，并限制为主要指针、普通左键、非交互空白。焦点与选区保留；标签、其他输入/多行字段、按钮一次执行、链接、可编辑/可聚焦内容、搜索清除、Tab / Shift+Tab 和 Portal 回归通过。卸载清理保留，不补发点击或强制补回焦点。 |
| 项目保存（`apps/ui-lab/src/App.tsx`） | 新建失败没有重试入口；导航清掉通知后仍显示内存记录和“保存在此设备”。增加 Workbench 独立 recordsSaveFailed 状态，失败时显示 Notice、重试当前 records 的 ActionButton 及准确页脚。新建成功重载、失败跨页/替换普通通知、失败后继续增删、删除失败、再次失败重试和成功重载均通过。只有写入成功清除失败，设置应用语义保留。 |
| 本地日期（`apps/ui-lab/src/model.mjs`、`model.d.mts`、`App.tsx`） | 固定上海 2027-01-01 凌晨得到 2026-12-31；洛杉矶 2026-02-28 晚间得到 2026-03-01。改为可注入 Date 的本地年月日格式化，浏览器与 Node 的正负偏移、跨月跨年、白天用例通过；历史日期读取不改写。 |
| Select 退场（`packages/core/src/styles.css`） | 延长夹具退场以稳定复现：Esc 后点击被旧菜单覆盖的导航/关闭目标，实际命中已关闭的菜单；覆盖内层后，定位容器仍挡住点击。仅让退场菜单覆盖 Radix 内联指针样式，同时让其定位容器退出命中；动画与范围保留到卸载。A→B→C、退场导航卸载、退场关闭父 Dialog、页面菜单退场时打开 Dialog、背景遮挡、键盘继续选择及独立范围释放通过。未重写 Select 的计数、WeakMap、指针监听或焦点流程。 |
| Select 表单（验证保留） | 占位/真实空值/普通值、required、name / 外部 form、FormData 不重复提交、disabled 字段/选项、reset 请求初始值（含父层拒绝更新）、页面及 Dialog 初次/再次 autoFocus 均通过。没有发现需要改动的表单实现。API 明确真实空值选项是有效选择；占位才是未选择，提交始终使用原始值，保持既有“全部类型”用法。 |

新增正式回归：`tests/e2e/field-focus.spec.ts`（4）、`records-persistence.spec.ts`（5）、`select-contract.spec.ts`（9）、`select-lifecycle.spec.ts`（5），共 23 项；共用 `behavior-helpers.ts` 和 `tests/visual-fixtures/behavior.html` / `behavior.tsx`。夹具使用真实 React / Radix，不进入产品路由。`tests/model.test.mjs` 新增 2 项日期/历史读取回归。其他必要修改为 core API / CHANGELOG、UI Lab PAGES、TESTING 与当前交接入口；没有新增依赖或平行控件。

### 本轮实际执行

| 命令 / 检查 | 结果与范围 |
| --- | --- |
| `npm run verify` | 通过：组件归属检查、core / UI Lab 类型检查、16/16 Node 测试、组件及完整 Vite 应用构建。[日志](../preview/behavior-20261021/verify.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过；不判断审美。[日志](../preview/behavior-20261021/ui-check-strict.log)。 |
| `npm run test:e2e` / `npx playwright test --workers=4` | 首轮默认 12 workers 为 106/107：原有深色 Select 鼠标活动项切换检查有一次波动；未改该用例或预期，单独重复 6/6 通过。4 workers 完整套件 107/107 通过，包含原有 84 项与本轮 23 项。[最终完整日志](../preview/behavior-20261021/e2e.log)。高并发首轮未通过的事实不以复跑覆盖。 |
| 隔离真实包消费 | 两个实际 `.tgz` 的安装、类型与生产构建、明暗样式、焦点和真实 Portal 均通过；下面详述。[执行结果](../preview/behavior-20261021/package-result.json)。 |
| 完整应用截图 | 当前 Vite 源码、隔离无界面 Chromium；明暗 1280×880 与 960×680，修改前 12 张 / 修改后 14 张，真实 PNG，采集 console error / pageerror 为 0。常规尺寸的列表、详情、设置、新建弹窗 8 组前后像素一致；窄窗口布局及原有 E2E 保持可用，不把焦点返回时序差异当作视觉批准。 |

当时的一次性脚本、专项失败/修复日志和补充截图在收尾清理时移入外部恢复备份；必要包消费脚本现为 `scripts/check-package-consumer.mjs`，正式检查不依赖旧 `.local/behavior-finish-20261021/`。上述日志及以下必要截图另保留在 `preview/behavior-20261021/`，不新建另一套审查报告。

### 真实 .tgz 安装、升级与回退

先核对 `release.mjs` 会写正式 releases 且不覆盖同版本，因此没有在主工作区调用它。仅复制组件源文件与文档到本地任务目录，独立 tsc 构建并 npm pack，生成 `0.1.1-behavior-a` / `0.1.1-behavior-b` 两个明确标注的测试版本及 SHA-256；两者都是本轮组件实现，不是正式发行或历史版本。

临时消费项目安装 `file:vendor/*.tgz`，没有源码 alias；实际包是 node_modules 中的实体目录。检查 exports 的 JS / 类型、styles.css / tokens.css、API 和设计文档可用。消费页使用包内 Button、TextField、SelectField、Dialog、ThemeProvider，实际生产构建后的页面验证保焦与选区、主题、选择，以及 Dialog / Select Portal 位于应用 root 外；每阶段各采集明暗截图，并明确标注“隔离真实包消费测试（非完整应用）”。

通过现有 `scripts/update-app.mjs` 执行：A 安装构建运行 → B dry-run（依赖/lock/ui-system 字节不变）→ B --apply → npm install → 构建运行 B → A --apply → npm install → 构建运行 A。各阶段的 package.json 依赖、实际安装版本、lockfile、ui-system 与渲染标识均核对一致；--apply 后、安装前仍保留旧安装版本的事实也被检查。两次回退备份完整。主工程 package.json / lockfile / core 版本文件哈希保持不变，没有触及正式 releases、真实 vendor 或业务项目。首次临时检查把 flex 子项的计算 display 误限定为 inline-flex，修正为接受标准 blockification 后完整流程通过；没有为此改产品 CSS。

### 必要完整应用截图与限制

同一 1280×880、深色、相同 7 条默认记录加 1 条隔离失败记录，经过“新建保存失败 → 设置 → 返回所有项目”：

- [修改前：通知已清除，仍错误显示已保存在此设备](../preview/behavior-20261021/records-before-dark.png)
- [修改后：持续提示及重试入口](../preview/behavior-20261021/records-after-dark.png)
- [修改后浅色同状态](../preview/behavior-20261021/records-after-light.png)
- [恢复写入并重试成功后，重新加载的记录](../preview/behavior-20261021/records-retried-dark.png)

失败注入仅在隔离浏览器修改 Storage.setItem，没有清空或破坏用户真实存储。尚未写入的数据不保证重启或重载恢复。

本轮未启动、激活或关闭用户桌面窗口，也未重建 EXE / 安装包；WebView2 原生交互、DPI 与安装卸载未验证，旧 EXE 不代表本轮源码。未重装主工程依赖或执行 npm audit；Node 弃用及终端颜色提示仍存在。首轮 E2E 的高并发波动已如实记录；本轮功能专项无剩余失败，视觉仍由用户确认。

启动当前完整源码：工程根 `npm run dev`，访问 http://127.0.0.1:5173/；Windows 桌面源码运行用 `npm run desktop:dev`，两者择一。新环境先 `npm ci`。验证专用浏览器和临时消费服务结束后关闭，不依赖旧图库或旧 EXE。

## 历史 · 2026-10-21 · Select 单击衔接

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

这是该阶段的验证入口。接手为 main / 08ad9aa、工作区干净；本轮修改当前共享组件和组件实验室，没有新增依赖、发布、Git 提交或推送。下方此前各轮记录保留为历史。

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


---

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


---

# 归档：局部精修前的验证入口

以下是本轮修改前保留的历史原文；其中“本轮”“仍未验证”均指当时阶段，当前范围见 VALIDATION.md。历史原生 JPEG 后缀及尺寸读取已在本轮修正，原始字节保留。

# 历史验证状态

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

日志和完整截图：[已归档的完整应用阶段](../preview/index.html#history)。其中 `verify-before.log`、`e2e-before.log` 保留首轮失败，`verify.log`、`e2e.log` 是最终通过结果；截图与测量见 `measurements.json`，Windows 启动见 `desktop-dev.log`。

## 仍未验证

Windows Computer Use 初始化和重置后重试均报 `failed to write kernel assets: 系统找不到指定的路径 (os error 3)`。因此本轮没有完成 WebView2 原生交互、原生界面截图、100/125/150% Windows DPI；浏览器截图和 960px 视口不能替代这些检查。未执行 desktop:build、NSIS 安装卸载、签名、发布或真实组件包发行。

`preview/current/` 是接手前的部分源组件组合检查；旧日志保留于 `VALIDATION-HISTORY.md`，它们不作为本轮完整应用通过的依据。视觉仍待用户确认。
