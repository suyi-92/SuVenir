# SuKit

SuVenir 总根下的内部共享 UI 工程，包含 React / TypeScript 组件包、Windows 桌面 UI Lab 和可复用桌面项目模板。其他应用引用的包是 `@sukit/core`；整个工程不是供业务项目复制的源码模板。当前沿用 React、Vite、Radix 和 Tauri 2 的结构。

工程品牌与桌面显示名统一为 **SuKit**，目录为 `SuKit/`，Windows 程序为 `sukit.exe`。**0.4.29** 起组件包身份与调试台包身份统一为 `@sukit/core` 与 `@sukit/lab`，正式发布归档为 `sukit-core-X.Y.Z.tgz`；历史 `0.4.28` 及更早归档（`mono-ui-core-*.tgz`）、Tauri identifier 和本地存储键继续保留，维持不可变归档与升级回退兼容性。历史记录、原始截图和固定提交链接中的旧名称及路径保持原样；总根旧任务文档的恢复位置见 [文件与清理](docs/FILES.md#2026-10-28-总根任务文档整理)。

上层组织见 [SuVenir README](../README.md)，开发约定见 [AGENTS.md](AGENTS.md)。当前阶段看 [START_HERE.md](START_HERE.md)；能力边界与接入责任见 [docs/LIMITATIONS.md](docs/LIMITATIONS.md)，实际执行过的检查及未覆盖范围在 [docs/VALIDATION.md](docs/VALIDATION.md) 维护，不在本页重复列通过状态。

当前版本 **0.4.30** 收敛输入模态键盘判定，补齐 `Button` 及表单选择、标签、折叠触发器的指针焦点与切窗保焦抑制，消除鼠标点击、修饰键、编辑区输入及窗口切换后的异常聚焦框留存。0.4.29 将公共组件包与 UI Lab 包身份统一为 `@sukit/core` / `@sukit/lab`（公开导出、样式与主题参数兼容），创建、升级与归属检查脚本支持 `@sukit/core` 主身份与历史 `@mono-ui/core` 归档平滑迁移和回退。0.4.28 支持隐藏 SelectField 上下自动滚动按钮、开启 Combobox 自由输入，并为普通和右键菜单加入共享淡入。Dialog、ConfirmDialog 首次打开和关闭后重开仍把焦点放在具名面板。Tab 与 Shift+Tab 可进入控件，已有窗口找回时保留仍有效的用户焦点。

0.4.24 公开 CSS utility `ui-reduced-motion`，应用可在自己拥有的容器上选择局部减少动态效果，覆盖自身、实际 DOM 后代及伪元素。主题切换期间该范围直接更新颜色。通过公开 styles.css 使用，完整合同见 [公共 API](packages/core/docs/API.md#局部减少动态效果)。

0.4.23 中，Dialog 可用 `dismissOnOutsidePointer={false}` 保护需要显式结束的模态输入，默认外部点击关闭保持；输入法组合 Escape 不关闭弹窗，非模态背景操作和子浮层逐层关闭继续可用。SelectField 已选长标签保持单行省略，候选完整换行，完整标签、可访问名称及提交原值保留。Dialog 的公开激活 ref，非模态工具的前置、焦点与 Escape 一致，支持稳定返回入口；真实模态优先并撤销旧分支临时浮层。公共图标新增 `grip` 六点拖动把手，与 `columns`、`rows` 分屏图标通过 IconButton 使用。弹窗标题区在悬停与移动时使用普通箭头。居中 Dialog 与 ConfirmDialog 默认可拖动标题区，双击居中，需要固定位置时传 `draggable={false}`。SelectField 的原生校验聚焦可见入口，重置尊重取消、受控值及实际表单节点。DropdownMenu 在入口消失后恢复到存活控件，菜单打开非模态工具窗后保留工具窗焦点。固定包消费按精确版本检查这些行为，独立应用须显式升级。归档及实际验证见 `releases/` 和 [验证记录](docs/VALIDATION.md)。

0.4.17 一并纳入此前的菜单工具窗焦点交接与外部表单生命周期修复。SelectField 在同 ID 外部表单被替换后响应新表单重置，并保留重置事件捕获或冒泡期间设置的新受控值。详见 [变更记录](packages/core/CHANGELOG.md)。

0.4.14 的日志两种密度使用整行语义浅底、左侧色标与文字级别，兼容新增真实 progress 类型；0.4.13 修复鼠标关闭菜单后的错误键盘焦点边框，并提供 Checkbox 行内说明布局；0.4.11 修正关闭按钮继承拖动标题提示；0.4.10 兼容新增 `Dialog size="wide"`、`Page fill` 与 `LogView viewportHeight`，改善宽参数表单及随窗伸展的日志阅读区，紧凑级别使用文字和语义浅底标记；默认尺寸与原阅读/焦点合同保持。0.4.9 的 Panel 可选 `fill` 让正文吸收父布局剩余高度、footer 靠底，默认排版与长内容自然增高保持；Notice 的前导图标、文字块和关闭按钮上下居中，`settings` 改为中心对称的六齿轮廓；PathField 的 busy 状态保留可访问说明与固定按钮 loading，不再插入可见状态行撑高字段/弹窗；LogView 兼容新增 `followControl="icon"` 与 `actions` 插槽，将应用动作和跟随控制合成一个图标工具栏；默认文字模式、受控跟随、阅读锚点与紧凑日志合同保持。Notice 继续使用 tone 深色关闭图标。滚动槽位命中、Progress、PathField 与既有工作台行为保留。实际归档和验证见 `releases/` 元数据与验证记录；旧 **0.4.8** 及之前归档原样保留。独立应用须显式升级固定包，并由应用接通任务绑定、有效日志筛选和关闭回调；源码/EXE 更新不等于应用依赖更新。查看“组件实验室 → 状态与反馈”及[公共 API](packages/core/docs/API.md)，[验证记录](docs/VALIDATION.md)分别说明实际执行和未覆盖范围。

当前应用主流程为 **所有项目 → 新建项目/打开工作区 → 资源 → 处理配置 → 任务与结果**。添加文本或 JSON 并勾选，保存规则后生成可复制的实际 JSON/Markdown 清单；跨页面和项目继续执行，资源/备注与成功配置保存在本机，运行日志和结果仅在会话保留。操作规则与组件位置见 [页面与状态](apps/ui-lab/docs/PAGES.md)，最新四张画面及实际输出见 [体验验收](preview/integrated-workbench-20261024/index.html#experience-20261025)。组件展厅、图鉴和实验室保留为开发工具。

## 隔离页面检查与 Computer Use

默认允许通过已有自动化检查本地隔离页面，包括布局、交互、截图与视觉检查，无需逐次确认；`computer-use` 技能及其 CUA 桌面控制入口仅在用户明确要求时使用。具体范围见 [开发约定](AGENTS.md#隔离页面检查与-computer-use)。

## 目录与职责

下列路径相对本工程根，部分生成目录仅在相关命令执行后出现。

| 位置 | 负责什么 | 边界 |
| --- | --- | --- |
| `packages/core/` | 共享组件、语义动作、主题参数、页面模式和公共导出 | 不处理业务数据、网络请求或 Tauri 系统调用。 |
| `apps/ui-lab/` | 真实组件使用与开发验证、示例数据、页面组合和自身桌面宿主 | 不另建一套控件，也不承接未来各产品的业务源码。 |
| `templates/desktop/` | 独立应用骨架，生成后使用固定组件发布包 | 不作为运行中的产品修改，不直连 core 源码。 |
| `scripts/` | 持续维护的检查、构建辅助、组件脚手架、打包和升级工具 | 一次性验证代码不堆在这里。 |
| `skills/sukit-ui/SKILL.md` | 消费 `@sukit/core` 工程的界面取证、所有权边界与门禁验收标准工作流 | 指导消费端按已安装固定包合同开发，不替代固定包 API。 |
| `tests/` | 正式逻辑测试、脚本生命周期、E2E 与视觉夹具源码 | 与一次性探针、测试运行输出分开。 |
| `docs/` | 架构、设计、API 之外的公共规范、文件生命周期和验证记录 | 专题只维护一份；入口文档负责导航。 |
| `preview/` | 必要行为证据、历史视觉对比与实际检查日志，统一从 index.html 查阅 | 早期重复截图站已外部归档；保留的历史画面不代替当前完整程序。 |
| `prompts/` | 已有工作流程的任务参考 | 使用前核对当前源码与入口，不作为最新状态来源。 |
| `projects/` | 现有 `app:create` 生成的独立应用 | 不属于本工程 npm workspace，也不因由脚本生成就可删除。 |
| `releases/` | 内部固定版本 `.tgz` 与校验元数据 | 与桌面 EXE、NSIS 安装包分别管理，同版本不覆盖。 |
| `.local/<任务名>/` | 一次性脚本、探针、合成输入和输出 | Git 忽略；不放正式依赖、唯一源码或用户数据。 |

## 复用与依赖方式

公共控件从 `@sukit/core` 和其公开 CSS 入口使用。同类组件共用一份实现，已登记的新建、保存、删除等动作使用 `ActionButton`，业务函数由页面传入。差异使用既有公开变体和尺寸，缺少共性能力时在共享层做最小兼容扩展。

UI Lab 的 Vite alias 联动 core 源码，便于开发。独立业务项目固定 `vendor/` 中的组件 `.tgz`，保留 `ui-system.json`、校验信息和锁文件；不复制组件实现、不深层导入源码，也不自动跟随本地最新修改。

SuVenir 后续应用可以与本工程同级。当前脚手架仍输出到 `SuKit/projects/<名称>/`，没有输出目录参数；如要迁至同级目录，需完整保留项目自身的 vendor、版本记录和配置，再核对路径与运行。本文不迁移目录或改变脚本行为。

## 运行与检查

以下命令在 `SuKit` 根目录执行。已有锁文件时使用 `npm ci`；需要 Node.js >= 22.12。

```powershell
npm ci
npm run dev
```

实际浏览器应用为 `http://127.0.0.1:5173/`。Windows 桌面开发运行 `npm run desktop:dev`，需要 Rust/MSVC、Windows SDK 和 WebView2；该命令包含 Vite，与 `npm run dev` 择一使用。

| 命令 | 检查或产物 |
| --- | --- |
| `npm run verify` | UI 复用报告、类型检查、Node 测试及组件与应用构建。 |
| `npm run test:e2e` | 实际 Vite 应用的浏览器交互回归；首次缺浏览器时执行 `npx playwright install chromium`。 |
| `node scripts/check-ui.mjs --strict` | 将可定位的复用边界问题作为失败；不评判审美，直接调用避免 npm 参数转发差异。 |
| `node scripts/check-ui.mjs --project <工程目录> --strict --format json` | 对指定消费工程执行依赖身份与所有权严格门禁并输出结构化 JSON；可配合 `--files <路径...>` 对改动文件执行零容忍检查（自动关联项目 `src/` 下 CSS `overflow` 上下文），或配合 `--baseline <基线.json>` 对存量债务做棘轮门禁。 |
| `npm run test:package` | 可选：隔离真实测试包安装、生产构建、浏览器及升级回退；不创建正式发布物。 |
| `npm run desktop:build` | Tauri 桌面构建与配置中的 NSIS 打包；是否成功以完整命令和实际产物为准。 |
| `npm run preview:offline` | 端口 4173 的截图与历史样片索引，不是完整应用。 |

已构建的 release EXE 可独立启动，不需要 Vite；它仍可能位于 Rust `target/release/`，因此清理 target 前要检查实际启动路径和桌面快捷方式。源码修改后需重新构建，旧 EXE 不代表最新源码。

## 文件、版本与文档

依赖目录和构建缓存可按条件重建；测试源码、保留的截图、组件发布包和真实项目各有生命周期。具体跟踪与清理边界见 [文件与清理](docs/FILES.md)，不按目录名或 Git 忽略状态一概删除。

- [架构与边界](docs/ARCHITECTURE.md)、[公共 API](packages/core/docs/API.md)：共享层与页面的职责。
- [当前能力边界与接入限制](docs/LIMITATIONS.md)：0.4.1 的可选能力、应用责任、当前未提供的接口及验收边界；发布后的源码补充，不替代固定包 API。
- [设计规范](docs/DESIGN.md)、[视觉验证](docs/VISUAL_REVIEW.md)：统一显示与真实状态检查。
- [新功能、组件与动作实施流程](docs/WORKFLOW.md)、[测试入口](docs/TESTING.md)：核对实际版本、判断归属、定义合同、接通验证及分发/桌面交付。
- [版本、更新与回退](docs/VERSIONING.md)、[组件变更记录](packages/core/CHANGELOG.md)：固定依赖与升级影响。
- [当前交接](START_HERE.md)、[实际验证](docs/VALIDATION.md)、[历史记录](docs/VALIDATION-HISTORY.md)：接手入口与执行事实分开维护。

组件库内部使用，成品可能闭源商用。视觉仍是等待用户判断的草案；构建、打包或测试通过不表示视觉批准、安装链路或生产可用性已确认。
