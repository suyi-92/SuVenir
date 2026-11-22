# 文件、产物与清理

本文说明 SuKit 当前文件的归属与生命周期。路径相对 `SuKit` 工程根；总根和其他工程遵循 [SuVenir 开发约定](../../AGENTS.md)，各自补充实际工具布局，不把其他工程的构建规则引入 SuKit。

## 正式材料与本地材料

| 位置或文件 | 用途与跟踪方式 | 清理边界 |
| --- | --- | --- |
| `packages/core/src/`、`apps/ui-lab/src/`、`templates/desktop/` | 正式组件、应用与模板源码，跟踪 | 不能用构建或旧源码包覆盖当前修改。 |
| `scripts/`、`tests/*.test.mjs`、`tests/e2e/`、`tests/visual-fixtures/` | 持续维护的工具、回归和固定夹具源码，跟踪 | 不因名称含 test、fixture 或脚本后缀移入临时目录。 |
| `preview/` | 从 `index.html` 进入必要行为证据、视觉对比、历史画面及检查日志 | 标明阶段与验证范围；先查入口、文档和脚本引用，截图或日志不因是生成物就自动成为垃圾。 |
| `.local/<任务名>/` | 一次性探针、脚本、合成输入和输出，总根规则忽略 | 按任务整理，可清理；不存唯一源码、用户原件或唯一恢复材料。 |
| `.preview-build/` | 现有本地预览、Tauri 开发配置等临时材料，忽略 | 保留工具实际位置；确认相关进程不再使用后处理。 |
| `test-results/`、`playwright-report/` | 浏览器测试输出，忽略 | 排障所需 trace、截图或失败记录先保留；不是正式测试源码。 |
| `node_modules/` | npm 安装的依赖与 workspace 链接，忽略 | 可按锁文件用 `npm ci` 恢复；删除后需重新安装才能开发、构建或测试，不手改其中实现。 |
| `packages/core/dist/`、`apps/ui-lab/dist/` | 组件与浏览器构建输出，忽略 | 源码、依赖齐全且不被当前流程使用时可再生成。 |
| `apps/ui-lab/src-tauri/target/` | Rust 缓存、debug/release 程序及桌面打包输出，忽略 | 可能包含正在运行或桌面快捷方式指向的 EXE；不能直接整目录清空。 |
| `apps/ui-lab/src-tauri/gen/schemas/` | 当前已跟踪的 Tauri schema | 按实际生成关系维护，不因名为 gen 就批量解除跟踪。 |
| `releases/sukit-core-X.Y.Z.tgz`（及历史 `mono-ui-core-X.Y.Z.tgz`）与对应 `.json` | 内部固定组件发布包和校验元数据，按明确发布需要纳入版本管理 | 同版本不可覆盖；先检查消费项目、回退及交付需求。 |
| `projects/` | 现有脚手架生成的完整应用，不属于 npm workspace | 可能已经有真实开发内容，不能全局忽略或按缓存删除。 |
| 消费项目的 `vendor/`、`ui-system.json`、锁文件 | 固定 UI 依赖与可重现安装所需材料 | 通常随消费项目版本管理；不能当成 node_modules 的替代缓存清理。 |
| 消费项目的 `.ui-history/` | 升级脚本保存的 manifest、锁文件与版本记录备份 | 核对回退需要后再定保留范围，不随普通测试输出一起删。 |
| `packages/core/.ui-history/` | 组件生成器的入口文件备份与写入恢复记录 | 不进入组件包；失败恢复需要时保留，不与普通 dist 一起清理。 |
| `package-lock.json`、实际工程的 `Cargo.lock` | 对应依赖树的锁定信息，跟踪 | 不在目录整理时删除、重置或顺便升级。 |
| `docs/VALIDATION-HISTORY.md`、`docs/ui-audit/`、`preview/history/` | 历轮实际执行、旧审计结论及少量历史证据 | 不当作当前缺陷、当前清单或本轮重新通过；旧完整源码清单随对应快照外部归档。 |

`.local/` 由总根 `.gitignore` 覆盖各工程；本工程其他工具目录按自身 `.gitignore` 管理。不要把这些专属规则扩大为总仓库的所有 `*.log`、`*.png`、`*.tgz`、`*.dll` 或同名业务目录的忽略规则。忽略规则不会自动解除已跟踪文件。

## 临时探针与正式回归

第九轮正式契约及组合回归位于 `tests/visual-fixtures/task-list.*`、`log-view.*`、`tests/e2e/task-list.spec.ts`、`log-view.spec.ts`、`round9-lab.spec.ts`；包入口为 `tests/package-consumer/round9.tsx` 与 `scripts/package-consumer-round9.mjs`。一次性门禁日志与必要画面位于 `.local/round-09/` 或各专项独立 `.local`，不提交。新正式 0.4.0 tgz 与元数据按内部交付跟踪；0.2.0/0.3.0、已有文档和恢复材料保留。

第八轮 TreeView 的正式契约夹具与回归位于 `tests/visual-fixtures/treeview.html`、`treeview.tsx`、`tests/e2e/treeview.spec.ts` 和 `tests/e2e/round8-lab.spec.ts`；真实包新增接口夹具为 `tests/package-consumer/round8.tsx` 与 `scripts/package-consumer-round8.mjs`。本轮一次性门禁日志/画面位于 `.local/round-08/`，开发专项与首次失败 trace 位于 `.local/round8-tree-e2e/`；固定归档、旧实施文档及 `.ui-history` 恢复材料保留。

新增材料先判断是否需要持续维护：

- 复现后就结束的一次性脚本和合成数据，放工程根 `.local/<任务名>/`，按需划分 scripts、inputs、output，不在源码树旁再复制一整套工程。
- 能防止真实行为回退的测试，放现有 `tests/` 对应位置，夹具保持小且明确；维护中的构建、发布和截图采集工具放 `scripts/`。
- 现有测试使用的系统临时目录、隔离浏览器会话和 fixture 生命周期继续由测试管理；不为统一路径而改写全局环境或真实用户数据。
- 正式构建、默认测试和发布不得依赖 `.local/`。从临时探针提升为回归时，只迁入必要实现与固定输入，不把整份本地日志和运行目录一起纳入。

临时忽略规则可在总根用 `git check-ignore -v --no-index <待检查路径>` 核对；已跟踪内容用 `git ls-files` 核对。不要通过强制暂存临时文件来让构建或测试在当前机器上碰巧可用。

## 截图与验证记录

`preview/` 保留已纳入交接和评审的材料，`docs/VALIDATION.md` 维护实际验证范围。新任务不默认再建截图合集、阶段报告、源码 ZIP 或日期命名的源码基线目录。

需要视觉证据时保留必要页面和状态；前后对比使用相同数据、主题、尺寸，标注完整应用与隔离组件、浏览器与原生的区别。新 PNG 使用真正 PNG 编码；历史 JPEG 保持正确后缀，重编码不能恢复字体细节。

现有采集脚本有明确的 `preview/` 输出位置和用途，不能假设增加任意参数就会写进 `.local/`。要保留正式证据时使用现有入口；一次性额外输出放本地任务目录。删除被引用材料时同步修正入口和链接，不留下指向已清理文件的“验证通过”说明。

## 用户数据与运行入口

UI Lab 的示例记录与偏好使用当前浏览器或 WebView2 origin 的本地存储，不存放在 `tests/` 或 `node_modules/`。测试造数、失败注入使用隔离会话；清理工程目录不附带清空真实应用存储、重置浏览器配置或改写用户项目。

桌面程序可以直接从 `apps/ui-lab/src-tauri/target/release/sukit.exe` 启动。该路径下的文件虽然被 Git 忽略，仍可能是用户当前唯一启动入口。清理之前应核对进程完整路径、快捷方式和必要文件；要清缓存就限定缓存范围，不能先删掉运行程序再称其“随时可生成”。源码构建缓存可以重建，不保证离线环境或缺工具链时能立即完成。

## 清理前后要核对什么

1. 明确本次清理范围，检查 Git 状态和目录内容，区分重复材料、可生成缓存、固定依赖及用户工作。`projects/`、`vendor/`、回退备份和被引用的截图不按名字判断。
2. 核对待处理对象的绝对路径、链接/重解析点和相关进程；清理目标必须落在已授权目录内，不能顺着链接误删外部内容。
3. 授权和用途明确后再执行，优先使用可恢复方式。不使用全仓 `git clean -fdX`，不附带 reset、依赖更新或版本发布；遇到拒绝记录实际限制。
4. 处理后确认目标状态、保留的源码与未提交修改、链接和实际启动入口。回收站中的内容仍占磁盘空间，不能把移入回收站报告为已经释放空间。

本页是保留边界，不是一条自动清理授权。固定版本的发布、消费和回退流程见 [VERSIONING.md](VERSIONING.md)；不按“旧版本”标签自动删除仍被引用的包。

## 2026-10-28 总根任务文档整理

SuKit 改名时，按用户要求移除总根 17 份 `SuVenir-*.md` 旧任务文档。原件保存在工作树外的 `E:\11\SuVenir-handoff\su-ui-rename-20261028-root-documents`；目录名沿用备份建立时的名称，不随最终品牌再次改名。该目录的 `RESTORE.json` 记录各文件原路径、备份路径及 SHA-256，包含当时尚未跟踪的任务文档。

恢复时先按清单核对所需备份的 SHA-256，再复制到独立目录并与当前工作区比较后选择性取回；不要将旧任务要求自动视为当前任务。总根 `README.md`、`AGENTS.md` 和 Git 配置保留，承担导航、开发约定及仓库职责。此备份不作为构建或测试依赖。

## 2026-10-21 收尾清理的恢复材料

本次外部交接目录为 `E:\11\SuVenir-handoff\mono-ui-kit-cleanup-20261021-215657`，位于 Git 工作树之外。`recovery/RESTORE.json` 保存原路径映射、哈希与恢复说明；`recovery/cleanup-actions.json` 列出本次移除及保留位置。

- `recovery/prior-handoffs/`：清理前两份源码 ZIP 原样保留，未相互嵌套；其中 `*-worktree.zip` 已逐文件核对清理前的当前源码、未提交修改及新增测试。
- `recovery/local-material-before-cleanup.zip`：旧 `.local` 探针、输入、日志及补充证据。没有复制其 node_modules、构建输出或可重建的测试包源码副本。
- 早期重复截图站、旧 HANDOFF / 精修长文、历史 SOURCE_PACKAGE_MANIFEST / CHANGED-FILES 和退役离线工具的原件均可从上述清理前源码 ZIP 按原路径恢复；历史清单字节没有改写成当前清单。

恢复时先解压所需条目到独立目录，对比当前文件后再选择性取回；不要将整份旧快照覆盖到当前工作区。备份不是构建或测试依赖，也不进入本次源码交接包。

项目源码、正式 TS / Node 回归与夹具、模板、锁文件、Tauri schema、主 node_modules、正常构建缓存和现有 EXE 保留；`projects/`、固定发布包、真实消费项目的 vendor / 回退材料没有纳入清理。旧临时消费工程的真实包验证已整理为 `scripts/check-package-consumer.mjs`，新运行输出使用独立 `.local/package-consumer-*` 目录。

本轮新建的 `.local/package-consumer-O0TXxS` 与通过后的 `test-results` 递归清理请求被自动审批拒绝。2026-10-22 按用户要求改为先逐文件删除、再逐个删除空目录，非递归删除命令同样在执行前被拒绝（`blocked by policy`，两次均无进一步原因）。核对后两处仍分别保留 3302 个文件、375 个子目录及 1 个文件，均为可重建输出，不纳入已有源码包；未再尝试其他删除方式。
