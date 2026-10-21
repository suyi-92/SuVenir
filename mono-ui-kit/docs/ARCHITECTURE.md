# 架构与边界

## 总根与工程

SuVenir 是 Git 总根，Mono UI 是其中的共享 UI 工程。后续应用、其他库可以与 `mono-ui-kit` 同级；它们不自动进入本工程 `package.json` 声明的 `packages/*`、`apps/*` workspace。

公共组件实现集中在 `packages/core`，UI Lab 是源码联动的开发使用者，`templates/desktop` 是固定依赖的应用骨架。独立应用负责自己的业务、数据和平台宿主，通过 `@mono-ui/core` 公开入口消费明确版本；不反向让组件库依赖应用，也不把 UI Lab 当作所有业务的承载目录。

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

## 平台边界

当前实现是 React DOM；它可被 Tauri/Electron 承载，不等于 Flutter/Qt/原生手机可以直接调用。
未来优先复用设计参数、语义与规范；原生平台可能需要对应组件实现。
预览不提供假原生标题栏；真实 Windows 窗口保留系统窗口行为。
