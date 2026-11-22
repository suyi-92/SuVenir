# 当前验证状态

## 2026-11-22 · 包身份统一至 `@sukit/core` / `@sukit/lab` 与固定包 0.4.29（最新实际执行）

0.4.29 将当前组件库与工作区调试台包身份统一为 `@sukit/core`（归档 `sukit-core-0.4.29.tgz`）和 `@sukit/lab`，公开组件 API、CSS 令牌与运行时行为保持兼容；`releases/mono-ui-core-0.2.0.tgz` 至 `0.4.28.tgz` 及其 `.json` 历史归档逐字节保留不变，`create-app.mjs`、`update-app.mjs`、`consumer-archive.mjs` 与 `ui-ownership.mjs` 同时支持 `@sukit/core` 与历史 `@mono-ui/core` 跨包身份升级、备份与回退。同步补齐 7 个遗漏 `0.4.25` 弹窗面板初始焦点契约的既有工作区 E2E 用例断言。

- `node scripts/check-ui.mjs --strict` 与 `npm.cmd run verify` 退出 0：严格 UI 归属、TypeScript 检查、Node **155/155**、组件构建、**29** 个包内规范链接核对与 `@sukit/lab` 生产构建全部通过。
- 正式 `ui:release` 生成 `releases/sukit-core-0.4.29.tgz`（**126** 个发运文件，SHA-256 为 `9ecef0da7b8100c6a7255f6bb14ee156338fd44a596feffbdaa839a4486fd94e`）及元数据，原 `0.2.0`–`0.4.28` 历史归档与元数据未改动。
- 工作区全量 `npm.cmd run test:e2e` **1086/1086** 退出 0（首轮暴露 7 个未同步 0.4.25 弹窗面板开场焦点的旧测试断言，同步为断言具名 Dialog 面板获焦后复跑 1086/1086 全绿，未改 `packages/core` 发布输入）。
- 正式包物理安装消费 `npm.cmd run test:package -- ./releases/sukit-core-0.4.29.tgz` 退出 0（[结果](../.local/package-consumer-rp3N9h/output/package-result.json)）；完整模板生成/安装/校验/浏览器预览 `npm.cmd run test:template -- ./releases/sukit-core-0.4.29.tgz` 退出 0（[结果](../.local/template-consumer-ONgdUR/output/template-result.json)）；真实跨包身份历史升级与回退 `npm.cmd run test:release-upgrade -- ./releases/sukit-core-0.4.29.tgz`（`mono-ui-core-0.2.0.tgz → sukit-core-0.4.29.tgz → mono-ui-core-0.2.0.tgz`）退出 0（[结果](../.local/release-upgrade-BDcYnI/output/release-upgrade-result.json)）。
- SuTerm 已通过 `app:upgrade -- ../SuTerm ./releases/sukit-core-0.4.29.tgz --apply` 与 `npm install` 显式升级至 `@sukit/core@0.4.29` 并保留 `vendor/mono-ui-core-*.tgz*` 及 `.ui-history/` 回退材料。两工程正式 `desktop:build`（`sukit.exe` / `suterm.exe`）及原生窗口验收待独立审阅通过后由主窗统一执行。

## 2026-11-17 · 局部减少动态效果与固定包 0.4.24（历史实际执行）

公开 CSS 标记 `ui-reduced-motion` 在应用自有容器、实际 DOM 后代和伪元素上提供局部减少动态效果。SuTerm 在目录达到 1000 项时显式启用，用于大量控件同步更新。

- Core 定向浏览器 **6/6** 通过，覆盖自身、后代、伪元素、特殊动画、主题颜色过渡、键盘与禁用状态，以及明暗 UI Lab 弹窗组合。[完整回归](../.local/reduced-motion-20261117/core-final-e2e.log)。
- 正式 `ui:release` 的严格 UI 归属、类型、Node **152/152**、组件构建和 **29** 个包内规范链接检查通过。首次运行在打包前由精确版本白名单拒绝 0.4.24，增加该明确版本并继续拒绝未知 0.4.25 后重跑通过。[首次日志](../.local/reduced-motion-20261117/ui-release.log)、[成功日志](../.local/reduced-motion-20261117/ui-release-retry.log)。
- 固定归档 `mono-ui-core-0.4.24.tgz` 共 **126** 个文件，SHA-256 为 `eda54189ced7f0e4fa2ad5f8d8878742edfc40f4a91cb146c7f2d7860e74624a`。SuTerm 已经由升级计划、应用和安装流程显式消费，归档、vendor、安装 CSS/API、版本与锁文件校验一致。SuTerm 表格 **8/8**、模型 **224/224**、类型与生产构建通过。[消费核对](../../SuTerm/.local/window-completion-20261116/core-024-consumption.log)、[表格回归](../../SuTerm/.local/window-completion-20261116/directory-reduced-motion-full-e2e.log)。
- 本轮正式 `npm.cmd run desktop:build` 退出 0，release 用时 **27.21s**，生成 `apps/ui-lab/src-tauri/target/release/sukit.exe` 和 `apps/ui-lab/src-tauri/target/release/bundle/nsis/SuKit_0.1.0_x64-setup.exe`。EXE SHA-256 为 `b94d32b158eeade2833021fe54ea0e82277921ee910e516cf084922b0ebd8e3f`，安装包为 `dedaeedb3ada4f64dcca4155d5baefe31a90198126c92fe6c93203c000ebf220`。构建报告了 `__TAURI_BUNDLE_TYPE` 标记写入警告，Windows 原生 UI Lab 交互、安装、自动更新与签名流程尚待实测。[桌面构建日志](../.local/reduced-motion-20261117/desktop-build.log)。

SuTerm 新 EXE 的完整原生窗口、传输与生命周期验收由其当前任务流程记录。

## 2026-11-15 · Dialog 显式关闭、输入法与固定包 0.4.23（历史实际执行）

Dialog 兼容新增 `dismissOnOutsidePointer?: boolean`，默认 true；显式 false 同时保护模态 Overlay 与 Content 外部指针关闭路径，并保留当前编辑焦点。子 Popover/Select/Menu 继续先消费外部按下，关闭叉、普通 Escape、取消及受控关闭保持。顶层非模态工具不取消背景原始指针默认，原生动作和焦点继续可用。输入法组合通过具体编辑目标、isComposing 和 keyCode 229 识别；组合结束、同目标失焦及新的打开会话清理标记，退出期旧遮罩不再重复请求关闭。

- 修前严格反例 **6/6** 失败，覆盖 protected Overlay、绕过 Overlay 的独立 Content 路径、退出旧遮罩和三类模态 IME Escape；失焦未送 compositionend 的模态/非模态反例另 **2/2** 失败。修后新增明暗专项 **40/40** 通过，包含默认省略/显式 true、false 模态/非模态、全部显式关闭、合法子 Portal 点击/编辑/选项、两周期目标替换及退出重开后的指针尾事件、拖动草稿/焦点和 IME 清理。[修前反例](../.local/real-use-regression/dialog-dismiss-before.log)、[IME 失焦反例](../.local/real-use-regression/ime-blur-before.log)、[最终专项](../.local/real-use-regression/dialog-dismiss-after.log)。
- 既有 activation/modeless-dialog/dialog-drag/focus-return/popover/overlays/confirm-dialog 七套定向浏览器回归 **120/120**，最终 `verify` 的 UI 归属、类型、Node **152/152**、组件与 Lab 生产构建通过。本轮按影响验证，没有重跑历史 1027 项全量。[相邻回归](../.local/real-use-regression/shared-regression.log)、[最终 verify](../.local/real-use-regression/verify-final.log)。
- 独审核准冻结后，`ui:release` 仅生成一次正式 `mono-ui-core-0.4.23.tgz`，**214,059 bytes**，SHA-256 **e3d333c999e7cef8c76e071c488be932a9ff0a498bb514574c0ee9de85b89092**；元数据自身 SHA-256 为 `0c36e83f7069fae3cfafbecff974187c4e15e402b03529d3a1fd92ef11d80128`。归档的 **126** 个发运文件与获审输入逐字节一致；发布及全部消费后 **227** 项输入 hash 一致、原 **50** 份归档/元数据保持，没有覆包。[冻结输入](../.local/real-use-regression/input-freeze.json)、[发布日志](../.local/real-use-regression/release.log)、[最终完整性](../.local/real-use-regression/release-integrity-final.json)。
- 正式包真实安装后的公开类型/CSS/API、明暗新合同及既有消费 **29 条记录**，三类完整模板生成/首次安装/verify/归属/浏览器 **23 条记录**，真实 **0.4.22 → 0.4.23 → 0.4.22** 升级和回退 **17 条记录**全部通过。无源码 alias 或临时包替代正式包；manifest、lock、vendor、运行版本、SHA 及受保护输入保持均已核对。[正式包消费](../.local/package-consumer-Onxf3J/output/package-result.json)、[完整模板](../.local/template-consumer-C2DHzu/output/template-result.json)、[历史转换](../.local/release-upgrade-sBYrsI/output/release-upgrade-result.json)。
- 新 consumer 路由对旧正式 **0.4.22** 另跑物理消费 **27 条记录**通过，新 API 能力开关保持 false，旧包不编译或调用新增 props。[旧包兼容](../.local/package-consumer-yTez5x/output/package-result.json)。本节共享浏览器与包消费证据不替代 SuTerm 正常 EXE 的原生验收；SuTerm 接入与原生窗口结果由其应用流程另行记录。

## 2026-11-15 · Select 完整长值与固定包 0.4.22（历史实际执行）

SelectField 仅在共享样式中把候选换行规则限制到菜单上下文。Radix 复制到 Value 的完整文字继承既有单行省略，保留箭头、固定高度和原始值；公共 TypeScript API 与组件实现不变。包内 `dist/components.d.ts` 与正式 0.4.21 字节相同。

- 新严格回归先在未修样式真实复现明暗已选值 **19 行**；修后新增合同覆盖中文、带空格英文、无空格英文、路径及前后空白/换行，直接测文字行框、控件内垂直包含和箭头空间，保留完整 `textContent`、候选可访问名称和原始 FormData。明暗 **920×620 / 1280×880** 共 4 个新增场景在最终回归通过，截图已亲看。[原始红证据](../.local/select-sftp-resume/red.log)、[最终相关回归](../.local/select-sftp-resume/regression.log)。
- `verify` 的 Node **152/152**、类型检查和 Vite 生产构建通过；Select/表单所属/生命周期/指针/键盘/排版/浮层/滚动/分页等 13 文件 **173/173** 浏览器检查退出 0（CI、2 workers、trace off）。本轮按影响验证，没有重跑上一轮全量 1027 项；上一轮 8 项清理超时事实保留在下方历史记录，不能改写成全部通过。
- 正式 `ui:release` 内置严格归属、类型、152 项 Node 与组件构建通过，仅生成一次新归档 `mono-ui-core-0.4.22.tgz`，SHA-256 **71cb20c2caa4d1e754442c92f85c81160b88b809b233e9bb1dbe1b86e98dc349**，213,171 bytes。独审核包前冻结；发布后及正式消费/桌面构建后 **184 项**输入 hash 一致，原 **48** 份归档/元数据字节保持。证据：[发布完整性](../.local/select-sftp-resume/release-integrity.json)、[冻结输入](../.local/select-sftp-resume/input-freeze.json)。
- 最终正式包物理安装后的公开接口、类型/CSS、明暗新长值合同及既有 API 消费 **27 条记录**通过；三类完整模板生成/首次真实安装/verify/归属/浏览器 **23 条记录**通过；真实 **0.4.21 → 0.4.22 → 0.4.21** 升级和回退 **17 条记录**通过。分别见 [包消费](../.local/package-consumer-oAjFpl/output/package-result.json)、[模板](../.local/template-consumer-yJX9i8/output/template-result.json)、[历史转换](../.local/release-upgrade-8W1Jph/output/release-upgrade-result.json)，没有用源码 alias 或临时预览包冒充正式消费。
- 正常 `desktop:build` 退出 0，产出 [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe)（9,102,336 bytes，SHA-256 `fadd1cc56fab235bb86c805a0565cbfdebc13e4f113b8b2be21e1b1368eac656`）及 NSIS 安装包（SHA-256 `81d2ddb62f5a2ac9e119120e1b628aa6dfedaf470321705971bfb57167964685`）；保留既有 chunk、STATIC_VCRUNTIME、bundle-type 提示。本项只证明正常构建，未执行本轮 SuKit EXE 原生操作或安装卸载验收。
- SuTerm 通过 `app:upgrade --apply` 显式升级并真实安装正式 0.4.22，manifest、lock 的 file/resolved/SHA-512、vendor 元数据/SHA-256、ui-system、物理安装与运行版本一致，旧 0.4.21 vendor 和 `.ui-history` 回退备份保留。[安装证据](../../SuTerm/.local/select-sftp-resume/installed-package.json)。正常应用页面使用该物理安装包的明暗 **920×620 / 1280×880** 长主机回归 **4/4** 通过，覆盖完整标签/候选、已选单行省略/箭头、键盘回焦、原主机身份及零隐式连接；64 项前端/实际安装包/测试输入运行前后 hash 一致。此处使用合成后端，不替代 SuTerm 最终正常 EXE 的原生验收。[最终日志](../../SuTerm/.local/select-sftp-resume/host-final.log)、[输入核对](../../SuTerm/.local/select-sftp-resume/host-final-integrity.json)。
- 首轮 SuTerm 集成确实失败：虽然控件单行断言通过，nowrap 的固有宽度经 SFTP 自有网格的隐式 auto 轨道把 750px 容器扩出 5692px 列，造成 Dialog body 横溢出。受控反例确认恢复候选全局换行并只覆盖 Value 仍会发生，而应用自有网格的显式 `minmax(0,1fr)` 轨约束可消除；主窗补此布局约束后，移除诊断注入，在全新正常上下文保留原严格 4 项全部通过。没有覆盖 `.ui-*` 内部样式或重打正式归档。[失败/反例](../../SuTerm/.local/select-sftp-resume/host-variants-v2.log) 保留，不把该本轮集成问题称为既有故障。
- 新测试工具初轮依次发现 Radix 打开菜单后背景被 aria-hidden、纵排夹具菜单实际遮挡相邻按钮、退出时双菜单严格查询，以及初始焦点定时未完成的测试问题。修正仅在新夹具/定位/等待，完整保留单行、原文、值和焦点断言，失败 raw 保留；`verify` 首轮还发现新能力仅加到固定版本映射、漏同步 synthetic current，补齐后 `verify-v2` 152/152。包前移除消费工具新加的多余暂停时钟，保持原有继续运行语义。正式包没有更改或重打。

## 2026-11-15 · 工具窗口激活与 SuTerm 接入（历史实际执行）

0.4.21 兼容新增 Dialog 公开激活 ref 与稳定返回入口，统一非模态工具的视觉前置、键盘焦点和 Escape；真实模态优先，保留所属父 Popover 并撤销其他分支临时浮层。SuTerm 使用一个“工具与后台”入口、主机上下文预选和有界作业总览，保留原有独立连接及关闭/隐藏规则。

- 正式 `ui:release` 退出 0：严格 UI 归属、类型检查、Node **152/152**、组件构建及 **29** 个包内规范链接通过。新归档 SHA-256 为 `6713074b4a85b4b1704ec426b197854062f1490a10c814b9ace42b02ea1f73ed`；旧 0.4.20 归档摘要保持不变，未覆盖旧发布物。
- 共享最终 CI 全量执行 **1027** 项，**1019** 通过、**8** 项在 context/trace 的 After Hooks 清理超时，测试主体没有产品断言失败；随后对三个受影响文件以单 worker、trace off 保留全部断言复验，**50/50** 退出 0。不能将首轮写成 1027/1027 通过。窗口专项另覆盖键盘/点击前置、子 Tooltip 首层 Escape、拒绝请求不重放、同 DOM/草稿/位置、模态分支和父 Popover 两周期恢复；重叠区域实际命中子模态、真实取消及模态内 Select 均有正式回归。
- 全量发现旧 Lab 图标断言仍为 28；核对本轮未改的 HEAD 图标实现和展示数组本就已有 31 个，最小同步为严格 31 并断言 columns/rows/grip，不修改产品图标或放宽到范围判断。
- SuTerm 安装正式固定包后，`verify` 的 **97/97** 逻辑测试、类型检查和生产构建通过；R11 返修前完整浏览器 **273/273** 退出 0（CI 独占、单 worker、trace off，独立输出目录）。涵盖主机入口零启动、监控明确停切等待实际清理、按原 job/path 保留系统选择器、跨窗转发配置更新后的原作业快照、主区搜索 Escape、精确返回及 920×620 明暗布局。
- 后续正常 EXE 原生检查发现 R11：920×620 时满高 SFTP 遮住顶部全局入口。应用仅调整右侧自有顶栏区域的定位与层级，固定组件归档不变。新增明暗回归先在未修版本复现实际命中失败，修后验证满高/长路径/20 项队列下的普通点击、精确返回、键盘激活、原 DOM/路径/滚动保留，认证与文件确认时入口禁用且实际命中遮罩。返修后 `verify` **97/97**、类型检查和生产构建通过；工具与相邻分屏/标签拖放的七文件回归 **93/93** 退出 0（`r11-verify.log`、`r11-regression.log`）。新测试首轮在 End 平滑滚动完成前采样，改为等待真实滚到底后保留严格滚动位置断言，修正仅在该新检查。
- 正式 0.4.21 的 `test:package` 完整公开 API 消费通过（25 条执行记录，明暗主题，受保护文件未变）；`test:template` 三类工程生成/首次真实安装/verify/浏览器通过（23 条记录）；真实 **0.4.20 → 0.4.21 → 0.4.20** 升级回退退出 0。SuTerm 的 manifest、lock、vendor、ui-system、实际安装及 runtime uiVersion 均为正式 0.4.21，归档摘要一致。
- 先前无参数合成消费在安装阶段因环境阻塞手动中止，**未通过**，保留原日志；由上述正式归档实际消费、模板及历史升级回退验证补足交付检查。正式消费首两轮分别暴露测试时钟暂停后未推进 Radix 卸载回焦定时，以及连续受控选择/原生重置的同步读取竞态。使用同一真实消费包的暂停/推进 1ms 对照确认自动回焦，检查脚本推进时钟并等待已提交的实际值后保留原严格焦点/input/FormData 断言；修正只在测试工具，正式归档未重打。
- 主窗已完成两工程正式 `desktop:build`，均退出 0，SuKit 同时生成 NSIS；已有 chunk、STATIC_VCRUNTIME/bundle-type 及 ssh_format 警告保留。SuKit [正式 EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) SHA-256 为 `b799e73327e25ccc568e56c83033ba5c518d079aab685f371f77895fa4ea8665`；[NSIS 安装包](../apps/ui-lab/src-tauri/target/release/bundle/nsis/SuKit_0.1.0_x64-setup.exe) 为 `f9b1eb68bdc9d369470fe2ca4eabd1898119b9211799d38bd32c5cf7ca01554e`。安装包已生成，未执行安装卸载验收。
- R11 返修后的 SuTerm [正式 EXE](../../SuTerm/src-tauri/target/release/suterm.exe) 于 **2026-11-15 03:02:18 SGT** 更新，**15,306,752 bytes**，SHA-256 为 `08061fc2862e767210392f446921f9654dd1275ac1c34106a85e65aaf9412ebe`；构建日志为 `SuTerm/.local/tool-workflow/desktop-build-r11.log`。本次末尾文档补全不改运行时代码、依赖或固定包输入，无需重建。
- 主窗在隔离数据目录以该正常发布 EXE 完成第 4 轮原生流程验收：**11 项成功、0 项错误、应用退出码 0、观察到的所属子进程残留 0**。覆盖真实 OpenSSH 与 WSL Linux SFTP 目录、原生文件选择器授权的 **64 MiB** 上传、隐藏后进度、精确返回及取消清理未发布 part，转发真实本地监听和显式停止，加密私钥 askpass 与旧 Select 撤销、认证焦点，以及监控显式停切。监控指标是经真实 SSH 传输的合成帧，未据此声称真实 Linux `/proc` 采集已验。Windows 实测 **DPI 144（150%）**、原生客户区 **1380×930** 对应实际 **920×620 CSS**，明暗外观与键盘返回通过。原始证据为 `SuTerm/.local/tool-workflow/output/native-ui-20261115-030558/workflow-report.json` 和同目录 `report.json`；本轮未执行真实 IME、完整 SSH/SFTP 协议矩阵、安装卸载或签名验收。

日志位于两工程 `.local/tool-workflow/`。固定包结果为 `.local/package-consumer-4c6TVV/output/package-result.json`，模板为 `.local/template-consumer-5GtXvK/output/template-result.json`，历史升级回退为 `.local/release-upgrade-YQqpBQ/output/release-upgrade-result.json`。源码验证记录不随固定包分发；生成内部固定归档不等于公开注册表发布、推送或视觉批准。

## 2026-11-13 · 公共拖动把手图标（历史实际执行）

0.4.20 新增 `grip` 六点图标，供拖动入口通过 IconButton 使用共享方形尺寸和居中图形。Lab 的当前版本说明、创建与升级命令从 `uiVersion` 读取归档版本。

- 正式 `ui:release` 退出 0，严格 UI 归属、类型检查、Node 152/152、组件构建和打包均通过。归档 SHA-256 为 `7a121232db921bd24f773068e52da1d9a8d55400844677225b4e3a6cf75c90f0`。
- 隔离浏览器明暗两主题均显示全部 31 个图标，`grip` 包含六个圆点，24×24 viewBox 中的绘制中心为 12×12。两个当前归档命令均显示 0.4.20，历史 0.4.16 回退命令保持对应版本。结果、截图与布局数据位于 `.local/pane-handle-icons/`。
- 正式 `desktop:build` 退出 0，EXE SHA-256 为 `03d6962ba52043e90f843d8b81b620f12d62f3aed0031f0cc26bd9db136b14a0`，NSIS 为 `27c4b08867f976b8d38588985bb303c124bb71a708a1c3614f756c5368dc50cb`。构建报告已有大 chunk、STATIC_VCRUNTIME 弃用及 NSIS bundle-type 警告，日志为 `.local/pane-handle-icons/desktop-build.log`。

本轮共享层检查覆盖包构建、隔离浏览器与正式桌面构建，安装和签名验收待单独执行。消费应用的实际接入结果由对应工程交付记录说明。

## 2026-11-12 · 公共分屏图标（历史实际执行）

0.4.19 新增 `columns` 与 `rows` 公共图标，供消费项目通过 IconButton 使用统一的方形按钮和居中图形。

- 正式 `ui:release` 退出 0，严格 UI 归属、类型检查、Node 152/152、组件构建和打包均通过。归档 SHA-256 为 `fb6a5ebb7d4c2aa7d1719f01a17c1a2bd788cc9bb9fb83e85bc866abea8c06b6`。
- UI Lab 的现有图标展示已纳入两个新图标，并由实际数组计算数量。隔离浏览器明暗两主题均显示全部 30 个图标，两个新图形在 24×24 viewBox 中的绘制中心均为 12×12。截图和布局数据位于 `.local/toolbar-icons/`。
- 正式 `desktop:build` 退出 0，EXE SHA-256 为 `a1b54628725e5336e6e21085a55df9dd3cd11d98086074f36c77dc9ccd3431bb`，NSIS 为 `cd2d45de1bf57f4a18acb26d6c8ed0901c2dca1dff899a2f67a0b9c32be1e86c`。构建报告已有大 chunk、STATIC_VCRUNTIME 弃用及 NSIS bundle-type 警告，完整日志为 `.local/toolbar-icons/desktop-build-final.log`。

本轮共享层检查覆盖包构建、隔离浏览器与正式桌面构建，安装和签名验收待单独执行。消费应用的实际接入结果由对应工程交付记录说明。

## 2026-11-12 · 弹窗普通箭头（历史实际执行）

0.4.18 将 Dialog 与 ConfirmDialog 可拖动标题区的悬停及移动指针统一为普通箭头，新固定归档供消费项目显式升级。

- 正式 `ui:release` 门禁通过，包含严格 UI 归属、类型检查、Node 152/152、组件构建及包内规范链接核对。归档 SHA-256 为 `d64b1fa2fd3807f3e1c7ac14e6352bb245bc7948e78733afd8de608f46c2ff27`。
- Dialog 与 ConfirmDialog 定向浏览器回归 36/36 通过，覆盖明暗主题的标题悬停、实际拖动、草稿焦点、边界、重开、取消和固定/侧层组合。首轮新增指针断言也套到了不可拖动标题，其计算值为 auto，修正测试作用范围后完整专项通过。
- 正式 `desktop:build` 退出 0，EXE SHA-256 为 `c5b4c534b7fa71880f084d32eea6b73a86088209369a06c1f2acb1ac13f816ab`，NSIS 为 `7ee7e2f16ec6cb60d0f7a90255022d849cc94bd5f329b49fe762cdb4d83c9e38`。构建仍报告已有大 chunk、STATIC_VCRUNTIME 弃用及 NSIS bundle-type 警告。

日志位于 `.local/dialog-arrow/`。本轮验证范围为隔离浏览器与正式桌面构建，Windows 原生拖动、DPI、安装卸载及签名验收待单独执行。

## 2026-11-11 · 默认弹窗拖动与 SuTerm 接入（历史实际执行）

0.4.17 将居中 Dialog 的标题拖动默认开启，ConfirmDialog 复用同一实现并默认开启，两者支持 `draggable={false}`。同版纳入此前 Unreleased 的菜单工具窗焦点交接与外部表单生命周期修复。SuTerm 已通过正式升级脚本、安装及身份核对接入新固定包，截图中的“保存 config 主机”直接使用共享默认值。

- 两工程 `npm.cmd run verify` 通过，SuKit Node 152/152、SuTerm 逻辑 72/72，类型检查与生产构建通过。SuKit 严格 UI 归属、29 个包内规范链接及正式 `ui:release` 门禁通过。
- 完整浏览器回归 SuKit 1005/1005、SuTerm 142/142 通过，无跳过或自动重试。默认拖动、显式关闭、侧层定位、双击居中、边界缩窗、草稿焦点及确认动作均有回归。SuTerm 的 config 主机保存专项 8/8 通过，新增明暗两项直接验证实际固定包的默认拖动与保存结果。浅色夹具首轮被首次启动深色初始化覆盖，改为使用现有主题切换入口后复验通过。
- 当前源码合成包的真实安装、升级、回退及三类模板通过。最终 0.4.17 归档的 `test:package`、`test:template` 和真实 0.4.16 → 0.4.17 → 0.4.16 升级回退均通过。正式包消费首轮在 Popover 开启后立即点击遮罩，早于外部指针监听就绪而超时。消费工具在该步骤复用已有开启状态等待，保留原关闭与父层断言，重跑通过。修正仅涉及测试工具，归档未重打。
- 新归档与 SuTerm vendor 的 SHA-256 均为 `3b4afa86ecde0f738e6e531ef9679e54362089c7e722498bfa6279c63ecd6940`，SuTerm 的 manifest、lock、版本记录、实际安装版本及摘要一致。最终消费结果位于 `.local/package-consumer-8XfVZJ/`，模板位于 `.local/template-consumer-ZQN7h6/`，历史升级回退位于 `.local/release-upgrade-DkGQuQ/`。
- 两工程正式 `desktop:build` 均退出 0。SuKit 在同步“版本与交接”页后再次构建，最终 EXE SHA-256 为 `7ff9b1d66bf27bb1a1103c84ad51908835f7f04fbfc6293bc1ae13f407b721b9`，NSIS 为 `15323186b6758a8abdd62819c0d1cef385b29b81a7db2c0c65ee19ba3e770f40`。SuTerm EXE 为 `e6e89e9a48d5acf5aebc24eca2f246e24b91690f6125350b76b82d0e6fa92d8c`。SuKit 构建仍报告已有大 chunk、STATIC_VCRUNTIME 弃用及 NSIS bundle-type 警告。

命令日志位于两工程各自 `.local/default-dialog-drag/`。SuKit 完整 E2E 后的应用改动仅为版本页说明，最终类型检查及桌面构建通过。本轮未执行 Windows 原生拖动手测、安装卸载、DPI 或签名验收。正式产物见 [SuKit EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 和 [SuTerm EXE](../../SuTerm/src-tauri/target/release/suterm.exe)。

## 2026-11-10 · 复审重置更新与缩窗输入（历史实际执行）

本轮修复 SelectField 在 `onResetCapture` 同步更新受控值后，被同一次重置事件覆盖的问题：事件身份和原始版本跨监听重绑保留，完成或卸载时清理。SuTerm 在终端持焦时缩窄窗口、或从面板移焦回窄窗终端时收起覆盖式命令面板；面板自身持焦及宽窗并列行为保留。共享修复继续处于 Unreleased，现有 0.4.16 归档、SuTerm 固定依赖和历史回退材料均未修改。

- 两工程 `npm.cmd run verify` 均通过：SuKit Node **152/152**、SuTerm 逻辑 **20/20**，类型检查与前端生产构建通过；SuKit 组件构建、**29** 个包内规范链接和 `node scripts/check-ui.mjs --strict` 通过。
- 新增回归先在旧实现准确复现缺陷；修复后 Select 专项 **34/34**、SuTerm 页面与输入专项 **26/26** 通过。最终完整浏览器回归 SuKit **999/999**（4 workers、5.8 分钟）、SuTerm **48/48**，无跳过或自动重试。覆盖真实重置点击的捕获/冒泡更新、取消及下一次正常重置，以及明暗主题的宽→窄转换、输入命中、面板持焦和 Shift+Tab 返回终端。
- SuKit 首轮完整回归与桌面编译并行时出现 **4** 条浏览器 context 清理超时，trace 错误为 `Tearing down "context" exceeded the test timeout of 30000ms`；保留现场并中止该轮。桌面编译结束后，以同一源码和测试断言单独完整复跑，取得上述 **999/999** 结果。
- 两工程 `npm.cmd run desktop:build` 均退出 **0**。SuKit 正式 [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) SHA-256：`1be28c72f85a0450b78d970dc7e1887a609f7abb893b4328024e564d855b6de8`；NSIS：`38e70ee6a3cd3a6751d04788099c96bb7fb13067668f9269d5f8059e42417497`。SuTerm 正式 EXE SHA-256：`9dff6b96262e3cdb859c4700591fcff28c8ff7a9f875590b934f50439dda5308`；本轮未生成 SuTerm 安装包。保留既有大 chunk、STATIC_VCRUNTIME 弃用及 SuKit NSIS bundle-type 警告，不声明 updater 可用。
- 分别用本轮独立 WebView2 数据目录启动两工程正式 EXE，确认 SuKit/SuTerm 窗口存在且响应后正常关闭；独立目录下 `EBWebView/Default` 已生成，所属应用及 WebView2 进程已退出。仅完成原生启动检查，未执行 Windows 键鼠交互、真实 IME、DPI、安装卸载或签名验收。

两工程执行日志位于各自 `.local/review-fixes-20261110/output/`，SuKit 首轮及最终浏览器现场分别位于同任务目录的 `e2e-results/`、`e2e-final-results/`；跨工程产物摘要与启动脚本位于总根 `.local/review-fixes-20261110/`。本轮未发布新组件包、升级消费者或重跑固定包安装升级回退。

## 2026-11-10 · 第六轮菜单焦点与表单生命周期（历史实际执行）

本轮修复 DropdownMenu/ContextMenu 打开非模态 Dialog 后被菜单退出夺走的焦点，以及 SelectField 外部表单替换后继续响应旧节点的重置。补充嵌套 reset 取消/接受、空值选项增删造成 Radix 监听重绑的边界。公共 API 不变，修复处于 Unreleased；现有 0.4.16 归档、历史归档及 SuTerm 固定依赖均未修改，UI Lab 通过源码联动获得修复。

- 最终 `npm.cmd run verify` 通过：Node **152/152**、类型检查、组件与应用生产构建、**29** 个包内规范链接。`node scripts/check-ui.mjs --strict` 通过。
- 源码冻结后完整 Playwright **995/995** 通过（4 workers、5.7 分钟，无跳过或自动重试）。菜单相关专项 **51/51**、最终 Select 专项 **30/30** 通过。早期全套运行有 2 条 popup 用例失败；trace 明确记录测试期间 components.tsx 热更新、夹具重载和原焦点丢失，保留原测试并在停止源码修改后完整复跑通过。
- 无参数 `test:package` 通过当前源码合成 tgz 的真实安装 → 升级 → 回退、明暗主题及三类完整模板消费；结果位于 `.local/package-consumer-V1F1WX/output/package-result.json` 和 `.local/template-consumer-PpmOb2/output/template-result.json`。首轮消费在菜单展开的背景过渡首帧读取到透明色；实际 consumer-b 明暗各 8 次探针确认过渡完成后 16/16 均正常。检查改为等待真实 CSS 动画结束，保留仍展开与背景不透明的原断言。此流程没有生成正式归档或升级真实应用。
- 最终 `npm.cmd run desktop:build` 退出 **0**，正式 [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 与 NSIS 已更新。EXE SHA-256：`49f74bae2f75b44a1b26b8cc9c6e1ee17c8d23ced64879738d7b7105ebbb7d69`；NSIS：`ecce33c672857d89d51e552c91fc45ef2d8389aa5e802672b7dce8557e8cd8a8`。既有大 chunk、STATIC_VCRUNTIME 弃用及 NSIS bundle-type 警告仍存在，不声明 updater 可用。
- 同轮 SuTerm 修复恢复文件读取乱序、超过 16000 字符的多行粘贴截断和窄窗命令面板遮挡。`verify` 的 **20/20** 逻辑测试及生产构建、完整浏览器 **44/44**、正式 EXE 构建均通过；新增回归涵盖 1600 条命令完整顺序与断开清理、读取成功/失败/取消竞争，以及明暗主题的 920/1280px 右侧分屏。SuTerm EXE SHA-256：`b0ce340b60bb3f02827f74c7973c643b8be87111d422f204676d6e78c86a07af`。

本轮日志分别位于 SuKit 与 SuTerm 的 `.local/round6/output/`，最终完整浏览器证据位于 SuKit 的 `.local/round6/e2e-final-results/`。自动审批在启动前拒绝了使用独立 WebView2 数据目录的隐藏 SuTerm EXE 启动，返回 `CreateProcess rejected: blocked by policy`，没有创建应用进程或接触真实用户数据，也未绕过策略。两工程本轮 Windows 原生交互、真实 IME、DPI、安装卸载与签名均未验证；浏览器运行和构建结果不代替这些验收。

## 2026-11-10 · 第四轮验证与固定包 0.4.16（历史实际执行）

本轮仅修改 SuKit：精确登记 0.4.15 的输入方式合同和 0.4.16 的表单/菜单焦点合同，增加当前 core 版本必须被消费工具完整识别的门禁；包消费改用真实键盘路径并补上对应明暗回归。第三轮已经修好的两项 Tooltip 源码 E2E 本轮定向复验，不重复修改。0.4.16 汇总第三轮公共修复，版本、锁文件、包说明和 UI Lab“版本与交接”同步；Lab 项目 ID 校验仍属于应用层。

- `npm.cmd run verify` 通过：类型检查、Node **152/152**、组件与应用生产构建、包内 **29** 个规范链接；`node scripts/check-ui.mjs --strict` 通过。正式 `ui:release` 再次通过严格归属、类型、152 项 Node 测试及组件构建。
- 完整 Playwright 首跑 **966 通过、2 失败**；失败 trace 显示折叠请求返回后 React 尚未提交关闭，测试已发送 Enter。测试改为先观测父级 `aria-expanded=false`，不等待子 Portal 消失，保留菜单清理、动作计数、已接受值和解锁断言。完整复跑 **968/968** 通过（4 workers、7.0 分钟，无跳过或自动重试）；随后将父按钮定位明确为 `includeHidden`，避免 Radix 模态隐藏造成隐式等待，最终该文件 **27/27** 通过。原 Tooltip 两文件 **14/14**、新增消费 checker 两主题/能力开关 **4/4** 另行通过。
- 无参数 `test:package` 的真实合成包安装 → 升级 → 回退及三类完整模板通过；正式 **0.3.0** 与 **0.4.15** 的显式包消费通过。真实 **0.4.14 → 0.4.15 → 0.4.14** 通过，先前版本识别遗漏不再阻塞历史入口。
- 新固定 [0.4.16 归档](../releases/mono-ui-core-0.4.16.tgz)及[元数据](../releases/mono-ui-core-0.4.16.tgz.json)已生成，SHA-256：`c3c7c326b0ab4d3e470912276dd049705a2bd0abca8312f8682dbbbb8ecf3edf`。归档 **124** 个文件与本轮构建输入逐字节相同，冻结的包输入、所有历史归档及元数据摘要未变。未向公共 npm 发布或打标签。
- 最终归档的 `test:package`、`test:template`、`test:release-upgrade -- ... --from ./releases/mono-ui-core-0.4.15.tgz` 全部通过：物理安装后的公开接口、类型/CSS、明暗交互、运行版本、vendor/lock/摘要，三类完整模板，以及真实 **0.4.15 → 0.4.16 → 0.4.15** 的预演、应用、安装、验证与恢复材料。结果分别位于 `.local/package-consumer-XseTLc/`、`.local/template-consumer-G7th9g/`、`.local/release-upgrade-HdRnHR/`。
- `npm.cmd run desktop:build` 退出 **0**，正式 [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 和 NSIS 已更新。EXE SHA-256：`581f2e527743856dc482ca09c08a7fee9195de48d07504110bedc85a5f0a4f42`；NSIS SHA-256：`499825a623bba895f57db3b5f284dfa44a52ea77ada2d7cc524597d052e4185f`。保留既有大 chunk、STATIC_VCRUNTIME 弃用及 NSIS bundle-type 警告，后者可能影响 updater，不声明更新器可用。
- 已使用 `.local/round4/native-profile` 独立 WebView2 数据目录启动本轮正式 EXE，确认 SuKit 窗口存在且响应、正常关闭。这是原生启动检查；未执行 Windows 原生键鼠交互、DPI、读屏器、安装卸载或签名验收，浏览器和构建通过不代表用户视觉批准。

本轮命令日志、归档核对和原生启动记录位于 `.local/round4/output/`；失败与最终完整 E2E 输出分别保留在 `.local/round4/e2e-results/`、`.local/round4/e2e-final-results/`。本节为源码专属执行记录，不回写已生成的包快照。SuTerm 固定 0.4.14 及其他真实消费项目均未改动，第五轮再显式接入。

## 2026-11-10 · 第三轮共享组件行为与项目身份（历史实际执行）

本轮仅修改 SuKit 源码：SelectField 保留原生首个无效字段顺序，将校验焦点转到可见入口，重置等待事件完成并尊重取消/受控拒绝/生命周期；DropdownMenu 在入口消失时返回存活 Dialog 或主内容控件；UI Lab 拒绝空、全空白及重复项目 ID，沿用整份原文保护和确认备份恢复。两项旧 Tooltip 测试同步改用真实鼠标/键盘路径，保留焦点与提示断言。

- `npm.cmd run verify` 通过：类型检查、Node **151/151**、组件与应用生产构建、包内 29 个规范链接检查；`node scripts/check-ui.mjs --strict` 通过。
- 完整 Playwright 回归 **968/968** 通过，4 workers、5.4 分钟，无跳过或自动重试。新增覆盖校验焦点、取消重置、父级拒绝、卸载/外部更新、菜单消失后的继续 Tab，以及明暗主题的异常项目 ID 原文保护与恢复。
- `npm.cmd run desktop:build` 退出 **0**，正式 [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 和 NSIS 已更新。EXE SHA-256：`b460dab612f238476056f9c4d4d311978c94b2f05fe426d4a700259677b73fb3`；NSIS SHA-256：`7190ef90364916b76a54b40f7a2466979b4bfd8e7c0cfa7bcf4d686e28279fe3`。仍有既有的大 chunk、STATIC_VCRUNTIME 弃用和 NSIS bundle-type 警告，后者可能影响 updater；本轮不声明更新器可用。
- 已启动本轮正式 EXE，确认 SuKit 窗口存在且响应、WebView2 使用 `.local/round3/native-profile` 独立目录，并正常关闭。远程调试端口未提供连接，因此未进行 WebView2 页面交互自动化；此次仅是原生启动检查，不代表键鼠交互、DPI、读屏器或安装卸载验收。

执行日志位于忽略目录 `.local/round3/output/`，完整 E2E 输出位于 `.local/round3/full-e2e-results/`。未改版本或生成新固定包，未运行正式包消费/升级回退；这些仍属于第四轮，SuTerm 的固定 0.4.14 依赖未变。公共修复列为 [Unreleased](../packages/core/CHANGELOG.md)，不回写旧归档。

## 2026-11-10 · Dialog 与 Tooltip 输入焦点 0.4.15（历史实际执行）

共享层按真实指针和键盘输入管理焦点外观。鼠标打开静态正文 Dialog 时聚焦面板，关闭浮层及工具窗口返回时收起程序回焦提示。键盘访问、重新悬停、确认框取消优先与高对比轮廓均有回归覆盖。

- 正式 `ui:release` 的严格归属、类型、Node **147/147**、组件构建及包内链接检查通过。受影响浏览器 **58/58** 通过，包含首次打开、菜单衔接、第二页面返回、非模态、拖动、表单、确认框与高对比焦点。浏览器执行输出保留在本轮工具记录，夹具状态位于 `.local/focus-0.4.15/output/`。
- 正式 [0.4.15 归档](../releases/mono-ui-core-0.4.15.tgz) SHA-256 为 `9064ddc99b895b616b42e8487919a8f4c603d075570ac5e2f1f4f38dcd037c22`。[发布日志](../.local/focus-release-20261110/release.log)。SuForma 已通过正式 `app:upgrade` 预演、应用与安装接入同一固定包，应用验证及部署结果由其自身记录。
- 正式 Windows [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 与 NSIS 构建退出 **0**。[构建日志](../.local/focus-release-20261110/desktop-build.log)。EXE SHA-256 为 `8146454985a7001bde6ee7264be4ff03d78fd8cf710b363c533a8d09db58c9ae`，NSIS 为 `5990b2b14d02dca50762db3954729825c1c5ba7d3de340fc9d2a582a437265be`。构建报告大 chunk、STATIC_VCRUNTIME 弃用及 NSIS bundle-type 写入警告，后者提示 updater 插件可能无法更新该包。

Windows 原生窗口往返、安装、多屏、DPI 与读屏器交互尚未执行 GUI 验证，视觉状态为 `pending-review`。静态正文判定按候选控件结构进行，若正文只有 hidden/inert 保留控件，可能继续初始聚焦关闭按钮。

## 2026-11-02 · 日志整行分级辨识 0.4.14（历史实际执行）

LogView 两种密度使用语义整行浅底、左侧 3px 色标和有边框的文字等级；LogEntry.level 兼容新增 progress，由应用按真实类型提供，进度日志不代表任务成功。数据、筛选和运行归属仍由调用方维护。

- `ui:release` 的严格复用、类型、Node 147 项、组件构建及包内 29 链接检查通过；日志浏览器回归 **42/42** 通过，覆盖跟随/拒绝、阅读锚点、裁剪/过滤、切流、大小变化、纯文本、明暗两种密度及高对比边界。
- 正式固定归档 `mono-ui-core-0.4.14.tgz` SHA-256 `0cad3927a85e520ba22266c8550f908e2d004929d4128e238da87e8570b7e682`，旧归档字节保持；最终包独立安装、类型、生产构建、明暗进度类型/整行色标、实际版本/vendor/lock/哈希及既有公共合同通过。[消费结果](../.local/package-consumer-7VUGzP/output/package-result.json)。本轮未重跑完整模板及真实历史版本回退。
- 已实际查看隔离明暗紧凑日志截图；SuForma 通过正式 app:upgrade 预演/应用并 npm install 接入同一包，应用自己的业务与部署验证由其单独记录。
- 正式 `apps/ui-lab/src-tauri/target/release/sukit.exe` 与 NSIS 构建退出 0。EXE SHA-256 `e4e444a99bf092583e12b71581ddd470a40cdfe2f487e76da82a94dcab6d1d82`，NSIS SHA-256 `9e48847e6209891ec7bc85214c66acf6955062fc2c6c3322556069b775f9f780`；保留既有 chunk、STATIC_VCRUNTIME 与 bundle-type 提示。未执行 Windows 原生交互、安装、DPI、读屏器或用户视觉认可。

## 2026-11-02 · 菜单关闭焦点与复选框行内说明 0.4.13（历史实际执行）

已隔离复现菜单关闭后 aria-expanded=false、几何不变，但浏览器将返回触发器的焦点判为 focus-visible，导致 ghost 残留键盘边框。修正按输入来源保留真实焦点，鼠标返回不画键盘边框/outline；Escape 与下一次键盘访问仍显示焦点指示。Checkbox 公开 descriptionLayout=inline 仅调整说明布局，默认 below 与描述/错误关联保持。

- 最终同源相关浏览器 **88/88** 通过，涵盖明暗外点/选项/键盘、几何、inline 宽窄布局与旧选择/菜单/Popover合同；类型、严格归属、Node **147/147**、组件构建及包内 **29** 链接通过。
- 正式 `mono-ui-core-0.4.13.tgz` SHA-256 为 `bc73d7541e2ddab068a5a2cfcd0e718b5e88dfada19feb339c505dbb91daf530`；最终归档独立安装、公开类型、生产构建、版本/锁/归档身份、明暗组合及 inline 实际布局通过，三类完整模板生成→首次安装→verify→浏览器通过。旧归档未覆盖，本轮未重跑历史版本升级回退。
- 正式 `apps/ui-lab/src-tauri/target/release/sukit.exe` 与 NSIS 构建成功；EXE SHA-256 为 `7d1ce735387b8196655d266c9c1d8b4593e70a3e40022f2e2bade8366462ab8a`。构建保留既有 Tauri bundle-type 提示，不影响本轮 NSIS 成功。
- 已实际读取隔离明暗截图；未执行 Windows 原生交互、安装、DPI 或读屏器验收，不把浏览器证明扩大为视觉批准。

## 2026-11-02 · 非模态参数工具与浮层入口 0.4.12（历史实际执行）

兼容新增公开 `Dialog modal?: boolean`，默认 true 保持。顶层 false 无遮罩/背景锁/焦点陷阱，点击外部保持打开；Escape 仅在工具仍拥有焦点时关闭，关闭不抢主区新焦点。真实模态祖先内继续按模态呈现，保留父级边界；原生跨窗口由消费宿主负责。DropdownMenu、Popover、SelectField 与 Combobox 展开期间保留入口选中状态，关闭恢复原变体，primary/danger、错误、禁用、加载与键盘指示保持。

- 类型检查、严格归属、Node **147/147** 与组件构建/包内 **29** 个链接检查通过；新增 **24/24** 明暗回归、包含新增项的相关默认模态/Confirm/Select/Popover/Combobox/拖动回归 **162/162** 通过。[浏览器日志](../.local/popup-trigger-20261102/output/related-e2e.log)、[浅色入口](../.local/popup-trigger-20261102/output/menu-light.png)、[深色入口](../.local/popup-trigger-20261102/output/menu-dark.png)；两张截图均实际读取复核。
- 本地正式 [0.4.12 归档](../releases/mono-ui-core-0.4.12.tgz) 与元数据不可变生成，SHA-256 `870a84ee857cebe693a0b23e9945de59df0b3dd559aca01ebaaacc8c30539083`；[发布日志](../.local/popup-trigger-20261102/output/release.log)。未覆盖旧归档、联系公共注册表或打标签。发布后仅补充源码版本说明中的历史时点和当前消费示例，固定包规范快照不回写。
- 最终固定包实际安装、公开类型/生产构建、版本/vendor/lock/哈希、既有明暗合同及新非模态工具/展开入口消费通过：[结果](../.local/package-consumer-R43FiR/output/package-result.json)、[日志](../.local/popup-trigger-20261102/output/package-consumer-final.log)。首次新增消费断言因查询链未包含被模态菜单 aria-hidden 的父 dialog 而超时；修正测试查询与跨主题计数后复验同一归档，组件源码和发布字节未改。
- 最终包三类完整模板生成、安装、verify、归属和浏览器消费通过：[结果](../.local/template-consumer-TTr3mE/output/template-result.json)、[日志](../.local/popup-trigger-20261102/output/template.log)。本次未重跑真实历史版本升级回退，精确能力门禁及旧发布物保留；0.4.11 的历史回退证据不冒充本次执行。
- 正式 Windows [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 与 NSIS 构建退出 **0**，[构建日志](../.local/popup-trigger-20261102/output/desktop-build.log)。EXE SHA-256 `e1b8610904b54b50922dc09f13f0b979c6e4126393b3f21819b521c1e1c083af`，NSIS `a6da80e1794b6ef8895462a187ef17a961aeab81ca904c1dc118acfbc31ad859`。保留既有大 chunk、STATIC_VCRUNTIME 与 bundle-type 提示，实际打包成功。

未执行 Windows 原生拖动、DPI、读屏器或安装验收。浏览器与构建不等于用户视觉批准，仍为 `pending-review`；SuForma 的原生独立工具窗、应用状态与最终部署由其自身验证。

## 2026-11-02 · 工作区尺寸与日志辨识 0.4.11（最新实际执行）

兼容新增 `Dialog size="wide"`、`Page fill` 与 `LogView viewportHeight`；宽弹窗仍受视口限制，填充页面不裁切长内容，日志高度变化保留阅读锚点、跟随与外部焦点。紧凑日志的调试、信息、警告和错误使用有文字的语义浅底标记。0.4.11 将拖动原生说明限定到标题/说明文字块，关闭按钮不再继承拖动提示，原标题区拖动事件保持。

- 类型检查、严格 UI 归属、Node **147/147**、组件编译及 **29** 个包内规范链接通过。日志/拖动 **49** 项、Page 填充及既有滚动 **5** 项、明暗日志等级 **2** 项、关闭按钮提示 **1** 项回归分别通过，共覆盖 **57** 个不同场景。
- 本地正式发布先生成不可变 **0.4.10**，随后修正关闭提示并发布 **0.4.11**；两份归档和元数据均保留，未覆盖旧版，也未联系公共 npm 注册表或打标签。最终 [0.4.11 归档](../releases/mono-ui-core-0.4.11.tgz) SHA-256 为 `4800a992f502b192ec61d773abe3d559e086e2ea96c14c65b5746b2963833877`；[发布日志](../.local/workspace-sizing-20261102/output/release-0.4.11.log)。
- 最终固定包独立安装、公开类型、生产构建、版本/vendor/lock/哈希，以及既有公共合同和新尺寸接口的明暗浏览器消费通过。[结果](../.local/package-consumer-DYKzEA/output/package-result.json)、[日志](../.local/workspace-sizing-20261102/output/package-consumer-final.log)。首次消费新增宽度断言在冻结时钟下测到入场动画中的 794px；测试改为恢复真实时钟并等待实际 CSS 动画结束，同一归档复验得到 800px，包输入未改。包消费检查可用 `SUKIT_CONSUMER_PORT` 指定隔离预览端口，默认 5186 保持。
- 最终包的三类完整模板生成、首次安装、verify、归属检查和浏览器验证通过；[模板结果](../.local/template-consumer-Fkfyut/output/template-result.json)、[日志](../.local/workspace-sizing-20261102/output/template.log)。真实固定 **0.4.9 → 0.4.11 → 0.4.9** 的升级、安装、verify、归属及回退通过；[回退结果](../.local/release-upgrade-3HE9xH/output/release-upgrade-result.json)、[日志](../.local/workspace-sizing-20261102/output/release-upgrade.log)。
- 正式 Windows [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 与 NSIS 构建退出 **0**；[构建日志](../.local/workspace-sizing-20261102/output/desktop-build.log)。EXE SHA-256 为 `36140a6c971f2b30698aed53b5c473945c357834af6d8d34fbae52cf5678ff4d`，NSIS 为 `606bcc4a23e09e10b70c7ee75716757bf2e0d459c1442a1970982b9ae570df94`。保留既有大 chunk、STATIC_VCRUNTIME 弃用和 Tauri bundle-type 提示，打包实际成功。

未执行 Windows 原生拖动、DPI、读屏器或安装验收；浏览器与构建通过不代表用户视觉批准，仍为 `pending-review`。独立消费应用须按自己的升级/验证/部署流程接入；本记录不冒充 SuForma 的最终运行结果。

## 2026-10-29 · Panel 等高填充 0.4.9（最新实际执行）

Panel 兼容新增 `fill?: boolean`，默认 false 保留自然排版；启用后正文吸收父布局余量，使 footer 靠底。应用负责 Grid/flex 与包装容器的拉伸；长内容自然增高，不固定高度、裁切正文或增加内部滚动。

- [类型检查](../.local/panel-fill-20261029/output/typecheck.log)、[Node 147/147](../.local/panel-fill-20261029/output/node-test.log) 通过；[浏览器 10/10](../.local/panel-fill-20261029/output/panel-layout-e2e.log) 包含 6 项明暗 Panel 回归及 4 项既有 Page/Dialog 滚动回归，最终执行 **8.5s、退出 0**。覆盖包装层等高/footer 对齐、右卡长错误自然增高、默认排版及 640px 单列；已实际查看[浅色](../.local/panel-fill-20261029/output/panel-fill-light.png)与[深色](../.local/panel-fill-20261029/output/panel-fill-dark.png)截图。
- 正式 `ui:release` 退出 **0**，[发布日志](../.local/panel-fill-20261029/output/release.log)；[0.4.9 归档](../releases/mono-ui-core-0.4.9.tgz)及[元数据](../releases/mono-ui-core-0.4.9.tgz.json)已生成，归档 SHA-256 为 `1b846b8d2168c5fd92aaa061e738beb90f380fa90f62c905adde09b2fb2c7e6f`，旧归档保持原字节。
- 正式包独立消费通过，包含公开 fill 类型编译及明暗等高/footer 核对；旧版本不引用 fill，未知正式版本仍拒绝。[消费结果](../.local/package-consumer-95izjn/output/package-result.json)、[消费日志](../.local/panel-fill-20261029/output/package-consumer.log)。
- SuKit 正式 Windows EXE/NSIS 构建退出 **0**，[构建日志](../.local/panel-fill-20261029/output/desktop-build.log)。EXE SHA-256 为 `51bd54db4137a26705e6aaba5a1117ee5ce6b2418de4a236d6885f937b7cc2b7`，NSIS 为 `4f4818cf8ecad1a41cbd92e3a1ded5ff8ab263c8eb2e0d34944c873e0d198b31`。

SuForma 经官方流程升级同一包，两侧应用自有包装容器承接外层 Grid 拉伸，两个 Panel 均启用 fill。`verify` 的 **39/39** 单元及完整 E2E **49/49** 通过，后者一次通过、耗时 **2.2m**；宽窗准备、运行、完成、关闭提示、编辑、长错误及 GPCX 状态的两卡边框/footer 等高误差不超过 **1px**，960px 单列按内容自然增高且无裁剪。已实际查看正常、错误及 GPCX 三张页面截图。应用已正式重建并以 NSIS 静默安装，返回 **0**，构建/安装 EXE 哈希一致；**96** 个应用数据文件原路径/哈希保持一致，快捷方式目标正确。

本轮未新增真实转换、Windows 原生交互、DPI 或读屏器验收，视觉状态仍为 `pending-review`。请查看 SuForma 工程转换页的左右卡片与底部操作区对齐。

## 2026-10-29 · Notice 垂直居中与设置图标 0.4.8（最新实际执行）

Notice 的前导图标、文字内容块及关闭按钮改为上下居中，正文仍左对齐；单行、多行与标题加正文使用同一规则，移除前导图标的顶部偏移。`settings` 重绘为 24×24 中心对称六齿轮廓，沿用原尺寸、描边、语义色和装饰语义；没有新增公共参数、图标名或依赖。

- 类型检查、Node **147/147** 及 Notice 对齐/外观/原行为浏览器回归 **18/18** 通过。覆盖明暗主题、单行/多行/标题组合、14–32px 齿轮居中与不裁切、Lab 960/1280 布局、受控关闭与焦点、语义色及 forced-colors。这三项检查结果保留在工具输出，未单独保存日志；已实际查看[浅色截图](../.local/notice-alignment-20261029/output/notice-settings-light.png)与[深色截图](../.local/notice-alignment-20261029/output/notice-settings-dark.png)。
- 正式 `ui:release` 退出 **0**，严格归属、类型、Node、组件构建及包内规范链接检查通过，[发布日志](../.local/notice-alignment-20261029/output/release.log)。[0.4.8 归档](../releases/mono-ui-core-0.4.8.tgz)及[元数据](../releases/mono-ui-core-0.4.8.tgz.json)已生成，归档 SHA-256 为 `57c9f107c56f3a6260f60afa598564727f659119f6e53b3d300419167e67a065`；旧固定归档保持原字节。
- 最终固定包的独立安装、公开类型、生产构建、明暗主题消费及既有公共合同通过；工具精确识别 0.4.8，未知正式版本仍拒绝。[消费结果](../.local/package-consumer-sTir5n/output/package-result.json)、[消费日志](../.local/notice-alignment-20261029/output/package-consumer.log)。
- SuKit 正式 Windows EXE/NSIS 构建退出 **0**，[构建日志](../.local/notice-alignment-20261029/output/desktop-build.log)。`apps/ui-lab/src-tauri/target/release/sukit.exe` SHA-256 为 `fece8b24431833a6f68f2a764c3424e30802242598fff3dd95a5852482298d34`，NSIS 为 `454e2cff663f2c4363f563d51ff6f24b8b2662bc7afdd0458cba45a36e0d7249`。

SuForma 通过官方升级流程接入同一固定包：检查结果与转换设置移至工程区域标题的图文入口，底部仅保留两个主要动作；转换摘要以 Panel 内普通文本和定位箭头呈现。应用 `verify` 的 **34/34** 单元及完整浏览器 **44/44** 用例均一次通过，后者耗时 **2.2m**；已实际查看深浅主题及 960px 截图。应用已重建并静默安装，返回 **0**，构建/安装 EXE 的 SHA-256 一致；**76** 个应用数据文件的原路径/哈希保持一致，快捷方式目标已核对正确。

本轮未新增真实转换、Windows 原生窗口交互、DPI 或读屏器验收；浏览器和构建结果不代表视觉批准，视觉状态仍为 `pending-review`。请查看 SuForma 的工程转换页：提示内容与关闭叉的上下对齐、工程区域标题中的检查结果/转换设置入口，以及 Panel 内的转换摘要；SuKit 可查看组件实验室的状态与反馈。

## 2026-10-29 · 路径选择忙碌布局稳定 0.4.7（最新实际执行）

PathField 将选择期间的状态说明改用共享 `ui-sr-only`，不再新增可见段落或撑高字段、Dialog；浏览按钮内固定尺寸的 loading 环、status 文本及描述关联、禁用/只读与焦点合同保留。没有新增公共参数、覆盖消费方样式或扩展手动输入尾部布局。

- 类型检查、Node **147/147** 通过。PathField/field-focus 首轮 **41/43**，新增两项明暗尺寸检查在 busy 阶段本已通过，但夹具完成后结果文字从空变为一行造成最后尺寸断言失败；改为夹具初始即保留结果行，维持严格尺寸断言，两项复跑 **2/2** 通过，全部 **43 个不同用例**通过。
- 正式 `ui:release` 严格归属、类型、Node、组件构建与 29 个包内规范链接通过；[0.4.7 归档](../releases/mono-ui-core-0.4.7.tgz)及元数据 SHA-256 为 `cfdad253ac0820cc2e0e7da3b27f25a52fa52ced4fb55cb3aa68d7ff8cd99713`，旧归档保持原字节。
- [固定包消费](../.local/package-consumer-JmFT0Y/output/package-result.json)通过独立安装、类型、生产构建、深浅主题和 busy 前中后尺寸检查；工具精确接受 0.4.7 的稳定反馈能力，不将该断言套给 0.4.6 或未知版本。
- Windows 正式 EXE/NSIS 构建成功；EXE SHA-256 为 `c48a3c1ab2f9b9aa2a7c33ffb228870f3c40caa31abf107efd0fd758f2d876c4`，NSIS 为 `47b206cf66e5c133cb3ff9e781bd2bcc735f70a75b287f85c2da7570ba13495e`。本轮证据位于 [.local/stable-layout-20261029/output](../.local/stable-layout-20261029/output/)。

SuForma 显式升级同一归档；另在应用层将路径检查改为常驻状态行和按需详情 Dialog，成功检查不再插入卡片或全页提示。其单元 34/34，44 个不同浏览器用例通过（首轮 43 项，补齐成功检查的归属焦点恢复后关联 2 项复跑通过）。已重建并更新安装版，71 个应用数据文件路径/哈希保持一致。以上浏览器证据为本地夹具，不替代本轮原生文件对话框、DPI、读屏器或真实转换验收，视觉状态仍为 `pending-review`。

## 2026-10-29 · 日志图标工具栏 0.4.6（最新实际执行）

LogView 兼容增加 `followControl="icon"` 与 `actions`，默认文字控制保留；图标模式复用 IconButton、Tooltip 和原跟随逻辑，业务动作与跟随控制排列在同一工具栏。新增 pause/arrow-down 图标；业务详情、报告与再次转换仍由应用负责。未修改 Button 的全局文字或字体定位。

- 类型检查、Node **147/147**、LogView 浏览器回归 **30/30**、相关 Lab 回归 **27/27** 通过；覆盖图标名称、提示、键盘、受控拒绝、锚点、切流与窄窗。证据位于 [.local/log-toolbar-20261029/output](../.local/log-toolbar-20261029/output/)。
- 正式 [0.4.6 归档](../releases/mono-ui-core-0.4.6.tgz)及元数据由 `ui:release` 生成，SHA-256 为 `ac5100bd057d90e05110a9e1c05480ba587287a4b052459eb022b09afc048857`；旧归档保持原字节。严格归属、类型、Node、组件构建及 29 个包内规范链接通过。
- 最终归档的独立安装、公开类型、生产构建和深浅主题消费通过，[消费结果](../.local/package-consumer-HEKchh/output/package-result.json)。首次失败来自测试恢复后沿用旧按钮名称，已改为捕获原节点并以新名称核对焦点和稳定性；第二次与应用预览共用 5186 端口，停止应用预览后独立复核通过。保留全部失败日志，包输入与归档未为重试修改。
- 正式 Windows EXE/NSIS 构建退出 0，[构建日志](../.local/log-toolbar-20261029/output/desktop-build.log)。EXE SHA-256 为 `3a364fe0dc78f299422cd4920c3a0bc06d845b5780bd21307b4f6c2390903ec9`，NSIS 为 `3e8d262ccd0b7612ec7a4e42c75f282edc2870fbd7f3e3b98fe37d74447c3252`。

SuForma 经官方升级流程接入相同归档，两配置按钮使用纯文字居中；重复工程/时间/状态移入按任务绑定的日志详情 Dialog，报告/日志/再次转换与跟随采用单行图标工具栏。其单元 34/34、40 个不同浏览器用例（首轮 38 项与修正测试前提后复跑 2 项）均通过；已重建、静默安装并核对安装 EXE 一致。浏览器为本地夹具验证，未新增原生窗口、DPI、读屏器或真实转换验收；视觉状态仍为 `pending-review`。

## 2026-10-29 · Notice 色彩与紧凑日志 0.4.5（最新实际执行）

Notice 关闭按钮默认透明，按 tone 使用强调色及同色系 hover/pressed，保留键盘焦点和强对比。LogView 兼容新增公开 `density="compact"`，时间/级别/等宽正文同行、移除逐条分割线和大留白；默认 standard 保持原样，320px 正文、原始文本、跟随和锚点合同保留。任务绑定与环境行清理由 SuForma 业务层承担，core 不读取工程、不筛业务日志。

- Notice/LogView 联合浏览器回归 **38/38**，compact 锚点补充 **1/1** 通过；最后字号 token 微调后相关外观/行为 **6/6** 复验通过。实际查看两组件明暗截图，[回归日志](../.local/notice-log-polish/output/regression.log)、[锚点日志](../.local/notice-log-polish/output/compact-anchor.log)、[最终外观日志](../.local/notice-log-polish/output/appearance-final.log)。
- 正式 `ui:release` 严格归属、类型、Node **147/147**、构建和包内链接检查通过，[日志](../.local/notice-log-project-20261029/output/release.log)。[0.4.5 归档](../releases/mono-ui-core-0.4.5.tgz)及[元数据](../releases/mono-ui-core-0.4.5.tgz.json) SHA-256 为 `344b4b2374844d56ee995a0628f2c70449aa2db95c4b13aea080c05e2ecea2c3`，旧归档保留。
- 正式归档独立安装、生产构建、明暗主题公共接口消费通过，精确新 capability 还验证 typed compact、同行、无逐行分割、等宽、无横向溢出及原跟随/锚点/切流；旧包不编译新增 Props。[结果](../.local/package-consumer-gaO7s5/output/package-result.json)。
- SuKit EXE/NSIS 构建退出 **0**，[日志](../.local/notice-log-project-20261029/output/desktop-build.log)，正式 EXE SHA-256 为 `bdd06ea95e7ce8892784402e9d9bb9ab81b3f84e86ae561f8eff6b8490cc5241`。

SuForma 以固定归档显式接入，业务日志按当前工程/所选任务隔离，34 项单元和35 项完整页面回归通过，已重建并静默更新安装副本。EMBridge 的 Coupler 兼容修复及真实转换由相邻项目独立验证，不放入共享 UI；本轮未重复全历史升级/回退、模板或原生窗口/DPI/读屏器验收，视觉仍为 `pending-review`。

## 2026-10-29 · 滚动槽命中修正与 0.4.4 固定分发

用户明确更正 0.4.3 的悬停范围：应命中滚动条所在槽位，不能悬停整个内容区就显示。本轮移除容器宽泛 hover CSS，在共享控制器中按实际原生槽位几何识别指针；边框、缩放、RTL、文档视口及无溢出保留槽分别处理。内容悬停保持隐藏，槽位悬停或原生拖动显示；滚动后 500ms、淡入淡出、键盘、嵌套独立、高对比及减少动态效果保持。指针、拖动与滚动状态在卸载、失焦和 resize 时清理，不增加覆盖原生滚动条的交互层。

- 三组相关浏览器回归 **37/37** 通过，[日志](../.local/scrollbar-track-tests/output/e2e.log)；最终严格溢出/root hidden 微调后又复验文档槽、边框缩放 RTL、无溢出及卸载四项，**4/4** 通过。真实 Chromium 指针探针及原生拖动、thumb 像素检查覆盖实际事件与绘制，不以合成 dispatch 代替。
- 正式 `ui:release` 严格归属、类型、Node **147/147**、构建及 **29** 个包内链接通过，[日志](../.local/scroll-track-20261029/output/release.log)。[0.4.4 归档](../releases/mono-ui-core-0.4.4.tgz)和[元数据](../releases/mono-ui-core-0.4.4.tgz.json) SHA-256 为 `524d207cd5a04f13df807402baefe04c884881a075267b2593b4054776a9b7b8`；旧归档原字节保留。
- 正式归档的独立安装、生产构建、公开 API 夹具及明暗消费通过，[结果](../.local/package-consumer-pMehZz/output/package-result.json)。SuKit EXE/NSIS 构建退出 **0**，[日志](../.local/scroll-track-20261029/output/desktop-build.log)，正式 EXE SHA-256 为 `c57af4a1bacbb619c5ff09d66916e3f1a06c6333baccca13433a88c97d2517d5`。

SuForma 官方接入同一归档，30 项单元、31 项完整浏览器回归通过；安装版已按持续授权更新，构建/安装 EXE 一致，桌面与开始菜单入口核对通过。未检查新构建的真实原生窗口、多 DPI/多屏、读屏器或完整历史升级/回退；视觉仍为 `pending-review`。0.4.3 下文保留当时的过宽悬停实现与验证事实，不能作为更正后需求的验收依据。

## 2026-10-29 · 滚动条悬停显示与 0.4.3 固定分发

按用户反馈，共享滚动条新增最内层滚动区域的 hover/active 显示；原滚动控制器、500ms 延迟隐藏、原生拖动、高对比和减少动态效果保持。Progress 的省略 value/null 不确定移动条原已存在，本次仅补说明与回归，没有新增重复进度 API、估算百分比或转换执行逻辑。

- 滚动条相关三组浏览器回归 **33/33** 通过，覆盖明暗、实际 thumb 绘制与拖动、嵌套 LogView/TextArea/Select、悬停与移开、原滚动计时和可访问模式。Progress/TaskList 两组 **34/34** 通过，覆盖不确定动画、无 aria-valuenow、缩减动画、确定进度及任务失败后停止等待。均在本次已获授权的本地浏览器自动化范围内执行。
- 正式 `ui:release` 严格归属、类型、Node **147/147**、组件构建与 **29** 个包内规范链接通过，[日志](../.local/scroll-progress-20261029/output/release.log)。[0.4.3 归档](../releases/mono-ui-core-0.4.3.tgz)及[元数据](../releases/mono-ui-core-0.4.3.tgz.json) SHA-256 为 `4078e2ba338b4b11976e20c3197d9f86f0553062ed482916fffd594e7b562adf`，旧归档保留原字节。
- 正式归档的独立安装、生产构建、全部既有公开 API 夹具及明暗消费通过，[结果](../.local/package-consumer-R5N5D3/output/package-result.json)。本次未重复全部历史升级/回退、三类模板或完整 E2E。
- SuKit 正式 EXE/NSIS 构建退出 **0**，[日志](../.local/scroll-progress-20261029/output/desktop-build.log)。`apps/ui-lab/src-tauri/target/release/sukit.exe` SHA-256 为 `4fe6687e6ee2fc2ed96a43ebfefe88ab34805105d1bfc0166f0dd1013feeb6dd`。

SuForma 已通过官方 dry-run/apply 接入同一归档，移除转换页范围说明，30 项单元及31 项完整浏览器回归通过；已重建并按持续授权静默更新安装版，安装 EXE 与本次构建一致。其 Coupler 失败另经只读日志/网格头诊断，属于转换器模型描述字段检查的兼容限制；本轮未改转换器或重跑真实转换。浏览器与文件身份核验不替代新构建的 Windows 原生选择器、DPI、读屏器或视觉批准，状态仍为 `pending-review`。

## 2026-10-29 · PathField 修正与 0.4.2 固定分发

本轮按用户要求在共享层修正空路径的清除入口、禁用图标灰块及原生选择期间的输入聚焦，再显式同步 SuForma。`PathField` 空值不渲染清除按钮；路径内部禁用的 ghost 图标保持透明；busy 开始不聚焦输入，结束后仅在本次浏览仍拥有焦点且目标可用时恢复浏览按钮。清空后输入聚焦、受控拒绝、原始路径与原生表单规则保留，未改全局 Button 外观或业务转换逻辑。

- 发布门禁的严格组件归属、类型、Node **147/147**、组件构建及 **29** 个包内规范链接通过；[发布日志](../.local/path-field-20261029/output/release-final.log)。首轮 Node 检查发现已有测试夹具漏带 `TESTING.md`，已补齐清单并保留链接断言；正式打包脚本原本包含该文件，[首次失败日志](../.local/path-field-20261029/output/release.log)保留。移动目录后的 workspace 链接已通过锁定安装重建。
- PathField 与 field-focus 联合浏览器回归 **41/41** 通过，覆盖空值/清空、成功/取消/失败、外部焦点接管、禁用/只读/卸载、键盘顺序、窄容器及明暗主题透明禁用图标。用户明确授权本次本地浏览器自动化，未操作现有桌面窗口。
- 正式 [0.4.2 归档](../releases/mono-ui-core-0.4.2.tgz)与[元数据](../releases/mono-ui-core-0.4.2.tgz.json)已生成，SHA-256 为 `a3d73263333ea2f0f5355baf92476370eb518279852442c0d3370103cb3d5fe8`；独立安装、生产构建、全部公开接口夹具及明暗主题消费通过，[结果](../.local/package-consumer-aNpur9/output/package-result.json)。旧 0.4.1 归档 SHA 保持 `8a33af8a131800682614b6f151fce63fca30f1111e2b7284f156f14e82d61217`。
- 正式 Windows EXE 与 NSIS 构建退出 **0**，[日志](../.local/path-field-20261029/output/desktop-build.log)。`apps/ui-lab/src-tauri/target/release/sukit.exe` SHA-256 为 `a44d9c7b288ff88305f7ead8da9b388e92ea3021d9eee299a177c3d99cd38145`；NSIS 为 `407db1a7fcdb16be0600147382f61a6c8c4c669bc23765fdd2bb3b24b8ca270e`。

SuForma 已按官方 dry-run/apply 接入同一正式归档，30 项单元与29 项完整浏览器回归通过，并重建 EXE/NSIS。其安装副本尚未替换；此轮未运行真实 Windows 选择器、真实转换或安装验收，也未重复三类模板和完整历史升级/回退。浏览器回归使用模拟平台适配，不替代原生行为与视觉批准；视觉仍为 `pending-review`。桌面构建保留现有静态运行库及 updater bundler 警告，不影响本轮构建退出码。

## 2026-10-28 · SuForma 消费问题修复与 0.4.1 固定分发

用户截图暴露应用接入与旧固定版本的差别：SuForma 0.4.0 的路径回调仍为演示，结果 Notice 未传 onDismiss；Dialog 拖动和透明细线 Tabs 当时仅在开发源码。共享 TreeView 的相邻选中/悬停行无间隙则是公共样式问题。本轮在共享层增加可见行 2px 留白，PathField 兼容允许省略 onBrowse 以隐藏不可用选择入口；没有改 Button 几何或为应用增加私有样式覆盖。API/CHANGELOG/消费规范在正式 pack 前定稿，视觉仍待用户确认。

实际检查与交付：

- TreeView 新用例先复现间距 0，修复后树与 Lab 专项 **31/31**；PathField 缺省回调用例先复现错误按钮，修复后相关专项 **44/44**。完整源码 E2E **849/849，4.9m，退出 0**：[日志](../.local/suforma-distribution/output/e2e.log)。
- `ui:release` 的严格归属、类型、Node **146/146**、组件构建和 **27** 个包内规范链接全部通过。正式生成 `releases/mono-ui-core-0.4.1.tgz` 与元数据，SHA-256 **8a33af8a131800682614b6f151fce63fca30f1111e2b7284f156f14e82d61217**：[发布日志](../.local/suforma-distribution/output/release.log)。未向公共 npm 发布，未覆盖旧归档。
- 当前源码合成包安装→升级→回退与三种完整模板通过；正式 **0.4.1** 的独立包公开接口/一致性检查和三种完整模板通过：[源码消费](../.local/package-consumer-ILGoBe/output/package-result.json)、[正式包消费](../.local/package-consumer-ijAEPK/output/package-result.json)、[正式模板](../.local/template-consumer-fzrfFR/output/template-result.json)。消费脚本显式识别 0.4.1 的新能力，未知正式版本仍拒绝。
- 真实 **0.4.0 → 0.4.1 → 0.4.0** 首次被测试工具硬编码的旧品牌期待拒绝，实际新包已正确显示 SuKit。修正未打包工具为精确版本品牌映射，保留完整品牌/版本强断言，最小脚本回归 **4/4**；重跑通过：[首次日志](../.local/suforma-distribution/output/history-release.log)、[最终结果](../.local/release-upgrade-lr5fxM/output/release-upgrade-result.json)。归档及其输入保持原字节，没有同版本重打。最后测试工具修改后的 Node 完整回归 **147/147**：[日志](../.local/suforma-distribution/output/unit-final.log)。
- `desktop:build` 退出 **0**，Rust release **21.54s**，正式 `sukit.exe` 与 NSIS 均更新：[日志](../.local/suforma-distribution/output/desktop-build.log)。EXE SHA-256 `c739aad5c8c649b48c282ece3249f8478e61191e08a2d644a560273aae3d707c`，NSIS `4b81cfaebc2cf92124eea817245021d477e4f424a168ce876996f5f260a94bd2`。保留既有大 chunk、STATIC_VCRUNTIME 和 bundle-type 警告。

SuForma 通过官方 dry-run/apply 升级，保留旧 vendor 和 `.ui-history`，使用同一 SHA 的正式 0.4.1。应用原生选择适配、结果关闭/焦点、示例 Dialog draggable 已接通；其 19/19 单元与 16/16 无头回归通过，EXE/NSIS 已重建并静默更新安装副本。实际记录在消费项目 `E:\11\Meshing\SuForma\docs\ACCEPTANCE-2026-10-28.md`，不把消费项目业务代码放进共享层。

本轮未使用 Computer Use，未执行新的 Windows 原生文件选择器、原生字体观感、DPI 或 SuKit 安装/卸载验收。浏览器测量与构建通过不等于视觉批准。请查看 SuForma 的工程转换页（树/提示/记录标签）和示例弹窗；SuKit 查看组件实验室的树与路径字段。

## 2026-10-28 · 拖动指针简化（当时实际执行）

按用户外观反馈，将可拖动 Dialog 标题区的 grab/grabbing 改为统一的系统四向移动指针；关闭按钮和字段保留自身指针，拖动逻辑及公共 API 不变。同步设计说明和 CHANGELOG。

`build:ui` 退出 **0**，规范链接 **26** 个通过；现有明暗拖动回归 **12/12、退出 0、14.4s**：[日志](../.local/dialog-cursor/output/e2e.log)。另在真实浏览器核对标题悬停、按住移动和释放后的 computed cursor 均为 `move`，关闭按钮仍为 `pointer`：[记录](../.local/dialog-cursor/output/cursor-check.log)。没有为样式修改新增正式测试或重跑无关门禁。

`desktop:build` 退出 **0**，Rust release **14.51s**，NSIS x64 成功；正式 EXE 和安装包分别于 **21:08:23 / 21:08:26 +08:00** 更新，均晚于本轮构建开始。[构建日志](../.local/dialog-cursor/output/desktop-build.log)、[时间/大小/SHA-256](../.local/dialog-cursor/output/artifacts.json)。保留原有构建警告；未使用 Computer Use，未执行 Windows 原生指针外观、DPI 或安装验收。请查看 **SuKit → 新建项目** 的标题区悬停与拖动指针。

## 2026-10-28 · 新建项目弹窗可拖动（当时实际执行）

承接前一轮尚未提交的 SuKit 更名工作树，按用户截图为“所有项目 → 新建项目”启用标题区拖动。唯一共享 Dialog 兼容增加 `draggable`（默认 false、仅居中形态）与公开 `DialogProps`；内部 CSS translate 与原 transform 动画分离，移动限制在窗口边界内，双击标题居中，关闭保持原位置退场、重新打开归中。保留字段焦点/选区/草稿、Select、模态键盘与关闭回焦；释放/取消指针、丢失 capture、窗口失焦、resize、关闭和卸载均清理操作身份。侧边详情及默认未启用 Dialog 保留原行为。当前仍为 0.4.1 未归档源码，没有组件发布或依赖升级。

实际检查：

- `npm.cmd run verify` 退出 **0**：类型检查、Node **146/146**、组件及应用构建通过，规范链接 **26** 个；另直接执行严格 UI 归属检查通过。[日志](../.local/dialog-drag/output/verify.log)。
- 新增明暗主题拖动回归首轮 **2/8**，定位到标题交互目标查找越过 header 匹配了 Radix Content 的 tabindex；将排除范围限制在标题内部后 **8/8、退出 0、11.3s**，没有放宽断言。[首轮日志](../.local/dialog-drag/output/drag-e2e.log)、[修复后日志](../.local/dialog-drag/output/drag-e2e-fixed.log)。覆盖真实鼠标位移、草稿/输入焦点、表单区域不拖动、四边限制、窗口缩小、重开居中及旧侧边详情。
- 随后补充双击标题居中与“按住拖动时 Escape 关闭，再在旧鼠标释放前通过真实 Enter 重开”的明暗 **4/4、退出 0、7.4s**，验证旧 move/up 不再移动新会话。[日志](../.local/dialog-drag/output/drag-extra-e2e.log)。新文件共 12 个场景，分批均通过。
- 既有 field-focus、workbench、current-ui、shared-lifecycle、action-overlays 五组联合 **67/67、退出 0、46.4s**，包括快速重开、退出保留、父模态/折叠撤销、菜单及焦点回退。[日志](../.local/dialog-drag/output/regression.log)。本轮没有运行全量 E2E 或完整包升级/回退检查。
- 当前生产 bundle 的真实标题拖动、草稿与 pageerror 检查通过；已查看拖动后的[浅色](../.local/dialog-drag/output/drag-light.png)和[深色](../.local/dialog-drag/output/drag-dark.png)画面。位置变化没有覆盖原表单或产生窗口溢出。[采集日志](../.local/dialog-drag/output/capture.log)。

`npm.cmd run desktop:build` 退出 **0**，Rust release **15.50s**、NSIS x64 成功：[日志](../.local/dialog-drag/output/desktop-build.log)、[产物摘要](../.local/dialog-drag/output/artifacts.json)。构建开始于 **20:55:02 +08:00**；正式 [EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 于 **20:55:21 +08:00** 更新，**9,098,240 字节**，SHA-256 `2667b5abcd913dcbf3376b71f4c570d1823622456083fbce3de26faf6be640b8`；[NSIS](../apps/ui-lab/src-tauri/target/release/bundle/nsis/SuKit_0.1.0_x64-setup.exe) 于 **20:55:24 +08:00** 更新，**2,096,580 字节**，SHA-256 `614107e24e7e69b6d8a69be0d6cdda3cd122f1c1d80553b0d1b8392b9351a183`。两者晚于构建开始，桌面 SuKit 快捷方式仍指向已更新的正式 EXE；构建后只补源码专属交接和验证记录。

保留既有 Vite 大 chunk、STATIC_VCRUNTIME、`__TAURI_BUNDLE_TYPE` 及 Node/颜色环境警告。未使用 Computer Use，未执行本轮 Windows 原生 WebView2 交互、DPI、安装/卸载或签名验收。用户本轮明确要求修改后直接推送，提交范围包括前一轮 SuKit 更名、根任务文档整理及本轮拖动功能；实际 Git 结果以交付提交号为准。查看桌面 **SuKit → 所有项目 → 新建项目**，按住标题区拖动。

## 2026-10-28 · SuKit 改名（当时实际执行）

从 `54a1e3a` 接手，将 `mono-ui-kit/` 改为 `SuKit/`，展示软件的 HTML 标题、Tauri 产品名和窗口标题、AppShell 品牌/头像/侧栏库名、实验室文案、内置样例和操作路径同步为 SuKit；私有 workspace 名为 `sukit-workspace`，Rust 包与正式 EXE 为 `sukit`。修复两个 npm workspace junction；桌面原 `Mono UI Studio.lnk` 经外部备份后更新为 `SuKit.lnk`，目标、工作目录和图标均指向新正式 EXE，并通过文件/API 核验。

公开包身份 `@mono-ui/core`、Lab 包身份 `@mono-ui/lab`、版本、Tauri `com.example.monoui.studio` 与既有 `mono-*` 存储键不变。固定归档及元数据 6 份 SHA-256 与改名前完全一致，历史画面、日志、固定提交 URL 与回退材料保留。总根 17 份阶段任务文档经外部恢复副本校验后移除，保留 README/AGENTS；恢复方法见 [FILES](FILES.md#2026-10-28-总根任务文档整理)。没有改写用户已保存的项目名称或数据。

实际检查：

- 类型检查、严格 UI 归属检查、Node **146/146** 和组件/应用构建退出 **0**；组件规范链接 **26** 个通过。补齐默认样例名称后再执行模型 **19/19**。
- `workbench.spec.ts` 与 `current-ui.spec.ts` **28/28、退出 0、29.7s**：[日志](../.local/sukit-rename/output/e2e.log)。日志另有一条 Node/libuv `UV_HANDLE_CLOSING` 断言文本，用例与命令仍全部通过；保留原输出，未将其归为产品故障或声称已修复运行时问题。
- 最终品牌检查覆盖明暗两种主题、1280/960 宽度下的列表、项目详情、设置、界面模板、版本与交接及组件实验室，共 **12** 组；核对 SuKit 标题/侧栏、无旧品牌文案、无文档横向溢出，并从原 `mono-preferences` 键读取隔离偏好。[结果](../.local/sukit-rename/output/branding-result.json)、[浅色](../.local/sukit-rename/output/sukit-light.png)、[深色](../.local/sukit-rename/output/sukit-dark.png)；已查看两张实际浏览器画面。
- 固定 **0.4.0** 与本地验证包 **0.4.1** 各完成三种完整模板的生成、首次安装、verify、严格归属及明暗浏览器检查，均退出 **0**；分别严格验证旧 `Mono UI` 与新 `SuKit` 库品牌。[固定包日志](../.local/sukit-rename/output/template-fixed.log)、[当前源码包日志](../.local/sukit-rename/output/template-current.log)。本地包仅位于 `.local/`，没有执行 `ui:release` 或写入正式 releases；本轮未执行完整包升级/回退检查。
- 原 **581** 份跟踪文件均映射到新目录，无遗漏或意外新增正式文件；当前 Markdown 本地链接、兼容标识和 diff 已核对。历史与依赖未随品牌变化重写或升级。

最终 `npm.cmd run desktop:build` 退出 **0**，Rust release **15.86s**，NSIS x64 成功：[构建日志](../.local/sukit-rename/output/desktop-final.log)、[产物摘要](../.local/sukit-rename/output/artifacts.json)。最终构建开始于 **20:32:18 +08:00**；[EXE](../apps/ui-lab/src-tauri/target/release/sukit.exe) 于 **20:32:36 +08:00** 更新，**9,097,216 字节**，SHA-256 `80895e3b76776cc1a7707a6dc252e0635a2788fe9b80ec6755bea66a2589a87e`；[NSIS](../apps/ui-lab/src-tauri/target/release/bundle/nsis/SuKit_0.1.0_x64-setup.exe) 于 **20:32:39 +08:00** 更新，**2,093,938 字节**，SHA-256 `ea7bf7ee8849ee80eedb4cba1610c02c6059b616c4e8130e4e77f819e89ba9f2`。两者均晚于最终构建开始，嵌入的 ProductName/FileDescription 均为 SuKit；构建后仅更新源码专属交接/验证文档与桌面快捷方式。

保留既有 Vite 大 chunk、STATIC_VCRUNTIME 和 `__TAURI_BUNDLE_TYPE` 构建警告。未使用 Computer Use、未做本轮 Windows WebView2 原生交互、DPI、安装/卸载或签名验收；没有组件发布、打标签、提交或推送。查看桌面 **SuKit → 所有项目**，以及“组件实验室”“版本与交接”。

## 2026-10-25 · 自然退场正向编排收尾（当时实际执行）

从 `main / a67f1af843368d7f19b2464403881b059333c997` 接手，实际 fetch 确认最新 `origin/main` 与复核基线一致；工程内原无已有修改，总根五份未跟踪执行文件保留且不纳入提交。本轮只调整两条自然正向测试的共用编排、必要交接及一处门禁发现的文档链接问题。两条受控负向修复和完整工作台验收材料保持已接受状态；没有新增体验反馈，**产品实现、动画、公开 API、共享层与工作台界面均未改**。源码继续 **0.4.1 未归档**，Lab/模板产品版本仍为 0.1.0；依赖、锁、固定归档和元数据、真实消费项目及用户数据均保留，没有组件发布或打标签。

用户提供的独立复核分别保留如下；本轮没有在 Linux 环境重跑，不能用后一次定向通过覆盖联合失败，也不能将错过退场窗口直接归为产品焦点缺陷。

| 独立 Linux Chromium 140 / 正常动画 / 复核基线 | 实际结果 |
| --- | --- |
| 三组联合，4 workers | **55/56，退出 1，约 1.6m**。唯一失败为自然正向 Dialog：真实 Enter/click 到达时旧面板 `connected:false / state:closed / inert:true / exiting:false`，失败发生在内部焦点断言之前；ConfirmDialog 与两条受控负向均通过。 |
| 随后原样自然正向定向，1 worker | **2/2，退出 0，6.3s**。这是编排敏感性的诊断结果，不改写上一行。 |

自然正向在关闭前取得原面板/B 句柄并安装观察器；真实 closed 提交的 MutationObserver 回调立即聚焦 B，关闭与等待该聚焦在一个浏览器 evaluate 中完成，下一条协议调用直接发送真实 Enter。删除的是关闭后的属性轮询与 locator 聚焦往返；click 时的 **trusted / connected / closed / inert / running** 完整断言保留，另增加重开仍为原 DOM 的身份核对。Dialog 关闭入口/ConfirmDialog 取消入口的初始焦点、最终自然卸载、B 回焦和页面解锁均保留，finally 清理 observer/listener/句柄。未暂停自然正向动画、冻结时钟、延长动画、合成点击、程序重开替代 Enter，未放宽断言或增加 retry/skip。受控负向及其 unhandled/refused/external 三分支原样保留。

已检查两份定向 trace：关闭/聚焦 evaluate 后直接为 Enter，捕获值均满足原状态断言。[本地 trace 摘要](../.local/natural-reopen/output/trace-summary.json)记录 Dialog 的两段协议区间为 36.40ms / 39.00ms，ConfirmDialog 为 36.51ms / 38.69ms；这些不是动画时长，本机结果不保证任意极端输入投递延迟下都能赶上自然窗口。

`verify` 首次实际为 **145/146 Node、退出 1**：[原始日志](../.local/natural-reopen/output/verify.log)。基线 `VISUAL_REVIEW.md` 新增的两条相对链接指向未随包提供的预览/VALIDATION，复制进组件包后断链。仅把它们改为 `a67f1af` 固定提交的源码证据链接并标明不随包提供，核对两个目标及预览锚点存在；没有修改打包脚本、检查器或测试预期。原有构建/规范链接定向 **6/6** 后重跑 verify，通过结果见下表；首次失败保留。

| 本机本轮检查 | 实际结果 |
| --- | --- |
| 两条自然正向定向 | **2/2，6.2s，1 worker，退出 0**；启用 trace 观测，未重试。[日志](../.local/natural-reopen/output/targeted.log) |
| 三组四 worker 联合 | `shared-consistency + shared-lifecycle + integrated-workbench` **56/56，43.4s，退出 0**；自然正向、受控负向及工作台 14 项均通过。[日志](../.local/natural-reopen/output/combined.log) |
| 类型与严格检查 | 受影响 E2E/夹具继承 strict/noUncheckedIndexedAccess 的独立 TypeScript 检查退出 **0**；`node scripts/check-ui.mjs --strict` 与 `git diff --check` 通过。[类型](../.local/natural-reopen/output/typecheck-tests.log)、[严格检查](../.local/natural-reopen/output/ui-strict.log) |
| 构建/规范链接定向与 `npm.cmd run verify` | 原有定向 **6/6**；最终 verify 退出 **0**，core/Lab 类型、**146/146 Node**、组件/应用构建和 **26** 个包内规范链接通过。[定向](../.local/natural-reopen/output/guideline-targeted.log)、[最终 verify](../.local/natural-reopen/output/verify-final.log) |
| `npm.cmd run test:e2e -- --workers=4` | **834/834，5.2m，退出 0**；无 retry/skip，包含两条自然正向和两条受控负向。输出单独保存在本轮目录，没有覆盖前轮结果。[日志](../.local/natural-reopen/output/e2e.log) |
| `npm.cmd run test:package` | 退出 **0**；当前源码合成 tgz **A→B→A** 安装、生产构建、明暗浏览器与既有真实 Enter 检查通过，普通/中文/单引号名称三类完整模板通过，**26** 个包内链接及 `protectedFilesUnchanged=true`。这是合成包消费，未重跑历史固定包回退。[日志](../.local/natural-reopen/output/package.log)、[消费结果](../.local/package-consumer-aGIxLT/output/package-result.json)、[模板结果](../.local/template-consumer-YmS0cX/output/template-result.json) |
| `npm.cmd run desktop:build` | 集中一次，退出 **0**，Rust release **15.99s**；正式 EXE 与 x64 NSIS 均晚于 **14:56:04 +08:00** 构建开始时间。构建前核对 PID/完整路径，未发现需关闭的本工程实例。[构建](../.local/natural-reopen/output/desktop-build.log)、[产物时间与 SHA-256](../.local/natural-reopen/output/desktop-artifacts.json)、[进程核对](../.local/natural-reopen/output/desktop-processes.json) |

正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：**9,097,216 字节 / 2026-10-25 14:56:23 +08:00**，SHA-256 `34b0d97d3d97e3309c82d2ce5555e13ca031af2fe0b3008f6705e580e0f62df6`。正式 [NSIS x64 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：**2,095,808 字节 / 14:56:26 +08:00**，SHA-256 `11b67249da228c2f34dcf8d3701e3e2ff5c8a9f9428c14f025618a2aa332e1f0`。沿用忽略规则，target、安装包与 `.local` 不提交；上述本地日志不是 GitHub 附件。

本机为 Windows x64、Node **26.0.0**、无界面 Chromium **140.0.7339.186**；自然正向为 zh-CN、Asia/Singapore、1280×880、正常动画。保留 Vite 大 chunk、Node DEP0205、STATIC_VCRUNTIME 与 NSIS bundler-type 的非失败警告。

**视觉未确认**：沿用已接受的[四图及 JSON/Markdown 证据入口](../preview/integrated-workbench-20261024/index.html#experience-20261025)，本轮未重新采集画面或调整页面；`visual-review.json` 继续 draft，材料接受与浏览器通过不代表用户批准整体视觉。

**原生未验证**：没有使用 Computer Use 或启动 EXE 做交互；Windows WebView2、系统 DPI/原生最小窗口、真实输入法、读屏器、NSIS 安装卸载及签名仍未验证。源码/浏览器、包消费、EXE/NSIS 构建与原生验收分别记录。

本轮定点收尾及必要门禁已完成，交付后停止并等待体验反馈。请从正式 EXE 查看 **资源列表/详情比例、960×680 下任务与结果密度、编辑弹窗内部滚动与底部操作**；这些是反馈方向，不是已确认缺陷，不追加共享层审计、组件补齐、页面或业务流程。

## 2026-10-25 · 工作台体验验收与负向回归时序收尾（此前实际执行）

从 `main / 1fb0e2a3b62f2810076e594419653267eff6d589` 接手，实际 fetch 确认 `origin/main` 与复核基线一致，工程原无已有修改。保留总根四份未跟踪执行文件。本轮只修改 `shared-lifecycle` 两条新增负向回归的编排，以及必要交接、页面位置说明和四张实际流程画面；**产品实现、视觉设计、公开 API 与完整工作台均未改**。源码保持 **0.4.1 未归档**，Lab/模板产品版本保持 0.1.0；依赖、锁、旧固定归档及元数据、真实消费项目和用户数据保留，没有组件发布或打标签。

- **保留独立复核事实**：用户提供的 Linux Chromium 140 复核为三组联合 **54/56**，两条负向测试在单 worker 下也因旧节点已自然卸载而失败；这是修改前编排依赖 120ms 退出窗口的证据。本机 Windows 修改前原样定向为 **2/2**，不能据此否定该环境差异。[本机原始日志](../.local/workbench-acceptance/output/lifecycle-before.log)。未在本轮重新执行 Linux 环境。
- **受控负向时序**：仅在这两条测试内，在旧面板变为 closed 的 MutationObserver 回调中暂停真实退出动画，让事件任务边界的激活过期独立于动画卸载完成；标题明确标记 controlled exit completion。真实 Enter 的 `trusted`、旧节点 connected/closed/inert 与 **paused** 均实际断言，程序重开后还核对同一 DOM 身份；unhandled/refused/external 三分支及外部字段保护完整保留。重开后释放控制，最终关闭自然卸载；finally 清理动画/观察器。另两条自然键盘正向用例的 animation running、内部初始焦点与最终 B 回焦原样保留，旧程序重开回归未改。未加 retry、skip、固定长等待或产品聚焦补丁。
- **实际输入到输出**：同一隔离“秋季素材 · 体验验收”项目经过新建、列表详情再打开，添加文本与有效 JSON，核对列表/目录/卡片身份、选择与备注，取消草稿并保存一次编辑。保存前缀、JSON、整理空白、摘要与并发 1 后开始；在其他页面和项目导航后返回同批次完成，随后同输入切 Markdown 新建第二批。两种完整输出均真实复制并回读 Windows 剪贴板，仅规范化系统 CRLF 换行后比较。[JSON](../preview/integrated-workbench-20261024/acceptance-20261025-output.json) / [Markdown](../preview/integrated-workbench-20261024/acceptance-20261025-output.md) 为程序生成结果原文：**2 份资源、125 字符、9 行**，文本 trim、JSON value、资源与批次身份均符合实际输入。未写进产品默认存档，也未读取逻辑路径对应磁盘。
- **画面与位置**：同一自然计时会话查看所有项目、资源、处理配置、任务与结果、设置的明暗 **1280×880 / 960×680**，原标准/紧凑列表及编辑、确认状态；没有页面/控制台错误或主区横向溢出，关键操作和长内容通过既有滚动可达。未发现需要改动的明确产品布局缺陷，沿用现有设计。只在[既有证据入口](../preview/integrated-workbench-20261024/index.html#experience-20261025)增加四张当前代表画面，旧图明确保留为历史。[组件位置](../apps/ui-lab/docs/PAGES.md#工作台能力位置--2026-10-25)按实际页面与展开/执行/错误状态说明，尚仅在开发工具出现的能力如实列出，未凑数新增控件。

| 本轮检查 | 实际结果 |
| --- | --- |
| 焦点定向 / 三组联合 | 相关自然键盘、重开、外部焦点定向 **10/10**（1 worker）；`shared-consistency + shared-lifecycle + integrated-workbench` 联合 **56/56（40.7s，4 workers）**，均退出 0。[焦点](../.local/workbench-acceptance/output/focus-targeted.log)、[联合](../.local/workbench-acceptance/output/combined.log) |
| `npm.cmd run verify` | 退出 **0**；core/Lab 类型、**146/146 Node**、组件与应用构建、26 个包内规范链接通过。[日志](../.local/workbench-acceptance/output/verify.log) |
| `node scripts/check-ui.mjs --strict` | 退出 **0**；受影响 E2E/夹具另以 strict/noUncheckedIndexedAccess 独立类型检查通过（无诊断，退出 0），`git diff --check` 通过。[严格检查](../.local/workbench-acceptance/output/ui-strict.log) |
| `npm.cmd run test:e2e -- --workers=4` | **834/834（4.8m）**，退出 **0**，无重试或跳过。包含完整工作台 **14/14**：无效 JSON 失败、取消/重试、原快照不被更正资源覆盖、修正后新批次、资源/配置保存失败与当前值重试、跨导航执行、旧日志/复制反馈作废及受保护存档。最终生产源码固定后运行，没有边改产品源码边验证。[日志](../.local/workbench-acceptance/output/e2e.log) |
| `npm.cmd run test:package` | 退出 **0**；当前源码合成 tgz **A→B→A** 的实际安装、生产构建、明暗浏览器与原有真实 Enter 聚焦断言通过；普通/中文/含单引号三类完整模板流程、26 个包内规范链接及受保护版本/锁/归档检查通过，`protectedFilesUnchanged=true`。这是当前源码合成包回退，不是历史固定包全能力重验。[日志](../.local/workbench-acceptance/output/package.log) |
| 实际工作台会话 / 当前证据 | 自然动画与自然任务计时，无 clock 或产品 CSS/DOM 修补；实际 JSON/Markdown 和剪贴板核对通过，四张交付原图已查看，临时其他画面留在 `.local`。[环境、布局与身份记录](../.local/workbench-acceptance/output/acceptance.json) |
| `npm.cmd run desktop:build` | 退出 **0**；Rust release **15.80s**，集中构建一次。正式 EXE 与 x64 NSIS 均晚于 **14:17:47 +08:00** 构建开始时间；构建前核对 PID/完整路径，未发现需关闭的本工程桌面实例。[构建](../.local/workbench-acceptance/output/desktop-build.log)、[时间与 SHA-256](../.local/workbench-acceptance/output/desktop-artifacts.json) |

正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：**9,097,216 字节 / 2026-10-25 14:18:06 +08:00**，SHA-256 `9eddfc9b750a4970d65fec59c726f4a6ddcf0d1db06efcc77eff4446218c3868`。正式 [NSIS x64 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：**2,093,586 字节 / 14:18:09 +08:00**，SHA-256 `10b2f846e5107d0c13c47c6008e4c9e27664a39fcd0f335a5d798af7800048e7`。沿用产物忽略规则；target、安装包与 `.local` 不提交。上述本地日志不是 GitHub 附件。

本轮浏览器为 Windows x64 无界面 **Chromium 140.0.7339.186**，zh-CN、Asia/Singapore、1 倍像素比；工作台画面为正常动画。全量保留原减少动态效果、高对比和共享滚动专项。一次联合入口因启动参数转发误用导致 Vite 根路径不可用/端口占用而未进入测试，改回标准 `npm.cmd run dev` 后得到上述 56/56；[原始日志](../.local/workbench-acceptance/output/combined-server-failed.log)保留。临时采集探针的通知索引、Windows 剪贴板换行、保存文案及详情退出中的主题读取编排已修正，首次失败日志保留在同一 `.local`，最终四图与两份结果来自最后完整通过的同一会话，没有因此改产品行为或正式测试期望。

没有使用 Computer Use 或启动 EXE 做交互验收；**Windows WebView2 原生交互、系统 DPI/原生最小窗口、真实输入法、读屏器、NSIS 安装卸载与签名仍未验证**。960×680 只代表浏览器检查；构建保留 Vite 大 chunk、STATIC_VCRUNTIME 与 NSIS bundler-type 的既有警告。`visual-review.json` 保持 draft，浏览器检查、构建或推送不代表用户视觉批准。

请从正式 EXE 的 **所有项目 → 新建项目/已有项目详情 → 资源 → 处理配置 → 任务与结果** 体验，核对页面融合、明暗层次、窄窗密度与输出是否符合预期。本轮停止条件已满足，交付后等待用户体验反馈，不继续追加底层审计、组件、业务页面或测试矩阵。

## 2026-10-25 · 键盘重开与消费清单诊断收尾（此前实际执行）

从 `main / 977eea72374c94f1e3eb8bf61ea1f00a341e4f52` 接手，开工及提交准备时实际 fetch 均确认 `origin/main` 未前进；读取适用约定后只修复两项复核缺口。维护源码仍为 **0.4.1 未归档**，Lab/模板产品版本仍为 0.1.0。完整工作台业务、父子 Portal 归属、keepMounted 草稿/FormData/reset、返回目标算法、依赖、锁文件、版本元数据、旧固定归档与真实消费项目均未改，没有组件发布或打标签；总根三份未跟踪执行文件保留在本轮提交范围外。

- **先复现再修复**：原代码上新增的两条键盘回归均在内部焦点断言失败；真实 Enter 的 click.isTrusted=true，旧面板仍连接、closed/inert 且退出动画运行。损坏安装 JSON 回归也失败，实测返回 unsupported。原始 [键盘日志](../.local/keyboard-reopen-closure/output/keyboard-before.log) 与 [诊断日志](../.local/keyboard-reopen-closure/output/ownership-before.log) 保留。
- **共享模态焦点**：`useModalFocus` 只调整入口激活身份的生命周期，避免捕获阶段 microtask 早于 React 的打开提交清除身份。未产生打开/拒绝打开在事件任务结束时失效，接受打开后用于现有内部焦点修复并清除，新的 focusin 使旧身份失效；没有延迟业务 open 或新增定时 focus。Dialog 恢复有效初始控件，ConfirmDialog 仍取消优先、busy 时面板；最终真实 B 回焦及外部字段后的程序重开保护保留。
- **消费诊断**：工程/模板脚本保持逐字一致。只有真正 ENOENT 可按明确旧固定声明兜底“不支持、未安装”；JSON 损坏和读取异常均为 unknown，并保留解析/读取原因。新增损坏 JSON 与目录占据清单路径的 EISDIR 回归，不改权限；旧固定正常/未安装、未知、支持、锁冲突和正常旧页面断言保留，模板说明同步收紧。

| 本轮最终检查 | 实际结果 |
| --- | --- |
| `npm.cmd run verify` | 退出 **0**；core/Lab 类型、**146/146 Node**、组件与应用构建、26 个包内规范链接通过。[日志](../.local/keyboard-reopen-closure/output/verify.log) |
| `node scripts/check-ui.mjs --strict` | 退出 **0**；workspace 支持、固定旧模板未安装时不支持的分类正确。受影响 E2E/夹具独立继承 strict/noUncheckedIndexedAccess 的 TypeScript 检查退出 **0**，`git diff --check` 通过。[严格检查](../.local/keyboard-reopen-closure/output/ui-strict.log) |
| `npm.cmd run test:e2e -- --workers=4` | **834/834（4.5m）**，退出 **0**，无重试或跳过。原 **15+23** 项共享断言保留，新增两类模态各一条真实 Enter 与一条激活失效/外部新焦点回归。开发侧修复后先定向 **54/54**，补齐激活生命周期后新入口专项 **4/4**；最终以上述全量为准。[全量](../.local/keyboard-reopen-closure/output/e2e.log)、[入口专项](../.local/keyboard-reopen-closure/output/entry-lifetime.log) |
| 完整工作台 | 全量继续包含 **14/14** 专项：资源→配置→任务→JSON/Markdown 结果、跨页/跨项目执行、存档保护、失败重试、运行中归档/删除限制、日志与剪贴板身份。业务源码未改。 |
| `npm.cmd run test:package` | 退出 **0**；当前源码合成 tgz **A→B→A** 实际安装、生产构建及明暗浏览器通过，每阶段保留原断言并增加两类模态退出中的真实 Enter、内部初始焦点与最终 B 回焦；普通/中文/含单引号三类完整模板流程、26 个包内规范链接及受保护版本/锁/旧归档检查通过。结果 `protectedFilesUnchanged=true`。这是当前源码合成包回退，不是历史固定包全能力验收。[日志](../.local/keyboard-reopen-closure/output/package.log) |
| `npm.cmd run desktop:build` | 最终退出 **0**；Rust release **14.20s**，EXE/NSIS 均晚于 **12:59:57 +08:00** 重跑开始。两次核对 PID/完整路径均未发现需关闭的本工程桌面实例。首次 EXE 编译成功但 NSIS 固定工具下载报 `protocol: http response missing version`、退出 1；用 curl 下载同版本 NSIS 与插件，核对其 SHA-1 与已安装 Tauri CLI 2.8.4 内置校验值一致，补齐缺失工具缓存后按原命令成功重跑，未改依赖或构建配置。[最终构建](../.local/keyboard-reopen-closure/output/desktop-build.log)、[首次失败](../.local/keyboard-reopen-closure/output/desktop-build-first-failed.log)、[工具校验](../.local/keyboard-reopen-closure/output/nsis-cache-repair.json)、[产物时间与 SHA-256](../.local/keyboard-reopen-closure/output/desktop-artifacts.json) |

正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：**9,097,216 字节 / 2026-10-25 13:00:13 +08:00**，SHA-256 `165583903d1864560f24cd84cc37c383e1f27c93f9624f985c22c074375b3e0e`。正式 [NSIS x64 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：**2,093,324 字节 / 13:00:16 +08:00**，SHA-256 `5850d9dcffff88231198e7336a32714f9bae8271c2ad57ce90ffad1adcc0e407`。产物沿用忽略规则，不提交 target、安装包或临时日志；上述 `.local` 证据只在本机可用，不是 GitHub 公开附件。

本轮浏览器为 Windows x64 无界面 **Chromium 140.0.7339.186**。关键夹具使用 zh-CN、Asia/Singapore、1280×880、正常动画；全量保留明暗、窄窗口、reduced-motion 与 forced-colors 原有设置。入口用 includeHidden 定位以免等待退出期的 ARIA 隐藏解除；实际激活使用真实 Enter，捕获只读观察旧节点/动画，没有 force click、合成 click 或注入修复 CSS/DOM，没有新增截图归档。

未使用 Computer Use，未启动 EXE 做交互验收。**Windows WebView2 原生交互、系统 DPI/原生最小窗口、真实输入法、读屏器、NSIS 安装卸载及签名未验证**；其他浏览器未实测。大 chunk、Node 弃用/颜色、STATIC_VCRUNTIME 和 NSIS bundler-type 既有警告保留。构建通过不代表安装链路或视觉获批。

请查看正式 EXE 的 **所有项目 → 新建项目/打开工作区 → 资源 → 处理配置 → 任务与结果**；保留完整工作台和组件实验室，视觉继续由用户确认。本轮两项范围与交付门禁完成后停止，不扩大改造。

## 2026-10-25 · 共享生命周期边界收尾（此前实际执行）

从 `main / 5e3bac14b328ea74d82c2877d0f950a3f506b835` 接手，实际 fetch 后确认当时 `origin/main` 与复核基线一致；读取总根、工程、core、Lab、模板约定后做增量修复。上一轮共享一致性成果与完整工作台保留。维护源码仍为 **0.4.1 未归档**，Lab/模板产品版本仍为 0.1.0；没有改依赖、锁文件、版本元数据、旧固定归档、真实消费项目或业务存档格式，没有组件发布或打标签。

- **所属 Portal**：core 的呈现作用域按父层当前已接受的 open 传递交互有效性，与退出呈现快照分开。Collapsible/Accordion/Tabs、Dialog/ConfirmDialog/Popover 接入同一归属；Select、Popover、Combobox、菜单、Tooltip 与嵌套模态只撤销所属的临时表面和锁，不全局清空浮层。父级拒绝关闭/收起时保持交互；受控子层收到关闭请求，旧 true 不在父级重新展开时复活。Select 保留关闭态选项注册和显示文字，不能用移除整个 Portal 破坏退出呈现或原生表单重置。普通 keepMounted 节点、草稿、内部更新与 FormData 保留；默认模式继续卸载，应用级跨导航任务契约不变。
- **重开与回焦**：Dialog/ConfirmDialog 共用焦点会话；真实 B 入口打开、退出 30ms 后程序重开 B/换到 A，重新稳定后内部焦点有效，最终仍回真实 B 入口。取消优先、busy/error、减少动态效果、入口移除/禁用/隐藏及外部新焦点保护保留。body 或退出期节点不会覆盖返回身份。
- **包能力门禁**：工程与模板仍使用逐字相同的两份脚本。按各自声明、已有锁与本地安装身份，核对 API、CSS 和 Provider 控制器确认支持；固定 0.3.0/0.4.0 不因加无效 class 通过，未知/不一致保持能力未确认，版本无关规则照常执行。直接只读检查两份真实旧 tgz，均不存在 `.ui-scroll-area` CSS；模板没有借用相邻 0.4.1 源码身份。正常旧页面继续通过。
- **高对比度**：Select 的第三方适配纳入公共 forced-colors 优先级，Viewport 与 TextArea 均为 `scrollbar-width:thin` 和系统颜色，保留真实滚动与键盘选择。

| 本轮最终检查 | 实际结果 |
| --- | --- |
| `npm.cmd run verify` | 退出 **0**；core/Lab 类型、**144/144 Node**、组件与应用构建，26 个包内规范链接通过。[日志](../.local/lifecycle-closure/output/verify-final.log) |
| `node scripts/check-ui.mjs --strict` | 退出 **0**；当前 workspace 确认为支持、未安装模板按固定 0.3.0 正确提示不支持，正常模板没有新能力误报。新增/受影响测试继承 strict/noUncheckedIndexedAccess 的独立 TypeScript 检查退出 **0**，`git diff --check` 通过。 |
| `npm.cmd run test:e2e -- --workers=4` | 最终 **830/830（4.7m）**，退出 **0**，无重试或跳过。保留原 **15** 项共享一致性，新增 **23** 项真实输入/键盘生命周期回归；已有选择、Tabs、弹层、Toast 与完整工作台回归继续执行。[日志](../.local/lifecycle-closure/output/e2e-final.log) |
| 完整工作台浏览器链路 | 全量包含原 **14** 项工作台专项：明暗资源→配置→任务→JSON/Markdown 结果、跨页/跨项目推进、存档保护、失败重试、运行中归档/删除限制、日志和剪贴板身份，均通过。业务源码未改。 |
| `npm.cmd run test:package` | 最终退出 **0**；当前源码两个隔离合成 tgz **A→B→A** 的实际安装、生产构建、明暗浏览器及普通/中文/含单引号名称三类完整模板流程通过。每阶段增加所属 Select、Dialog/ConfirmDialog 快速重开、内部焦点和真实入口回焦；26 个包内规范链接、版本/锁/旧归档保护通过。这是当前源码合成包回退，未宣称重新验收历史固定包全能力。[日志](../.local/lifecycle-closure/output/package-final-source.log) |
| `npm.cmd run desktop:build` | 退出 **0**；Rust release **17.07s**，本轮集中构建一次，正式 EXE 与 x64 NSIS 均晚于 **11:59:12 +08:00** 构建开始时间。核对 PID/路径未发现需关闭的本工程桌面实例。[日志](../.local/lifecycle-closure/output/desktop-build.log)、[时间与 SHA-256](../.local/lifecycle-closure/output/desktop-artifacts.json) |

正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：**9,097,216 字节 / 2026-10-25 11:59:36 +08:00**，SHA-256 `df0da324275b86a52be67b50346a6842a93b7ffec8db87d444e4536947418299`。正式 [NSIS x64 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：**2,093,741 字节 / 11:59:39 +08:00**，SHA-256 `0f5b04122c7b2d1377eb0a7b49fc25aed6502cc77b830be5faaefa9cb65dc7a1`。产物沿用忽略规则，没有强制提交 target 或安装包。

浏览器为本机 Windows x64 无界面 **Chromium 140.0.7339.186**。关键专项为 zh-CN、Asia/Singapore、1 倍像素比、1280×880、正常动画；保留全量既有明暗/960×680、减少动态效果与高对比度回归。[环境实测](../.local/lifecycle-closure/output/browser-environment.json)。只读 DOM/动画观察配合真实键盘输入、方向键、Enter 和自然点击；没有临时注入修复 CSS/DOM 后宣称通过。本轮没有新增截图归档，上一轮画面仍只代表当时源码和视觉草案。

开发过程保留事实：修复前选跑的 7 项均复现失败；全量首轮为 827/829，发现本轮过度拦截 Select 关闭态 form.reset、迁移焦点归属时遗漏 Tabs 的 Combobox Portal，已在共享层修正，保留两条原断言并补充隐藏保留字段 reset。相关 64 项定向通过后固定生产源码，得到上述最终 830/830。Popover 的既有清理改为只操作仍 open 的面板，随后严格等待真实退出，避免已接受关闭的动画节点被再次点击；单次自然点击、外部焦点与动作次数断言未改。隔离包首轮在新增夹具 Window 类型声明处失败，补齐正式声明，并修正测试的 Playwright contextOptions 类型后完整重跑通过；没有放宽业务断言、增加重试或跳过检查。原始日志和首轮 trace 保留在忽略的 `.local/lifecycle-closure/`，不是 GitHub 可访问证据。

本轮没有使用 Computer Use，也没有启动 EXE 做交互验收。**Windows WebView2 原生交互、系统 DPI/原生最小窗口、真实输入法、读屏器、NSIS 安装卸载及签名未验证**；其他浏览器未实测。Vite 大 chunk、Node 弃用/颜色、STATIC_VCRUNTIME 和 NSIS bundler-type 既有警告保留，不据此宣称安装/更新链路通过。视觉继续待用户确认。

请查看正式 EXE 的 **所有项目 → 新建项目/打开工作区 → 资源 → 处理配置 → 任务与结果**；共享组合位于“组件实验室 → 提示与浮层 / 排列与分组”，没有另建精简演示工作台。

## 2026-10-24 · 共享基础能力一致性修复（此前实际执行）

执行总根的共享一致性要求，维护源码保持 **0.4.1 未归档**。公共实现与接入关系见 [架构映射](ARCHITECTURE.md)，参数与生命周期见 [公共 API](../packages/core/docs/API.md)。没有修改既有组件归档、真实消费项目、业务存档格式或完整工作台流程。

- **键盘与边界**：图鉴定位页面拥有的具名锚点，不再改 LogView 的 tabIndex；App 返回项目使用 Button.ref，展厅名称返回使用 ItemIdentity.buttonRef，外壳定位使用 AppShell.navigationRef。普通和图鉴导航后的日志 region 均保有 Tab/Shift+Tab 阅读入口，跟随/暂停与返回检索有效。移除活动页面针对私有 Toolbar/Field/SettingRow/Stack/主区的样式覆盖；排列由页面容器负责，密度/分隔/折行和滚动留白使用明确公共能力。
- **组合与滚动**：TextArea 同时保有字段边框、焦点光晕、背景和滚动条过渡；TextField/NumberField 的共同状态继续一致。长 Select 原生 viewport 纳入既有 scroll-area 控制器和皮肤，旧隐藏滚动条例外消除，上下按钮、选择、键盘、Portal 和焦点保留。没有新增 500ms 定时实现；各区域最后一次真实滚动后 500ms 开始 160ms 淡出，嵌套只更新实际滚动节点，ThemeProvider 单独即可启用页面标记。
- **退出呈现**：Dialog/ConfirmDialog 共用最后一次打开输入的呈现保留，实际退出后释放引用；覆盖项目详情、项目删除/归档、资源删除/编辑及展厅确认。关闭可同步清空业务选择，退出期不露出空目标/零数量；inert 与统一动作门禁阻止旧操作。打开时仍实时更新，快速重开使用新目标，业务回调不延迟。此机制不冻结后代自己的 state/effect/context/异步状态，调用方继续拥有目标身份及迟到响应的作废责任。
- **折叠与发现机制**：活动应用 27 处原生折叠迁到公共 Collapsible；代码与实验控制采用 keepMounted，保留局部草稿、字段参与和运行状态，真正离页仍按原契约清理。高级参数原有关闭卸载契约保留。TSX/CSS 门禁增加原生折叠、私有样式、可追踪 DOM 修改及简单 overflow 类漏标发现，模板使用同一规则；成功文案仅描述有限扫描结果。动态 class/复杂布局、任意语义及视觉判断仍需审查与渲染验证。

### 本轮实际检查

| 检查 | 实际结果 |
| --- | --- |
| `npm.cmd run verify` | 退出 0：类型检查、**140/140 Node**、组件和 UI Lab 构建、26 个包内规范链接。 |
| `node scripts/check-ui.mjs --strict` | 退出 0；新增回归和受影响测试的严格 TypeScript 检查通过；`git diff --check` 通过。 |
| `npm.cmd run test:e2e -- --workers=4` | 最终 **807/807（5.6m）**，退出 0，无自动重试或跳过。包括真实动画 DOM/帧采样、普通/图鉴日志入口、字段状态组合、保留/卸载折叠、嵌套滚动及完整资源处理/配置保护/跨导航任务/批次重试/日志阅读。修正新测试的 Playwright contextOptions 类型位置后，专项另为 **15/15（12.0s）**。 |
| `npm.cmd run test:package` | 最终退出 0；当前源码两个隔离合成 tgz 实际安装 → 升级 → 回退，各阶段明暗检查包含本轮新参数、正式 ref、字段/滚动与退出目标；保留全部旧能力和普通/中文/单引号名称三类完整模板流程。版本、锁文件、旧归档保护检查通过；没有正式组件发布或真实项目升级。 |
| 真实画面 | Windows 无界面 **Chromium 140.0.7339.186**，zh-CN、Asia/Singapore、1 倍像素比、正常动画；1280×880 / 960×680。保留 [8 张明暗画面及环境记录](../preview/shared-consistency-20261024/index.html)，无页面/控制台错误或主区横向溢出；另查看明暗窄窗口的设置与参数组合 4 张临时画面。减少动态效果、高对比度及实际 scroll owner 由自动化专项检查。 |
| `npm.cmd run desktop:build` | 退出 **0**；Rust release **27.11s**，正式 EXE 和 x64 NSIS 均晚于本次 22:56:41 +08:00 构建开始时间。核对前未发现需解除占用的本工程桌面实例；没有操作桌面窗口。 |

正式本机产物：`apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe`，**9,096,192 字节 / 2026-10-24 22:57:03 +08:00**，SHA-256 `3eabe3bdddee0b17a1327c15c3e5b097198f2a35b5fb01b6bd2c544cbaa96b65`。NSIS：`apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe`，**2,096,510 字节 / 22:57:17 +08:00**，SHA-256 `2e6cbbb2269bebc80d10a5b4a725b9da75bc5dc690ac04ab28caee2102e52042`。这些是本轮本机构建产物，未强制提交忽略目录；摘要同时保存在上述公开画面环境记录中。

开发检查中先定位并修正了折叠迁移增加高度后吸顶栏遮挡拖动点的问题，改用公共滚动留白；长 Select 的 End 检查等待实际异步焦点后再 Enter。第一次全量为 804/807，三个路径实验失败的 trace 明确记录了本轮编辑引发的 Vite HMR 页面重置，随后固定源码完整重跑为上述 807/807。首次包消费因新增第二个 Collapsible，使原全局单节点选择器歧义；改为原目标的具名 group 后继续保留全部断言。没有放宽业务期望、提高重试次数或跳过检查。本地原始日志/首轮 trace 在忽略的 `.local/shared-consistency/`，不是 GitHub 可访问证据。

本轮没有使用 Computer Use 或启动 EXE 做交互检查；**Windows WebView2、系统 DPI、真实输入法、读屏器、NSIS 安装卸载与签名未验证**，其他浏览器未实测。构建保留大 chunk、STATIC_VCRUNTIME 弃用及 NSIS bundler-type 注入警告，均未阻断产物生成；不据此宣称安装/更新链路通过。截图与自动化不代表视觉获批。

查看正式 EXE 的 **所有项目 → 项目详情/新建项目 → 资源 → 处理配置 → 任务与结果**；核对关闭期间内容、文本字段、日志阅读和跨页执行。图鉴入口为 **界面模板 → 全组件图鉴 → LogView → 查看示例 → 返回全组件图鉴**；折叠与长列表可在组件实验室继续交叉检查。

## 2026-10-24 · 共享滚动区、标签页、折叠与分栏精修（此前实际执行）

把原 AppShell 专属滚动计时迁为 core 的统一控制器与 `ui-scroll-area` 皮肤，覆盖树、日志、分栏、弹窗、通知、代码、输入、浮层、菜单和独立文档；Lab 六个现有局部滚动容器复用公开 CSS 标记，不复制计时或皮肤。各区独立 160ms 淡入/500ms 后淡出，嵌套仅处理实际滚动目标，绑定引用计数与活动区域卸载清理共用一套逻辑；保留原生 overflow、焦点、编辑与 LogView 阅读。Select 的 Radix 隐藏滚动条和上下按钮保留特例。没有新增公共运行时导出、组件发布或消费项目升级，源码仍为 0.4.1 未归档。

共享 Tabs 去掉灰色选中块，使用透明文字/细底线和明确键盘焦点；Collapsible/Accordion 保留全宽点击但去掉整行灰色 hover/pressed。ResizablePanels 使用透明拖动槽、短双线把手与两侧留白，尺寸仍按真实槽宽测量，保留比例、拖动、键盘和稳定子树。修正适用于所有使用这些共享组件的页面。

- `npm.cmd run verify` 退出 **0**，类型、**137/137 Node**、core/Lab 构建和 26 个包内规范链接通过；严格复用检查、新测试 TypeScript 与 diff 检查通过。[verify](../.local/shared-components-polish/output/verify.log)、[复用检查](../.local/shared-components-polish/output/ui-strict.log)。
- 完整 E2E **792/792（5.0m）**，退出 **0**，无重试/跳过；含新共享滚动 5 项和导航外观 4 项，保留原有行为回归。分栏旧测试改为核对扩大后的命中槽下限，仍校验总宽/比例；页面滚动 owner 观测仅去掉新增行为类，仍要求唯一滚动 owner。[完整日志](../.local/shared-components-polish/output/e2e.log)。开发定向滚动 **19/19**、受影响浮层/树/日志等 **189/189**、导航 **44/44**、分栏/资源 **58/58** 均通过。
- 最终实际展厅明暗 × 1280/960 检查资源树活动/停止、Tabs/焦点、折叠 hover、分栏拖动保留备注，另查两主题项目详情；无页面/控制台错误或整页溢出。树实际普通/悬停灰度为 RGB 193/153，660ms 后隐藏；详情关闭无额外根槽。[最终画面与检查](../.local/shared-components-polish/final-visual/checks.json)。
- `npm.cmd run desktop:build` 退出 **0**，Rust release **24.56s**；正式 EXE **9,095,680 字节 / 20:59:19 +08:00**，NSIS x64 **2,094,533 字节 / 20:59:23 +08:00**，均晚于本次构建开始时间。[构建](../.local/shared-components-polish/output/desktop-build.log)、[产物时间与 SHA-256](../.local/shared-components-polish/output/desktop-artifacts.json)、[正式 EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)。

未使用 Computer Use 或操作 EXE；Windows WebView2、系统 DPI、真实输入法、读屏器、安装卸载及签名未验证。请查看“界面模板 → 参数与设置 / 资源浏览”，并在组件实验室或工作台复核同一组件效果；视觉仍待用户确认。

## 2026-10-24 · 滚动条继续调浅并统一交互态（此前实际执行）

主内容区滚动条改为浅色 `#c1c1c1` / 深色 `#999999`。实际 PNG 发现 Chromium 会把标准颜色在悬停/按下/拖动时由 193 压至约 142；现通过原生 thumb 皮肤与注册颜色变量统一这些状态，保留 160ms 淡入淡出、500ms 延迟、原生拖动和稳定滚动槽。非 WebKit 与系统高对比保留相应兜底。

- 滚动条 **10/10（12.6s）**、页面/弹窗滚动 **4/4（18.7s）**、新回归严格 TypeScript、复用严格检查与 diff 检查通过。两主题普通/悬停/按下/拖动的真实像素分别恒为 RGB 193 / 153，无产品 CSS 注入。[滚动专项](../.local/scrollbar-lighten/output/scrollbar-test.log)、[页面滚动](../.local/scrollbar-lighten/output/page-scroll.log)、[实际像素](../.local/scrollbar-lighten/output/native-pixels.json)。
- core 构建及 26 个包内规范链接通过；`npm.cmd run desktop:build` 退出 **0**，Rust release **28.63s**。正式 EXE **9,095,168 字节 / 20:25:03 +08:00**，NSIS **2,092,803 字节 / 20:25:10 +08:00**，均晚于本次构建开始时间。[core 构建](../.local/scrollbar-lighten/output/core-build.log)、[桌面构建](../.local/scrollbar-lighten/output/desktop-build.log)、[产物时间与 SHA-256](../.local/scrollbar-lighten/output/desktop-artifacts.json)。

仅修改主内容区滚动条皮肤与颜色，未扩展局部滚动区或变更公共 props；没有组件发布或版本升级。未使用 Computer Use，Windows 原生交互和安装未验证。请查看正式 EXE“组件实验室”右侧主滚动条，包括悬停与拖动。

## 2026-10-24 · 中文字形回退与灰色滚动条淡入淡出（此前实际执行）

用户澄清问题为“继”和“续”两个汉字的字面高低差。逐字 CDP 证实原来均为微软雅黑；本机安装的是 `Noto Sans SC`，原字体栈仅写 `Noto Sans CJK SC` 而未命中。现在兼容两个实际家族名，保留西文与系统兜底；150% 下两字顶缘一致，字面中心差由原图约 1.5 物理像素降至约 0.5。保留汉字自然结构和原生输入编辑、选区，撤除上一轮 Button 整体上移 1px 的过补偿。另修正原生输入与 Select 的单行行盒，使同文案基线一致，TextArea 保留 22px 阅读行距。

AppShell 原生滚动条采用浅色 `#909090` / 深色 `#808080`，160ms 淡入；最后一次滚动后 500ms 开始 160ms 淡出，继续滚动可反向恢复。原生拖动、滚轮、键盘和稳定滚动槽保留；减少动态效果即时切换，高对比使用系统样式。实际原生 thumb 截图像素已确认灰色和透明度中间帧。

- `npm.cmd run verify` 退出 **0**，**137/137 Node**、core/Lab 类型与构建、26 个包内规范链接通过；撤除旧 Button 偏移后又执行最终 core 构建、正式桌面构建和按钮/字段专项。[verify](../.local/field-scroll-polish/output/verify-final.log)、[最终 core 构建](../.local/field-scroll-polish/output/core-build-final.log)。
- 全量 E2E 首次 **778/780**。两主题右键菜单的 End→Enter 用例未等待 Radix 延迟焦点调度，实际激活“查看详情”；补充菜单可见、首项焦点与 End 后删除项真实焦点断言，保留删除/选择/回焦等原期望与产品逻辑。最终按钮、字段、项目右键专项 **35/35（22.8s）**；其中包括两处失败及新增真实字体回退检查，字段独立最终 **7/7（9.2s）**，无跳过或自动重试。[全量首次日志](../.local/field-scroll-polish/output/e2e-final.log)、[最终专项](../.local/field-scroll-polish/output/final-focused.log)、[字体与字段专项](../.local/field-scroll-polish/fields/font-and-alignment-final.log)。
- 滚动条专项 **8/8**；初始受影响输入/选择/数字/路径与工作台组合 **268/268**。新回归严格 TypeScript、复用严格检查、`git diff --check` 通过。[滚动专项](../.local/field-scroll-polish/output/scrollbar-test.log)、[受影响组合](../.local/field-scroll-polish/output/e2e.log)。
- 最终实际应用明暗 **14 张临时 PNG**，含列表、详情、设置、1280×880 / 960×680 资源弹窗和字段裁图，无页面/控制台错误或横向溢出。最终字体和 Button 偏移取消另有 A/B 与平台字体实测；用户视觉判断仍待确认。[实际页面](../.local/field-scroll-polish/visual-final/visual-check.json)、[两字墨迹](../.local/field-scroll-polish/visual-final/pair-glyph-pixels.json)、[按钮位置](../.local/field-scroll-polish/fields/button-offset.json)、[原生滚动条像素](../.local/field-scroll-polish/visual-final/scrollbar-native-pixels.json)。
- 最终 `npm.cmd run desktop:build` 退出 **0**，Rust release **41.97s**，正式 EXE **9,094,656 字节 / 19:49:01 +08:00**，NSIS x64 **2,093,730 字节 / 19:49:05 +08:00**，均晚于最终构建开始时间。前一次构建在用户澄清字形含义之前，最终交付仅以此产物为准。[最终构建](../.local/field-scroll-polish/output/desktop-final.log)、[时间与 SHA-256](../.local/field-scroll-polish/output/desktop-final-artifacts.json)、[正式 EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)。构建前核对路径后关闭了本工程正式 EXE 实例，未终止其他工程或无关进程。

没有使用 Computer Use 或启动 EXE 验证；Windows WebView2、系统 DPI、真实输入法、读屏器、安装卸载及签名未验证。字体为本机已有系统字体，未打包或安装新字体；未安装 Noto 的设备继续按系统兜底，不承诺不同汉字外轮廓完全等高。源码仍为 0.4.1 未归档，无组件发布、标签或消费项目升级。请查看正式 EXE 的“组件实验室 → 按钮”的“继续”与主内容区滚动条。

## 2026-10-24 · 按钮文字、资源弹窗退出与滚动条（此前实际执行）

按用户截图修补：共享 Button 标签上移 1px，保留图标、尺寸、行高、截断和加载占位；资源弹窗将开关与草稿分开，取消/关闭/Escape 退出期间保留表单和编辑标题，重开重新初始化；最后一层模态退出时保留 Toast 容器，避免提前搬离造成高度收缩。AppShell 主内容区原生滚动条平时透明，滚动显示，最后一次滚动后 500ms 隐藏，保留稳定滚动槽、滚轮、键盘与拖动；高对比度模式使用系统滚动条。源码保持 0.4.1 未归档，无组件发布或消费项目升级。

- `npm.cmd run verify` 退出 **0**：类型、**137/137 Node**、组件与应用构建、26 个包内规范链接通过。[最终日志](../.local/button-dialog-scroll/output/verify-final.log)。首次为 136/137，发现既有 TESTING 链接指向未随包提供的源码验证记录；修正说明后完整重跑通过。
- `node scripts/check-ui.mjs --strict` 与两份新回归的严格 TypeScript 均退出 **0**；`git diff --check` 通过。[复用检查](../.local/button-dialog-scroll/output/ui-strict.log)、[测试类型检查](../.local/button-dialog-scroll/output/tests-typecheck.log)。
- 完整 E2E **771/771（7.3m）**，退出 **0**，无重试或跳过。新增 16 项真实动画逐帧回归与 5 项原生滚动条回归，覆盖明暗/两窗口、取消各入口、编辑/保存/重开、通知与表单稳定、500ms 续时、透明后的原生拖动、键盘、嵌套隔离和高对比度。[完整日志](../.local/button-dialog-scroll/output/e2e.log)。保存产生新成功通知时允许相应高度增长，取消仍严格保持外框尺寸。
- 隔离 Chromium 以 1.5 倍像素比检查明暗的列表、详情、设置、混排按钮及 1280×880 / 960×680 资源弹窗，12 张临时 PNG；无页面/控制台错误或横向溢出，文字未裁、图标中心不变。[检查记录](../.local/button-dialog-scroll/analysis/visual-check.json)。
- `npm.cmd run desktop:build` 退出 **0**，Rust release **14m 28s**，正式 EXE 与 NSIS x64 均已更新且晚于本次构建开始时间。编译期间有机械盘读取等待，保留同一次构建完成，未重启或改构建配置。EXE 为 **9,094,656 字节 / 19:14:58 +08:00**，NSIS 为 **2,092,577 字节 / 19:15:02 +08:00**。[构建日志](../.local/button-dialog-scroll/output/desktop-build.log)、[产物时间与 SHA-256](../.local/button-dialog-scroll/output/desktop-artifacts.json)、[正式 EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)、[安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)。

没有使用 Computer Use 或操作 EXE；Windows WebView2 原生交互、系统 DPI、中文输入法、读屏器、安装卸载和签名未验证。浏览器截图仍待用户判断，不表示视觉批准；Vite 大 chunk 与既有工具链警告保留。请查看正式 EXE 的“当前项目 → 资源 → 添加资源”和“组件实验室”。

## 2026-10-24 · 项目资源处理工作台整合（此前实际执行）

从 `main / 2f8f3ad2ba37c364661255e99d74f27bff6bafc2` 开始，实际 fetch 后与 origin/main 同步。按最新完整工作台要求改造 Lab 应用层；总根历史 Prompt、已有 `.ui-history`、固定归档和消费项目原样保留。core/workspace/uiVersion/Lab 精确依赖仍为 **0.4.1（未归档）**，Lab/模板产品版本仍为 0.1.0，没有组件发布、标签、依赖升级或真实消费项目变更。

查看 **正式 EXE → 所有项目 → 新建项目/项目详情中的打开工作区 → 资源 → 处理配置 → 任务与结果**。项目使用原唯一集合，资源/备注和成功配置使用受保护的 `mono-workbench-v1`。处理读取本次文本/元数据快照，校验 JSON、整理空白、按实际并发生成 JSON/Markdown 清单；格式、前缀和摘要均影响输出。跨页面和项目继续执行；普通导航保留草稿，运行与重试沿用各自快照。任务、日志和结果只在本次应用会话保留，重开不伪装恢复运行；逻辑路径不读取磁盘。旧展厅与实验室继续作为隔离开发工具。

已修复确认的备注串项、无更改重复保存、切页丢项目/配置/任务、动态日期写死、同一成功重复播报、空选择工具行和无效批量动作。新增保护涵盖保存期间编辑、失败重试、取消/重试迟到响应、旧结果不受新草稿污染、运行中项目禁止删除/归档、跨存储删除失败保留资源、恢复后不清理已恢复项目、精确项目保存键，以及复制 A→B→A 的旧 pending 不复现。旧项目表格、详情/菜单回焦、组件契约和原实验室卸载清理保持回归。

| 本轮实际检查 | 结果与证据 |
| --- | --- |
| `npm.cmd run verify` | 最终退出 **0**；core/Lab 类型、**137/137 Node**（新增工作区模型 **21**）、组件和 Vite 构建、26 个包内规范链接通过。[最终日志](../.local/integrated-workbench/output/verify-final-stable.log) |
| `node scripts/check-ui.mjs --strict` | 退出 **0**，没有平行控件、深层导入或公共控件皮肤覆盖。[日志](../.local/integrated-workbench/output/strict-final.log) |
| 工作台连续流程专项 | 新增 **14** 项完整应用回归，覆盖两主题输入到解析输出、跨项目实际推进、备注/成功配置重开、真实失败/旧快照重试/新运行、取消、存储保护、删除失败、旧批次与归档限制、500 条日志、过滤/阅读、剪贴板真实 Promise 与迟到身份、小窗口焦点。最终完整 E2E 包含这 14 项。 |
| `npm.cmd run test:e2e -- --workers=4` | 最终完整 **750/750（4.9m）**，退出 **0**，零重试、零跳过。前一完整运行 **749/749（4.2m）** 后补充重试限制及更严格的选择清空断言，再在最终源码完整复跑。[最终日志](../.local/integrated-workbench/output/e2e-final-stable.log) |
| 新回归严格 TypeScript | 临时配置继承工程 strict/noUncheckedIndexedAccess，检查 integrated-workbench/showcase 两份回归，退出 **0**；配置在 `.local/integrated-workbench/tsconfig-e2e.json`。 |
| 实际连续流程与画面 | 隔离 Chromium、Asia/Singapore；每主题同一“秋季素材清单”贯穿列表、两份输入/不同备注、配置、运行、跨项目返回与完成结果，实际复制并读回完整输出。**14 张 PNG**：两主题五阶段 + 两主题 960×680 结果 + 两张业务弹窗；明暗资源/配置/任务均检查 960×680，无页面/控制台错误或整页横向溢出。[截图入口](../preview/integrated-workbench-20261024/index.html)、[采集记录](../.local/integrated-workbench/output/screenshots.json) |
| 文档、版本与保留材料 | 四份入口/业务文档的 **40** 个本地链接、14 张图尺寸与预览引用、`git diff --check` 通过；六份 0.2.0/0.3.0/0.4.0 固定归档/元数据 SHA-256 与开工相同。版本关系未改。[一次性核对脚本](../.local/integrated-workbench/scripts/check-delivery.mjs) |
| Windows 正式构建 | 最终 `npm.cmd run desktop:build` 退出 **0**；Rust release **35.16s**，正式路径 EXE 与 NSIS x64 均晚于最终构建开始时间。首个构建后复核补充删除/重试身份保护，因此重新正式构建，以最终产物为准。构建前未发现本工程桌面进程，无需终止。[最终日志](../.local/integrated-workbench/output/desktop-build-final.log)、[产物时间与摘要](../.local/integrated-workbench/output/desktop-artifacts-final.json) |

- [正式 EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：9,094,656 字节，**2026-10-24 17:44:39 +08:00**，SHA-256 `7ee3618cb180abfde42750793519408b0a343c471c10a38ccce5c276a319b049`。
- [NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：2,092,580 字节，**2026-10-24 17:44:42 +08:00**，SHA-256 `54af7ecb68f292634ad8d44e19a19ebeee6d31d6e48ab783153a39f0d66f50de`。

开发定向检查实际发现并修复了复制回切复现旧 pending、活动项目删除原因被详情遮挡等问题；旧创建用例在按钮文案切换期间有 4 项失败，文案稳定后 current-ui **20/20** 通过。旧需求相关入口/创建返回/零选择断言按新行为调整，选择清空同时核验真实复选框归零，没有删除有效组件断言、跳过测试或增加重试。截图首轮浅色完成后测试宿主退出导致深色连接失败，最终以独立 Vite 会话重新完整采集成功。

没有启动或操作 EXE，没有使用 Computer Use。**Windows WebView2 原生交互、DPI、读屏器、真实中文输入法、安装卸载和签名未验证**；浏览器截图和正式构建不表示视觉批准。保留 Vite 大 chunk、STATIC_VCRUNTIME、__TAURI_BUNDLE_TYPE 及 Node/Playwright 既有警告，未为消除警告升级工具链。本轮未执行组件包发布/历史升级消费。最终源码提交与推送 SHA 见 Git 与交付消息；完成后等待用户看整体效果及后续源码复核。

## 2026-10-24 · 组件展厅：四个交互场景与全组件图鉴（此前实际执行）

从 `main / 8f3b432f37c0726f4e5cfac97dc8ee3b1d9ec931` 开始，实际 fetch 后与 origin/main 同步。保留已有总根 Prompt 与 `packages/core/.ui-history/`，不纳入本轮提交；只修改本工程 Lab 组合、回归、入口文档与本轮截图。维护源码/core/uiVersion/Lab 精确依赖保持 **0.4.1（未归档）**，Lab/模板产品版本保持 0.1.0；固定 0.2.0/0.3.0/0.4.0 的六份 tgz/元数据摘要不变，没有执行 ui:release、升级依赖、打标签、发布或操作真实消费项目。

查看 **正式 EXE → 界面模板 → 项目工作台 / 参数与设置 / 资源浏览 / 任务与日志 / 全组件图鉴**，或在原项目页、实验室点击“查看全部组件效果”。启动仍默认原“所有项目”。项目场景有 28 条稳定内存记录与真实分页；参数保存快照、模拟路径、任务执行与剪贴板分别持有操作身份。重置/切换/离开只清理当前场景的内存、计时器与通知，不写项目/偏好存档，也不撤回其他页面通知。原 ProjectList 仅提取到应用层模块，App 兼容导出保留，没有 App→Showcase→App 循环。

图鉴类型化清单与实际公开入口核对：**65 个运行时导出 = 58 个可视组件、布局原语与页面模式 + 7 个支撑 API**，无遗漏、额外项或重复。58 项均有真实可达实例或实际浮层入口；支持中英文检索、分组、精确挂载后聚焦及返回时保留检索。原八类实验室保持单分类挂载、普通切换回顶与清理规则。布局与原三张 PatternCard 展示真实组件，结构缩略图仍明确不作截图。

| 本轮实际检查 | 结果与证据 |
| --- | --- |
| `npm.cmd run verify` | 最终退出 **0**；core/Lab 类型、**116/116 Node**、组件与 Vite 构建、26 个包内规范链接通过。[最终日志](../.local/component-showcase/output/verify-final.log) |
| `node scripts/check-ui.mjs --strict` | 退出 **0**；没有另写公共控件、深层导入或控件皮肤覆盖。[日志](../.local/component-showcase/output/strict-final.log) |
| 新场景与图鉴专项 | 新增 **25 项**用户流程回归；项目 5、参数 5、资源 4、图鉴 4、导航/隔离/任务 7。图鉴另与旧 lab-categories 合跑 **12/12**。修正下述回退问题后，旧 current-ui / project-context-menu / project-pagination 与新导航任务合跑 **51/51**，退出 **0**。[定向日志](../.local/component-showcase/output/focus-fix.log) |
| `npm.cmd run test:e2e -- --workers=4` | 最终完整 **736/736（4.0m）**，退出 **0**，零重试、零跳过；保留原有回归与本轮 25 项新流程。[最终日志](../.local/component-showcase/output/e2e-final.log) |
| 新回归严格 TypeScript | 退出 **0**；临时配置继承工程 strict/noUncheckedIndexedAccess，从公共 core 源码检查五份 showcase 回归。[日志](../.local/component-showcase/output/showcase-tests-typecheck.log) |
| 画面与预览 | 真实完整应用的明暗 1280×880 共 **10 张页面 + 2 张浮层**；逐张查看。两主题五页各检查 960×680，共 20 组布局，无页面/控制台错误或整页横向溢出；12 张 PNG 尺寸与本地预览加载通过。[截图入口](../preview/component-showcase-20261024/index.html)、[采集](../.local/component-showcase/output/screenshots.json)、[覆盖与预览检查](../.local/component-showcase/output/coverage-preview-check.json) |
| Windows 正式构建 | 最终 `npm.cmd run desktop:build` 退出 **0**；Rust release **15.22s**，正式路径 EXE 与 NSIS x64 均晚于最终构建开始时间。初次构建后修正项目页动作顺序，因此重新正式构建，以此次为交付结果。构建前未发现本工程桌面实例，无需终止进程。[日志](../.local/component-showcase/output/desktop-build.log)、[时间与摘要](../.local/component-showcase/output/desktop-artifacts.json) |

首轮完整 E2E 实际 **726/736**，退出 1：新入口排在“新建项目”前，导致原删除目标消失后公共焦点回退选中新增入口，影响两主题的 10 项原项目用例。仅将“新建项目”保持为原第一操作，新展厅入口紧随其后；未修改共享回退逻辑、旧断言或增加重试。定向 51/51 通过后再完整复跑，首次日志和 trace 保留在 [首次日志](../.local/component-showcase/output/e2e-first.log)、[首次输出](../.local/component-showcase/e2e-first-results/)。另在开发复核中修正新项目场景关闭详情重挂表格的问题：稳定 SplitView 与表格实例，关闭回焦记录或搜索；新增真实 DOM/勾选/键盘回归。首屏调整只处理场景 Toolbar 排列与默认可选列，1280×880 分页实际在首屏内。

- [正式 EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：9,084,928 字节，**2026-10-24 16:28:33 +08:00**，SHA-256 `f6b539af15e86fdce4409b009d24e16b9eae2cdc6e626fc2242c77858abc1a87`。
- [NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：2,081,560 字节，**2026-10-24 16:28:36 +08:00**，SHA-256 `5c9f3d9931bbcce844d5b53888972a02753192e8752c0e19749d727fe23920f2`。

没有启动或操作 EXE，没有使用 Computer Use；**Windows WebView2 交互、DPI、读屏器、真实中文输入法、安装卸载和签名均未验证**。浏览器路径/clipboard Promise 只证明隔离浏览器行为，截图与构建不表示用户视觉批准。保留 Vite 大 chunk、STATIC_VCRUNTIME 与 __TAURI_BUNDLE_TYPE 警告，未为消除警告升级工具链。本轮纯 Lab 组合，未重跑无关的包发布/历史升级消费。源码提交与推送结果见最终交付 SHA；本轮完成后等待用户看效果及源码复核。

## 2026-10-24 · 0.4.1 维护源码：TaskList 整批替换焦点回退（此前实际执行）

从 `main / 79ce836` 开始，fetch 后与 origin/main 同步。只修补 TaskList 的一个回退分支：更新前焦点属于旧任务按钮或行容器，旧顺序中没有任务存续、但新列表非空时，回到第一条新任务；新列表为空时继续使用命名空态。原有后继/前驱优先级、焦点归属和提交期间外部新焦点保护保留，无新公共接口或动作回调。没有改动任务执行、日志或 Lab 固定任务 ID 模型。

core/workspace/uiVersion/Lab 精确 core 依赖与锁文件同步至 **0.4.1（未归档）**，Lab/模板产品版本仍为 0.1.0。API、CHANGELOG、接手入口和“版本与交接”区分维护源码与固定 0.4.0。没有执行 ui:release、组件发布、打标签或升级真实消费项目；创建应用需显式选择已有归档。已有根目录 Prompt 与 packages/core/.ui-history 保留，不纳入本次提交。

| 本轮实际检查 | 结果与证据 |
| --- | --- |
| 修补前复现 | 新增整批替换回归失败：第一条新任务未获焦；外部输入框对照通过。失败日志和 trace 保留在 [本地输出](../.local/task-list-focus/output/regression-before.log)。 |
| TaskList 与 Lab 组合 | **34/34**，包含 TaskList **22/22**（新增按钮/行容器整批替换与外部输入框对照）和 Lab **12/12**；旧行删除、空态、外部提交焦点与取消/重试/日志行为保留。[日志](../.local/task-list-focus/output/task-list-lab.log) |
| 明暗实际应用 | `current-ui.spec.ts` **20/20**，覆盖列表、详情、设置、弹窗及焦点行为；使用隔离浏览器数据。[日志](../.local/task-list-focus/output/current-ui.log) |
| verify / strict | 两者退出 **0**；core/Lab 类型检查、**116/116 Node**、组件与 Vite 构建、**26** 包内规范链接通过。[verify](../.local/task-list-focus/output/verify.log)、[strict](../.local/task-list-focus/output/ui-strict.log) |
| 夹具与回归严格类型 | 退出 **0**。额外检查首轮暴露原有状态映射数组的 tuple 推断问题，仅补 `as const`，未改断言或运行行为。[最终日志](../.local/task-list-focus/output/fixture-typecheck-final.log) |
| 版本、文档与 diff | 维护版本关系一致；**7** 份维护文档的 **62** 个本地链接目标存在，六个旧归档摘要一致；`git diff --check` 通过。[检查](../.local/task-list-focus/output/final-check.log) |
| Windows 正式构建 | `npm.cmd run desktop:build` 退出 **0**，Rust release **20.67s**，正式路径 EXE 与 NSIS x64 均晚于本轮开始更新时间。构建前未发现工程桌面实例，无需终止进程。[日志](../.local/task-list-focus/output/desktop-build.log)、[时间与摘要](../.local/task-list-focus/output/desktop-artifacts.json) |

- [正式 EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：9,070,592 字节，2026-10-24 14:50:17 +08:00，SHA-256 `6b9a17782d680a5cb92f1740965fce75e12d7101cc9f46af6b0b4f75ff9406b3`。
- [NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：2,068,277 字节，2026-10-24 14:50:20 +08:00，SHA-256 `8f9999fbf23fc3b8210ccc206635db68d3593341ec9274636ffb7c15c6a04155`。

0.2.0/0.3.0/0.4.0 的 tgz 与元数据共六个文件，构建后与本轮开工 SHA-256 均一致；正式 0.4.0 不包含本次修补。未重跑完整 E2E 或真实包消费/历史升级，未启动 EXE、使用 Computer Use 或执行原生 WebView2/读屏器/DPI/安装卸载验收。保留既有 Vite 大 chunk、STATIC_VCRUNTIME 和 __TAURI_BUNDLE_TYPE 警告，未升级依赖。

用户查看 **组件实验室 → 状态与反馈 → 模拟批处理任务与日志** 及 **版本与交接**；整批换 ID 边界通过公开 TaskList 夹具验证，当前 Lab 三个固定 ID 不会触发该场景。本次为局部维护，不开展组件扩充。

## 2026-10-24 · 第九轮：TaskList、LogView 与内部固定 0.4.0（此前实际执行）

从 **main / 290efcd00c0ee20b855ae8c734e42f4232da5a5a** 开始，初始 fetch 后与 origin/main 同步。保留总根所有轮次 Prompt、旧规划/实施文档、0.2.0/0.3.0 固定归档、已有 .ui-history 和真实消费项目。本轮只提交 mono-ui-kit 相关源码、工具、回归、文档与新内部归档；最终提交 SHA、标题及推送核对结果见 Git 与本轮交付消息。没有确认的前置产品缺陷；完整回归暴露的旧 Select 测试准备问题按下文最小修正。

通过现有生成器创建 **TaskList / TaskListProps / TaskListItem / TaskStatus / TaskAction** 和 **LogView / LogViewProps / LogEntry**，从公共入口消费。TaskList 只显示稳定 ID 的受控五态任务快照，动作取状态与 actions 交集；pending 请求与执行状态分开，查看仍可用，错误由调用方保留。Progress/Spinner/Notice/ActionButton 均复用共享实现，100% 不自行成功，终态未知不动画；更新前真实焦点归属保护动作失效、整行删除回退及外部控件焦点。

LogView 只渲染有界纯文本输入，follow 与内部阅读暂停分开：固定 4px 的更新前近底判定，拒绝暂停后仍保护历史，同值 true 的回到最新可明确恢复，false 请求接受前不提前跳动。ID + 相对偏移锚点处理追加、裁剪、过滤、替换、清空和换行；流代次使旧滚动工作失效。只滚动本区、无程序 focus、无逐条 live 播报。开发专项实际修补 passive wheel 晚于 compositor 滚动导致漏暂停，以及 Chromium 阅读键平滑动画跨流继续移动：保存之前的 viewport.scrollTop 基线，region 本身的标准阅读键改为即时局部滚动，IME/229/组合键与子控件保留。

Lab 入口为 **组件实验室 → 状态与反馈 → 模拟批处理任务与日志**。三个有限合成任务使用独立执行/操作/重置身份，同步占用后才公布 pending；取消失败继续有效执行，终态作废迟到取消，重试真正开始才替换尝试日志。注入不可取消旧 Promise，验证旧 resolve/reject/catch/finally 到达也不能污染新状态、日志、错误、pending 或播报。每流只保留当前尝试最近 **500 条**，过滤/容量计数分开；复制应用持有的已保留且已过滤确定快照，等待真实 clipboard Promise 才 Toast，失败持续 Notice 可重试，A→B→A/新请求/卸载同步使旧复制失效。离开示例停止并重置，无存档写入、真实系统任务或通用 scheduler。

| 本轮实际检查 | 结果与证据 |
| --- | --- |
| verify / strict | 最终均退出 **0**；**116/116 Node**、core/Lab 类型与生产构建通过，**26** 包内规范链接有效。[verify](../.local/round-09/output/verify-final.log)、[strict](../.local/round-09/output/ui-strict-final.log) |
| 专项与类型 | TaskList **20/20**、LogView **25/25**、R9 Lab **12/12**；Lab 生命周期 Node **12/12** 已纳入116项。新组件夹具与R9包夹具另做严格 TypeScript，退出0。[任务](../.local/round9-task-list/final.log)、[日志](../.local/r9-log-view/verified-final.log)、[Lab](../.local/round09-lab/e2e-final.log)、[模型](../.local/round09-lab/model-final.log) |
| 完整 E2E | 最终完整 **709/709（3.7m）**，退出 **0**，零重试、零跳过；保留原652项。[最终日志](../.local/round-09/output/e2e-final.log) |
| 当前源码合成 tgz | 无参数 test:package 退出0；实际安装 **0.4.0-consumer-a/b**，scope=synthetic-current-source-through-round9，R7/R8/R9 全部能力与旧接口、六个明暗阶段、升级预演/应用及回退通过，protectedFilesUnchanged=true。[日志](../.local/round-09/output/package-synthetic.log)、[结果](../.local/package-consumer-w8btzs/output/package-result.json) |
| 合成包三类模板 | 上一命令包含普通、中文、含 ASCII 单引号三类完整模板生成/首次安装/verify/strict/浏览器/名称预检，无等价重复运行。[结果](../.local/template-consumer-3Q00SC/output/template-result.json) |
| 旧固定 0.3.0 | 显式归档 test:package 退出0；scope=fixed-0.3.0-through-round6，R7/R8/R9 均false，前六轮完整公开消费、两主题及 lock/vendor/元数据身份保护通过。[日志](../.local/round-09/output/package-fixed-030.log)、[结果](../.local/package-consumer-7HXoFl/output/package-result.json) |
| 内部 release | 不带版本参数的 ui:release 退出0，strict/typecheck/116项Node/build:ui/pack完成，生成不可变0.4.0；未调用公共npm发布、标签或GitHub Release。[日志](../.local/round-09/output/release.log) |
| 最终正式 0.4.0 | 显式 test:package 退出0；scope=fixed-0.4.0-through-round9，实际安装正式包并使用全部旧/新公开组件/类型/JS/CSS/说明，两主题、26链接、lock resolved/integrity与vendor原字节/元数据身份一致。[日志](../.local/round-09/output/package-official-040.log)、[结果](../.local/package-consumer-hsWyyr/output/package-result.json) |
| 正式包三类模板 | 显式 test:template 退出0，普通/中文/含单引号三类完整模板全部通过；未进行模板Rust/NSIS/原生安装。[日志](../.local/round-09/output/template-official-040.log)、[结果](../.local/template-consumer-fSIK2w/output/template-result.json) |
| 真实历史转换 | 显式 --from 0.3.0，实际 **0.3.0 → 正式0.4.0 → 真实0.3.0** 退出0；共同0.2.0 API子集模板，各阶段真实install/verify/strict/两主题、dry-run无写入、apply后pending、备份恢复材料、lock/vendor/两端元数据及四个旧文件保护通过。[日志](../.local/round-09/output/history-030-040.log)、[结果](../.local/release-upgrade-g8nw44/output/release-upgrade-result.json) |
| 输入对应与静态交接 | 正式pack前冻结的 **76** 个包输入未改变；解包后 **111/111** 文件（含JS/声明/CSS/组件说明/规范）与当前构建/文档逐文件摘要一致。正式归档验收后再核对交接页0.4.0、旧0.3.0和创建/回退命令。[对照](../.local/round-09/output/final-package-comparison.json)、[交接检查](../.local/round-09/output/handoff-final.json) |
| 画面与组合 | CLI/Playwright检查明暗1280/960、新组合及360px局部容器、列表/详情侧栏/设置/新建弹窗/交接页，共 **14** 张代表图并逐张查看，无pageerror/console error和整页横向溢出；视觉仍待用户确认。[画面目录](../.local/round-09/visual/)、[检查](../.local/round-09/output/visual-development.json) |
| Windows 正式构建 | npm.cmd run desktop:build 最终退出 **0**；Rust release **35.84s**，正式EXE与NSIS x64均晚于本轮构建开始更新时间，构建前无工程桌面实例，无需终止进程。[日志](../.local/round-09/output/desktop-build.log)、[摘要](../.local/round-09/output/desktop-artifacts.json) |

首次完整E2E **708/709**，仅旧 polish-finish 的浅色 Select 指针→键盘用例失败。trace证实 hover2 返回时高亮，keydown前因移动的Dialog/Select产生pointer-leave而失去起点，随后ArrowDown从首项开始；隔离原样两主题2/2，未确认产品缺陷。测试仅等待真实入场 Animation.finished 并确认第二项真实focus/highlight，保留禁用3跳到4、颜色、Esc及回焦断言；该文件14/14，再完整709/709通过。[首次日志](../.local/round-09/output/e2e-first.log)、[首次trace](../.local/round-09/e2e-final-results/polish-finish-polish-finis-dd468--disabled-items-and-dialogs/trace.zip)、[专项](../.local/round9-select/final.log)。未改共享Select、未删断言、未增加重试。

开发专项的首次失败也保留区别：TaskList首次17/18为夹具误用不透传ref的TextField，改用容器查真实input后复验，原trace保留在 .local/round9-task-list/output/；早期stdout未另存，最终20/20原始stdout已保存。LogView首轮含output隐式status/StrictMode setter副作用/背景Dialog定位、滚动未稳定或合法offset夹取的夹具问题，同时确实复现并修补了上文两项新实现时序缺口；失败日志/trace保留在 .local/r9-log-view/，最终25/25。Lab首次5过7失败为导航数量名、Select退场、原生Home落点、Button实际属性及冻结时钟回焦准备；初次stdout未另存，按工具输出整理的摘要明确标注不是原始日志，最终12/12原始stdout保留。[Lab首次摘要](../.local/round09-lab/first-attempt-summary.md)。

core/workspace/uiVersion/Lab精确core依赖及锁文件同步 **0.4.0**，Lab npm/Cargo/Tauri与模板应用初始版本仍为 **0.1.0**。新固定包保留0.3.0全部能力并包含第七至九轮 **PathField、ResizablePanels、TreeView、TaskList、LogView**；旧0.3.0只到第六轮，0.2.0保留历史能力。历史工具默认0.2.0路径保留并有参数/元数据回归；本轮未实跑0.2.0直升0.4.0，也未重复旧0.2.0→0.3.0→0.2.0。使用新API的业务源码不能无修改地回退旧包。没有操作真实消费项目、自动升级或公共发布。九轮目标概览见 START_HERE；系统选择、真实任务执行/依赖调度、ANSI/终端、无限日志/虚拟化与持久化由未来真实业务决定。

| 本轮正式产物 | SHA-256 |
| --- | --- |
| [0.4.0 tgz](../releases/mono-ui-core-0.4.0.tgz)（163,088字节） | `71a83cc64a6a2eeac738ae7baa760da431530b9d7009db087b0e5e760b57002e` |
| [0.4.0 元数据](../releases/mono-ui-core-0.4.0.tgz.json) | `bee91c3db6e89caa5165d649d2e74e3fb84cc5d9641372c6e83063153f3b8330` |
| [正式EXE](<../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe>)，2026-10-24 14:10:52 +08:00，9,069,568字节 | `3cb75acc3168af5672cc639ba8012a9c8b23983fae4ef8867b1844b44d190861` |
| [NSIS安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)，2026-10-24 14:10:55 +08:00，2,066,854字节 | `849aeda8ca1c971efd2ffea8a288c539c328914030569ce20a2da1dc27f00dda` |

| 旧固定文件（开工及所有包验收/Windows构建后核对一致） | SHA-256 |
| --- | --- |
| mono-ui-core-0.2.0.tgz | `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa` |
| mono-ui-core-0.2.0.tgz.json | `99e7037e73f73c8457ca7b4a555863435a68498ec2f083d23c0fd2d13d89a2e8` |
| mono-ui-core-0.3.0.tgz | `61c47d482cdddba229cbe3946178f64a631c911d16809c5361dab71dfde55830` |
| mono-ui-core-0.3.0.tgz.json | `e810ef1ff427f14dbb51189e426a0939a1402e1197cb0c62482e46471658ad2c` |

正式包生成后未修改任何包输入；最终Windows构建后只补本源码专属验证记录。保留既有Vite大chunk、STATIC_VCRUNTIME和__TAURI_BUNDLE_TYPE警告，没有为消警升级依赖。本轮未使用Computer Use，未启动EXE或验证原生WebView2交互、真实中文输入法、DPI、读屏器、Windows实际剪贴板、安装卸载或签名；浏览器程序路径与构建成功不能替代这些验收。

第九轮实施、内部固定包验收和正式Windows构建已完成。用户查看 **组件实验室 → 状态与反馈 → 模拟批处理任务与日志** 与 **版本与交接**。完成提交推送后停止，等待最终源码复核，不启动下一轮。

## 2026-10-24 · 第八轮：TreeView 受控展开、单选与树形资源浏览（最新实际执行）

从 `main` / `e597326e53be3efea43e5afee1cc587e9846e5af` 开始，初始远端核对与交付前 `git fetch origin` 均确认 `origin/main` 同步。保留总根所有轮次 Prompt、旧实施文档、固定归档、已有 `.ui-history` 和真实消费项目；本轮仅提交相关源码、回归和文档。最终提交 SHA、标题和推送核对结果见 Git 记录与本轮交付消息。没有复现需要修补的第七轮前置问题，没有开展第九轮。

通过现有生成器新增公开 **TreeView / TreeViewProps / TreeViewNode**。内存节点以整树唯一的非空原始 ID 标识，包含折叠分支校验；不修改调用方输入。重复/空 ID 显示命名的无效数据空态，持续无效期间诊断一次且不发业务回调，修复后恢复。展开和单选各自完全受控，拒绝/延迟接受不提前改变结构、图标、ARIA 或预览；隐藏选择与有效后代展开记忆保留，未知/不可选选择不替选、不自动清空。

有效禁用继承祖先，仍可键盘发现，用户不请求选择/展开/收起；父级受控状态继续投影。不可选分组的行/Enter/Space 切换展开，普通可选项只选择；展开图标独立命中，无额外 Tab 入口。真实 DOM roving 焦点与选择分离；基础方向键/Home/End、约 1 秒标签前缀、重复单字符循环、IME/组合键忽略与 Escape 交给外层均有回归。提交前快照只在树拥有焦点时处理动态回退，稳定 ID 可见换父/重排保焦，隐藏项按当前祖先回退、删除项按旧祖先/存续位置回退，外部字段/按钮/新 Dialog 不被抢焦。空态有名称和说明且可聚焦，恢复数据按实际归属移入新入口。

Lab 在 **组件实验室 → 排列与分组 → 树形资源浏览** 组合已有 ResizablePanels 与只读 PathField。树的独立会话状态由 ComponentsPage 同层管理，分类切换保留已接受展开、选择和比例；预览只按已接受 ID 查当前节点与原始模拟路径。多层分支、不可选分组、禁用后代、同名不同 ID、空 children、长中英、拒绝/外部更新/删除/替换/清空恢复均可验证。没有改旧 ResourceState、PathEditor 或模拟选择请求生命周期，没有真实文件读取、平台插件或用户存档写入。

| 最终检查 | 实际结果 |
| --- | --- |
| `npm.cmd run verify` | 退出 **0**，**101/101 Node**、core/Lab 类型及生产构建通过，**26** 包内规范链接有效；末尾空行清理后再次通过。[最终日志](../.local/round-08/output/verify-final-format.log) |
| `npm.cmd run ui:check -- --strict` | 退出 **0**，没有可定位的复用边界发现。[日志](../.local/round-08/output/ui-strict-final.log) |
| `npm.cmd run test:e2e -- --workers=4` | 最终实现完整执行 **652/652（3.2m）**，退出 **0**，零重试、零跳过；保留前七轮全部检查。[日志](../.local/round-08/output/e2e-final.log) |
| 开发专项 | TreeView 初版 **23/23**；补齐 Unicode、换父后隐藏和外部 Dialog 后，TreeView + R8 Lab + R7 Lab **47/47（15.1s）**。窄树修补后 R8 Lab **5/5（9.0s）**，最终完整 652 项已覆盖；独立 fixture TypeScript 通过。[专项复验](../.local/round8-tree-e2e/recheck.log)、[窄树复验](../.local/round8-tree-e2e/narrow.log) |
| `npm.cmd run test:package` | 最终退出 **0**；物理安装当前源码合成 **0.3.0-consumer-a/b**，公开组件/类型/CSS、六个明暗阶段、升级预演/应用与回退通过。scope=`current-source-through-round8`，R7 与更早检查完整保留，TreeView 缺导出/类型不会自动跳过；`protectedFilesUnchanged=true`。[日志](../.local/round-08/output/package-final.log)、[包结果](../.local/package-consumer-qL8U64/output/package-result.json) |
| 三类完整模板 | 上一命令实际完成普通、中文、含 ASCII 单引号三类模板的生成、首次安装、verify、strict、浏览器和名称预检，版本/锁/vendor/元数据一致；没有重复执行等价流程。[结果](../.local/template-consumer-vW75Cr/output/template-result.json) |
| 显式固定 `0.3.0` | `npm.cmd run test:package -- ./releases/mono-ui-core-0.3.0.tgz` 退出 **0**；实际安装旧固定包，前六轮完整公开消费、两主题、26 链接和归档身份保护通过。scope=`fixed-0.3.0-through-round6`，R7/R8 capability 均为 false，明确不含 PathField/ResizablePanels/TreeView。[日志](../.local/round-08/output/package-fixed-030.log)、[结果](../.local/package-consumer-umvg79/output/package-result.json) |
| 实际画面与滚动 | CLI/Playwright 采集并实看最终 **4 张**新组合代表图（浅色 1280、深色 960，各普通/360px 局部容器），无 pageerror/console error。焦点环与选择背景可辨，窄树长标签改为树内局部横滚；实际横向滚轮只移动本树，页面横滚为 0。[日志](../.local/round-08/output/visual-final.log)、[浅色窄树](../.local/round-08/visual-final/light-1280-narrow360.png)、[深色普通](../.local/round-08/visual-final/dark-960-normal.png) |
| `npm.cmd run desktop:build` | 最终退出 **0**；Rust release **13.69s**，正式 EXE 与 NSIS x64 成功。构建前没有本工程桌面实例，无需终止进程。[日志](../.local/round-08/output/desktop-delivery.log)、[产物摘要](../.local/round-08/output/desktop-artifacts.json) |
| 文档与最终输入 | 12 份维护文档的本轮范围内 **77** 个本地链接目标存在，暂存 diff 检查通过；末尾空行清理前最终合成包 core 源码逐文件一致，清理后公共 JS/类型/CSS 与实际安装的测试 tgz 逐文件哈希仍相同（测试版版本标记除外），Vite JS/CSS 产物名不变。 |

开发组合专项首次 **44/47**，三项失败属于新测试的选择器和预期错误：嵌套分支的宽泛展开图标定位命中两项；只读 PathField 按既有契约保留禁用动作，测试误认为不存在按钮。限定自身行、逐项检查既有动作禁用后同范围 47/47 通过，保留原串/受控/焦点断言，未删旧检查或增加重试。[首次失败日志](../.local/round8-tree-e2e/final.log)与 `final-results/` trace 保留。旧 R7 的 360px 断言只限定到其自身示例，避免新树实例导致定位歧义，原断言不变。

独立审查修正了新实现的 Unicode 补充平面单字符循环、移入折叠新父级后的当前祖先回退。初版 `toReversed` 不符合现有 ES2022，改为复制后 reverse，未修改编译目标。实际截图还复现了 142px 树可视区内深层英文逐字符换行（scrollHeight 2610）；本树保留最小可读内容宽度并在移焦时只调整本树双轴滚动，修后 scrollHeight 564、深层行与焦点可见。[首次画面日志](../.local/round-08/output/visual.log)和旧 `visual/` 保留。首次真实包消费本已通过，样式修补后重新完整执行最终包门禁，上表对应最终源码。

最终暂存检查发现两个新文件末尾多余空行，清理 TreeView.tsx 与组件说明的文件尾后再次运行 verify、核对已安装测试包的公共编译产物，并重建正式 EXE/NSIS。仅文件尾格式变化，运行代码及样式字节不变，未重复无受影响行为的完整 E2E 或包安装流程；下列产物为最后一次重建结果，首次成功构建日志与产物摘要也保留在本轮输出目录。

workspace/core/uiVersion/Lab 精确依赖及锁文件仍为 **0.3.0**，Lab/模板产品版本仍为 **0.1.0**。本轮继续 **Unreleased**，不执行 ui:release、不发布组件、不打标签、不覆盖固定包、不升级真实消费项目。固定 0.3.0 仅证明到第六轮；当前源码合成包才包含第七、八轮。历史发布/升级实现未改，本轮未重复整套真实 0.2.0→0.3.0→0.2.0 历史回退。

| 固定文件（开始及全部门禁/构建后保持一致） | SHA-256 |
| --- | --- |
| 0.2.0 tgz | `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa` |
| 0.2.0 元数据 | `99e7037e73f73c8457ca7b4a555863435a68498ec2f083d23c0fd2d13d89a2e8` |
| 0.3.0 tgz | `61c47d482cdddba229cbe3946178f64a631c911d16809c5361dab71dfde55830` |
| 0.3.0 元数据 | `e810ef1ff427f14dbb51189e426a0939a1402e1197cb0c62482e46471658ad2c` |

正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **2026-10-24 13:03:35 +08:00** 更新，**9,062,912 字节**，SHA-256 `42f4fed83c9a8e1ccbc1e07c750efe31ad34378835ca01f2d3a8af8180d012a3`；[NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) 于 **13:03:38 +08:00** 更新，**2,061,266 字节**，SHA-256 `264bcd61970408cf1b3bf922115a813284929c975cddd226977c93f49459a10c`。均晚于 **13:03:18 +08:00** 最后一次构建开始，正式路径已更新；当前产品输入与最后一次 verify 相同，Vite JS/CSS 与完整门禁产物一致。最后构建后仅补源码专属验证记录。

本轮实施、自动门禁与正式构建均已完成。未使用 Computer Use，未启动 EXE 或执行原生 WebView2 交互、真实中文输入法、DPI、读屏器、安装卸载、签名验证；三类模板只做源码/浏览器/构建名称预检，未做模板 Rust/NSIS。保留既有 Vite 大 chunk、STATIC_VCRUNTIME 和 __TAURI_BUNDLE_TYPE 警告，没有为消警升级依赖；视觉仍待用户确认。用户查看 **组件实验室 → 排列与分组 → 树形资源浏览** 和 **版本与交接**。完成第八轮后停止，等待源码复核，不进入第九轮 TaskList / LogView。

## 2026-10-24 · 第七轮：PathField、ResizablePanels 与合成资源预览（最新实际执行）

从 `main` 的 `0220b97f1e8e4f2dfbad17f43b5ed23230f722cb` 开始，核对 `origin/main`，保留总根九轮计划/各轮实施文件、已有 `.ui-history`、真实 projects/vendor 与恢复材料。当前为 **Unreleased 源码**：workspace/core/uiVersion/Lab 精确依赖及锁文件继续为 **0.3.0**，Lab/模板产品版本仍为 **0.1.0**；固定 0.3.0 不含本轮两个新组件。最终提交 SHA 与推送结果见本轮交付消息和 Git 记录。

先完成 R6-1～R6-3：Confirm 动作前 install+pauseAt，保留真实双击、Enter/Esc/遮罩、busy/焦点与持续错误断言，再显式推进 900ms；Select 仅相关夹具暂停真实 `ui-select-out`，重叠、命中和 scope 检查后 finish，沿原生 animationend 清理；Combobox 在候选关闭时真实设置 Beta 再输入 reset 草稿。三个文件最终 **77/77（17.6s，4 workers）** 通过，未改已发布组件行为。初次共享动画暂停后有一项未显式结束旧动画，补齐完成点后重跑三文件通过；不改写第六轮历史结果或 Prompt 的独立复核失败事实。

通过现有生成器新增公共 **PathField/PathFieldProps** 与 **ResizablePanels/ResizablePanelsProps/ResizablePanelsSize**。PathField 用共享 TextField/Field/IconButton 保存完整原串，不修剪、不改斜杠或解析路径；清除只请求空串，接受/拒绝后按实际焦点归属留在输入。真实 input 参与 name/form/required/FormData；disabled 排除提交，readOnly/busy 禁止全部修改入口，busy 暂只读而非 disabled，保留表单值并遵循原生只读字段的 required 豁免。公共层只发选择请求。

ResizablePanels 固定 LTR 物理左右两槽、一个垂直 separator，尺寸为扣除 16px 分隔条后可分配宽度的百分比，默认范围 20–80；受控父值唯一来源，非受控默认值仅初始化一次。键盘步长 1%、Home/End，真实指针捕获；正常结束且最后已接受显示值相对起点改变才完成一次。取消/拒绝/外部更新/约束或横宽变化/失焦/卸载不报完成、不回滚父值。宽度在 ResizeObserver 交付前改变也在结束时同步识别；两槽持续挂载，局部内容滚动，清理仅涉及自身监听、捕获与局部光标，不改全局选择锁。

Lab 的 `ResourceExamples.tsx` 在“路径选择”和“可调整双栏与资源预览”共享已接受路径、目标、比例与持久失败。明确标注**模拟路径选择，不读取真实文件**：成功、取消、失败重试均可复现，开始前同步占用请求身份，结果/异常/finally 核对代次、路径版本和目标；同串重置、切目标、显式禁用/只读、分类离开/卸载同步释放 busy 并取消任务，旧 finally 不解除新任务。取消不回填快照；错误跨分类及 Dialog 关闭保留，明确新请求才清除。重试动作消失前仅交接其拥有的焦点；无无条件异步回焦。Dialog 中真实验证拖动 Esc 先取消、再 Esc 关闭。视觉复核后将组合的附加模拟控制收进原生 details，路径/清除/选择与预览先呈现。没有新增原生插件、权限、文件/网络读取或用户存档写入。

| 最终检查 | 实际结果 |
| --- | --- |
| `npm.cmd run verify` | 退出 0；**101/101 Node**、core/Lab 类型与构建通过，**26** 包内规范链接有效。[日志](../.local/round-07/output/verify-final.log) |
| `node scripts/check-ui.mjs --strict` | 退出 0，无复用边界发现。[日志](../.local/round-07/output/ui-strict-final.log) |
| `npm.cmd run test:e2e -- --workers=4` | **623/623（3.6m）**，退出 0，无重试、跳过；保留既有真实存档保护与焦点/指针断言。[日志](../.local/round-07/output/e2e-final.log) |
| 新契约专项 | PathField **25/25**；ResizablePanels **36/36**；Lab **18/18**。末次受影响 Tabs/分类/Lab 三文件 **37/37（20.6s，4 workers）**，未放宽原断言。 |
| `npm.cmd run test:package` | 退出 0；当前源码合成 **0.3.0-consumer-a/b** 的真实 tgz 安装、类型/生产构建、两主题旧/新完整消费、升级预演/应用及回退通过；普通、中文、含 ASCII 单引号 **3 类完整模板**生成、首次安装、verify、strict 与浏览器通过。`protectedFilesUnchanged=true`。[日志](../.local/round-07/output/package-final.log)、[包结果](../.local/package-consumer-wHMO7N/output/package-result.json)、[模板结果](../.local/template-consumer-zEQCPs/output/template-result.json) |
| 显式固定 0.3.0 消费 | 调整工具能力范围后实际安装原正式包并复验，前六轮完整公开接口、类型/CSS、两主题、26 链接与归档身份/保护通过；scope=`fixed-0.3.0-through-round6`，不导入第七轮接口。包消费 Confirm 同类时序也改为明确暂停并推进正常卸载任务，保留焦点断言。[结果](../.local/package-consumer-BHKL0x/output/package-result.json) |
| 画面与溢出 | 浏览器检查明暗、1280/960、360px 局部容器、长中文/连续英文、键盘与 reduced-motion；最终按需采集 **20 张**代表画面，实际查看 **12 张**，含新组合和列表/详情/设置/新建弹窗两主题，无明显整页/main 横向溢出，代表页面 pageerror 为空。视觉仍待用户确认。[浅色组合](../.local/round-07/visual-final/light-1280-resources.png)、[深色 Dialog](../.local/round-07/visual-final/dark-960-resource-dialog.png)、[检查日志](../.local/round-07/output/visual-final.log) |
| `npm.cmd run desktop:build` | 退出 **0**；Rust release **1m 02s**，正式 EXE 与 **NSIS x64** 打包成功。构建前未发现本工程桌面实例，无需终止。[日志](../.local/round-07/output/desktop-final.log)、[摘要](../.local/round-07/output/desktop-artifacts.json) |

首轮完整 E2E 实际为 **620/623（3.5m）**，保留[首轮日志](../.local/round-07/output/e2e-first.log)及 `.local/round-07/e2e-first-test-results/`：静态模拟说明占用 Notice 与旧临时反馈计数冲突，改用共享 Text；Tabs 连续方向键缺少中间异步焦点到达检查，新增说明 focused 断言；lostcapture 夹具先释放 pending capture 却未交付后续原生指针事件，现记录实际 pointerId/核验捕获、真实 move 交付 lostpointercapture 后保留所有清理与尾部断言。没有增加重试、删除检查或将首轮失败覆盖为全绿。开发专项也暴露过重试按钮消失后焦点落 body、失败跨分类/关闭丢失，均已在调用方修复并加入回归；普通文本选区会随原生焦点转移变化，不将其冒充重挂载，保留节点、草稿、资源勾选及滚动实例检查。

固定归档在本轮开始、消费及构建后核对保持下列字节；未生成新正式归档，不反写固定包内文档、不操作真实消费项目。合成 a/b 不充当历史兼容证明；历史升级工具未改，本轮未重跑真实 0.2.0→0.3.0→0.2.0 全流程。

| 固定文件 | SHA-256 |
| --- | --- |
| 0.2.0 tgz | `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa` |
| 0.2.0 元数据 | `99e7037e73f73c8457ca7b4a555863435a68498ec2f083d23c0fd2d13d89a2e8` |
| 0.3.0 tgz | `61c47d482cdddba229cbe3946178f64a631c911d16809c5361dab71dfde55830` |
| 0.3.0 元数据 | `e810ef1ff427f14dbb51189e426a0939a1402e1197cb0c62482e46471658ad2c` |

正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **10:14:04 +08:00** 更新，**9,059,328 字节**，SHA-256 `4569696525c5d1437d5c323f0e57e88230c4262a1c26b955b204a3a437318ff1`；[NSIS](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) 于 **10:14:07 +08:00** 更新，**2,057,917 字节**，SHA-256 `632a0d0664c6ac56fd3e067f53366fb09559bae20d55776e9e17553e8735f808`。均晚于 **10:12:51 +08:00** 构建开始，正式路径更新。最终产品输入哈希与门禁前一致，Vite JS/CSS 和最终 verify 一致；构建后仅补源码专属验证和接手记录。

本轮要求的实现、自动门禁与正式构建无未完成项。未使用 Computer Use；未验证 Windows WebView2 原生交互、真实中文输入法、DPI、读屏器、真实文件选择、安装卸载或签名。没有原生 dialog 插件、真实文件读取、组件发布、标签或第八轮 TreeView。保留既有 Vite 大 chunk、STATIC_VCRUNTIME 和 __TAURI_BUNDLE_TYPE 警告；构建通过不等于这些原生验收或视觉批准。三类模板只完成源码与浏览器检查，未执行模板 Rust/NSIS。

用户入口：正式 EXE → **组件实验室 → 输入与搜索 → 路径选择**；**排列与分组 → 可调整双栏与资源预览**；**版本与交接**。第七轮到此停止，等待复核。

## 2026-10-23 · 第六轮：内容 Tabs、ConfirmDialog 与内部 0.3.0 交付（最新实际执行）

起始分支 `main`、SHA `7575cb4ee202a1620000005e576d0e7e36e3429b`，开始和提交前均刷新并核对 `origin/main`。提交范围为本轮工程实现、回归、版本文档及新内部归档；总根九轮计划/实施文档、已有 `packages/core/.ui-history` 与旧归档保留。最终提交 SHA 与推送结果见本轮 Git 提交及交付消息。

通过现有生成器新增公共 **Tabs/TabsProps/TabsItem**、**ConfirmDialog/ConfirmDialogProps**。组件、workspace、uiVersion、Lab 精确组件依赖及锁文件统一 **0.3.0**；Lab 和模板应用自身 npm/Cargo/Tauri 产品版本继续 **0.1.0**。依赖树只新增精确 Radix Tabs、AlertDialog **1.2.1**，没有升级原有依赖。

Tabs 固定水平手动激活：左右/Home/End 只移焦，Enter/Space/完成点击才请求受控切换；拒绝保留旧面板，有效 disabled 父值仍显示面板，异常身份排除诊断。非活动内容卸载，字段退出原生 FormData/required，不复制隐藏业务字段；调用方保留已接受值。程序切换先卸载草稿与真实 Combobox Portal 再按归属回焦，外部及新面板 autofocus 不被抢回；动态子树控件入口和嵌套 Tabs 焦点均覆盖。TabBar 保留原导航/筛选与换行用途。

ConfirmDialog 采用有 title/description 关联的模态 alertdialog，复用 Dialog 表面与共享 ActionButton。初始聚焦取消；非忙碌取消/Esc 请求关闭，遮罩不关闭、不穿透，无关闭叉。确认只请求调用方执行业务，不先关闭；busy 阻止真实快速重复确认和用户关闭并保留模态焦点，错误持续显示且单一播报。Lab 持有异步代次/目标身份与异常处理。App 删除项目、恢复示例均迁移至公共组件，原 persist、异常存档保护、备份/恢复、会话失败与页面持久错误处理保持。菜单、Toast、Select 与 Ctrl/Cmd+K 识别 alertdialog，非模态 Popover 通过真实 content→trigger 关系保留所属模态及回焦。

执行中完整 E2E 首轮 **543/544**，定位到父 Dialog 中 Popover 的右键菜单退出回焦被新模态范围误排除；修复真实关联后原用例 **1/1**、直接相关浮层回归 **154/154** 通过，再执行下列最终完整门禁。没有删除原检查或增加重试。首次 verify 发现版本文档遗漏 CHANGELOG 规范链接，恢复真实链接后重跑通过；前期并行专项的开发服务/输出目录冲突已隔离，未计为最终通过证据。

| 最终发布前门禁 | 实际结果 |
| --- | --- |
| `npm.cmd run verify` | 退出 0；**101/101 Node**、core/Lab 类型与构建、**26** 个包内规范链接通过。[日志](../.local/round-06/verify-final.log) |
| `node scripts/check-ui.mjs --strict` | 退出 0，无可定位复用边界问题。[日志](../.local/round-06/ui-strict-final.log) |
| `npm.cmd run test:e2e -- --workers=4` | **544/544**，3.2 分钟，无失败、跳过或重试；覆盖所有前六轮回归。[日志](../.local/round-06/e2e-final.log) |
| `npm.cmd run test:package` | 退出 0；当前源码合成 a→b→a 的全部公开接口/类型/CSS、两主题及三类完整模板通过。[结果](../.local/package-consumer-pjV6Ga/output/package-result.json)、[输入逐文件比对](../.local/round-06/package-input-comparison-gates.json)、[日志](../.local/round-06/package-consumer-gates.log) |
| `npm.cmd run desktop:build` | 退出 0，正式 release EXE 与 x64 NSIS 成功；Rust 25.35 秒。[日志](../.local/round-06/desktop-final.log)、[状态](../.local/round-06/desktop-final-status.json) |

Tabs/旧折叠专项 **35/35**、ConfirmDialog **17/17**、既有业务 **51** 项及新 Lab **11** 项也实际执行通过；最终完整 544 项已包含这些范围。Lab 新组合及代表列表/详情/设置/新建在明暗、1280/960 与 reduced-motion 下核对，28 张必要组合画面留在 [本地视觉材料](../.local/round-06/visual/light-960-tabs.png)。实际查看了窄窗 Tabs、深色确认框、说明与详情等代表图；无整页/main 横向溢出，长中文/连续英文、键盘、关闭后指针清理及遮罩保护通过。真实 `mono-preferences` 的合法非空原文及 `mono-records-v1` 原串保护保留，模拟组合不写真实存档。

全部规定门禁通过后才运行无版本参数的 `npm.cmd run ui:release`，退出 **0**，于 **23:40:18 +08:00** 生成新的不可变内部包。归档含 **96** 文件、**129155** 字节；公开 JS/d.ts/CSS、新旧组件文档、规范快照和依赖检查通过，包内 docs/CSS/入口及规范与最终输入逐字节一致。没有临时材料、恢复备份或源码 alias。检查 [归档摘要](../.local/round-06/official-archive-inspection.json)。

| 固定文件 | SHA-256 |
| --- | --- |
| [0.3.0 tgz](../releases/mono-ui-core-0.3.0.tgz) | `61c47d482cdddba229cbe3946178f64a631c911d16809c5361dab71dfde55830` |
| [0.3.0 元数据](../releases/mono-ui-core-0.3.0.tgz.json) | `e810ef1ff427f14dbb51189e426a0939a1402e1197cb0c62482e46471658ad2c` |
| 保留的真实 0.2.0 tgz | `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa` |
| 保留的 0.2.0 元数据 | `99e7037e73f73c8457ca7b4a555863435a68498ec2f083d23c0fd2d13d89a2e8` |

归档后直接验证同一份正式文件，以下三种证据分别完成：

| 正式包验证 | 实际结果 |
| --- | --- |
| A · `npm.cmd run test:package -- ./releases/mono-ui-core-0.3.0.tgz` | 退出 0，显式 archive 分支实际安装正式 **0.3.0**；Tabs/ConfirmDialog 及前五轮公开接口、类型、CSS、26 规范链接和两主题全过。实际 node_modules、运行 uiVersion、file:vendor、锁文件 resolved/SHA512 integrity、归档 SHA 一致，无源码 alias。[结果](../.local/package-consumer-6YXasq/output/package-result.json)、[日志](../.local/round-06/official-package.log) |
| B · `npm.cmd run test:template -- ./releases/mono-ui-core-0.3.0.tgz` | 退出 0，普通、中文、含 ASCII 单引号 **3 类完整模板**，默认归档查找、首次安装、verify、严格归属、运行版本、vendor/ui-system/锁文件与 SHA 全过。[结果](../.local/template-consumer-OORGgn/output/template-result.json)、[日志](../.local/round-06/official-template.log) |
| C · `npm.cmd run test:release-upgrade -- ./releases/mono-ui-core-0.3.0.tgz` | 退出 0，完整兼容模板只用真实 0.2.0 已有 API，完成 **真实 0.2.0 → 正式 0.3.0 → 真实 0.2.0**。两个转换均先预演且无写入，再 app:upgrade --apply，明确处于 pending-install-and-review，随后实际 npm install、verify、strict 与两主题代表 Dialog/回调/运行版本检查通过。两份 .ui-history 的原清单/锁/版本记录及恢复文件保留并核对，vendor 新旧包保留。[结果](../.local/release-upgrade-hb5fKD/output/release-upgrade-result.json)、[日志](../.local/round-06/historical-upgrade.log) |

验证前后四个新旧归档/元数据字节及正式包自身均未变，保护输入检查通过；未操作真实 projects 或升级真实消费项目。90 个产品/包输入在最终门禁、归档及消费后快照一致。归档后仅补本源码专属验证记录、接手入口及限定 releases 的 Git 字节保留规则，未改已归档源码、文档或依赖。本机 core.autocrlf=true；工程 .gitattributes 对 tgz 与其元数据禁用文本换行转换，已核对暂存字节与工作区四份文件一致，避免后续检出改变不可变元数据。

正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **23:36:48 +08:00** 更新，**9054208** 字节，SHA-256 `266eeadf567c39a76a0fbc1cd8672e5c974ab2a8faa411e9a41fb6034a93141d`；[NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) 于 **23:36:52 +08:00** 更新，**2052216** 字节，SHA-256 `a5719a62b7a2f87589f6dcefe98c15c29b334fa73c97a9db875c2c9fe2abb64f`。均晚于 **23:36:17** 最终构建开始；构建前未发现本工程运行实例，无需终止。[产物摘要](../.local/round-06/desktop-final-artifacts.json)。

本轮要求的实现、自动门禁及内部归档消费没有未完成项。未使用 Computer Use；未验证 Windows WebView2 原生交互、真实中文输入法、DPI、读屏器、安装卸载或签名；三类模板未运行 Rust/NSIS，ASCII 单引号 NSIS 上游限制与预检保留。构建仍有 Vite 大 chunk、STATIC_VCRUNTIME 和 __TAURI_BUNDLE_TYPE 警告，成功不代表这些原生事项或视觉批准。没有公共 npm 发布、标签或 GitHub Release。

用户验收入口：正式 EXE → **组件实验室 → 排列与分组 → 内容标签页**；**提示与浮层 → 确认组合**；**所有项目 → 删除/恢复**；**版本与交接**。第六轮完成后停止，等待源码复核，不进入第七轮。

## 2026-10-23 · 第五轮：Collapsible、单开 Accordion 与 Skeleton（此前实际执行）

从 `main` 的 `e6b725b4bb6d41f001940c558af68ce74b790509` 开始，保留根目录总计划、各轮实施文档及已有 `.ui-history`。先修正 R4-1：Combobox Lab 进入应用前预置合法、可辨识的偏好，读取真实 `mono-preferences` 并核对非空原串，交互与分类切换后偏好和记录原串保持一致。前置定向 **1/1**、完整 Combobox Lab **12/12** 通过后才开始新增功能。

通过现有生成器新增公共 Collapsible、Accordion、Skeleton 及 Props/AccordionItem。精确新增 Radix Collapsible **1.2.1**、Accordion **1.3.1**，锁文件只新增这两个包，未升级旧依赖。Collapsible 仅受控开关；Accordion 仅垂直单开、允许全部收起，使用稳定唯一 ID、可选 h2–h6 标题层级及纵向标题键盘导航。异常 ID 排除并诊断，未知父值显示全收起，不在挂载时自动回调，禁用项可保留父级已展开内容。

关闭立即卸载内容、字段与实际 Combobox Portal；父级保存已接受值，关闭字段不进入原生 FormData、不参加 required，重新展开恢复已接受值。私有快照在 DOM 删除前确认焦点归属，卸载后才回到可用标题或局部程序性回退，避免人为 blur 提交 NumberField 草稿；自然失焦仍提交，外部/新标题焦点保留。Skeleton 仅提供装饰性 text/list/block 和有限尺寸/行数，减少动态效果时完全停止动画；Lab 单独管理 busy、唯一播报、模拟结果、代次及卸载清理。原生代码 details/summary、导航和真实业务保存流程保留。

- 最终 `npm.cmd run verify` 退出 **0**：**95/95 Node**、core/Lab 类型检查及构建通过，包内规范 **26** 个链接有效；最终严格 UI 归属检查退出 **0**。[verify](../.local/round-5/output/verify-release.log)、[退出状态](../.local/round-5/output/verify-release-status.json)、[严格归属](../.local/round-5/output/ownership-strict-release.log)。首次新增 TESTING 文档链接错误指向未打入规范快照的 VALIDATION，真实构建检查捕获后已修正引用；没有放松链接检查。
- 折叠契约专项最终 **17/17** 通过，覆盖接受/拒绝、禁用、标题导航/单开、ID 变化、草稿、真实 FormData/requestSubmit/required、内容内外焦点、局部回退与真实 Portal 清理。[折叠专项](../.local/round-05/output/folding-contract-final.log)。首轮窄夹具裸 JSON 输出溢出，修正夹具换行而未放宽断言；两条 browserContext.close 超时原样复验通过。
- 完整浏览器回归 **498/498（4.1m）**，退出 **0**，无失败、跳过或重试，保留全部既有回归。[完整 E2E](../.local/round-5/output/e2e-full.log)。Lab 专项实际发现并修复计数 output 的隐式 status 重复播报，以及外部开关关闭后 native disabled 导致丢焦；最终复核将延时收起按钮也改为幂等可用，并补等待关闭后仍留焦的断言。该末次局部修补后再次通过 **15/15（24.1s）** Lab/Skeleton 专项和上述最终 verify，未重复无关完整套件。[最终专项](../.local/round-5/output/e2e-lab-release.log)。覆盖非空真实存档、分类保值、模拟成功/空/持久失败/按当前条件重试、快速重启/卸载作废旧代次、明暗/1280与960/reduced-motion。
- `npm.cmd run test:package` 退出 **0**：当前源码隔离 consumer-a/b 真实 tgz 的安装、升级预演/应用、回退及各阶段两主题通过，消费三个公开组件、必要类型、CSS、折叠表单/焦点/Portal 和占位样式。普通、中文、含单引号 **3 类完整模板**的首次安装、verify、严格检查、名称预检与浏览器消费通过；未执行模板 Rust/NSIS。[包日志](../.local/round-5/output/package.log)、[包结果](../.local/package-consumer-N6J5vb/output/package-result.json)、[模板结果](../.local/template-consumer-VmEU71/output/template-result.json)。protectedFilesUnchanged 为 true。
- 隔离 Chromium 采集 **24 张**实际页面截图，实际复核 **14 张**代表画面，覆盖新组合及列表/详情/设置/弹窗两主题、1280/960 互补画面；布局指标无整页或主内容横向溢出，pageerror/console error 均 **0**。使用实际视口上下片段查看长内容，避免内部滚动容器裁剪元素截图；截图时结束有限进入动画，不修改产品样式。[指标](../.local/round-5/visual/report.json)。尚非全部视觉状态交叉组合，外观仍待用户确认。
- 正式 `npm.cmd run desktop:build` 退出 **0**，Rust release **15.59s**，NSIS x64 成功。正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **22:14:50 +08:00** 更新，**9,049,088 字节**，SHA-256 `2ff1d044da4ddb4e87ebfaa9bece19ae546fc3d51ab314d06468fc29f55cfc0e`；[NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) 于 **22:14:53 +08:00** 更新，**2,047,482 字节**，SHA-256 `3b54f071dfe11c8f163daca16c69499da66cc98a974b1c20ed42d637a5f83580`。两产物均晚于 **22:14:30** 构建开始，正式输出路径已更新；构建前没有本工程桌面实例，无需终止，Vite JS/CSS 与最终 verify 一致。[构建日志](../.local/round-5/output/desktop-build.log)、[退出状态](../.local/round-5/output/desktop-build-status.json)、[产物摘要](../.local/round-5/output/desktop-artifacts.json)。构建后只补验证记录，未再修改产品源码。

实现及要求的自动化检查无未完成项。未使用 Computer Use；未验证 Windows WebView2 原生交互、真实中文输入法、DPI、读屏器、安装卸载或签名；保留既存 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 构建警告。未发布组件、打标签、覆盖固定 0.2.0 或升级真实消费项目；固定归档 SHA-256 仍为 `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`，五份根目录计划/实施文件哈希未变。验收入口：正式 EXE → **组件实验室 → 排列与分组 → 高级选项 / 分组说明**，以及 **状态与反馈 → 模拟内容加载**。第五轮到此停止，等待源码复核，不进入第六轮。

## 2026-10-23 · 第四轮：Popover 复核修补与本地 Combobox（此前实际执行）

从 `main` 的 `905ac51f21297860dd8970ed0818ede92b647f39` 开始，保留根目录总计划、各轮实施文档及已有 `.ui-history`。先完成 R3-1/R3-2 并通过前置专项，再通过现有生成器新增公共 Combobox、Lab 本地项目表单与公共 Dialog 组合。

R3-1 让 Select 存活指针范围同时覆盖实际 Popover 和合法 body/父模态 Dialog，保持计数、退出与卸载清理；同面板的输入和按钮一次原生点击可生效，保留遮罩保护。R3-2 按可用 autofocus、普通交互控件、面板逐个尝试，跳过 hidden、visibility:hidden/collapse、inert、disabled 与无布局框目标，并核对实际 activeElement。没有合成或重放点击。

Combobox 的受控 `string|null` 是唯一选择来源，query、活动候选独立；打开展示完整候选，输入后按中英文子串过滤，方向键不提交，Enter/真实点击才请求已有可用 ID，明确清除才请求 null。父拒绝恢复 props；重复标签以稳定 value 区分，歧义/空/缺失 value 条目排除并诊断。缺失的已选项显示“当前选项不可用”，投影为空串并参与 required；已选项变 disabled 仍表示和提交原值，但不能新选。FormData 只提交一个有效选择字段，query 不提交；可见输入校验有效已选项，支持外部 form、可取消的挂载初值 reset 及晚更新/卸载清理。复用 Field、IconButton、既有 Radix Popover 定位和共享 Esc 协调，无新增依赖/版本升级。Lab 的16个候选、NumberField 参数、拒绝/重置/移除/换标签及实际提交结果只在示例会话中持有。

- 前置 Popover **40/40**、受影响 Select/字段 **36/36** 通过。新增同级输入/按钮在页面及 Dialog 中先滚入可视区，再核对 elementFromPoint、真实鼠标一次点击和动作/焦点/父层；隐藏 autofocus、普通不可见首项和可见 autofocus 优先均通过。[前置](../.local/round-4/output/e2e-popover-prerequisites-final.log)、[相关回归](../.local/round-4/output/e2e-select-affected.log)。首次新增点击测试遇到 Radix 正常 aria-hidden 下层可访问树，定位改为实际 DOM surface，仍保留真实命中和焦点断言。
- 最终 `npm.cmd run verify` 退出 **0**：**95/95 Node**、core/Lab 类型检查和构建通过，包内规范 **26** 个链接有效；`node scripts/check-ui.mjs --strict` 退出 **0**。[verify](../.local/round-4/output/verify-final.log)、[严格归属](../.local/round-4/output/ownership-strict-final.log)。
- 完整浏览器 E2E **466/466（2.9m）**，退出 **0**，无失败、跳过或重试；含 Combobox **55** 项、Lab **12** 项、Popover **40** 项及全部既有数值、Select/Dialog、表格列选择、分页、项目与设置保存回归。[完整回归](../.local/round-4/output/e2e-full.log)。独立复核实际发现候选打开时遮罩同时关闭 Dialog、末项重新打开未滚入可见区，均已局部修复并补回归：同次物理遮罩指针只关闭候选、下次关闭父层，背景动作保持0；Portal挂载/可用高度变化后只调整列表scrollTop。组合输入模拟覆盖 Enter/箭头/Esc/229、失焦/外部更新/禁用/卸载及迟到事件，不等同真实输入法。
- `npm.cmd run test:package` 退出 **0**：当前源码隔离 `consumer-a/consumer-b` 真实 tgz 安装、升级预演/应用及回退通过，每阶段明暗主题消费 Combobox 公开类型/CSS/Portal、表单、query/选择、清除/拒绝、失效投影、required requestSubmit/按钮、reset 与 Dialog；保留原全部断言。普通、中文、ASCII单引号 **3类完整模板**的首次安装、verify、严格归属、名称预检及浏览器通过，未执行模板 Rust/NSIS。[日志](../.local/round-4/output/package.log)、[包结果](../.local/package-consumer-1268Mm/output/package-result.json)、[模板结果](../.local/template-consumer-a5JWyo/output/template-result.json)。protectedFilesUnchanged 为 true，未操作真实消费项目。
- 隔离 Chromium 采集并实际查看 **12张**代表画面：Combobox与组合Dialog覆盖明暗/1280与960互补状态，列表、详情、设置和新建弹窗各有两主题。长中文与连续英文换行、清除按钮命中、活动候选滚动及模态层级正常，无整页/面板横向溢出，pageerror/console error 均0，关闭后无指针锁。未覆盖所有交叉组合，外观仍待用户确认。[指标](../.local/round-4/visual/report.json)、[逐页观察](../.local/round-4/visual/notes.md)。
- 正式 `npm.cmd run desktop:build` 退出 **0**，Rust release **17.12s**，NSIS x64 成功。正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **21:21:37 +08:00** 更新，**9,043,456字节**，SHA-256 `b77e164f7099db57aed768a0c01bff2f6c14c47dec01ba881ac7bc10737611e9`；[NSIS安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) 于 **21:21:41 +08:00** 更新，**2,042,160字节**，SHA-256 `e2654393d0efdef3a8173dceec5036a97541abd3466277bb5107bbfad9629a5f`。两产物时间均晚于 **21:21:17** 构建开始，构建前无本工程运行实例，无需终止；最终 Vite JS/CSS 与 verify 一致。构建后只补验证文档，没有再改产品源码。[构建日志](../.local/round-4/output/desktop-build.log)、[退出状态](../.local/round-4/output/desktop-build-status.json)、[产物摘要](../.local/round-4/output/desktop-artifacts.json)。

实现与要求的自动化验证无未完成项。未使用 Computer Use；未验证 Windows WebView2 原生交互、真实中文输入法、DPI、读屏器、安装卸载或签名。保留既存 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 警告；构建成功不表示这些原生验证已通过。没有发布组件、打标签、覆盖固定0.2.0或升级真实应用，旧归档 SHA-256 仍为 `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`。只提交本轮相关源码/文档/回归，不纳入用户轮次文档、`.local`、生成器恢复材料或构建产物。验收入口：正式 EXE → **组件实验室 → 输入与搜索 → 本地项目选择**，以及其中 **打开项目选择组合弹窗**；Popover 修补可在 **提示与浮层** 复核。第四轮完成后停止，等待源码复核，不进入第五轮。

## 2026-10-23 · 第三轮：数值复核修补、Popover 与表格列选择（此前实际执行）

从 `main` 的 `696e5a028f5ed93bb731362342031c34cdd93562` 开始，先完成 R2-1～R2-4 并通过前置专项，再新增公共 Popover 与应用层列选择。NumberField 对越界草稿先归一化再步进，required 与 FormData 统一读取已提交值；Slider 将拖动中的键盘调整并入同一次指针操作，取消后继续识别旧指针；共享 Esc 取消入口在 Radix document 捕获阶段让内部编辑先取消、外层稍后关闭。

Popover 通过现有生成器创建，公开受控 `trigger/open/onOpenChange/title/children` 与可选 `description/side/align`；固定非模态，使用共享触发器、关闭按钮、主题及尺寸参数。Esc/显式关闭恢复入口焦点，外部交互保留目标焦点，新 Dialog 接管焦点时不抢回。修正实际 Dialog/Popover/Select/Menu 组合的关闭顺序、遮罩与指针作用域。仅新增精确 `@radix-ui/react-popover@1.3.1` 依赖，没有升级其他依赖或组件版本。

“所有项目 → 显示列”在 Workbench 保持会话级状态，控制状态、类型和更新日期；名称、更多操作与 checking 列保持原职责，UI 版本仍唯一读取 `preferences.showVersion`。列变化不改变真实排序、分页、勾选或详情，不写项目/偏好存储；隐藏日期排序列只投影表头状态，原排序说明与清除入口保留，响应式 `hideBelow` 继续生效。

- 前置数值与 Dialog 专项最终 **69/69** 通过，完成后才开始 Popover：[前置回归](../.local/round-3/output/e2e-prerequisites-final.log)。覆盖 ±2.7 草稿的按钮/方向键、真实 `requestSubmit()`、已提交值与必填语义、混合指针/键盘、取消后的旧释放及公共 Dialog 中逐次 Esc。首次 **66/67** 中新增表单夹具的错误段落造成点击中按钮位移；将夹具提交按钮置于字段前，保留真实点击、提交次数及 FormData 断言。未据此声称通用表单布局位移已修复。[首次记录](../.local/round-3/output/e2e-prerequisites.log)。
- 最终 `npm.cmd run verify` 退出 **0**：**95/95 Node 测试**、core/Lab 类型检查与构建通过，包内规范 **26** 个链接有效；`node scripts/check-ui.mjs --strict` 退出 **0**。[verify](../.local/round-3/output/verify-final.log)、[严格归属](../.local/round-3/output/ownership-strict-final.log)。
- 完整浏览器 E2E **389/389（2.6m）**，退出 **0**，无失败或重试，保留既有断言。包括 Popover **30** 项、列选择 **14** 项、全部数值修补，以及既有浮层、表格、分页、设置保存失败与重试回归。验证第二页的顺序/勾选/详情、隐藏排序列后恢复 `aria-sort`、1280→960→1280、版本偏好边界、受控拒绝与卸载清理。[完整回归](../.local/round-3/output/e2e-full.log)。Popover 首次 **21/22** 暴露 Menu 关闭后遮罩需要额外点击，已修复嵌套菜单关闭时序；后续复核补齐 Select 指针作用域与拒绝关闭后的独立焦点离开回归，最终套件通过。[首次 Popover 记录](../.local/round-3/output/e2e-popover-first.log)。
- `npm.cmd run test:package` 退出 **0**：当前源码隔离真实 `consumer-a`/`consumer-b` tgz 完成安装、升级预演/应用与回退；每阶段明暗主题验证公开 Popover 类型、CSS、Portal、触发器 ref/事件、受控拒绝、Checkbox/Select、数值 Esc 与 Dialog 组合。普通、中文、含单引号 **3 类完整模板**均完成首次安装、verify、严格归属与浏览器消费；未执行三个模板的原生构建。[包消费日志](../.local/round-3/output/package.log)、[包结果](../.local/package-consumer-6sU92v/output/package-result.json)、[模板结果](../.local/template-consumer-Mp3aIC/output/template-result.json)。
- 隔离 Chromium 采集列表、显示列、详情、设置、新建弹窗、基本 Popover、Dialog/Popover 与 Select 组合的两主题、1280/960 宽 **32 张**截图，实际复核其中 **16 张**互补场景。无 pageerror、console error 或整页横向溢出，未覆盖产品 CSS/字体；窄窗口浮层受可用高度约束并内部滚动，长内容末尾操作与窗口四角避让由 E2E 验证。外观仍待用户确认。[页面检查](../.local/round-3/output/visual/result.json)。
- 正式 `npm.cmd run desktop:build` 退出 **0**，Rust release **19.97s**，NSIS x64 成功。正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **20:29:30 +08:00** 更新，**9,039,360 字节**，SHA-256 `bf1b1b15da88f6805099f72b7bad19c628613b09f1ce6e105f9303ed5ac14536`；[NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) 于 **20:29:34 +08:00** 更新，**2,036,221 字节**。两产物修改时间晚于本次构建开始，构建前无本工程运行实例，无需终止；Vite JS/CSS 文件名与最终 verify 一致。构建后只补文档，没有再改产品源码。[构建日志](../.local/round-3/output/desktop-build.log)、[命令与退出状态](../.local/round-3/output/desktop-build-status.json)、[产物摘要](../.local/round-3/output/desktop-artifacts.json)。

未使用 Computer Use；未验证原生 WebView2 操作、Windows 中文输入法、DPI、读屏器、安装/卸载或签名。保留既存 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 构建警告。未发布组件归档、打标签或升级真实消费项目；已有 0.2.0 归档 SHA-256 仍为 `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`，根目录总计划、第二轮与第三轮实施文档保持原样。组件生成器恢复材料留在本机 `.ui-history/`，不纳入提交。验收入口：正式 EXE → **所有项目 → 显示列**、**组件实验室 → 提示与浮层**、**设置 → 显示 UI 版本**。第三轮到此停止，等待源码复核。

## 2026-10-23 · 第二轮：NumberField 与单值 Slider（此前实际执行）

从 `main` 的 `607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1` 开始，保留仓库根两份实施文档。新增公共 NumberField / Slider 与 Props，复用 Field、Button、设计参数和十进制数值规则；Lab“输入与搜索”提供共享受控值、空值、拒绝更新和外部重置组合，Progress 越界输入保留。模板构建包装器补齐合法的组合短参数，版本页明确数值组件属于未发布源码。

- `npm.cmd run verify` 退出 **0**：**94/94 Node 测试**、类型检查、core / Lab 构建通过，包内规范 **26** 个链接有效；`node scripts/check-ui.mjs --strict` 退出 **0**。[verify](../.local/round-2/output/verify.log)、[严格归属](../.local/round-2/output/ownership-strict.log)。纯数值回归覆盖格点、正负小数、空值、非法配置及极端有限数；没有新增依赖或改动锁文件。
- 数值浏览器专项最终 **37/37**，现有相关回归 **64/64**，无重试：覆盖真实键盘/指针/粘贴、组合输入事件、草稿与受控拒绝、外部更新、表单取值与 reset、取消/禁用/卸载、窄容器明暗主题，以及既有字段、选择、分类和主要页面。[数值专项](../.local/round-2/output/e2e-numeric.log)、[既有回归](../.local/round-2/output/e2e-existing.log)。取消回归使用 Chromium CDP 的真实 `touchCancel`；独立 input 事件仅模拟辅助技术的输入路径，不等同实际读屏器验收。
- 独立复核修复了草稿步进按钮误禁用、后注册监听器取消 reset 的时序，以及滑块取消后的独立输入恢复问题。晚注册 `preventDefault`、真实取消、IME 外部更新/失焦及表单提交顺序复测通过，无 pageerror。[独立复核](../.local/round-2/output/numeric-lifecycle-review.json)。
- 隔离 Chromium 查看数值组合的 **1280 / 960** 宽与两主题，及列表、详情、设置、新建弹窗；无整页横向溢出或页面异常，未覆盖产品 CSS / 字体。长说明与错误可滚动完整查看，外观仍待用户确认。[页面检查](../.local/round-2/output/visual/result.json)。
- 名称/生成器专项 **11/11** 通过；`-dbmsi`、`-vbmsi`、`-db nsis`、重复/多值、`--no-bundle`、`--`、带值短选项及原参数逐项转发均有回归。包装器联动真实预检验证 Windows 单引号名与 NSIS/MSI 选择；实际 Tauri CLI **2.8.4** 完成 **16** 项 `--help` 解析探针，未执行 hook 或 Rust/MSI/NSIS 编译。[名称专项](../.local/round-2/output/desktop-name-tests.log)、[CLI 解析](../.local/round-2/output/cli-bundle-parse.json)。
- `npm.cmd run test:package` 退出 **0**：当前源码隔离 `consumer-a` / `consumer-b` 测试包完成真实安装、升级预演/应用、回退，以及每阶段明暗主题的公开组件 / Props / CSS 和受控数值组合检查，页面及控制台错误均为空。流程还完成普通、中文、单引号 **3 类完整模板**的首次安装、verify、严格归属与浏览器消费；没有执行三个模板的原生构建。保护文件未被流程改写，不覆盖正式 releases。[包消费日志](../.local/round-2/output/package.log)、[包结果](../.local/package-consumer-ZkxZDf/output/package-result.json)、[模板结果](../.local/template-consumer-ET9G2d/output/template-result.json)。
- 最终 `npm.cmd run desktop:build` 退出 **0**，Rust release **17.13s**，NSIS x64 打包成功。正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **19:39:34 +08:00** 更新，**9,036,288 字节**，SHA-256 `b06dd8466e43ce81453af2d5725fc31f3ea12a34632c53afd956ea8a548b3043`；NSIS 安装包于 **19:39:37 +08:00** 更新，**2,033,206 字节**。两产物修改时间晚于本次构建开始；构建前未发现运行中的本工程实例，无需终止。最终 Vite JS / CSS 与 verify 构建文件名一致。[构建日志](../.local/round-2/output/desktop-build.log)、[命令与退出状态](../.local/round-2/output/desktop-build-status.json)、[产物摘要](../.local/round-2/output/desktop-artifacts.json)。

未使用 Computer Use；未验证本轮原生 WebView2 操作、Windows 中文输入法、DPI、读屏器、安装/卸载或签名，未运行全量 E2E。保留既存 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 构建警告。未发布正式组件归档或升级真实消费项目；已有 0.2.0 归档 SHA-256 仍为 `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`，根目录两份实施文档哈希未变。组件生成器恢复材料保留于本机 `.ui-history/`，不纳入源码提交。验收入口：正式 EXE → **组件实验室 → 输入与搜索 → 数值参数设置**；“版本与交接”可查看未发布与固定包的区别。第二轮到此停止，等待源码复核，不自动进入第三轮。

## 2026-10-23 · 第一轮：交付流程修复与版本说明（此前实际执行）

生成器保留含 ASCII 单引号的原始显示名并给出 Windows 交付提示；模板在 Tauri `beforeBuildCommand` 中、网页和 Rust 编译前检查实际 Windows NSIS 名称。预检处理基础 / Windows JSON 配置、Tauri 已解析的 CLI 覆盖及 bundle 选择，`desktop:build:exe` 明确只编译 EXE。页面“版本与交接”改为直接消费已有 0.2.0 归档，列出工作目录、首次安装、verify 与启动；维护者发布独立说明，区分开发源码与固定包。公共组件 API、依赖及版本未改。

- `npm.cmd run verify` 最终退出 **0**：**87/87 Node 测试**、类型检查及 core / Lab 构建通过，包内规范 **26** 个链接有效；严格归属检查通过。[verify](../.local/round-1/output/verify-complete.log)、[严格归属](../.local/round-1/output/ownership-strict.log)。初轮发现新增 CHANGELOG 链接与重复 VALIDATION 链接的包内重定位缺口，已修复转换并补齐隔离包夹具的 CHANGELOG，没有删除或放松检查。
- `npm.cmd run test:template -- ./releases/mono-ui-core-0.2.0.tgz` 最终通过普通、中文、含单引号 **3 类完整生成应用**的首次安装、verify、严格归属及深浅主题浏览器消费，核对名称 / 标识 / 运行版本 / 固定依赖 / 锁文件 / 归档摘要；拒绝覆盖已有目标，预检失败后文件不变。源模板、生成器及固定归档均核对未被检查改写。[日志](../.local/round-1/output/template-final.log)、[完整结果](../.local/template-consumer-yiU5Vz/output/template-result.json)。这项检查没有执行三个生成应用的 Rust / NSIS 构建。
- 在实际安装的单引号项目运行 `npm.cmd run desktop:build`，预期退出 **1**，实际 Tauri hook 明确拒绝，未开始 Vite / Rust 编译、未产生 EXE。[真实入口日志](../.local/round-1/output/generated-quote-preflight.log)。CLI 另输出 `Failed to parse version 2 for crate tauri` 的版本探测信息，随后仍进入 hook；此结果只证明提前拒绝。名称与参数专项 **10/10** 覆盖配置合并、字符串 / 数组目标、重复 / 附着 / 多值参数、非 Windows 和仅 EXE 路径。[专项日志](../.local/round-1/output/names-tests.log)。
- 使用本机 MakeNSIS **v3.08** 和当前 CLI **2.8.4** 构建生成的 `utils.nsh` 最小复现：普通 / 中文名称宏编译退出 **0**，含单引号退出 **1**，仍报 `NSISCOMCALL requires 4 parameter(s), passed 7`。宏文件 SHA-256 与本轮正式 Lab 构建后的文件一致；未运行探针安装程序。此项证明限制仍存在，不声称底层转义已修复。[结果](../.local/round-1/output/nsis-name-probe.json)。
- 现有页面浏览器回归 **28/28**（`current-ui` / `workbench`）；隔离 Chromium 检查版本页命令与上下滚动，以及列表、详情、设置、新建弹窗的明暗主题，1280 / 960 宽下无 pageerror 或横向溢出。版本页截图已复核，无产品 CSS / 字体覆盖。[E2E](../.local/round-1/output/e2e.log)、[页面检查](../.local/round-1/output/page-check.json)。
- 正式 `npm.cmd run desktop:build` 退出 **0**，Rust release **15.14s**，NSIS x64 成功。正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **18:41:00 +08:00** 更新，**9,032,704 字节**，SHA-256 `87f27476984d1f5ef69bd7a753106a2abac7ab69e51fa9590c3c3fe73f7a5fbf`；NSIS 安装包于 **18:41:03 +08:00** 更新，**2,027,202 字节**。构建前未发现运行中的本工程实例，无需终止。[构建日志](../.local/round-1/output/desktop-build.log)、[产物摘要](../.local/round-1/output/desktop-artifacts.json)。后续仅修改交付脚本、文档及测试，最终 verify 的 Lab JS / CSS 文件名与本次桌面构建一致。

未使用 Computer Use，未操作原生 WebView2、DPI、读屏器或安装 / 卸载，未重跑全量 E2E 或合成版本升级回退。保留正式构建的 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 既存警告。未发布新组件包或升级真实消费项目；固定 0.2.0 归档 SHA-256 仍为 `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`。验收入口：正式 EXE → **版本与交接**。第一轮未新增基础控件，第二轮尚未开始。

## 2026-10-23 · Notice 手动关闭与项目页体验（此前实际执行）

移除实验室分类容器的浅灰长线，保留 TabBar 选中短线。“所有项目”新增“体验 Notice”，在列表上方显示持续的本地数据说明；没有自动关闭计时，重复点击不叠加，搜索、排序、分页、保存结果及切页再返回都保留，点击 × 后返回入口焦点。演示状态不写存档，与真实持久错误独立；刷新 / 重启后重新开始。公共 Notice 兼容扩展 `onDismiss` / `dismissLabel` / `NoticeProps`，父组件决定关闭是否生效；实验室补充同一组件的交互示例与代码。

- `npm.cmd run verify` 通过，含 **83/83 Node 测试**、类型与 core / Lab 构建；严格归属检查通过。[verify](../.local/notice-demo/output/verify.log)、[严格归属](../.local/notice-demo/output/ownership-strict.log)。
- 全量浏览器回归 **276/276（1.4m）**。新增 8 项覆盖深浅主题 / 960 与 1280、鼠标与 Enter / Space、关闭回焦、重复触发、时间经过 / 页面操作 / 切页不关闭、不写原存档、真实错误独立保留、保存 Toast 自动退出但 Notice 仍存在，以及 Lab 示例状态保留。[E2E](../.local/notice-demo/output/e2e.log)。隔离 Chromium 查看列表、详情、设置、新建弹窗与 Notice 示例，截图已复核，无 pageerror 或横向溢出，无产品 CSS / 字体覆盖。[页面记录](../.local/notice-demo/output/visual-check.json)。
- `npm.cmd run test:package` 通过真实测试 tgz 安装、升级、回退及完整模板消费；新增 Notice 公开类型、旧调用、关闭请求被拒绝、接受与重开、超过 5 秒仍保留、默认 / 自定义关闭名及键盘检查。[包消费](../.local/notice-demo/output/package.log)。
- `npm.cmd run desktop:build` 退出 **0**，正式 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 于 **15:45:06 +08:00** 更新，NSIS x64 成功；桌面快捷方式指向本轮 EXE，内嵌 JS / CSS 与 dist 逐字节一致。构建前未发现运行实例，无需终止。[构建日志](../.local/notice-demo/output/desktop-build.log)、[快捷方式及产物](../.local/notice-demo/output/desktop-artifacts.json)、[内嵌资源](../.local/notice-demo/output/embedded-assets.json)。

未使用 Computer Use，未做原生 WebView2 操作、DPI、读屏器或安装 / 卸载验收；保留 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 既存构建警告。未改组件版本、覆盖固定 0.2.0 包或升级真实消费项目。验收入口：桌面快捷方式 → 所有项目 → 体验 Notice，等待并操作列表后点 ×；组件实验室 → 状态与反馈也有可关闭示例。

## 2026-10-23 · 实验室分类复用 TabBar（此前实际执行）

组件实验室顶部八类改为与项目列表相同的公共 TabBar，选中态使用共享下划线；公共 TabBar 在窄容器中按项换行。保留单类别挂载、受控参数、临时状态清理和滚动复位，内容区域使用当前类别名称。不改变公共调用参数或固定 0.2.0 包。

- `npm.cmd run verify` 通过，含 **83/83 Node 测试**、类型与 core / Lab 构建；严格归属检查通过。[verify](../.local/category-tabbar/output/verify.log)、[严格归属](../.local/category-tabbar/output/ownership-strict.log)。
- 相关浏览器回归 **22/22**，追加窄容器换行回归 **1/1**：覆盖与项目状态 TabBar 的实际字体、尺寸和下划线一致性，1280 / 960 深浅主题、键盘焦点不被吸顶栏遮挡、原分类清理与浮层回焦，以及 800 宽浏览器下真实换行、完整标签和最后项操作；800 仅验证窄容器，不代表 Windows 最小窗口范围变化。[分类与实验室](../.local/category-tabbar/output/e2e-categories.log)、[换行](../.local/category-tabbar/output/e2e-wrap.log)。隔离 Chromium 另检查列表、详情、设置、新建弹窗和分类页，无页面异常或横向溢出，未覆盖产品 CSS 或字体。[页面记录](../.local/category-tabbar/output/visual-check.json)。
- `npm.cmd run test:package` 通过真实测试 tgz 安装、升级、回退及完整模板首次安装 / verify / 浏览器消费；未覆盖正式归档。[包消费日志](../.local/category-tabbar/output/package.log)。
- `npm.cmd run desktop:build` 退出 **0**，正式 EXE 于 **15:20:31 +08:00** 更新，NSIS x64 打包成功。桌面 `Mono UI Studio.lnk` 的目标已核对为本轮 [正式 EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)，其内嵌 JS / CSS 与本轮 dist 逐字节一致；构建前没有运行中的 Mono UI 实例，无需终止。[构建日志](../.local/category-tabbar/output/desktop-build.log)、[快捷方式与产物校验](../.local/category-tabbar/output/desktop-artifacts.json)、[内嵌资源校验](../.local/category-tabbar/output/embedded-assets.json)。

未使用 Computer Use，未做本轮原生 WebView2 操作、DPI、读屏器或安装 / 卸载验收；未重跑全量 E2E。保留既存 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 构建警告。请从桌面快捷方式进入“组件实验室”，确认顶部分类与“所有项目”页签一样使用下划线选中态。

## 2026-10-23 · Toast 进出场动效（此前实际执行）

公共 Toast 新增轻微位移与淡入淡出，沿用 180ms / 120ms 公共动效参数。Provider 关闭时保留视觉退出过程，关闭项立即 inert、不可点击且移出可访问目标；动画结束不重复回焦。容量满时优先移除退出项，保留仍活动的消息；退出中同文可重发。连续 Esc 会在同一次真实事件传播前释放已关闭的 Radix 层，避免吞掉关闭 Dialog 的下一次按键。减少动态效果时明确关闭动画。公开接口、5 秒默认寿命、暂停及业务持久提示规则不变；图三所示项目保存成功继续只显示 Toast，失败使用 Notice 与重试。分类导航本轮未修改：Lab 是公共 Button 组合，项目筛选是公共 TabBar。

- `npm.cmd run verify` 通过，含 **83/83 Node 测试**、类型及 core / Lab 构建；严格归属检查通过。[verify](../.local/toast-motion/output/verify-final.log)、[严格归属](../.local/toast-motion/output/ownership-strict.log)。
- 完整浏览器回归 **267/267（2.2m）**，无跳过或自动重试，新增 9 项实际动效中间帧、退出生命周期、关闭中重发、容量边界、重复回焦、Dialog 迁移与连续 Esc、同事件立即关闭、减少动态效果回归。最后收紧 Dialog 的指针覆盖只针对 open Toast，再跑相关反馈与动效 **19/19（8.0s）**。初轮并行测试因共享 Vite 被另一 runner 关闭出现连接拒绝，随后统一串行运行；开发中发现的减少动态效果优先级与退场吞 Esc 问题已修复。[完整回归](../.local/toast-motion/output/e2e-final.log)、[最终专项](../.local/toast-motion/output/feedback-final.log)。
- `npm.cmd run test:package` 通过真实合成 tgz 安装、升级、回退与完整模板首次安装 / verify / 浏览器检查，23 个包内规范链接有效；等待退出完成后保留原数量、暂停与焦点断言。[日志](../.local/toast-motion/output/package-final.log)、[包消费结果](../.local/package-consumer-5StFo4/output/package-result.json)、[模板结果](../.local/template-consumer-nJvKIT/output/template-result.json)。此后仅收紧 Dialog 的关闭态指针样式，使用上述 19 项相关回归和最终桌面构建复查，未再次打测试包。
- 隔离 Chromium 查看 Lab Toast / Notice、真实保存成功提示、列表、详情、设置、新建弹窗的深浅主题，含 960×680 列表；无横向溢出或 pageerror，静态截图已复核。使用正常动效偏好，无字体与产品 CSS 覆盖；动画中间状态由专项浏览器回归验证。[页面记录](../.local/toast-motion/output/visual-check.json)。
- 默认 `desktop:build` 因正在运行的 `target/release/mono-ui-studio.exe`（PID 69848）被占用而失败，实际返回 `failed to remove file / 拒绝访问 / os error 5`。[原失败日志](../.local/toast-motion/output/desktop-build.log)。未终止用户程序；仅在构建进程设置 `CARGO_TARGET_DIR=.local/toast-motion/desktop-target` 生成独立产物。最终构建退出 **0**，Rust release **15.35s**，NSIS x64 成功。[最终构建日志](../.local/toast-motion/output/desktop-build-final.log)、[产物摘要](../.local/toast-motion/output/desktop-artifacts.json)。本轮 [EXE](../.local/toast-motion/desktop-target/release/mono-ui-studio.exe) **9,031,168 字节**（14:58:12 +08:00），[安装包](<../.local/toast-motion/desktop-target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,026,542 字节**（14:58:15 +08:00）；常规 target 下的旧 EXE 没有更新。

未使用 Computer Use，未做本轮原生 WebView2 操作、DPI、读屏器、安装 / 卸载或签名验收；保留既存 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 构建警告。源码变更记入未发布 CHANGELOG，未升级依赖、重发 0.2.0 固定包或升级真实消费项目；归档 SHA-256 仍为 `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`。请关闭旧窗口，打开本轮独立 EXE，在“组件实验室 → 状态与反馈 → Toast”发送并关闭通知，或在“所有项目”新建一条测试记录，检查淡入淡出是否自然。视觉仍待用户确认。

## 2026-10-23 · 组件实验室分类切换（此前实际执行）

顶部八个公共 Button 现在切换实际展示类别，默认“按钮”，使用 secondary / aria-pressed 表达当前选中项；页面只挂载一个类别。切换后主内容区回到顶部，顶栏与侧栏保持位置，支持 Tab、Enter / Space。保留受控示例参数，清理临时反馈、弹窗打开状态和实验室示例 Toast；模拟任务离开类别即停止，回来从等待开始恢复。项目操作 Toast 与持久错误不受清理影响。Notice 示例更名为“Notice / 页面提示”，仍位于“状态与反馈”。公共组件、接口与固定发布包未改动。

- `npm.cmd run verify` 通过：类型、**83/83 Node 测试**、core / Lab 构建；严格归属检查通过。[verify](../.local/lab-categories/output/verify.log)、[严格归属](../.local/lab-categories/output/ownership-strict.log)。
- 完整浏览器回归 **258/258（1.7m）**，无跳过或自动重试。新增 7 项分类检查覆盖两种窗口与深浅主题、单类别挂载、选中 ARIA、键盘与焦点、滚动复位、受控参数保留、任务卸载、重复通知清理及业务通知保留；既有组件回归改为先进入对应类别，原行为断言保留。专项首轮 4 项测试错误地用 class 检查 Button 变体，按现有 `data-variant` 更正观测后完整通过，未改产品样式迎合测试。[E2E 日志](../.local/lab-categories/output/e2e.log)。
- 实际源码页面以隔离 Chromium 检查组件分类、Notice、项目列表、详情、设置、新建弹窗的深浅主题，覆盖 1280×880 与 960×680；无文档横向溢出或 pageerror。已复核截图，未覆盖字体或产品 CSS。[检查记录](../.local/lab-categories/output/visual-check.json)、[默认分类](../.local/lab-categories/output/light-categories-buttons.png)、[窄窗分类](../.local/lab-categories/output/dark-categories-data-min.png)。维护中的 UI 审计采集脚本同步分类入口，`node --check` 通过；本轮截图使用 `.local` 内的定向脚本。
- `npm.cmd run desktop:build` 退出 **0**，Rust release **20.24s**，NSIS x64 成功。[EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) **9,032,192 字节**（14:20:19 +08:00），[安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,029,332 字节**（14:20:21 +08:00）。[构建日志](../.local/lab-categories/output/desktop-build.log)、[大小 / 时间 / SHA-256](../.local/lab-categories/output/desktop-artifacts.json)。

未使用 Computer Use，未进行本轮原生 WebView2、DPI、读屏器或安装 / 卸载验收；未重跑真实包消费，core、依赖和 0.2.0 固定包均无修改。构建保留既存 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 警告。请启动本轮 EXE，在“组件实验室”切换顶部类别，确认仅显示该类；“状态与反馈”内可查看 Notice 与 Toast，窄窗口中分类按钮允许换行。视觉仍待用户确认。

## 2026-10-23 · 项目保存成功改为短时通知（此前实际执行）

截图中的“已保存到此设备的本地示例数据。”原来是列表内持续显示的 Notice。本轮只在 UI Lab 的记录保存成功路径复用公共 positive Toast：右下显示，带 X，默认 5 秒关闭，悬停/聚焦/窗口失焦暂停；新建、删除和重试保存使用相同行为。下一次写入先撤回旧成功通知，失败仍保留未保存说明与重试入口。记录读取保护、恢复备份键、复制失败及设置提示继续使用既有流程，没有为 Notice 增加全局计时或改公共接口。

- `npm.cmd run verify` 通过：类型、**83/83 Node 测试**、core/Lab 构建；严格归属检查通过。[verify](../.local/save-toast/output/verify.log)、[严格归属](../.local/save-toast/output/ownership-strict.log)。
- 完整浏览器回归 **251/251（1.7m）**，无跳过或自动重试。新增明暗主题的 X/F8/Esc 关闭与回焦、聚焦暂停、5 秒关闭、成功转失败撤回旧消息、持久错误及重试成功；原详情、菜单、排序、分页和存储保护断言保留。专项首轮两项因测试暂停时钟未推进 Dialog 异步回焦失败，补上明确两帧推进后保留原回焦断言，最终全套通过。[E2E 日志](../.local/save-toast/output/e2e.log)。
- 复核列表、详情、设置和新建弹窗明暗主题，以及 960×680 列表；截图为真实源码应用的隔离 Chromium，无字体或 CSS 覆盖，未发现文档横向溢出或 pageerror。[检查记录](../.local/save-toast/output/visual-check.json)、[浅色列表](../.local/save-toast/output/light-list-min.png)、[深色列表](../.local/save-toast/output/dark-list-min.png)。
- `npm.cmd run desktop:build` 退出 **0**，Rust release **14.97s**，NSIS x64 成功。[EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) **9,030,656 字节**（13:56:25 +08:00），[安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,030,199 字节**（13:56:28 +08:00）。[构建日志](../.local/save-toast/output/desktop-build.log)、[产物摘要](../.local/save-toast/output/desktop-artifacts.json)。

本轮没有改 core、依赖、版本或固定归档；`0.2.0` 包的 SHA-256 仍为 `2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`，未重跑包消费。未使用 Computer Use，未做本轮 EXE 原生操作、DPI 或安装/卸载验收；构建保留既存 `STATIC_VCRUNTIME` 与 `__TAURI_BUNDLE_TYPE` 警告。请关闭旧程序后启动本轮 EXE，在“所有项目”新建一条测试记录，确认右下通知可点 X，也会在未悬停/聚焦时自动消失。

## 2026-10-22 · 内部固定版本与独立应用模板（此前实际执行）

内部组件版本固定为 **@mono-ui/core 0.2.0**，workspace、版本常量、Lab 精确依赖及相关锁条目同步；Lab 和生成应用自己的 npm/Cargo/Tauri 产品版本仍为 **0.1.0**，没有升级现有依赖或真实业务项目。生成器兼容旧调用，新增 `--display-name` 与 `--identifier`，分别配置机器名、显示名和应用身份；npm/Cargo/Rust 入口/默认 EXE、窗口/HTML/AppShell 品牌保持对应，已有目录拒绝覆盖。

正式产物为 [mono-ui-core-0.2.0.tgz](../releases/mono-ui-core-0.2.0.tgz)（75,095 字节）及 [校验元数据](../releases/mono-ui-core-0.2.0.tgz.json)，SHA-256：`2943c60f37cd00f9170796558538a91d9c1f27f2e47d7ff60fd7369852b958aa`。实际包含 58 个文件，涵盖当前公开 JS、类型、CSS、API/组件文档和规范快照。发布前确认没有既有正式包；本轮执行 `ui:release` 生成，不覆盖旧版本，不向公共 npm 发布或打标签。

| 检查 | 本轮实际结果 |
| --- | --- |
| `npm.cmd run verify` / `npm test` | 通过：类型、完整组件/Lab 构建及 **83/83 Node 测试**。新增生成器名称与目标保护、发布版本一致性与排他写入回归；保留全部既有测试。[日志](../.local/internal-020/output/verify.log)。 |
| 严格归属 | 通过，未出现平行控件、深层导入或页面视觉覆盖。[日志](../.local/internal-020/output/ownership-strict.log)。 |
| `npm.cmd run test:e2e -- --workers=4` | **247/247（1.7m）**，无跳过或自动重试，排序、分页、SelectField 与原有页面行为保留。[日志](../.local/internal-020/output/e2e.log)。 |
| `npm.cmd run test:package` | 实际合成版本 tgz 安装、升级、回退通过；新增完整模板生成、首次安装、verify、严格归属和明暗浏览器检查。[结果](../.local/package-consumer-yy88Q7/output/package-result.json)、[日志](../.local/internal-020/output/package-check.log)。 |
| `npm.cmd run ui:release` | 退出码 **0**；发布流程的严格归属、类型、**83/83 Node 测试**、组件编译与 pack 均通过。tgz 与元数据均使用排他写入；已有文件和竞争覆盖拒绝由回归验证。[日志](../.local/internal-020/output/release.log)。 |
| 最终正式包 `test:template` | **通过**。`legacy-workbench` 与 `atelier-desktop2` 分别使用默认名及中文/空格/引号/`&` 显示名。覆盖默认包查找、已有目标逐文件不变、首次安装、verify、页面启动、title/品牌、运行版本 **0.2.0**、锁文件精确 file 依赖/SHA-512、vendor/元数据/ui-system 的 SHA-256 一致及 23 个包内规范链接。[结果](../.local/template-consumer-j2EkYc/output/template-result.json)、[日志](../.local/internal-020/output/template-final.log)。 |
| 页面与隔离 | 两个完整生成应用均在隔离 Chromium 中验证明暗主题、共享样式、Dialog 及示例回调，无 console/pageerror；复核了中文显示名的两张实际截图。所有合成输入、安装与构建位于 `.local/`，未替换用户项目或存档。 |
| Lab Windows 构建 | `npm.cmd run desktop:build` 退出码 **0**，Rust release **20.81s**，NSIS x64 成功。[EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) **9,031,168 字节**，[安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,027,667 字节**。[日志](../.local/internal-020/output/desktop-build.log)、[产物摘要](../.local/internal-020/output/desktop-artifacts.json)。 |
| 普通名称生成应用 Windows 构建 | 完整生成的 `legacy-workbench` 执行 `desktop:build` 退出码 **0**，首次 Rust release **1m 04s**，实际 `legacy-workbench.exe` 与 NSIS 均成功；EXE 产品资源名为 `legacy-workbench`，版本 `0.1.0`。[日志](../.local/internal-020/output/generated-legacy-desktop-build.log)。 |
| 中文显示名生成应用 Windows 构建 | 另用最终包隔离生成 `atelier-cn3`，显示名为 `苏忆 工作台 & “3”`、标识 `cn.suvenir.atelier3`；首次安装、verify、`desktop:build` 均退出 **0**，Rust release **1m 03s**。实际 [atelier-cn3.exe](../.local/template-consumer-j2EkYc/workspace/projects/atelier-cn3/src-tauri/target/release/atelier-cn3.exe) **8,978,944 字节**，NSIS **1,973,996 字节**；两份产物的 Windows 产品资源名与显示名称一致，产品版本为 `0.1.0`。[日志](../.local/internal-020/output/generated-cn-desktop-build.log)、[三种名称产物摘要](../.local/internal-020/output/generated-artifacts.json)。 |

**已发现的 Windows 限制：** `atelier-desktop2` 的页面名称、配置与 EXE 文件名均正确，EXE 编译成功，但包含 ASCII 单引号的显示名在 Windows 产品资源中多出转义反斜线，NSIS 快捷方式宏报 `NSISCOMCALL requires 4 parameter(s), passed 7`，完整 `desktop:build` 退出码 **1**。[失败日志](../.local/internal-020/output/generated-desktop-build.log)。当前 Tauri CLI 未提供独立的快捷方式名称参数，`startMenuFolder` 也不能改变有问题的文件名；本轮未复制或改写上游安装宏。模板 [README](../templates/desktop/README.md) 已明确 Windows 成品应避免 ASCII 单引号，建议中文引号；没有静默替换用户名称或更改失败夹具来掩盖结果。

未使用 Computer Use，未启动 EXE 操作原生 WebView2、DPI、读屏器或安装/卸载，也未做签名与自动更新验收。构建保留 `STATIC_VCRUNTIME` 弃用和 `__TAURI_BUNDLE_TYPE` 警告。正式包生成后仅补充模板限制与本页记录，未改包内组件源码或覆盖归档。生成命令与后续安装方式见 [VERSIONING](VERSIONING.md)；请在生成应用“工作台”检查品牌、窗口标题、UI 0.2.0、主题切换及“新建内容”示例，视觉仍待用户确认。

## 2026-10-22 · SelectField 鼠标选择后高亮修复（此前实际执行）

复现用户截图：鼠标选完每页数量，Radix 返回的真实焦点仍被浏览器判断为 focus-visible，共享 input 样式也持续显示 halo。修复放在公共 SelectField：保留回焦，区分指针与键盘输入；鼠标选完恢复普通边框，键盘确认、Esc 和 Tab 返回保留焦点环，打开态、错误色与强制颜色模式保持可用。API 和 CHANGELOG 已更新，页面未覆盖控件样式。

- `npm.cmd run verify` 通过，含 **60/60 Node 测试**、类型和完整构建；严格归属检查通过。[verify 日志](../.local/select-focus/output/verify.log)、[归属日志](../.local/select-focus/output/ownership-strict.log)。
- 最终完整浏览器回归 **247/247（1.6m）**，无跳过或自动重试；新增 5 项真实分页、弹窗、错误选择器、混合输入与强制颜色回归，既有回焦断言全部保留。专项首轮新增用例引用了错误类型中不存在的选项，修正夹具选项名称后纳入完整回归，没有修改产品行为以迎合测试。[E2E 日志](../.local/select-focus/output/e2e.log)。
- 复核列表、详情、设置、新建弹窗的深浅主题，列表为 960×680，其他页面为 1280×880；鼠标选完仍持有焦点，但 shadow/outline 为 none，键盘返回恢复焦点环，pageerror 为 0。[状态记录](../.local/select-focus/output/visual-check.json)。截图保留在同目录，未覆盖字体或产品 CSS。
- `npm.cmd run desktop:build` 退出码 **0**，Rust release 14.13s，NSIS x64 成功。[日志](../.local/select-focus/output/desktop-build.log)、[大小/时间/SHA-256](../.local/select-focus/output/desktop-artifacts.json)。[EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) **9,031,168 字节**（22:46:41 +08:00），[NSIS](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,026,414 字节**（22:46:43 +08:00）。

未使用 Computer Use，未做本轮原生 WebView2、DPI、读屏器或安装/卸载验收；未重跑真实包消费。保留既存 STATIC_VCRUNTIME 与 `__TAURI_BUNDLE_TYPE` 构建警告，依赖、版本、存档及旧行为测试未改动。请在“所有项目 → 每页数量”鼠标选择一项，确认关闭后高亮消失，再用 Tab/Shift+Tab 返回检查键盘焦点。

## 2026-10-22 · 独立受控 Pagination（此前实际执行）

core 新增 Pagination/PaginationProps，复用 Button 与 SelectField，提供受控页码、范围、总数及可选每页数量。异常参数只归一化显示，不触发纠正回调；零条和单页禁用翻页，末页范围不越界。Lab 按“筛选 → 完整结果稳定排序 → 分页”处理，默认 10 条，可选 5/10/20；当前页全选，换页清空勾选，排序/搜索/筛选/数量变化同时回第一页。删除收敛页码，新建保留默认排序置顶，详情/菜单继续绑定记录 ID，翻页/排序不写存档且保留持久错误。公开文档、组件示例和真实包消费同步更新；未扩展批量操作、虚拟滚动或可编辑表格。

| 检查 | 本轮实际结果 |
| --- | --- |
| `npm.cmd run verify`（包含 `npm test`） | 通过：归属报告、core/Lab 类型检查、**60/60 Node 测试**、组件及完整应用构建。[日志](../.local/pagination/output/verify.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过，无平行控件、深层导入或页面视觉覆盖。[日志](../.local/pagination/output/ownership-strict.log)。 |
| 分页专项浏览器回归 | core **19/19**、完整项目列表明暗 **16/16**，并纳入最终全套回归。覆盖受控拒绝、异常参数、零条/单页/末页、键盘/ARIA、先排序后切页、当前页全选/半选与清空、筛选缩页、末页最后一条/唯一记录删除、两种菜单和 Dialog 回焦、新建回第一页、存档与持久错误保护。全部使用隔离数据。[项目专项日志](../.local/pagination/output/project-pagination-final.log)。 |
| `npm.cmd run test:e2e -- --workers=4` | 最终完整回归 **242/242（2.2m）**，无跳过或自动重试；保留原 207 项，新增 35 项。[日志](../.local/pagination/output/e2e-final.log)。 |
| `npm.cmd run test:package` | 物理 tgz 安装 → 测试版升级 dry-run/apply → 回退全部通过，每阶段类型/生产构建、明暗主题及 23 个包内规范链接通过。分页覆盖公开类型、受控拒绝、键盘、零条/单页/末页、数量选择和消费方切页，原排序与其他控件检查保留。源版本及锁文件未改动。[结果](../.local/package-consumer-3jkfq6/output/package-result.json)、[日志](../.local/pagination/output/package-check.log)。 |
| 实际页面与布局 | 复核列表、详情、设置、新建弹窗及分页示例的明暗主题，检查 1280×880 与 960×680 的范围、末页、数量菜单和空结果；无文档或分页横向溢出，公共控件高 36px，pageerror 为 0。20 张原始临时截图使用隔离 Chromium、reduced-motion，无字体或产品 CSS 覆盖。[布局记录](../.local/pagination/output/visual-check.json)。 |
| `npm.cmd run desktop:build` | 退出码 **0**；Vite、Rust release（19.46s）与 NSIS x64 打包成功。[日志](../.local/pagination/output/desktop-build.log)、[产物大小/时间/SHA-256](../.local/pagination/output/desktop-artifacts.json)。 |

全套浏览器首轮 241/242：旧归属测试仍要求一个 Select，新增每页数量后已有两个；最终明确验证项目类型和每页数量均来自公共 SelectField，保留全部按钮归属断言。已有反馈测试的 status 定位限定到 Notice，以免与分页范围的 status 混淆；没有删除行为断言或增加自动重试。

本轮 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) **9,030,656 字节**（2026-10-22 22:11:36 +08:00），[NSIS](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,028,680 字节**（22:11:40 +08:00）。构建后仅补验证文档，产品源码未再修改。未使用 Computer Use，未启动本轮 EXE 操作原生 WebView2，未做原生 DPI、读屏器、安装/卸载或签名验收。保留既存 STATIC_VCRUNTIME 与 `__TAURI_BUNDLE_TYPE` 警告，未升级依赖、发布组件或操作真实消费项目。

验收入口：“所有项目”把每页数量改为 5（默认 7 条示例可分两页），查看当前范围与末页；勾选后翻页应清空，排序/搜索/筛选/数量变化应回第一页。窄窗口和明暗主题下均可操作；“组件实验室 → 数据展示 → Pagination”可独立体验 23 条总数的分页。删除边界已在隔离回归覆盖，无需删除有价值的记录。视觉仍待用户确认。

## 2026-10-22 · DataTable 受控排序（此前实际执行）

现有 DataTable 兼容增加 Column.sortable、sort/onSortChange 和公开排序类型，复用 Button 表头、原生 table 与当前列 aria-sort；父组件不接受状态时不提前推进。项目列表支持名称/更新日期，对筛选副本整体稳定排序，清除恢复 records 默认顺序、新建恢复置顶，不因排序写存档。排序/搜索/筛选变化由 Lab 清空勾选；详情及两种菜单继续按记录 ID 操作。工具区在日期列隐藏和空结果时保留排序状态与清除入口；组件示例、API、CHANGELOG 和真实包消费检查同步更新，没有进入分页。

| 检查 | 本轮实际结果 |
| --- | --- |
| `npm.cmd run verify`（包含 `npm test`） | 通过：归属报告、core/Lab 类型检查、**56/56 Node 测试**、组件及完整应用构建。[日志](../.local/data-table-sorting/output/verify.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过，无平行控件、深层导入或页面视觉覆盖。[日志](../.local/data-table-sorting/output/ownership-strict.log)。 |
| 排序专项浏览器回归 | 项目列表明暗 **10/10**，core 受控契约 **7/7**；覆盖拒绝回调、循环/切列、Enter/Space、焦点与 ARIA、旧调用、稳定顺序、冻结输入、勾选独立/业务清空、无存档写入、空结果/隐藏列清除、新建置顶和同名不同 ID 的详情/菜单目标。[项目日志](../.local/data-table-sorting/output/project-sorting-initial.log)、[core 日志](../.local/data-table-sorting/output/core-contract-final.log)。 |
| `npm.cmd run test:e2e -- --workers=4` | 最终完整回归 **207/207（1.3m）**，无跳过或自动重试；保留原 190 项，新增 17 项。[日志](../.local/data-table-sorting/output/e2e-complete.log)。 |
| `npm.cmd run test:package` | 物理 tgz 安装 → 测试版升级 dry-run/apply → 回退全部通过，每阶段类型/生产构建、明暗主题和 23 个包内规范链接通过。新增公开排序类型、消费方副本排序、稳定数字顺序、鼠标/Enter/Space/ARIA、恢复原序与旧调用检查；原检查保留，源版本和锁文件未改动。[结果](../.local/package-consumer-AvUwYl/output/package-result.json)、[日志](../.local/data-table-sorting/output/package-check.log)。 |
| 实际页面与布局 | 检查列表、详情、设置、新建弹窗及数据组件示例的明暗主题；1280×880 与 960×680，排序标题无裁切，表头按钮高 30px，无文档横向溢出，pageerror 为 0。14 张临时原始截图保留在本轮 `.local`，使用隔离 Chromium、reduced-motion，未覆盖产品字体/CSS。[布局记录](../.local/data-table-sorting/output/visual-check.json)。 |
| `npm.cmd run desktop:build` | 退出码 **0**；Vite、Rust release（19.57s）与 NSIS x64 打包成功。[日志](../.local/data-table-sorting/output/desktop-build.log)、[产物大小/时间/SHA-256](../.local/data-table-sorting/output/desktop-artifacts.json)。 |

新焦点测试最初错误要求 ghost Button 有阴影，随后发现即时读取会命中 120ms 边框过渡的透明首帧；最终检查等待已有可见焦点边框，保留键盘、ARIA、焦点和不提交表单断言。修正的是测试观测方式，没有修改产品焦点样式或增加自动重试。

本轮 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) **9,030,144 字节**（2026-10-22 21:38:12 +08:00），[NSIS](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,028,091 字节**（21:38:15 +08:00）。构建后仅测试等待和验证文档变化，产品源码未再修改。没有使用 Computer Use、启动本轮 EXE 操作 WebView2，未做原生 DPI、读屏器、安装/卸载或签名验收。保留既存 STATIC_VCRUNTIME 和 `__TAURI_BUNDLE_TYPE` 构建警告，未升级依赖、发布组件或操作真实消费项目。请查看“所有项目”的名称/日期排序及窄窗口清除入口，以及“组件实验室 → 数据展示”；视觉仍待用户确认。

## 2026-10-22 · Toast 阴影修复（此前实际执行）

修复 `overflow:auto` 的零留白容器裁切卡片阴影：页面和 Dialog 内均为阴影及焦点环留出空间，页面卡片仍为 360px 上限、右下 16px，长消息继续受限滚动。补查发现已存在的通知移入 Dialog 后仍被旧 Radix 层禁用指针，现仅在打开的 Dialog 内恢复其操作；手动关闭接续 Radix 移到容器的焦点，转向剩余通知或真实来源。公共接口、依赖、锁文件不变。

| 检查 | 本轮实际结果 |
| --- | --- |
| `npm.cmd run verify` | 通过：归属报告、类型、**52/52 Node 测试**、组件及完整应用构建。[日志](../.local/toast-shadow/output/verify.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过。[日志](../.local/toast-shadow/output/ownership-strict.log)。 |
| 完整 E2E（Playwright CLI，4 workers） | **190/190（1.3m）**，没有跳过或自动重试。新增已有超长通知移入 Dialog 后滚动关闭、逐条回焦、Dialog 返回焦点与锁清理检查；原暂停测试在新实例的两帧播报完成后再验证 F8 暂停，原行为断言保留。[日志](../.local/toast-shadow/output/e2e-full.log)。 |
| 实际应用与布局 | 查看列表、详情、设置及打开弹窗的明暗组合；960×680 连续/长中文、超长内容滚动关闭、F8/Esc 回焦与指针锁检查通过，pageerror 为 0。1280×880 下对比卡片位置和尺寸不变。[布局结果](../.local/toast-shadow/output/layout.json)、[修复前](../.local/toast-shadow/output/before.json)、[修复后](../.local/toast-shadow/output/after.json)。保留两张完整应用原始截图：1.5 倍像素比、reduced-motion，无字体或产品 CSS 覆盖，[浅色](../preview/feedback-20261022/toast-shadow-light.png) / [深色](../preview/feedback-20261022/toast-shadow-dark.png)。 |
| `npm.cmd run desktop:build` | 退出码 **0**；Rust release（14.41s）与 NSIS x64 打包成功。[日志](../.local/toast-shadow/output/desktop-build.log)、[产物大小/时间/SHA-256](../.local/toast-shadow/output/desktop-artifacts.json)。 |

本轮 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) **9,028,608 字节**（2026-10-22 21:01:29 +08:00），[NSIS](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,024,276 字节**（21:01:32 +08:00）。构建后只补验证记录与截图，产品源码未再变化。未使用 Computer Use、未启动本轮 EXE 操作原生 WebView2，未做原生 DPI 或安装/卸载验收；未重跑真实包消费检查。构建保留既存 STATIC_VCRUNTIME 和 `__TAURI_BUNDLE_TYPE` 警告，没有升级依赖、发布组件或操作真实消费项目。

## 2026-10-22 · Spinner / Progress / Toast 与模拟任务（此前实际执行）

从 Button loading 提取共享 Spinner，按钮原尺寸、文字占位、禁用和 aria-busy 保留；独立加载提供 status 说明，装饰形式不重复播报。Progress 使用 Radix `1.2.1`，受控展示确定/未知进度，有限值限制范围、非有限值为未知，无效 max 回退 100。Toast 使用 Radix `1.3.1`，统一 Provider/容器/useToast，默认 5 秒、最多三条、活动同文同 tone 合并且不续时，手动/接口关闭、悬停/焦点暂停及卸载清理；出现不抢焦点，F8 和 Esc、Dialog 与菜单共存保持可用。锁文件只新增这两个包，没有升级旧包。

UI Lab → 组件实验室 → 状态与反馈增加明确标注的模拟任务：准备、确定进度、成功、失败、取消和重启；状态、单个定时器和代次隔离留在应用，取消/重启/离页后旧回调不会更新或发完成通知。没有真实下载、扫描、文件操作或新任务平台。复制项目名称等待剪贴板 Promise 成功才显示 Toast，失败使用独立可重试 Notice；读取异常/未保存记录和设置失败保持持久 Notice，成功不会覆盖。设置失败 Notice 现在跨页保留，原最新草稿与重试行为继续验证。模拟成功 Notice 设置 announce=false，由 Toast 单次播报。

| 检查 | 本轮实际结果 |
| --- | --- |
| `npm.cmd run verify`（包含 `npm test`） | 通过：归属报告、core/UI Lab 类型检查、**52/52 Node 测试**、组件及完整 Vite 构建。[日志](../.local/feedback/output/verify.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过，无平行基础组件、深层源码导入或页面视觉覆盖。[日志](../.local/feedback/output/ownership-strict.log)。 |
| 相关 E2E（4 workers） | **42/42（18.6s）**，覆盖新增反馈/模拟任务、原项目动作/右键及设置精修回归。[日志](../.local/feedback/output/related-final.log)。 |
| 完整 `test:e2e`（实际 Playwright CLI，4 workers） | **189/189（1.2m）**；保留原 175 项，新增 14 项，无跳过或自动重试。选择控件、勾选、菜单、Select/Dialog、焦点、数据读写保护与设置回归全部保留。[日志](../.local/feedback/output/e2e-full.log)。 |
| 新增行为 | Button loading 前后尺寸与语义；独立 Spinner；Progress 的 0/完成/越界/非有限值/无效 max；取消/重启/离页无旧回调完成通知；Toast 连续/合并/不续时、接口/手动关闭、暂停剩余时间、Provider 卸载、新 Provider 独立、polite、F8/逐层 Esc、Dialog 与两种菜单、焦点返回和锁清理；复制成功等待/失败重试与持久读取/记录/设置错误。正式入口为 feedback 与 simulated-task E2E。 |
| `npm.cmd run test:package` | 物理 tgz 安装 → 测试版升级 dry-run/apply → 回退全部通过，各阶段类型/生产构建/明暗主题与 **23 个包内规范链接**通过。新增 Spinner/Progress/Toast/ToastProvider/useToast 及全部公开类型，验证 CSS/语义、按钮 busy、确定/未知进度、数量/重复/关闭/暂停、F8/Esc 和 polite。原 Page/选择/菜单/Dialog 检查保留；主版本和锁文件哈希未被消费检查修改，无源码 alias 或真实消费项目操作。[结果](../.local/package-consumer-fAfDr6/output/package-result.json)、[日志](../.local/feedback/output/package-check-final.log)。 |
| 完整应用视觉与字体 | **12 张 PNG**：明暗 × 模拟进度、成功/失败、复制与未保存提示、Dialog 共存及 960×680 长中文；标准 1280×880。隔离 Chromium，静帧 reduced-motion，无产品字体或 CSS 覆盖，pageerror 为 0。另查看准备中、设置错误明暗临时截图。中文 Toast 节点 CDP 实测 Microsoft YaHei，无需安装字体或放松断言。[入口](../preview/index.html#feedback)、[采集记录](../.local/feedback/output/capture.json)。 |
| Windows `npm.cmd run desktop:build` | 退出码 **0**；Vite、Rust release（15.09s）与 NSIS x64 打包成功。[日志](../.local/feedback/output/desktop-build.log)、[产物大小/时间/SHA-256](../.local/feedback/output/desktop-artifacts.json)。 |
| 文档、锁文件与截图核对 | `git diff --check`、维护文档/预览本地目标、12 张 PNG 的格式与尺寸均通过；锁文件原有包条目未变化，只新增两个必要 Radix 包。[核对结果](../.local/feedback/output/review.json)。 |

验证中修复了减少动态效果下未知进度动画的 CSS 优先级问题；静态 Spinner 对照改为装饰，实际准备中继续有独立说明。旧测试定位细化到对应错误/反馈 Notice，设置失败跨页断言加强为持久 Notice。键盘暂停检查在通知实际挂载后验证 F8/Tab 焦点，再推进时钟；物理包测试也显式推进 Radix 播报所需的两帧。没有删除行为断言、增加重试或改变产品以迎合错误断言。

本轮 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) **9,029,120 字节**（2026-10-22 20:35:57 +08:00），[NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>) **2,028,312 字节**（20:36:00 +08:00）。构建后只更新验证与截图索引，产品源码未再变化。API/类型/CHANGELOG/现有归属与实验室调用代码已更新；生成器恢复材料保留在 `.local/feedback/generator-recovery/`，不进入组件包。

本轮未使用 Computer Use，未启动 EXE 操作 WebView2、进行原生 DPI/最小窗口/读屏器/真实剪贴板权限验收，也未安装、卸载或签名验收 NSIS。浏览器通过与桌面构建不代替这些原生验证。构建保留既存 STATIC_VCRUNTIME 弃用和 `__TAURI_BUNDLE_TYPE` 警告；未为消除警告升级无关依赖。没有发布组件、打标签或升级真实消费项目。视觉仍待用户确认；本阶段完成后停止。

## 2026-10-22 · ContextMenu 与项目行接入（此前实际执行）

新增共享 Radix ContextMenu `2.4.1`，锁文件只增加该包，复用已锁定的 Menu `2.2.1`。与 DropdownMenu 小范围共享 MenuItem 类型、actionRegistry 映射和视觉规则；两种菜单保留各自的触发与焦点机制。DataTable 仅新增可选 renderRow，组合原有真实 tr/td；UI Lab 每条项目的一份动作配置同时用于更多与右键菜单，复用现有详情、异步复制和删除确认。原 Checkbox、RadioGroup、Tooltip 和勾选行为继续保留。

Dialog 捕获真实菜单触发器作为返回目标；菜单关闭不会抢新弹窗的初始焦点，目标卸载后在仍打开的 Dialog 或主内容中寻找可用控件。没有合成/重放 click、全局禁用原生右键或引入批量操作。区域内输入保留原生右键；未加入子菜单、勾选菜单、命令面板或全局快捷键系统。

| 检查 | 本轮实际结果 |
| --- | --- |
| `npm.cmd run verify` | 通过：归属报告、core/UI Lab 类型检查、**52/52 Node 测试**、组件与完整 Vite 应用构建。[日志](../.local/context-menu/output/verify.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过，没有平行基础组件、深层源码导入或页面视觉覆盖。[日志](../.local/context-menu/output/ownership-strict.log)。 |
| 相关 E2E | ContextMenu、项目行、原动作浮层与项目动作四个文件 **32/32（14.0s）**。[日志](../.local/context-menu/output/related-final.log)。 |
| 完整 `test:e2e`（实际执行 Playwright CLI，4 workers） | **175/175（1.2m）**，没有跳过或自动重试；保留原 157 项并新增 18 项。[日志](../.local/context-menu/output/e2e-full.log)。 |
| 行为范围 | 单次动作、禁用项、右键/Shift+F10/菜单键、checkedKeys 独立、名称直接查看、单行删除/取消、复制 Promise 成功/失败、合法 table/tr/td；菜单打开详情/删除确认的焦点交接、Dialog 内菜单/内层 Dialog、逐层 Esc、遮罩保护、目标与父层卸载后的后备焦点及指针/滚动锁清理；输入原生右键、明暗、长中文和 960×680 四角避让。正式入口为 context-menu 与 project-context-menu 两个 E2E 文件。 |
| `npm.cmd run test:package` | 通过物理 tgz 安装 → 测试版升级 dry-run/apply → 回退；每阶段类型/生产构建、明暗主题和 23 个包内规范链接通过。ContextMenu/ContextMenuProps/ContextMenuItem/MenuItem 公开导出、CSS、Portal、禁用、单次动作、原生键盘和 Dialog 焦点交接已加入原检查。主版本与锁文件哈希不变，只写隔离目录。[结果](../.local/package-consumer-yUrWzV/output/package-result.json)、[日志](../.local/context-menu/output/package-check-complete.log)。 |
| 完整应用截图与字体 | **10 张 PNG**：明暗 × 项目行右键、详情、长中文/禁用/危险状态、Dialog 内右键菜单、960×680 长中文列表；标准窗口 1280×880。来自实际 Vite React/Radix UI Lab 的隔离 Chromium，静帧使用 reduced-motion，没有产品字体或 CSS 覆盖，pageerror 为 0。[入口](../preview/index.html#context-menu)、[采集记录](../.local/context-menu/output/capture.json)。系统已有微软雅黑三份 TTC；CDP 对菜单文字节点实测使用 Microsoft YaHei，无需补环境或放松断言。[字体记录](../.local/context-menu/output/font-platform.json)。 |
| `npm.cmd run desktop:build` | 退出码 **0**，Vite、Rust release（15.43s）和 NSIS x64 打包成功。[日志](../.local/context-menu/output/desktop-build.log)、[大小/时间/SHA-256](../.local/context-menu/output/desktop-artifacts.json)。 |
| 文档、锁文件与截图 | `git diff --check`、维护文档/预览本地目标、图片格式/尺寸、锁文件旧包版本核对通过。[核对结果](../.local/context-menu/output/review.json)。 |

真实包消费前两次新断言在 Radix 异步焦点移动前立即读取而失败；改为等待 Home 后首项、ArrowDown 后复制项及卸载后真实返回目标，再保留原断言。最终结果如上，未放松焦点要求或修改产品来迎合测试。生成器恢复材料位于 `.local/context-menu/generator-recovery/`，不进入组件包或正式源码依赖。API、类型、CHANGELOG 与现有归属登记已更新；没有组件发布、标签或真实消费项目升级。

本轮 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 为 **9,022,464 字节**（2026-10-22 19:41:44 +08:00），[NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)为 **2,017,377 字节**（19:41:47 +08:00）。构建后仅补充验证脚本等待与交付文档，运行产品源码未再变化。产物沿用 target 忽略规则，不强制纳入 Git。

已实际启动该 EXE：原生 WebView2 项目行鼠标右键打开对应菜单，查看详情后 Esc 关闭；Shift+F10 重新打开同项目菜单，End/Enter 打开删除确认，取消后仍为 7 条记录，实体菜单键再次打开同项目菜单。[本轮原生完整窗口 JPEG](../preview/context-menu-20261022/native-menu-light.jpg)保留键盘聚焦危险项的画面。原生 UIA 主要暴露窗格/RootWebArea，不能据此声称精确 DOM 焦点人工验收完成；后续原生操作已按用户要求停止，不再使用 Computer Use。

原生 Dialog 内嵌套菜单/焦点的完整人工验收、100/125/150% DPI、原生最小窗口、读屏器、真实剪贴板及 NSIS 安装/卸载/签名未验证。上述嵌套焦点、锁清理和最小窗口的 Chromium 回归不代替原生验收。构建仍有既存 STATIC_VCRUNTIME 弃用和 `__TAURI_BUNDLE_TYPE` 警告，未为消除警告升级依赖；未重跑 npm ci 或 npm audit。视觉仍待用户确认。

## 2026-10-22 · Tooltip / DropdownMenu（此前实际执行）

保留工作区内上一阶段的 Checkbox、RadioGroup、DataTable 勾选和测试，新增共享 Tooltip/TooltipProvider、DropdownMenu，接入真实列表和实验室。本轮只安装 Radix Tooltip `1.4.1`、DropdownMenu `2.2.1` 与必要 Menu 传递包；未升级原有依赖。字体、整体布局和 Select 底层不变，不增加 ContextMenu、Toast、子菜单、多选菜单或命令面板。没有暂存、Git 提交、推送、打标签、公共发布或覆盖真实消费包。

Button 类型透传 React 19 ref；菜单项保持 menuitem 语义，复用 actionRegistry 的复制/删除定义。初次组合测试复现菜单关闭会重开 Tooltip，以及从菜单打开 Dialog 后无法回到已卸载菜单项的问题；局部处理返回焦点的提示抑制，并让 Dialog 记住原菜单触发器。新 Dialog 的初始焦点优先，未复制 Select 的指针特例或合成/重放 click。实际列表保留名称直接查看；菜单调用现有详情、剪贴板写入和删除确认。普通反馈与未保存/受保护记录的持久 Notice 并列保留，复制成功仅在写入 Promise 完成后显示。

| 检查 | 本轮最终结果 |
| --- | --- |
| `npm.cmd run verify` | 通过：归属报告、core/UI Lab 类型检查、**52/52 Node 测试**、组件与完整 Vite 应用构建。[日志](../.local/action-overlays/output/verify-final.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过，没有平行按钮、深层源码导入或页面视觉覆盖。[日志](../.local/action-overlays/output/ui-check-strict.log)。 |
| 完整 `test:e2e`（实际执行 Playwright CLI，4 workers） | **157/157（1.1m）**，没有跳过/自动重试，包含上一阶段 143 项及新增 14 项；原 Select/Dialog、字段、列表/详情和保存失败检查保留。[日志](../.local/action-overlays/output/e2e-final.log)。额外加强 Dialog 中 Tooltip 的 Esc 当前层断言后，动作浮层 **8/8** 再通过，[日志](../.local/action-overlays/output/tooltip-dialog-escape.log)。 |
| 新增行为 | Tooltip 延迟/名称/描述/ref/事件/Space/Esc/禁用；菜单键盘、禁用、单次回调、长中文、危险项、分隔线、焦点返回、Dialog 打开/嵌套/背景保护、共享 Tooltip、卸载后锁释放与窄窗避让；真实列表勾选独立、复制等待成功/失败、未保存提示共存及实验室组合。 |
| `npm.cmd run test:package` | 通过真实物理 tgz 安装 → 测试版升级 dry-run/apply → 回退，各步 TypeScript/生产构建/明暗浏览器检查通过。四组件均经公开类型、CSS、原生表单/键盘和 Portal 使用，另验证菜单 → Dialog 焦点衔接。原 Page/Select/Dialog 检查保留，各次 23 个包内规范链接有效；主版本和锁文件哈希不变。只使用独立 `.local/package-consumer-OLvWlI`，没有源码 alias 或正式发布。[结果](../.local/package-consumer-OLvWlI/output/package-result.json)、[主日志](../.local/action-overlays/output/package-check-final.log)。首次新断言错误地假设 Radio 有 aria-labelledby，已改为根据实际原生 label 定位对应公开 id；未改组件语义来迎合断言。 |
| 完整应用截图 | **14 张 PNG**：浅/深 × 列表勾选与菜单、图标 Tooltip、菜单长中文/禁用/危险状态、Dialog 内菜单、RadioGroup 长标签、设置式表单错误与 960×680 列表。标准 1280×880，来自实际 React/Radix UI Lab 的隔离 Chromium，采集 pageerror 为 0。[截图入口](../preview/index.html#action-overlays)、[采集记录](../.local/action-overlays/output/capture.json)。文字菜单在实验室使用 align=start，列表图标菜单沿用 align=end，未改整体布局。 |
| `npm.cmd run desktop:build` | 退出码 **0**，Vite、Rust release 和 NSIS x64 打包成功。[日志](../.local/action-overlays/output/desktop-build.log)、[产物信息](../.local/action-overlays/output/desktop-artifacts.json)。 |
| 文档、锁文件与截图核对 | `git diff --check` 通过；151 个维护文档/预览本地目标存在，14 张 PNG 签名与尺寸正确，原已锁定依赖版本未改变。[核对结果](../.local/action-overlays/output/review.json)。 |

新组件的 API/公开类型/归属见 core 的 API 与 components/Tooltip.md、DropdownMenu.md。本轮生成器恢复材料保留在 `.local/action-overlays/recovery/`，未纳入组件包；测试、脚本不依赖该目录。

Windows 产物为 [EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe) 与 [NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)，大小/时间/SHA-256 见上述产物信息。仍有原有 STATIC_VCRUNTIME 弃用及 `__TAURI_BUNDLE_TYPE` 警告，未为消除警告升级无关依赖。没有启动本轮 EXE 操作 WebView2、验证原生 DPI/最小窗口、读屏器人工交互、NSIS 安装/卸载/签名或系统真实剪贴板权限；复制成功/失败通过隔离浏览器 Promise 与拒绝注入覆盖，不冒充原生剪贴板验收。视觉仍由用户判断。

开发服务保留在 `http://127.0.0.1:5173/`。从工程根运行 `npm.cmd run dev`，查看“所有项目”和“组件实验室 → 提示与浮层 / 选择与切换”；服务已启动时直接打开即可。Windows 源码运行用 `npm.cmd run desktop:dev`，与 dev 二选一；已构建的 EXE 可独立启动。本阶段完成后停止。

## 2026-10-22 · 第一批选择控件（此前实际执行）

开始时 Git 工作区干净；本轮直接实现 Checkbox、RadioGroup，兼容扩展 DataTable 的受控行勾选，并接入完整 UI Lab。新增 Radix Checkbox `1.4.1`、RadioGroup `1.5.1` 与必要传递依赖，锁文件只增加对应条目，原依赖未升级。字体、主题参数与整体布局沿用现状；未创建 AdvancedTable、批量业务或下一批组件。按当次要求没有暂存、提交、推送、打标签或发布。

Checkbox 覆盖标签、Space、未选/选中/半选、禁用、说明/错误、required 与原生表单提交。RadioGroup 分别关联组与项标签，支持纵向长文案、说明、组/项禁用和键盘选择；修复快速 keyup 先于 Radix 异步焦点时漏选的问题，并使用单个不提交的原生校验输入验证整组可用选择。DataTable 的 selectedKey 与 checkedKeys 独立；UI Lab 自己处理可选范围、筛选清空、删除 key 清理、数量与清除操作，不把业务规则或持久化放入 core。

### 实际检查

| 检查 | 本轮最终结果 |
| --- | --- |
| `npm.cmd run verify` | 通过：归属报告、core/UI Lab 类型检查、**52/52 Node 测试**、组件及完整 Vite 应用构建。[最终日志](../.local/selection-controls/output/verify-complete.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过，没有用归属检查代替视觉判断。[日志](../.local/selection-controls/output/ui-check-strict-final.log)。 |
| `node node_modules/@playwright/test/cli.js test --workers=4` | **143/143（56.6s）**，无跳过或自动重试；包含原有 119 项及本阶段新增 24 项。[最终日志](../.local/selection-controls/output/e2e-final.log)。 |
| 针对性回归 | Checkbox 标签只切换一次、Space/半选/禁用、RadioGroup 快速/持续按键/循环/禁用跳过/标签关联；两者 FormData、required、无 name、表单外关联、空值与无效值；表格全选/半选/筛选清空/删除/详情独立/保存失败；明暗/悬停/键盘焦点/错误/forced-colors/960×680 对齐与滚动。正式入口为 selection-controls、selection-appearance、table-checking 三个 E2E 文件。 |
| 完整应用截图 | **18 张 PNG**，浅/深主题 × 列表、Checkbox 状态、RadioGroup 长标签、设置式示例错误、原设置页和弹窗，以及 960×680 列表/单选组/错误表单。标准 1280×880，均为隔离 Chromium 的完整应用，不是静态 HTML 夹具；采集 pageerror 为 0。[统一截图入口](../preview/index.html#selection)、[本轮采集数据](../.local/selection-controls/output/capture.json)。 |
| `npm.cmd run desktop:build` | 最终退出码 **0**，Vite、Rust release 编译和 NSIS x64 打包成功。[最终构建日志](../.local/selection-controls/output/desktop-build-final.log)、[产物大小/时间/哈希](../.local/selection-controls/output/desktop-artifacts.json)。 |
| 文档与 diff | `git diff --check` 通过；维护文档/预览的 116 个本地目标存在，18 张截图的 PNG 签名和尺寸有效。[链接检查](../.local/selection-controls/output/links.log)。 |

完整 E2E 首轮为 140/142：新增隐藏标签的定位范围使窄窗关闭详情后文档溢出；第二轮 140/142：新增长实验室滚动断言进一步暴露既有隐藏字段标签和表格 caption 的定位范围。保留原断言，为选择控件、Field 和 DataTable 增加局部定位容器后解决，没有通过修改检查预期或关闭真实交互绕过。首次 [日志](../.local/selection-controls/output/e2e-first.log)/[trace](../.local/selection-controls/output/e2e-first-traces/)，第二次 [日志](../.local/selection-controls/output/e2e-second.log)/[trace](../.local/selection-controls/output/e2e-second-traces/)，[定位探针前](../.local/selection-controls/output/overflow-probe.log)/[后](../.local/selection-controls/output/overflow-probe-after.log)。最终完整结果以上表为准；一次性脚本与日志在忽略的 .local 内，正式测试不依赖它们。

### Windows 产物与限制

- [当前 EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：9,014,272 字节，2026-10-22 17:49:18，SHA-256 `27b4559e3c1185eb055cbf9b208fc8a70191b4bbd48d46f7a516fd5cddb874cf`。
- [NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：2,019,921 字节，2026-10-22 17:49:21，SHA-256 `fb5ab14ed27314b22e8a31e432de1c046cb87f35e89d015afc7052f73330d86d`。均为本轮最终源码重新构建，沿用 target 忽略规则，不纳入源码或正式发布。

构建仍输出已有 STATIC_VCRUNTIME 弃用和 `__TAURI_BUNDLE_TYPE` 写入警告，未为消除警告升级依赖。本轮没有启动 EXE 验证 WebView2 交互、原生最小窗口、100/125/150% DPI、读屏器人工操作或 NSIS 安装/卸载/签名，也未重跑独立 `test:package`；浏览器回归与构建通过不代替这些检查，视觉仍待用户确认。

开发服务保留在 `http://127.0.0.1:5173/`，方便查看“所有项目”和“组件实验室 → 选择与切换”。服务退出后，在本工程根运行 `npm.cmd run dev`；Windows 源码启动用 `npm.cmd run desktop:dev`，二者择一。当前 EXE 可独立启动，不需要 Vite。本阶段完成后停止，不自动推进后续控件。

## 2026-10-22 · 此前 Windows EXE 重建与交付约定

按用户要求在本工程 `AGENTS.md` 写入持续交付约定：每轮修改完成后重建当前源码的 Windows EXE，再提交并推送本子项目改动；不夹带其他工程，不自动发布组件或打标签。下面的三阶段测试结果为同日此前实际执行，本轮只补充桌面构建与交付约定，未重复运行整套 Node / E2E。

`npm.cmd run desktop:build` 完整退出码为 0：Vite 生产构建、Rust Release 编译（35.10s）及 NSIS x64 打包均成功。实际产物：

- [Mono UI Studio EXE](../apps/ui-lab/src-tauri/target/release/mono-ui-studio.exe)：9,007,616 字节，2026-10-22 15:36:25；SHA-256 `8077c1205158a9b664657c92e258395559467f0c69f6c79c5e3bccbfbd236b36`。
- [NSIS 安装包](<../apps/ui-lab/src-tauri/target/release/bundle/nsis/Mono UI Studio_0.1.0_x64-setup.exe>)：2,003,193 字节，2026-10-22 15:37:35；SHA-256 `48afcd9a62954d0921760740bf010708e0a8916838860532ca404cf824cc5a59`。
- [完整构建日志](../.local/desktop-rebuild-20261022/output/desktop-build-first.log)保留在本轮本地输出目录；EXE 与安装包沿用现有 target 忽略规则，不强制纳入 Git。

构建仍输出已有的 STATIC_VCRUNTIME 弃用与 `__TAURI_BUNDLE_TYPE` 写入警告，未为消除警告升级依赖。构建成功不等于安装或自动更新验证：本轮未启动 EXE、安装 / 卸载安装包，WebView2 交互、DPI、原生最小窗口与签名仍未验收。

## 2026-10-22 · 此前三阶段边界维护

在当前工作区保留已有未提交修改，完成本阶段后停止。未升级依赖、修改组件公开 props 或视觉参数，未自动提交、推送或正式发布。所有消费工程与存储故障注入均使用临时项目或隔离浏览器上下文，没有操作真实消费项目或用户存档。

### 实际修改

1. 截图报告与构建：`scripts/capture-ui-audit.mjs`、`ui-audit-report.mjs` 只链接实际存在或明确传入并复制的日志；缺失结果标为未提供，不由日志存在推断通过，移除固定 E2E 数量结论。`scripts/build-ui.mjs` 和 `package.json` 将清理限定在脚本定位的 core/dist，先清理再编译、复制资源，拒绝链接或重解析目标。回归在 `tests/audit-report.test.mjs`、`build-ui.test.mjs`。
2. 工具链：`scripts/create-component.mjs` 按 TypeScript 的真实公共导出检查组件、Props 与目标文件冲突；`update-app.mjs` 同时核对版本记录、精确依赖、vendor 包、元数据与哈希，预演无写入，待 npm install 的状态单独处理。`file-updates.mjs` 先校验、备份与准备，再逐文件替换，失败时尽力恢复并保留回退材料。`copy-assets.mjs`、`guideline-links.mjs` 修正包内规范的复制路径，标注源码仓库专属资料；`check-package-consumer.mjs` 检查实际安装包的本地链接。回归在 `tests/create-component.test.mjs`、`update-app.test.mjs`、`guideline-links.test.mjs`。
3. 页面与业务：`packages/core/src/styles.css` 让独立 Page 使用文档滚动，将桌面溢出限制放在 AppShell 自身；Dialog 继续由 Radix 锁定背景。`apps/ui-lab/src/model.mjs`、`model.d.mts`、`App.tsx` 区分首次、正常、格式异常和读取失败，异常整档拒绝加载并阻止普通操作写回；明确确认恢复示例前先保留完整原文，失败时显示原因及已完成的备份位置。`tests/model.test.mjs`、`e2e/records-persistence.spec.ts`、`e2e/page-scroll.spec.ts`、`visual-fixtures/behavior.tsx` 覆盖这些边界；`e2e/overlays.spec.ts` 只修正本轮发现的动画测量时序。

必要说明更新在 `packages/core/docs/API.md`、`packages/core/CHANGELOG.md`、`apps/ui-lab/docs/PAGES.md` 和现有 `docs/FILES.md`、`TESTING.md`、`VERSIONING.md`、`WORKFLOW.md`。没有新增报告体系。全部新增 Node 回归由现有 `tests/*.test.mjs` 入口发现，新增浏览器回归由原 `test:e2e` 入口发现。

### 本轮最终执行

| 检查 | 实际结果 |
| --- | --- |
| `npm.cmd run verify` | 通过：UI 归属检查、core / UI Lab 类型检查、**52/52 Node 测试**、组件及 Vite 应用构建。[日志](../.local/final-boundaries-20261022/output/verify.log)。 |
| `node scripts/check-ui.mjs --strict` | 通过；没有以归属检查代替视觉判断。[日志](../.local/final-boundaries-20261022/output/ui-check-strict.log)。 |
| `npm.cmd run test:e2e -- --workers=4` | 最终 **119/119（59.6s）**，日志确认 4 workers，无跳过或自动重试。[最终日志](../.local/final-boundaries-20261022/output/e2e.log)。 |
| `npm.cmd run test:package` | 通过：两个真实测试 .tgz 在独立项目安装、类型及生产构建，A→B 预演 / 执行→A 回退；每阶段 **23 个包内规范链接**有效，明暗主题、独立长 Page、Dialog 内容滚动 / 背景锁定、焦点及真实 Portal 均通过。主版本与锁文件哈希保持一致。[日志](../.local/final-boundaries-20261022/output/package-consumer.log)、[结果](../.local/package-consumer-wCkFrX/output/package-result.json)。 |
| 针对性失败场景 | 修复前真实滚轮操作后独立 Page 滚动值仍为 0，[失败日志与 trace](../.local/final-boundaries-20261022/output/scroll-before.log)已保留。修复后滚动专项 4/4、记录持久化专项 13/13 通过，并已纳入上述全套。[滚动日志](../.local/final-boundaries-20261022/output/scroll-after.log)、[持久化日志](../.local/final-boundaries-20261022/output/records.log)。 |
| 文档与最终 diff | 8 份维护文档的 29 个本地 Markdown 目标存在；最后运行 copy-assets 再次通过 23 个包内链接检查。相关 JS 语法检查及 `git diff --check` 通过。 |

E2E 首轮为 **117/119（49.0s）**：明暗两个菜单宽度检查均立即读到入场 `scale(.985)`，差值 1.86px。保留[首次日志](../.local/final-boundaries-20261022/output/e2e-first.log)与[首次 trace 目录](../.local/final-boundaries-20261022/output/e2e-first-traces/)；仅等待该元素真实动画完成再测量，原 1px 宽度断言、位置断言、动效和后续交互检查全部保留，没有通过放宽阈值、关闭动画或自动重试掩盖失败。修改后完整套件执行一次，结果见上表。

Node 故障注入覆盖生成前冲突、第二次文件替换失败及恢复失败，检查受影响文件、备份与旧回退材料；隔离构建先放置过期 JS / 声明再重建，检查删除残留且正常 JS / 类型 / CSS / 指南仍完整。记录回归覆盖合法记录混入非法记录、JSON 损坏、读取失败、合法空数组与首次使用；异常加载后的新增、删除、普通设置操作与导航都不会写回原存档。恢复时备份失败不写主键，主键写入失败保留完整原文和已完成备份。此前保存失败提示、跨页重试与保存最新集合的用例继续通过，历史日期不迁移。

### 限制与启动

本轮是 Node、TypeScript、Vite 和 Chromium 验证；未重新构建 / 启动 Windows EXE，未验证当前源码的 WebView2、原生最小窗口、100/125/150% DPI、NSIS 安装卸载或签名。浏览器的 960×680 回归不等于 Windows 原生验收。未重跑 npm ci、npm audit 或整套截图采集；阶段一的真实报告链接检查及本轮报告回归不代表新的截图审美确认。

测试包版本 `0.1.1-consumer-a/b` 仅用于当前源码隔离消费，不是正式发行或历史版本回退认证。链接检查验证包内本地目标，不检查远程 URL 或标题锚点。跨文件替换只承诺尽力恢复，不宣称绝对原子性；记录备份仍在同一设备的本地存储中，不能代替外部备份。测试输出保留在忽略的 `.local` 目录，正式测试不依赖这些输出。

在工程根运行 `npm run dev`，打开 `http://127.0.0.1:5173/`；本轮验证结束会关闭自行启动的服务。Windows 源码启动使用 `npm run desktop:dev`，需要 Rust/MSVC、Windows SDK 与 WebView2，且与前一条命令择一启动。没有替用户操作桌面窗口或已有服务。

## 2026-10-21～22 · 此前收尾清理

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
