# 架构与边界

```text
业务项目 / UI Lab
  └─ 页面模式：AppShell、PageHeader、Toolbar、DataTable、SplitView、SettingRow
       └─ 语义操作：ActionButton(action="create" | "save" | ...)
            └─ 基础组件：Button、TextField、Dialog、Toggle...
                 └─ tokens.css：配色、间距、圆角、尺寸
```

## 单一实现
`Button` 是本项目唯一手写 button 元素；IconButton/ActionButton/导航/页签都组合它。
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
