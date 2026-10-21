# Mono UI — 项目入口

## 目标与已确认范围
内部共享 UI 库 + Windows 桌面界面调试台 + 可复用项目模板。
采用 React / TypeScript / Vite + Tauri 2。Dub、Polar 是视觉参照，不直接搬用产品源码。
第一阶段不做拖拽编辑器、低代码平台、手机适配、云服务、插件市场。
组件库内部使用；成品未来可能闭源商用。

## 当前这一轮
先读 `docs/CURRENT-POLISH.md`。只把现有页面和控件做好；不要增加整套新库或无关页面。
本轮与历史验证范围统一查 `docs/VALIDATION.md`；先本机运行并修正真实问题，再提交新截图。

## 先看什么
开始接手：`START_HERE.md`、`docs/DECISIONS.md`、`docs/VALIDATION.md`。
调整外观：`docs/DESIGN.md`、`docs/VISUAL_REVIEW.md`，查看 `preview/` 的实际渲染截图。
修改公共组件：再读 `packages/core/AGENTS.md` 和 `packages/core/docs/API.md`。
修改调试台：再读 `apps/ui-lab/AGENTS.md` 和 `apps/ui-lab/docs/PAGES.md`。
修改项目模板：再读 `templates/desktop/AGENTS.md`。
发布或升级：`docs/VERSIONING.md`。
不要假定工具自动加载任意 docs 文件夹；从仓库根目录跨目录工作时，主动读目标目录入口。

## 工作方式：适度约束，不要过敏
- 默认复用。相同控件用同一份实现；业务页面不另写按钮、输入框和弹窗。
- 新建/保存/删除等已登记动作通过 ActionButton；业务函数由调用方传入。
- 组件缺能力就小范围扩展；确实是新交互才新增。不要用 Button2、LocalButton 等绕过公共实现。
- 局部、兼容、可逆的调整自主推进，不为每个间距/对齐问题请求批准。
- 缺口和非关键警告不是停工理由。修正局部问题，不顺便重构无关页面。
- 只有明显改变视觉方向、破坏公共接口/行为，或出现不可同时满足的需求时才确认。
- 不为了通过检查而把业务逻辑移进 UI 库、修改测试预期或删除真实检查。
- 不添加装饰渐变/玻璃效果/多套基础组件库。用户要求改变方向时可以讨论，不把当前草案当永久禁令。

## 视觉原则
以真实页面为准。截图对比提示变化，不决定美丑。
本包截图是初始草案，用户尚未确认，不能称为已批准设计。
先修明显溢出、焦点和状态问题，再展示给用户确认整体效果。
规范从用户认可的页面中提炼，不靠不断加禁令替代设计。

## 命令与完成说明
首次 `npm install`，之后提交 lockfile 并用 `npm ci`。
`npm run dev` / `npm run verify` / `npm run test:e2e`。
Windows: `npm run desktop:dev` / `npm run desktop:build`。
`npm run ui:check` 默认报告；`--strict` 仅把可定位的复用边界问题设为失败，不检查审美。
如实区分源码检查、浏览器验证、Windows 原生验证；不能把离线 HTML 预览当成 .exe 构建通过。
结束只汇报：改了什么、检查了什么、未验证什么、需要用户看哪一页。
