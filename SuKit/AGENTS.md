# SuKit v2 — 开发约定

本目录继承 [SuVenir 总根约定](../AGENTS.md)。设计方向与视觉决策详见 [DESIGN.md](DESIGN.md)，目录与命令见 [README.md](README.md)。

## 核心边界

1. **单一 UI 体系**：消费端只使用 `@sukit/*` + `lucide-react`，不混入第二套完整 UI 组件库（MUI / Ant Design / Chakra / Mantine / Element Plus）。
2. **仅从包根导出消费**：禁止深层导入 `@sukit/*/src/...`。
3. **不覆盖内部私有类**：消费端 CSS 通过 `--sk-*` 令牌与自身语义类组织布局，禁止在消费端 CSS 中编写 `.sk-*` 选择器或用 `!important` 强盖组件样式。
4. **禁止 `grab / grabbing` 像素手型光标**：Windows WebView2 无系统级 `grab` 矢量光标，会回退为 Chromium 低清锯齿位图；全仓拖拽统一使用 `var(--sk-cursor-drag, pointer)` / `pointer` 原生矢量手型光标（由 `check-ui-boundaries.mjs` 自动拦截）。

从 SuVenir 根运行 `node SuKit/scripts/check-ui-boundaries.mjs --project <工程目录>`。省略参数默认只查 SuDex，目标不存在可返回空结果，先核对目录与实际消费文件。
检查器核对依赖、深层导入和 CSS 私有选择器。`!important` 与视觉覆盖需定向人工检查消费端样式，并在受影响页面核验。

## 设计与实现原则

- **CSS Layers 开放扩展**：`@layer sukit.tokens, sukit.reset, sukit.primitives, sukit.workbench;` 全链路零 `!important`，所有组件接受开放 `className`、`style` 与 `React.ReactNode` 图标插槽。
- **交互几何零位移（硬性约束）**：除非用户明确要求动态伸缩或新增区域，否则一切常规交互态切换（点击按钮、表头排序、探测/刷新加载态、勾选复选框/开关、悬停高亮、状态文案更新、缓存/实时态切换等）**严禁打乱、挤压或重排既有布局位置**。排序箭头、状态圆点、行内操作槽及多行结果区须预先保留固定几何槽位（以 `visibility` / `opacity` / 语义色彩表达状态），禁止在右对齐或居中容器内条件挂载图标导致标题文字横跳，禁止悬停/激活时切换 `font-weight` 引发字宽抖动，禁止在工具栏或相邻卡片间因点击操作临时插入/卸载按钮或药丸导致控件移位、换行或侧栏模块上下跳动。
- **非必要不使用常驻状态（硬性约束）**：一次性操作回执（保存/部署完成、切网、增删条目、复制、取消授权等）与局部轻提示不得长期驻留或插入主工作区文档流挤压列表高度，统一使用不占文档流高度的轻量浮层 Toast / 浮动通知（带自动消退与 `×` 关闭按钮）。
- **桌面级交互底盘不可退化**：修改弹窗、菜单、输入框或滚动容器时，保持指针/键盘输入模态、IME 组合态 Escape 保护、模态焦点回落与非模态激活栈完整。
- **不引入无关业务**：共享层不导入具体产品代码、`@tauri-apps/api` 或持久化存储；业务与平台能力由调用方经回调/插槽传入。
- **主题约束**：默认主主题为 `paper` + 微方圆角按钮（`7 / 9 / 10px`），禁止大胶囊主按钮；`glass` 主题的 `backdrop-filter` 仅用于侧栏/顶栏/浮层，严禁作用于终端画布（`xterm`）。
- **验证方式**：按实际改动在根 Workspace 运行 `npm run sukit:typecheck`、`npm run sukit:test`、`npm run sukit:build` 及对应消费端回归；视觉与交互变化默认在内置浏览器中对 Playground 及受影响消费端完成实机验收（可辅以无头回归测试）。
