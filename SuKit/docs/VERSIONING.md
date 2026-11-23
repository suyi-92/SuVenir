# 版本、更新与回退

## 采用的流程

开发时 Lab 用源码 alias，其他项目使用独立 .tgz。
SuVenir 总根可以容纳多个应用和库，它们分别管理自己的版本；共处一个 Git 仓库不意味着依赖或版本全部同步。本文命令注明各自工作目录；创建、发布和升级脚本在 `SuKit` 工程根执行，生成应用的安装、verify、启动和桌面构建在该应用目录执行。
包内含具体 JS/类型/CSS/API 和当时的规范；项目记录确切版本与 SHA-256。
同版本发布物不可覆盖。校验值用于检测内容改变，不等于签名/可信发布者认证。

已有可用归档时，创建应用直接使用该归档，无需先发布新版本。第九轮目标为内部固定 `releases/mono-ui-core-0.4.0.tgz` 及对应元数据，生成器核对文件名、版本与 SHA-256；旧 `0.2.0`、`0.3.0` 归档及元数据保留。是否已完成正式归档和验收以源码 VALIDATION 记录为准，不以版本标记或界面文案推定。创建步骤见下文“创建独立应用”。

## 当前维护版本 0.4.30

0.4.30 收敛文档输入模态的键盘判定（忽略纯修饰键、`Ctrl`/`Alt`/`Meta` 快捷键与文本编辑表面内普通按键），为 `Button`、`SelectField`、`DropdownMenu`、`Checkbox`、`RadioGroup`、`Toggle`、`Slider` 及内容标签/折叠触发器补齐指针焦点标记与窗口级失焦保焦抑制，消除鼠标点击、快捷键和切窗返回后的异常聚焦框留存，同时完整保留键盘焦点导航与浮层回焦合同。用 `npm.cmd run ui:release` 生成 `releases/sukit-core-0.4.30.tgz` 与校验元数据；`0.4.29` 及更早历史归档与元数据保持原字节不变。

## 0.4.29

0.4.29 将组件包与调试台包身份统一为 `@sukit/core` 与 `@sukit/lab`（公开导出、类型与 CSS 兼容，保留 0.4.28 选择字段与动作菜单能力及 0.4.27 具名面板键盘导航）。用 `npm.cmd run ui:release` 生成 `releases/sukit-core-0.4.29.tgz` 与校验元数据；历史 `0.2.0`–`0.4.28` 的 `mono-ui-core-*.tgz` 归档及元数据保持原字节不变。通过 `npm.cmd run app:upgrade -- ../SuTerm ./releases/sukit-core-0.4.29.tgz` 查看跨包身份升级计划，再加 `--apply` 备份原文件至 `.ui-history/` 并更新依赖与导入名，随后在消费项目安装依赖与验证。

## 0.4.27

Dialog 和 ConfirmDialog 统一从具名面板开始键盘导航。SuTerm 的原生 WebView2 窗口单独实现同一行为。用 `npm.cmd run ui:release` 生成 `releases/mono-ui-core-0.4.27.tgz` 与校验元数据。通过 `npm.cmd run app:upgrade -- ../SuTerm ./releases/mono-ui-core-0.4.27.tgz` 查看计划，再加 `--apply` 更新消费项目并安装依赖。

## 0.4.24

0.4.24 兼容新增公开 CSS utility `ui-reduced-motion`。通过已有 styles.css 入口使用。正式输入与定向回归完成后执行 `npm.cmd run ui:release`，产生新的 `releases/mono-ui-core-0.4.24.tgz` 及元数据。

已有应用先执行 `npm.cmd run app:upgrade -- ../SuTerm ./releases/mono-ui-core-0.4.24.tgz` 检查计划，再加 `--apply` 写入固定依赖，随后在 SuTerm 安装并验证真实消费。当前 CSS 变化按受影响的局部范围、主题、系统偏好、交互及消费页面验证，以下历轮矩阵描述各自当时的发布范围。

## 0.4.21

0.4.21 兼容新增 DialogHandle 激活与稳定回焦，统一工具点击/键盘前置及模态交接。旧归档保留；消费项目显式升级。正式新归档输入审定后，依次执行 `test:package -- ./releases/mono-ui-core-0.4.21.tgz`、`test:template -- ./releases/mono-ui-core-0.4.21.tgz`、`test:release-upgrade -- ./releases/mono-ui-core-0.4.21.tgz --from ./releases/mono-ui-core-0.4.20.tgz`；这些命令是否通过以本轮日志为准。

## 0.4.20

0.4.20 新增 `grip` 六点拖动把手图标，通过 IconButton 使用共享方形尺寸与居中布局。

0.4.19 新增 `columns` 与 `rows` 公共图标，通过 IconButton 使用居中的左右、上下分屏图形。既有组件接口兼容，消费项目按固定归档显式升级。

0.4.18 将 Dialog 与 ConfirmDialog 的可拖动标题区指针统一为普通箭头，悬停及按住移动采用相同样式。共享交互通过新的固定归档供消费项目显式升级。

0.4.17 将居中 Dialog 的 `draggable` 默认值改为 true，ConfirmDialog 新增同名可选参数且默认 true。需要固定位置的调用显式传 `draggable={false}`。同版纳入菜单打开非模态 Dialog 后的焦点交接、SelectField 同 ID 外部表单替换及重置事件期间受控值更新的修复。core、uiVersion、Lab 精确 core 依赖、workspace 和锁文件同步为 0.4.17。Lab/模板产品版本为 0.1.0。

消费工具按精确版本区分。0.4.15 启用输入方式合同检查，0.4.16 另外启用表单与菜单回焦检查，0.4.17 增加默认拖动合同。当前源码版本须声明对应能力。源码 E2E、合成消费、最终归档消费、完整模板及真实历史升级回退分别验证，结果记在源码 VALIDATION。当前正式包验收使用以下命令。

```powershell
npm.cmd run test:package -- ./releases/mono-ui-core-0.4.20.tgz
npm.cmd run test:template -- ./releases/mono-ui-core-0.4.20.tgz
npm.cmd run test:release-upgrade -- ./releases/mono-ui-core-0.4.20.tgz --from ./releases/mono-ui-core-0.4.19.tgz
```

0.4.16 交付 SelectField 原生校验的可见焦点、取消重置与受控值边界，以及 DropdownMenu 入口消失后的备用回焦。UI Lab 项目 ID 校验属于应用源码。各次实际包消费和历史升级回退结果按执行版本记录在源码 VALIDATION。

0.4.15 修复 Dialog 初始与返回焦点的鼠标/键盘区分，以及 Tooltip 在浮层关闭后因程序回焦重新显示的问题。正文无可交互控件的普通 Dialog 的鼠标入口聚焦内容面板，键盘导航和 ConfirmDialog 的取消优先合同分别处理。

0.4.14 提升两种密度的日志整行背景、左侧色标和文字级别辨识，兼容新增真实 progress 类型；阅读/跟随合同与旧归档字节保持。

0.4.13 修复鼠标关闭菜单后的错误键盘焦点外观，并兼容提供 Checkbox descriptionLayout 行内说明；旧归档保持原字节。

0.4.12 兼容提供 Dialog 非模态工具模式及浮层展开入口选中状态；独立应用通过正式新归档接入，旧版本保持原字节。

0.4.11 仅修复 Dialog 关闭按钮继承标题拖动提示；原生说明限定到标题/说明文字块。0.4.10 归档保持原字节。

0.4.10 兼容新增 `Dialog size="wide"`（居中 800px）、`Page fill`（需父级提供高度）与 `LogView viewportHeight`（正有限 CSS px、默认 320），紧凑日志等级使用语义浅底与文字标记。默认尺寸、侧层宽度、阅读锚点、跟随与焦点合同保持；独立应用通过新固定包显式接入。

0.4.9 兼容新增 `Panel fill?: boolean`，默认 false；启用后纵向 flex 的正文吸收父布局余量，footer 靠底。应用负责同一行 Grid 的 stretch 及包装层拉伸，长内容自然增高，不新增固定高度、裁切或内部滚动。旧固定 0.4.8 及之前包不接受 fill 参数。

0.4.8 将 Notice 的图标、文字块和关闭入口上下居中，正文仍左对齐，标题/多行保持自然高度；`settings` 使用中心对称六齿轮廓，沿用公共尺寸、描边和语义。不新增参数、图标名或依赖。

0.4.7 将 PathField busy 说明保留为辅助技术可读文本，浏览按钮固定 loading 与状态/焦点合同保持，字段和弹窗不因新增可见说明行而改变尺寸。无需新公共参数。

0.4.6 兼容新增 `LogView followControl="icon"` 与 `actions`：调用方动作和跟随按钮合为工具栏右侧一组，图标模式复用 IconButton/Tooltip，由应用根提供 TooltipProvider。默认文字控制保留，`pause`/`arrow-down` 为新增公共图标。0.4.5 的 Notice tone 深色关闭图标与 `density="compact"` 紧凑日志继续保留；320px 日志正文、阅读锚点、跟随、ARIA 及 Notice 关闭/焦点合同保留。当前任务绑定、有效日志筛选和完整原始日志导出属于消费应用，不进入共享层。公共接口与视觉变化见组件 CHANGELOG/API。

0.4.11 交付时，core manifest、uiVersion、Lab 精确 core 依赖、workspace 与锁文件保持 0.4.11；Lab/模板产品版本仍为 0.1.0。固定 0.2.0/0.3.0/0.4.0/0.4.1/0.4.2/0.4.3/0.4.4/0.4.5/0.4.6/0.4.7/0.4.8 归档与元数据保持原字节，不自动获得新能力。0.4.11 的实际归档状态由 `releases/mono-ui-core-0.4.11.tgz` 和对应 `.json` 确认，实际检查以源码 VALIDATION 为准；文档版本号本身不构成发布证据。

当前新应用显式选择正式流程生成并核对的 `./releases/mono-ui-core-0.4.20.tgz`。已有应用先查看升级计划，再应用、安装、验证与重新构建；不得手改 vendor、重新打包同一版本或 alias 到开发源码。0.4.4 及旧包不接受 density 参数；0.4.5 及旧包不接受新增 followControl/actions。包消费按精确能力选择夹具。组件检查、发布、应用接入、视觉批准、原生交互与安装结果分别记录。

## 组件维护者发布新版本

1. 以 `packages/core/package.json` 为组件版本来源，保持 `packages/core/src/version.ts`、UI Lab 的 core 依赖和受影响的 workspace/锁文件信息一致。应用自身版本、Tauri 产品版本和模板示例版本分别判断，不批量替换所有版本号。
2. 更新 CHANGELOG，写清 API 与视觉变化。
3. `npm run ui:release`：复用边界严格检查、类型检查、纯逻辑测试、组件编译与 npm pack。
4. 产物 `releases/sukit-core-X.Y.Z.tgz` 和对应 `.json`（0.4.28 及更早历史归档保留 `mono-ui-core-X.Y.Z.tgz`）。命令不向公共 npm 发布。
5. 构建成功不代表视觉/安全已确认。版本发布和视觉批准分开记录。

第六轮固定组件版本为 `@mono-ui/core 0.3.0`，私有 workspace、uiVersion、Lab 精确组件依赖与锁文件一致。Lab 自身 npm/Cargo/Tauri 产品版本及模板应用初始产品版本仍为 `0.1.0`。完整门禁通过后才能生成新归档；已有 `.tgz` 或 `.tgz.json` 任一文件即拒绝同版本发布，归档及元数据均不可覆盖。

0.3.0 的交付范围为 Notice 手动关闭、Toast 动效、TabBar 换行、NumberField/Slider 及修补、Popover、Combobox、Collapsible/Accordion、Skeleton、内容 Tabs 和 ConfirmDialog，详见 [组件变更记录](../packages/core/CHANGELOG.md)。旧固定 0.2.0 不因源码更新获得这些能力；独立应用必须显式升级。Tabs 的面板卸载/原生表单规则与 ConfirmDialog 的业务完成控制见公共 API 和 CHANGELOG；工具改动与核心包内容分别管理。

第六轮当时先运行 verify、严格 UI 归属、完整 E2E、合成真实包消费和正式 Windows 构建，再执行不带版本参数的 `npm.cmd run ui:release`。第六轮生成后已直接验证最终归档公开接口、三类完整模板及真实固定 `0.2.0 → 0.3.0 → 0.2.0`，这是历史结果，不是第七轮的发布待办。合成 consumer-a/b 来自同份当前源码，不能充当历史回退证明。未执行的检查不能预写通过；实际结果见 [VALIDATION.md](VALIDATION.md)。

`ui:release` 生成的组件包、Tauri `target/release/` 中的桌面程序、NSIS 安装包和源码 ZIP 是不同产物。EXE 已生成不等于完整打包成功，组件包存在也不等于消费项目已经升级；实际执行范围见 [VALIDATION.md](VALIDATION.md)。

只有当前任务明确包含打包或发布时才生成新发布物；纯文档、整理目录或源码提交不自动运行 `ui:release`、打标签或发布。组件 `.tgz` 与对应 `.json` 按交付需要明确跟踪，不全局忽略；临时依赖和构建缓存按 [FILES.md](FILES.md) 管理。

## 第九轮：0.4.0 桌面扩展交付

core manifest、uiVersion、Lab 精确 core 依赖、workspace 和锁文件同步至 **0.4.0**；Lab 的 npm/Cargo/Tauri 与模板初始产品版本独立保持 **0.1.0**。0.4.0 兼容汇总第七轮 PathField/ResizablePanels、第八轮 TreeView、第九轮 TaskList/LogView 和全部既有能力。固定 **0.3.0 只到第六轮**，不含这五个接口；固定 **0.2.0** 保持自己的历史能力。旧归档不覆盖，真实消费项目不自动升级。

包输入（源码/类型/样式/API/组件说明/CHANGELOG/README，以及 copy-assets 复制的规范）须先定稿，再执行 `verify`、`ui:check -- --strict`、完整 `test:e2e`、无参数 `test:package` 和显式旧固定 `test:package -- ./releases/mono-ui-core-0.3.0.tgz`。无参数消费使用隔离的 consumer-a/b，包含全部第九轮能力、真实安装/升级/回退和三类模板；旧 0.3.0 分支只检查前六轮。不能以“不是 0.3.0”推定未知正式包支持全部新 API。

然后运行不带版本参数的 `npm.cmd run ui:release`。正式归档生成后依次执行：

```powershell
npm.cmd run test:package -- ./releases/mono-ui-core-0.4.0.tgz
npm.cmd run test:template -- ./releases/mono-ui-core-0.4.0.tgz
npm.cmd run test:release-upgrade -- ./releases/mono-ui-core-0.4.0.tgz --from ./releases/mono-ui-core-0.3.0.tgz
```

三条检查分别证明新包全部公开接口、三类完整模板和共同 API 的真实历史 **0.3.0 → 0.4.0 → 0.3.0**。`test:release-upgrade` 只传新包时仍默认从 0.2.0 开始；`--from` 验证旧归档元数据并使用真实版本作为标签/断言。默认路径保留不表示本轮实测了 0.2.0 直升新包。使用新 API 的业务源码回退旧包需另行处理源码兼容性。

正式 pack 后若包输入改变，必须保留原归档和失败证据，选择新的未占用版本，不能同版本重打。只有测试工具/环境或 Lab 修补且包输入和归档摘要均未改变时，复验同一归档。可在源码专属 VALIDATION 中补真实执行结果，不将待执行门禁写成通过。最后核对静态交接页、归档/元数据 SHA-256 和包输入对应关系，再构建正式路径 Windows EXE 与 NSIS；浏览器/包验收不替代原生交互、安装或签名。

## 第八轮当时：Unreleased 源码（历史）

第七轮 PathField/ResizablePanels 与第八轮 TreeView、合成资源预览仅进入当前开发源码和 Lab EXE，新增记录写入 CHANGELOG 的 Unreleased。workspace/core/uiVersion/Lab 精确依赖与锁文件继续保持 0.3.0；Lab/模板产品版本仍为 0.1.0。固定 **0.3.0 的能力止于第六轮，不含 PathField、ResizablePanels、TreeView**，版本标记相同不意味着归档更新。`app:create` 继续消费固定 0.3.0，不能把源码示例直接当作固定包 API。

本轮不执行 `ui:release`，不产生新的 releases、不覆盖 0.2.0/0.3.0 及元数据、不打标签、不升级真实应用。当前源码 `test:package` 使用隔离合成 a/b 验证新旧公共接口及安装/升级/回退和三类模板；显式正式 0.3.0 路径只检查其前六轮能力。两种能力范围由独立的新接口夹具明确区分，旧公共消费断言保留；合成升级不充当真实历史兼容证明。历史升级工具未改，本轮不重跑整套真实历史升级回退。原生文件选择、读取和平台权限未新增，未来由应用 adapter 提供。

## 历轮源码状态（当时未发布）

第四轮 Combobox 及 Popover 复核修补同属未发布源码。Lab 的本地项目表单/Dialog 与正式 EXE 更新不生成组件发布物；test:package 用当前源码的隔离测试归档验证公开类型、CSS、表单和浮层组合，保留原安装/升级/回退及模板流程，不覆盖固定 0.2.0 或操作真实消费项目。

第五轮 Collapsible、单开 Accordion 和 Skeleton 也属于未发布源码。关闭折叠内容会卸载字段，父级保留值不代表原生 FormData 保留字段；Skeleton 不管理请求或加载生命周期。Lab 组合与正式 EXE 更新不发布组件归档，当前源码的消费验证仅使用隔离测试版本，不覆盖固定 0.2.0 或升级真实应用。

以上说明保留第四/第五轮的当时状态；其能力在 0.3.0 汇总，旧 0.2.0 仍不改变。

## 创建独立应用

保留旧调用 `npm run app:create -- my-desktop-app [组件包路径]`；不传组件包时使用当前 core 版本对应的 `releases/sukit-core-X.Y.Z.tgz`（显式传入历史 `mono-ui-core-*.tgz` 时按归档元数据适配包名）。输出固定为本工程 `projects/<机器项目名>`，已有文件或目录拒绝覆盖。可选名称参数如下（PowerShell 用 `npm.cmd` 转发参数）：

```powershell
# 工作目录：SuKit 工程根；直接消费已有归档
npm.cmd run app:create -- memo-desk ./releases/sukit-core-0.4.29.tgz --display-name "SuVenir 笔记" --identifier cn.suvenir.memo
# 此后的命令在生成应用目录执行
cd projects/memo-desk
# 首次无锁文件；保存生成的 package-lock.json，后续使用 npm.cmd ci
npm.cmd install
npm.cmd run verify
npm.cmd run dev
# 结束开发服务后按需 Windows 构建；EXE、NSIS、原生操作和安装验收分别记录
npm.cmd run desktop:build
```

| 配置 | 来源及对应位置 |
| --- | --- |
| 机器项目名 `memo-desk` | 项目目录、npm `name`、Cargo 包名和 Tauri `mainBinaryName`；默认可执行文件 `memo-desk.exe`。Rust library 名将连字符转为下划线并加 `_lib`，`main.rs` 调用相同入口。 |
| 显示名称 `SuVenir 笔记` | `--display-name`，默认机器项目名；对应 Tauri `productName`、主窗口标题、HTML title 和 AppShell 品牌。生成与网页可保留中文、空格、单引号和 `&`，按各文件格式编码；ASCII 单引号的 Windows NSIS 限制见下文。遵守 Tauri 产品名限制，拒绝控制字符及 `/ \\ : * ? " < > |`，不静默改名。 |
| 应用标识 `cn.suvenir.memo` | `--identifier`，默认 `com.example.<机器项目名>`；用于 Tauri 身份和存储隔离。分发前使用自己控制的反向域名，后续变更应视为应用身份变更。 |
| 应用版本 `0.1.0` | 新应用自己的 npm/Cargo/Tauri 产品版本，独立于组件包的版本。 |

生成器校验包文件名、元数据版本及 SHA-256，将真实归档与元数据复制到 `vendor/`，依赖固定为 `file:vendor/<包名>.tgz`，`ui-system.json` 记录同一版本与摘要。首次生成没有锁文件时运行 `npm install`；生成的锁文件应随应用保存，后续按锁文件执行 `npm ci`。页面的 `uiVersion` 来自实际安装包，无源码 alias。

### Windows 显示名限制

当前模板固定 Tauri CLI `2.8.4`。ASCII 单引号（`'`）在 Windows NSIS 快捷方式宏中仍有解析问题：EXE 可编译并不表示安装包可交付，Windows 产品资源也可能带多余转义。生成器保留用户原始名称并输出提示；生成应用的完整 Windows NSIS 构建在进入前端 / Rust 编译前检查名称并报告可操作的错误。此改动是提前提示与拦截，没有修复上游转义。

需要 NSIS 安装包时，请明确选择不含 ASCII 单引号的显示名，例如中文引号 `“”`。不要静默替换 `productName` 或只改窗口标题；更名时同步 Tauri 产品名 / 主窗口标题、`src/app-config.ts` 与 HTML title，机器项目名和应用标识按各自职责保留。网页 `npm.cmd run build` 仍可用；仅需 EXE 时可在生成应用执行 `npm.cmd run desktop:build:exe`，该结果不包含安装包，也不消除资源转义限制。实际验证范围见 [VALIDATION.md](VALIDATION.md)。

`npm run test:package` 在原有合成版本安装/升级/回退之外，调用完整模板生成、首次安装、verify 和浏览器检查。正式包生成后运行 `npm.cmd run test:template -- ./releases/mono-ui-core-0.4.0.tgz`，用最终归档再检查不同机器名、显示名、已有目标保护、实际运行版本、固定依赖、锁文件及 SHA-256；全部输出在独立 `.local/template-consumer-*`，不替换真实项目。生成应用的 Windows 构建另在结果记录指明的应用路径执行，不把 browser 或源码通过当作原生操作验收。

## 业务项目升级

下面以总根下与 `SuKit` 同级的业务项目为例，目录与版本号替换为实际目标及已有发布包。当前脚手架输出在本工程 `projects/`，升级那里的项目时将目标改为 `./projects/<名称>`；升级脚本支持显式项目路径。

```powershell
npm run app:upgrade -- ../my-desktop-app ./releases/sukit-core-0.4.29.tgz
npm run app:upgrade -- ../my-desktop-app ./releases/sukit-core-0.4.29.tgz --apply
```
默认只展示计划，不创建目录或备份。只有 ui-system.json 的版本、archive、SHA-256，package.json 中精确的 `file:vendor/...` 依赖，以及目标 vendor 包和元数据全部一致，才报告已经固定到目标版本；缺失、损坏或路径不一致都会逐项列出。

`--apply` 先校验输入、保存 package.json / lockfile / ui-system.json 与被替换 vendor 文件的原始内容，再准备所有替换文件，最后逐文件替换。备份位于项目 `.ui-history/<时间戳与唯一后缀>/`；`recovery.json` 记录哪些目标原来不存在，已有回退材料保留。同名本地 vendor 文件损坏时，可用明确提供且已校验的发布包修复，原内容先备份；这不允许覆盖正式 releases 的同版本发布物。

中途写入失败会逐项尝试恢复；若恢复也失败，错误信息列出受影响路径及备份位置，不能继续当作已完成升级。每个文件单独替换不等于跨文件绝对原子性，进程终止、断电或其他进程同时修改仍需依据备份人工核对。
脚本不自动运行安装/执行脚本，不将“改依赖文件”冒充“升级成功”。
随后进入业务项目 npm install，npm run verify，查看代表界面，然后重新编译原生应用。
记录中标明 pending-install-and-review，最终确认由开发流程完成。
尚未运行 npm install 时，node_modules / lockfile 仍指向旧版本是预期的待安装状态，不据此把依赖文件修复判为失败。

## 包内规范

`dist/guidelines/` 提供固定版本规范快照，API 与包入口使用包内相对路径。源码仓库的总根约定、验证记录与历史截图明确标为源码专属，不随包补齐历史报告；构建复制资源后和真实包安装后分别校验包内规范链接。规范快照不代表视觉批准。

## 回退

可以对旧 vendor 包执行同一升级脚本并 --apply，再安装构建。
也可以恢复 .ui-history 对应备份中的 manifest/lockfile/版本记录，再 npm ci。
保留旧版本包和 lockfile；不要依赖已经消失的 latest 标签。
只有核对各消费项目、交付和回退需要后才能清理旧包或 `.ui-history`；不因生成日期早就自动删除，也不每轮另存整份源码树作为版本管理。
UI 依赖回退不负责业务数据库迁移，也不会自动替换用户已经安装的成品软件。

## 版本策略

先保持少量发布。补丁：兼容修复；次版本：新增兼容能力；重大版本：公共 API/行为不兼容。
0.x 阶段同样写清不兼容变化，不把“还没 1.0”当随意破坏接口的理由。
CSS/布局变化也可能影响页面，应该在变更说明和代表截图中体现。
