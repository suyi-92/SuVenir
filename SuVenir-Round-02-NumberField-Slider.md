# SuVenir 第 2 轮实施 Prompt：NumberField 与单值 Slider

复核日期：2026-10-23

仓库：https://github.com/suyi-92/SuVenir

本次复核提交：`607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1`（`main`）。这是审查基线；执行时以实际当前分支与最新源码为准，不要为了匹配基线重置工作区。

## 一、第一轮复核结论

第一轮的主要目标已经达到，可以进入第二轮。名称保留、提前提示、Windows NSIS 预检、仅 EXE 入口，以及“版本与交接”页直接使用已有固定归档的流程，均已落实。发现一个组合短参数识别问题，作为第二轮开头的小补丁处理即可，无需增加第十轮。

### 本次实际复测

| 检查 | 结果 |
| --- | --- |
| `npm run verify` | 通过；87 项 Node 测试通过，类型检查及网页构建通过 |
| `node scripts/check-ui.mjs --strict` | 通过 |
| 打包规范链接检查 | 26 个链接通过 |
| `current-ui.spec.ts`、`workbench.spec.ts` | 28 项浏览器回归通过，无失败或重试后通过项 |
| `test:template` 消费已有 `mono-ui-core-0.2.0.tgz` | 普通名称、中文名称、含 ASCII 单引号名称，三类均完成生成、首次安装、verify 与浏览器验证 |
| “版本与交接”页专项检查 | 明暗主题 × 1280 / 960 宽度通过；创建命令、目录、安装方式、维护者发包区分正确，无页面脚本错误或整页横向溢出 |
| 源码与旧归档完整性 | 审查的 180 个文件保持原始 Git blob 内容；已有 0.2.0 归档未变 |

本次运行的是隔离源码快照与 Chromium 页面。当前会话无法访问用户本机 E: 盘，未打开 `mono-ui-studio.exe`，也未独立执行 Windows Rust/NSIS 构建、原生窗口、DPI 或安装卸载检查。Windows 构建成功属于用户报告及仓库验证记录，本文件不将其冒充为本次独立复测结果。

### 需要顺手修复的一个边界

`templates/desktop/scripts/build-desktop.mjs` 目前只识别以 `-b` 开头的短参数，漏掉 Tauri CLI 接受的 `-dbmsi`、`-vbmsi`、`-db nsis` 等组合。原参数仍会传给 Tauri，但预检没有收到对应的 bundle 选择。

在 Windows、显示名含 ASCII 单引号时：默认 NSIS 配置加 `-dbmsi` 会误拦；默认 MSI 配置加 `-dbnsis` 会漏掉提前拒绝。常用的默认构建、`desktop:build:exe`、`--bundles msi` 和 `-bmsi` 不受影响。

该结论来自实际 2.8.4 CLI 的参数解析诊断，以及包装器与预检的隔离复现；没有在本次环境中完成 Windows MSI/NSIS 构建。源码位置与官方解析依据见文末。

## 二、可直接交给开发助手的完整 Prompt

复制下方整个代码块执行。原九轮总计划文件保留；本文件仅细化当前第二轮。

```text
请在仓库 https://github.com/suyi-92/SuVenir 的 mono-ui-kit 工程中完成第 2 轮：NumberField 与单值 Slider。

第一轮审查基线为 607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1。主要目标已完成，只剩下文说明的组合短参数小补丁。本轮完成后停止，不自动进入第 3 轮。

一、开始前

1. 读取当前分支、Git 状态、起始 SHA 和远端状态。实际分支若已前进，以最新源码为准；保留用户已有修改，不检出旧基线、不重置工作区。
2. 阅读总根及受影响目录的 AGENTS.md、START_HERE.md，以及当前 API、设计、组件生成、测试、页面和版本说明。
3. 核对 NumberField、Slider 和下文小补丁是否已经存在。已有部分先验证后复用，只有实际缺口才实现。
4. 原九轮计划文件保持原样，不纳入本轮提交。遵守当前仓库的临时目录与归属规则。
5. 公共组件层只负责 UI、数值交互和可访问性；任务执行、持久化、Tauri 与业务逻辑留在应用层。复用公开入口、既有字段结构、Button 和设计参数。
6. 常规可逆的接口与实现细节自主决定，在文档中说明取舍；无需为每个属性和间距停下来征求确认。

二、先修一个第一轮遗留边界

位置：templates/desktop/scripts/build-desktop.mjs 与 tests/desktop-name.test.mjs。

问题：当前包装器识别 --bundles、-bmsi 等形式，但未识别合法的组合短参数 -dbmsi、-vbmsi、-db nsis。Tauri 收到正确参数，名称预检却仍按配置中的默认 bundle 判断。

任务与验收：
1. 补齐 bundle 选择的提取，保持交给 Tauri 的原始参数与次序不变。
2. 遵守真实已安装 Tauri CLI 的参数规则，正确区分无值短开关、带值选项及 -- 分界；不要把任意字符串中的字母 b 当成 bundles，也不要另造一份完整 CLI。
3. 保留长参数、单独短参数、附着值、多值、重复 bundles、--no-bundle 和环境变量清理的既有行为。
4. 补最小回归：-dbmsi、-vbmsi、-db nsis、-dbmsi --no-bundle，以及 -- -dbnsis。继续断言原参数逐项原样转发。
5. 联动实际预检验证：Windows、单引号名、默认 NSIS 加 -dbmsi 应不受 NSIS 规则误拦；默认 MSI 加 -dbnsis 应提前拒绝。
6. 按需要用真实 CLI 做轻量参数解析验证，明确区分解析测试、hook 测试和完整原生构建。此补丁不扩展配置格式、不升级 Tauri、不改变名称规则和固定归档。

三、NumberField

目标：提供可精确输入的公共数值字段，统一有效数值、空值和编辑草稿，而不是仅包装 type=number。

1. 根据现有公开 API 风格设计最小接口，明确受控数值与输入草稿的区别。建议有效值使用有限 number，空值使用 null；如采用其他契约，要同样清晰并在 API 中说明。
2. 复用标签、说明、错误、尺寸、required、禁用与只读的适用能力；支持 min、max、step、普通整数与小数，以及可选加减入口。
3. 编辑期间允许空字符串、负号、尾随小数点和暂时越界等草稿。不要逐键钳制、删除或格式化正在输入的内容，导致负数和小数无法正常编辑。
4. 明确失焦、Enter、方向键步进、加减按钮和外部值更新时，草稿如何提交、校验或恢复。非法文本、NaN、Infinity 不能作为有效结果通知调用方。
5. 定义越界及非步长对齐值的处理时机与规则，NumberField 与 Slider 使用一致的数值规则。验证小数连续步进不会向用户展示 0.30000000000000004 这类明显尾差。
6. 支持父组件接受或拒绝更新；父组件拒绝后不能让组件长期显示成已提交的新值。外部值在编辑期间改变、禁用/只读切换和组件卸载时也要有确定行为。
7. 保留正常光标、选择、粘贴和输入法编辑；中文输入法组合期间的 Enter 不能误提交。说明 Enter 与外层表单提交的关系，避免一次操作重复提交。
8. 明确 min/max/step 的无效组合、非有限受控输入、空值、最小值等于最大值等边界；不要产生无限更新、无效 ARIA 值或挂载时自动修改调用方状态。
9. 提供当前字段体系所需的 name、表单取值与重置行为。禁用/只读/空值如何参与表单应有说明和必要验证；不额外建设表单框架。
10. 核对当前官方 Spinbutton 交互说明及所选基础实现。保持名称、范围、当前值、错误描述等语义准确，正常文本编辑键不应被随意拦截。

四、Slider

目标：提供公共单值水平滑块，与 NumberField 协调使用。

1. 首版只做单值、一个滑块拇指、水平布局。支持 min、max、step、受控值、当前值/单位展示、标签说明和禁用状态。
2. 根据仓库现有体系选择原生控件或合适的无样式交互基础，只引入本轮必要依赖，并保持锁文件可复现。外观仍使用 Mono UI 的设计参数。
3. 支持指针拖动与键盘调整，明确方向键、Home/End 等所选基础实现应有的行为、焦点显示与范围语义。
4. 区分数值变化与一次操作完成，方便业务方决定何时执行较昂贵的工作。组件自身不执行任务；说明拖动、键盘、失焦和取消对应的回调语义，避免重复或无故提交。
5. 校验边界、步长与无效参数；处理父组件拒绝更新、外部值变化、拖动中禁用或卸载，避免残留监听、拖动状态或失效回调。
6. Slider 自身可以只接受有效 number。与可空 NumberField 组合时，由示例明确映射策略，例如空值时显示“未设置”并禁用滑块；不能在挂载或渲染中把 null 自动提交为 0 或 min。
7. 复用两者确有共性的数值规则，不强迫不同交互共用一套难以理解的事件状态机。

五、真实组合与现有示例

1. 在 Lab 增加一个明确的“数值参数设置”组合：NumberField 与 Slider 共享同一个调用方持有的值，支持精确输入与拖动调整，显示当前已提交值。
2. 展示必要的整数、小数、空值、禁用、只读（NumberField）、错误和长说明情形。准备调用方拒绝更新、外部重置等可验证场景，不必把每个边界都做成一张独立展示卡。
3. 有适合的现有业务字段时再复用接入；不要为了展示新组件替换合适的 SelectField 或新增无关业务设置。
4. 特别保留 ComponentsPage 中 Progress 的边界演示：当前“示例进度值”允许输入负数和超过 100 的值，用于验证 Progress 自身的边界处理。不能把它直接替换成受限 NumberField 后删掉这些场景。可以保留原输入，或保留单独明确的边界测试入口。
5. 检查明暗主题、正常与窄容器、标签/说明换行和焦点显示。若在 Dialog 中使用，检查正常编辑、焦点与关闭后清理；不顺带开发新的浮层能力。

六、接口、文档与验证

1. 按仓库现有组件生成与文件组织约定创建组件，同步公开导出、类型、样式、API/组件说明、必要设计说明和 CHANGELOG 的未发布部分。
2. 文档必须说明：NumberField 的编辑草稿与提交时机、空值和越界规则；Slider 的变化/完成回调；受控拒绝；两者的组合方式。不要只列属性名。
3. 为有风险的数值规则补必要单元测试，为真实键盘、指针、输入法事件和受控状态补浏览器回归。优先测试用户可观察的行为，保留既有真实断言，不追求固定测试数量。
4. 在既有 test:package 流程中，用当前源码生成的隔离测试包，从公开入口实际导入 NumberField、Slider、公开类型与样式，并运行最小受控组合。只在 Vite alias 下能用不算包消费通过。
5. 验证当前源码的新增能力不能用历史 0.2.0 固定归档代替。沿用现有隔离测试版本与归档方式，不覆盖正式 releases 内容，不为测试伪装发布新版本。
6. 按影响范围执行 npm run verify、严格归属检查、相关浏览器回归和真实包消费。第一轮模板小补丁还需运行关联名称/参数回归与模板检查；已有 test:package 已包含的检查无需重复执行。
7. 核对“版本与交接”页仍区分源码的未发布能力和已有 0.2.0 归档。源码新增组件、Lab EXE 更新不代表旧固定归档或现有独立应用已获得这些组件。

七、构建与交付

1. 遵守最新 AGENTS.md 中已有的正式 Windows EXE 构建、相关源码提交和推送约定。既有持续授权有效时直接完成，不额外新增审批；只暂存属于本任务的变更，保护其他工程和用户修改。
2. 最终 Windows 构建应基于本轮最终代码。记录实际命令、退出结果和产物路径；必要时按当前仓库规则核对进程身份与项目路径，再处理被占用的目标 EXE。
3. 优先使用命令行、项目自动化和 API。Computer Use 遵守仓库与当前会话的既有授权；环境不可用时，完成其他独立检查并准确列出未验证项。
4. 浏览器截图、参数替身、模拟 Windows 环境或以前的 EXE 不能写成这次原生窗口、DPI、安装卸载或完整 Windows 构建通过。
5. 本轮不发布正式组件归档，不覆盖 0.2.0，不顺带开始 Popover、Combobox、双滑块、货币/地区格式、单位换算或其他轮次。

八、最终汇报

简要提供：
- 起始/结束 SHA、实际分支、提交和推送状态。
- 组合短参数修复结果；NumberField 与 Slider 的最终公开接口及重要行为选择。
- 实际执行的检查、结果、必要证据位置，以及未执行/未验证事项。
- 最终 EXE 路径及构建状态，用户在组件实验室中应查看的具体示例。
- 是否存在影响第 3 轮的前置问题。

若环境限制导致某项未完成，写清具体原因及已完成范围，不把受阻检查算成通过。完成本轮后停止，等待源码复核。
```

## 三、这一轮完成后，重点看什么

- 输入负数、小数、空值时是否顺畅；失焦后结果是否符合文档。
- 加减按钮、键盘和滑块是否遵守同一范围与步长。
- 父组件拒绝更新时，显示和真实状态是否保持一致。
- 是否保留 Progress 的越界演示。
- 新组件是否能从实际安装的测试 `.tgz` 中使用。
- Lab 的新能力是否仍明确属于源码未发布部分。

完成后发送新提交 SHA 和简短验证记录即可继续按“完成一轮 → 复核源码 → 调整下一轮 prompt”的节奏推进。

## 四、源码与交互参考

- [本次审查提交 607bc7c](https://github.com/suyi-92/SuVenir/commit/607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1)
- [版本与交接页面](https://github.com/suyi-92/SuVenir/blob/607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1/mono-ui-kit/apps/ui-lab/src/App.tsx#L167-L174)
- [构建包装器：组合短参数缺口](https://github.com/suyi-92/SuVenir/blob/607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1/mono-ui-kit/templates/desktop/scripts/build-desktop.mjs#L9-L21)
- [Windows 名称预检](https://github.com/suyi-92/SuVenir/blob/607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1/mono-ui-kit/templates/desktop/scripts/check-desktop-name.mjs)
- [当前名称和参数回归](https://github.com/suyi-92/SuVenir/blob/607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1/mono-ui-kit/tests/desktop-name.test.mjs)
- [组件实验室与 Progress 边界演示](https://github.com/suyi-92/SuVenir/blob/607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1/mono-ui-kit/apps/ui-lab/src/ComponentsPage.tsx)
- [真实包消费流程](https://github.com/suyi-92/SuVenir/blob/607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1/mono-ui-kit/scripts/check-package-consumer.mjs)
- [仓库中的 Windows 验证记录](https://github.com/suyi-92/SuVenir/blob/607bc7ccbdf1d622f5b13f6b7ba32b7fbd27eae1/mono-ui-kit/docs/VALIDATION.md)
- [Tauri CLI 2.8.4 的构建参数定义](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.8.4/crates/tauri-cli/src/build.rs#L22-L46)
- [WAI-ARIA Spinbutton](https://www.w3.org/WAI/ARIA/apg/patterns/spinbutton/)
- [WAI-ARIA Slider](https://www.w3.org/WAI/ARIA/apg/patterns/slider/)

