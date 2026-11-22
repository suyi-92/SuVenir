# 架构与边界

## 总根与工程

SuVenir 是 Git 总根，SuKit 是其中的共享 UI 工程。后续应用、其他库可以与 `SuKit` 同级；它们不自动进入本工程 `package.json` 声明的 `packages/*`、`apps/*` workspace。

公共组件实现集中在 `packages/core`，UI Lab 是源码联动的开发使用者，`templates/desktop` 是固定依赖的应用骨架。独立应用负责自己的业务、数据和平台宿主，通过 `@sukit/core` 公开入口消费明确版本（`0.4.28` 及更早历史固定包为 `@mono-ui/core`）；不反向让组件库依赖应用，也不把 UI Lab 当作所有业务的承载目录。

目录清单见 [工程 README](../README.md)，工具输出、测试材料与清理边界见 [FILES.md](FILES.md)。当前 `app:create` 仍生成在本工程 `projects/`，这是脚手架现有行为，不是总根所有未来应用的位置约束。

```text
业务项目 / UI Lab
  └─ 页面模式：AppShell、PageHeader、Toolbar、DataTable、SplitView、SettingRow
       └─ 语义操作：ActionButton(action="create" | "save" | ...)
            └─ 基础组件：Button、TextField、Dialog、Toggle...
                 └─ tokens.css：配色、间距、圆角、尺寸
```

## 单一实现

`Button` 是本项目唯一手写 button 元素；IconButton/ActionButton/导航/页签都组合它。
相同版本、变体、尺寸和状态共用外观及交互；既有语义变体不因一致性要求被抹平，页面也不能用局部样式另做一套相似控件。
新建、保存、删除等动作走 actionRegistry 映射，不在界面中另做 CreateButton/SaveButton。
“相同实现”不是“全应用只有一个按钮实例”；不同位置可以实例化同一组件，文字/回调不同。
组件不认识数据库、文件路径、支付、登录和业务项目。
ThemeProvider 仅管理 UI 主题偏好，是明确允许的显示层状态；业务存储留在 App 层。

## 不混淆纯显示与业务

业务项目负责数据加载、权限决策、业务校验、持久化、异步请求和副作用。
组件负责显示、受控状态接口、焦点/键盘/可访问性、公开的视觉变体。
AppShell 不访问桌面 API；Tauri 运行状态由调用方传给它。
`src-tauri` 独立于组件包；不给核心 UI 添加 Tauri/Electron 导入。

## 版本

Lab 通过 Vite alias 联动源码，这是有意的开发路径。
独立项目不带 alias；其 package.json 指向 vendor 中的不可变 .tgz。
发布包包含 JS、类型、CSS、API 文档及当时的公共规范快照。
UI 版本固定不等于整个依赖树固定；还必须提交 npm lockfile 和 Cargo.lock。
0.4.1 包含下文的共享能力与兼容修补；固定归档以源码工程 `releases/` 实际文件、对应元数据和 SHA-256 为准，不根据源码版本或 EXE 更新推定已经发布。0.4.0 及更早固定包保持自己的内容，消费项目须显式选择、安装并验证新归档，旧包不自动升级。

## 平台边界

当前实现是 React DOM；它可被 Tauri/Electron 承载，不等于 Flutter/Qt/原生手机可以直接调用。
未来优先复用设计参数、语义与规范；原生平台可能需要对应组件实现。
预览不提供假原生标题栏；真实 Windows 窗口保留系统窗口行为。
## 共享基础能力的实际关系（0.4.1）

| 能力权威实现 | 受支持入口与库内使用者 | 当前页面接入及代表回归 |
| --- | --- | --- |
| components.tsx 的 Button / actionRegistry | Button.ref、ActionButton、IconButton；字段步进、折叠触发器等组合 | 项目新建/删除、资源与配置动作；project-actions / integrated-workbench |
| field.tsx + styles.css 字段皮肤 | TextField、TextArea、NumberField、SelectField 等；字段与滚动 transition 在共享样式组合 | 新建项目描述、资源文本、设置/实验室参数；shared-consistency、既有字段契约 |
| scroll-area.ts + styles.css / tokens.css | 私有 useScrollArea/bindScrollArea 绑定核心 viewport；ThemeProvider 下公开 ui-scroll-area 标记用于自有容器 | 文档/主区、树/日志、分栏、菜单/弹层（含长 Select）、文本/结果预览；shared-scroll-areas / auto-hide-scrollbar / shared-consistency |
| Collapsible / Accordion + folding-focus.tsx | 默认关闭卸载；Collapsible.keepMounted 保留隐藏子树，defaultOpen 支持普通本地折叠；相同 Button/焦点样式 | 高级参数保持卸载；代码、树/任务/路径控制迁为保留模式；folding-contract、round7–9-lab、shared-consistency |
| exit-presentation.ts + Dialog / ConfirmDialog | 打开时实时呈现公共输入，接受关闭后保留到 Radix Presence 实际卸载；inert/动作门禁；无页面动画计时器 | 项目详情/删除/归档、资源删除与编辑、展厅确认；shared-consistency 真实退出帧、resource-dialog 原回归 |
| Dialog / ConfirmDialog + dialog-drag.ts | 0.4.17 起 `draggable` 默认 true，居中弹窗支持标题拖动、双击居中与可见边界约束，显式 false 固定位置，关闭后再打开复位 | 新建项目、确认弹窗与显式关闭夹具，dialog-drag |
| extensions/PathField.tsx | 字符串输入、清除与可选 `onBrowse`；省略回调时不显示选择按钮 | 路径字段及 path-field；原生选择器、权限、异步锁和路径业务含义由应用适配 |
| extensions/Tabs.tsx + styles.css / tokens.css | 内容 Tabs 的透明底色、选中下划线与独立焦点；共享字体栈优先 Segoe UI，中文按本机 Noto / Microsoft YaHei 回退 | shared-navigation-appearance / field-alignment；字体不随包安装，页面不覆盖私有控件样式 |
| menu-focus.ts / folding-focus.tsx 与组件自身语义导航 | 按焦点归属恢复；Button.ref、ItemIdentity.buttonRef、AppShell.navigationRef 是正式目标；页面拥有的命名锚点用于定位 | 图鉴跳转与返回、具体项目名称返回、弹窗/菜单/折叠；showcase-catalog / showcase-projects / shared-consistency |

公共能力可以由组件、私有 hook、焦点工具和共享样式共同实现；树、Tabs、TabBar、菜单与选择器保留各自语义键盘规则。内部 .ui-* 结构和 Radix 属性不是页面修改交互/样式的接口。公开行为标记、文档化主题变量及正式 ref 按 API 边界使用；页面拥有的容器可决定网格、宽高和响应式排列。有限静态检查与真实布局回归共同发现漏接，不能仅靠组件清单或测试数量证明唯一性。
