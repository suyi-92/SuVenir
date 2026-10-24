# 从这里接手 Mono UI

这是当前工程唯一的接手入口。SuVenir 是 Git 总根，`mono-ui-kit` 是共享 UI 工程；目录、职责和常用命令见 [README.md](README.md)，开发边界见 [AGENTS.md](AGENTS.md)。

先读 [最新实际验证与限制](docs/VALIDATION.md)，再读目标目录的 AGENTS 和专题文档。历史执行结果只在 [VALIDATION-HISTORY.md](docs/VALIDATION-HISTORY.md) 查阅；不要把旧截图、报告或包清单当成当前状态。

当前查看入口为 **正式 EXE → 界面模板 → 组件展厅**，或在“所有项目 / 组件实验室”点击“查看全部组件效果”。五页为项目工作台、参数与设置、资源浏览、任务与日志、全组件图鉴；默认打开项目工作台，应用启动仍进入原“所有项目”。图鉴集中登记 **58 个可视组件、布局原语与页面模式**，另列 **7 个支撑 API**，支持中英文检索及精确示例跳转。返回图鉴保留搜索与分组，旧八类实验室和原页面继续可用。

四个场景使用各自的合成内存样例，“重置此场景”仅处理当前场景。切换、离开或重置会清理其计时器、操作身份与通知；不会修改项目存档、真实偏好或其他页面通知。内部标签页/折叠保留父级已接受值，输入草稿按公共组件契约处理。详细入口、交互和覆盖口径见 [页面与状态](apps/ui-lab/docs/PAGES.md)。本轮浏览器截图索引约定为 [组件展厅截图](preview/component-showcase-20261024/index.html)，实际采集、检查和正式构建结果见 [验证记录](docs/VALIDATION.md)，不能据此声称 Windows 原生交互已经验收。

当前维护源码仍为 **0.4.1（未归档）**，保留 TaskList 整批替换任务的焦点回退修补；本轮只组合 Lab 展示页面。源码版本、uiVersion、Lab 精确依赖和 workspace/锁文件保持一致，Lab/模板产品版本仍为 0.1.0。已固定 0.4.0 及旧归档/元数据保留；本次没有生成新组件发布包，创建应用需显式选择已有归档。下面第九轮描述保留当时的交付范围与版本关系。

第九轮新增 **TaskList 受控任务快照/动作请求** 与 **LogView 纯文本日志/阅读暂停/锚点保持**，并以内部固定 **0.4.0** 汇总第七至九轮桌面能力（另含 PathField、ResizablePanels、TreeView）与全部保留能力。版本关系同步到 0.4.0，Lab/模板产品版本独立保持 0.1.0。旧固定 **0.3.0** 只包含前六轮，**0.2.0** 保持自己的历史能力；旧归档、元数据和恢复材料保留。实际门禁、归档验收及正式 EXE/NSIS 结果见最新验证记录。完成后停止，等待最终源码复核，不开展下一轮。

用户查看“组件实验室 → 状态与反馈 → 模拟批处理任务与日志”及“版本与交接”。任务执行、有限日志缓存、过滤与剪贴板适配属于 Lab；公共层只展示快照和请求交互。离开示例会停止模拟，回来显示初始任务，不写用户存档。树示例继续位于“排列与分组”，保留原有会话规则。接口见 [TaskList](packages/core/docs/components/TaskList.md)、[LogView](packages/core/docs/components/LogView.md) 与 [TreeView](packages/core/docs/components/TreeView.md)。

九轮目标已形成以下能力范围；执行事实仍以验证记录为准，不表示原生或视觉验收通过：

| 轮次 | 当前能力 |
| --- | --- |
| 1–3 | 显示名/NSIS 预检与版本交接，NumberField/Slider，Popover 与列可见性 |
| 4–6 | Combobox，Collapsible/Accordion/Skeleton，Tabs/ConfirmDialog；固定 0.3.0 截止于此 |
| 7–9 | PathField/ResizablePanels，TreeView，TaskList/LogView；内部 0.4.0 汇总 |

真实系统选择、任务执行器/依赖调度、海量日志虚拟化、ANSI/终端与跨会话日志持久化留待具体业务决定，本轮不扩展。

## 运行当前源码

Node.js >=22.12；在本工程根执行，已有依赖可以直接启动：

```powershell
npm ci
npm run dev
```

打开 http://127.0.0.1:5173/ 。现有组件在左侧“组件实验室”，项目、设置、模板和弹窗也在同一完整程序中。浏览器检查用隔离会话，不操作用户真实存储。

Windows 源码运行用 `npm run desktop:dev`，需要 Rust/MSVC、Windows SDK 和 WebView2；它自带 Vite，与 `npm run dev` 择一启动。已有 EXE 可能早于当前源码，不能代替本轮原生验收。

检查入口为 `npm run verify`、`node scripts/check-ui.mjs --strict`、`npm run test:e2e`。缺少浏览器时先 `npx playwright install chromium`；隔离真实包消费可按 [TESTING.md](docs/TESTING.md) 执行。

## 接着验收什么

- Windows 当前源码的真实 WebView2 交互、DPI、最小窗口、安装卸载及签名；已执行和未覆盖范围以验证记录为准。
- 用户对完整程序明暗主题、列表、设置、实验室和弹窗的视觉确认；当前仍为草案。

查看证据从 [预览总入口](preview/index.html) 开始：新行为证据、仍有效的历史视觉对比和原生 JPEG 分开标注。预览不是完整应用，也不代表最新全量截图。

文件生命周期、外部清理备份与恢复方法见 [FILES.md](docs/FILES.md)。源码交接 ZIP 是工作区快照，包含应保留的未提交和新增文件；它与组件发布、EXE 和安装包分别管理。
