# 当前验证状态

## 2026-10-21～22 · 收尾清理（最新实际执行）

接手为 main / `9f65427e89c42be624cee04c73ad4ad6ce894167`，保留上一轮未提交的 Field、项目持久化、本地日期、Select 修复及新增正式回归。SuVenir 是 Git 总根，本次仅整理 mono-ui-kit；没有 reset、restore、stash、提交、推送、打标签、升级依赖或正式发布。

当前接手只从 [START_HERE.md](../START_HERE.md) 开始；所有此前执行记录已合并到 [VALIDATION-HISTORY.md](VALIDATION-HISTORY.md)，不视为本次重新执行。清理分类、原路径及外部恢复材料见 [FILES.md](FILES.md)。

### 实际清理范围

- 合并 HANDOFF、FOR_GPT_PRO、CURRENT-POLISH 的重复阶段状态；旧路径保留必要导航。AGENTS 保留长期边界，首次接手 Prompt 不再指向初始截图或要求重建已有锁文件。
- 外部归档旧 SOURCE_PACKAGE_MANIFEST / CHANGED-FILES、重复截图站、离线样板及原运行时、旧审计的源码摘录和 CSS 探针。保留旧审计结论与 scope、必要行为证据、精修前后对比、少量 Select 阶段完整应用 PNG、原生 JPEG 与字体证据，并更新引用。
- 退役只为旧离线样板服务的生成器、两个 Python 离线探针及两个日期固定的精修采集工具；它们未被 verify 或 E2E 调用，原件均有恢复备份。正式 Node / TypeScript 测试与 visual-fixtures 保留。
- 清理旧 `.local` 图库、临时消费工程、探针与源码交接输出；必要真实包消费脚本整理为 `scripts/check-package-consumer.mjs`，添加可选 `npm run test:package` 入口。正常源码不依赖旧本地目录。
- 构建工具 `copy-assets.mjs` 只携带维护中的专题规范，排除源码交接、审计和验证报告；保留 API / JS / 类型 / CSS。仍维护的截图与 CSP 工具改用 `.local` 输出，避免覆盖历史证据。

**本次没有修改应用或公共组件的运行代码、样式、接口及数据保存语义。** 清理前后对 82 个应用、core 源码/API、模板、正式测试及配置/锁文件核对 SHA-256，一致；CHANGELOG 只调整历史引用。主 node_modules、正常 dist / Rust target 与现有 EXE 保留，未动真实项目、固定组件发布包或真实 vendor / 回退材料。

### 本轮实际执行

| 检查 | 结果与证据 |
| --- | --- |
| `npm run verify` | 通过：UI 归属检查、core / UI Lab 类型检查、16/16 Node 测试、组件与完整 Vite 应用构建。[日志](../preview/cleanup-20261021/verify.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过；不判断审美。[日志](../preview/cleanup-20261021/ui-check-strict.log)。 |
| `npm run test:e2e -- --workers=4` | 本机 npm 未转发参数，实际按默认并发运行，107/107 通过；不算 4 worker 结果。[原日志](../preview/cleanup-20261021/e2e-npm-forwarding.log)。 |
| `node node_modules/@playwright/test/cli.js test --workers=4` | 首次 106/107：旧 `overlays.spec.ts:15` 即时测量菜单宽度差 1.86px（阈值 1px）；保留[首次结果](../preview/cleanup-20261021/e2e-4workers-first.log)。未改用例、断言或动效，该项两主题各重复 3 次为 [6/6](../preview/cleanup-20261021/e2e-overlay-recheck.log)；随后仅再完整运行一次，最终 **107/107（43.2s）**，[完整日志](../preview/cleanup-20261021/e2e.log)。无跳过或自动重试，首次失败不以复跑覆盖。 |
| `npm run test:package` | 通过：当前源码两个真实测试 `.tgz` 的安装、类型和生产构建、明暗主题、焦点及真实 Dialog / Select Portal，A→B dry-run / apply→A 回退、lock / ui-system / 安装版本与主版本文件保护均通过。测试版本 `0.1.1-consumer-a` / `0.1.1-consumer-b`，不是正式发行或历史版本。[日志](../preview/cleanup-20261021/package-consumer.log)、[结果](../preview/cleanup-20261021/package-result.json)。 |
| 文档、预览与文件边界 | Markdown / HTML 相对链接、视觉引用及正式文件哈希核对通过；无界面 Chromium 加载预览总入口和保留的对比页，索引资源请求正常、页面与控制台错误为 0。[检查日志](../preview/cleanup-20261021/links.log)。现有 `.gitignore` 没有吞掉新增正式回归；源码包按当前已跟踪及未忽略新增文件生成。 |

E2E 覆盖项目、设置、实验室和弹窗，包含 Field 焦点/选区、设置与项目保存失败跨页重试、本地日期、Select 退场与表单契约。没有为清理删改这些检查。组件消费验证只写隔离测试目录，不运行 ui:release 或修改真实数据。

尝试递归移除本轮新建的 `.local/package-consumer-O0TXxS` 和通过后的 `test-results` 时，自动审批在执行前拒绝。2026-10-22 按用户要求改为先逐文件删除、再从深层逐个删除空目录，非递归删除命令也在执行前被拒绝；两次实际返回均为 `blocked by policy`，未提供更详细原因。复核 3303 个文件与 377 个目录（含两个目标根）仍在，删除前后 Git 状态一致，主依赖与 EXE 保留；未再尝试其他删除方式。本次仅补充清理状态，未重跑构建、E2E 或打包，已有源码 ZIP 保持原样。两处可重建输出不在已有源码包内，不影响已完成的旧材料整理。消费结果中的本次临时路径仍有效，旧阶段临时路径只作历史记录。

### 证据与仍有的限制

[预览总入口](../preview/index.html) 区分完整程序、行为证据和历史视觉。清理没有改变外观，也没有重新采集应用截图；64 张保留的 PNG 与 8 张历史原生 JPEG 均检查真实格式，移动图片的哈希与原件一致，没有通过重编码宣称恢复字体细节。

仍保留一项旧 E2E 测量时序波动：上述宽度用例在菜单可见后立即读取 boundingBox，可能读到 `scale(.985)` 的入场中间帧。专项与最终套件通过不能证明波动已消除；本轮不扩大为测试或动效重写。首次 trace 和 error-context 保留在 FILES 指向的外部恢复目录 `checks/e2e-4workers-first/`。

本轮未重跑 `npm ci`、npm audit、CSP 专项或截图采集工具的全部分支；没有重建或启动 EXE，WebView2 原生交互、100/125/150% DPI、原生最小窗口、NSIS 安装卸载及签名仍待当前源码实机确认。此前原生编译、观察和安装受阻的事实均在历史记录，不冒充本轮结果。视觉仍由用户确认。

主依赖与版本未升级，Node 弃用和终端颜色提示仍存在。验证只使用本轮自行启动的服务与隔离无界面浏览器，结束时关闭自身进程，未终止用户已有服务或操作桌面窗口。

源码交接包输出在 FILES 所列的工作树外交接目录，包含当前未提交成果与正式新增文件；附文件 SHA-256 清单和 ZIP 校验结果，排除依赖、缓存、临时消费工程、外部备份、旧 ZIP 和真实环境值。源代码归档不代表组件发行或 Windows 安装验收。
