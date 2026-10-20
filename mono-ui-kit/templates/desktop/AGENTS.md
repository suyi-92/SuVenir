# 独立业务项目入口
先读 `docs/UI.md`、`ui-system.json`，以及安装后该版本库携带的 `node_modules/@mono-ui/core/docs/API.md` 与 `node_modules/@mono-ui/core/dist/guidelines/` 中的相关规范。
不要默认引用另一仓库最新文档；这里的依赖版本固定。
相同功能控件复用 @mono-ui/core；新建/保存/删除等用 ActionButton。
本项目负责业务与布局，不复制库源码，不添加直连源码 alias，不平行实现 Button/Dialog。
缺能力可提出最小共享扩展；局部兼容可逆修改自主推进，不逐项审批间距。
公共 API 不兼容或明显视觉转向才确认。最终审美看真实页面，不用类型通过代替视觉确认。
发布前检查 Windows 窗口、DPI、键盘、安装包与真实依赖许可。
