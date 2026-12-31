# SuVenir 开发约定

## 独立检出与范围

- 工作区内继承上级 `AGENTS.md`。独立检出按 Git 索引、任务路径和类型定向核验，跳过无关产物与用户资料。全量普查须说明必要性、绝对路径、方式和深度、内容、磁盘开销及不能缩小的原因，立即停工、结束回合等授权，拒绝或撤回即停。
- 纯文档只核对目标、定向差异、编码、命令和引用。拟提交信息只读本地状态，不 fetch。明确提交时按本机 `su-git-commit-push` 生成中文信息，无技能时用分支末段大写前缀。限路径、仅本地及既有部分暂存优先。
- 本仓只在 `main` 开发、验证和提交，普通推送到 `origin/main`。保护已有修改，发布、标签和独立子模块 `awesome-design-md` 的交付须各自授权，父仓指针按点名范围处理。
- 开工先读 [仓库 README](README.md) 与目标工程的 README、AGENTS。局部兼容修改按已准范围推进。遇数据丢失、公共接口不兼容或需求冲突，先说明受影响部分。

## Workspace 与项目归属

Git 根与根 npm workspace 位于本目录。工作区成员以 [package.json](package.json) 为准。新增工程按需登记，不预建空目录。总根维护导航和跨工程规则，业务源码、临时探针和构建产物归所属工程。

| 工程 | 成员、产品与操作约定 |
| --- | --- |
| [SuKit](SuKit/AGENTS.md) | `packages/{tokens,primitives,workbench}` 和 `apps/playground`。提供共享组件、语义令牌、设计合同、交互行为与边界检查器。设计见 [DESIGN.md](SuKit/DESIGN.md)。 |
| [SuDex](SuDex/AGENTS.md) | `packages/ui` 与 `apps/desktop`。对话运行时适配 OpenAI Responses、Anthropic Messages、OpenAI Chat Completions 三种协议。产品事实可移植，协议私有续接与凭据遵循该目录规则。 |
| [SuTerm](SuTerm/AGENTS.md) | Windows SSH 工作台，保留原生标题栏。从本工程构建实例到所属 SSH 子进程的关闭、占用保护及新版 EXE 核验见该目录规则。 |
| [SuMemo](SuMemo/AGENTS.md) | Windows 便签和任务工作台。主页面与 `sticky.html` 两个 Web 入口和原生贴片共用产品数据，分别验证页面与原生宿主。 |
| 其他同级应用或库 | 应用负责权限、持久化、平台集成和发布，共享 UI 归 SuKit。独立 Git 边界以索引与 `.gitmodules` 核对。 |

## 共享 UI 与隔离验收

- 消费端只用 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 和 `lucide-react`。禁第二套完整 UI 库、`@sukit/*/src/` 深层导入及 CSS 覆盖私有 `.sk-*`。以 `@layer sukit.*`、`--sk-*`、`className`、`style`、`ReactNode` 插槽扩展，禁止用 `!important` 强盖组件。
- 公共包不得导入应用页面、`@tauri-apps/api` 或应用存储。检查前确定实际消费端，从总根执行 `node SuKit/scripts/check-ui-boundaries.mjs --project <工程目录>`。检查器覆盖面与人工补查见 [SuKit 约定](SuKit/AGENTS.md)。
- 界面、样式、布局或交互有变更时，用内置浏览器在本地预览服务中验收实际受影响页面，包括 Playground、SuDex、SuTerm 的 Web 界面及 SuMemo 两个入口。可辅以 CLI、API 或 Playwright 在独立上下文检查 DOM、交互、布局和截图，结束后清理本次预览服务。
- **交互布局稳定性（硬性约束）**：除非用户明确要求动态展开或改变版式，否则点击按钮、切换表头排序、探测/刷新加载、勾选与悬停等任何交互操作均不得打乱或移动既有布局（禁止因条件挂载图标、临时工具栏药丸或切换字重导致标题文字横跳、工具栏控件移位换行或侧栏模块上下刷新位置）；验收时须同步核对交互前后关键元素的几何零偏移。
- **非必要不使用常驻状态（硬性约束）**：一次性操作回执与轻提示严禁做成常驻底部/顶部横幅或插入文档流挤压列表高度，统一采用轻量浮层通知（支持自动消退与 `×` 手动关闭）；仅需用户介入处理的异常或风险才保留提示，且支持关闭或随状态解除即刻收起。

- 使用测试夹具和合成数据，与用户真实工程、账号、前台窗口和商业计算隔离。后台预览的证据只覆盖 Web 内容。Tauri/Win32 原生贴片、窗口焦点、进程与安装行为单列，记录实际执行项及缺口。
- 只有用户明确要求 `computer-use` 时才按当次指定范围启用桌面接管。不得因截图或视觉验收而自行申请、换入口执行。既有构建／部署／进程许可限原范围，SuTerm 的关闭条件以其子规则为准。

## 测试与本地材料

- 正式测试和固定夹具保留在 `SuKit/tests/`、`SuDex/tests/`、`SuTerm/tests/`、`SuMemo/tests/`。总根的 `sukit:test`、`sudex:test`、`suterm:test`、`sumemo:test` 按受影响项目选择。SuMemo 包内的 `npm run verify` 还检查 UI 边界及双入口构建。
- 一次性验证脚本、探针、合成输入和输出放所属工程 `.local/<任务名>/`，可分 `scripts/`、`inputs/`、`output/`。跨工程用总根 `.local/`。正式构建不得依赖其中内容，不存放唯一源码、用户原始数据或唯一恢复副本。
- 根忽略规则覆盖各级 `.local/`、根 `node_modules/`、`dist/`。持续维护的回归留在正式目录，不凭文件名含 test、mock 或脚本扩展名判断去留。按工具既有临时配置处理，不搬历史产物、不改全局 TEMP/TMP。

## 清理与交付

- 各工程自行管理依赖、构建与运行输出。不得在总根笼统忽略图片、日志、压缩包、DLL 或 `projects`，其中可能有正式资源、依赖和用户工作。
- 清理前核实内容、用途、可再生成性、引用、进程占用、授权绝对路径及重解析点。链接与目标分别处理，优先可恢复方式。清理后核对保留文件及入口。忽略状态或目录名均不构成删除授权。

- 禁止全仓 `git clean -fdX`。工具拒绝时记录实际返回，不绕过策略。文档任务不启动无关构建、测试或预览。源码提交、桌面构建、安装和发布分别报告本次结果，注明原生验收或真实环境未覆盖的项目。
