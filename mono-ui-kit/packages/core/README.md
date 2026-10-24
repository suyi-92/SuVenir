# @mono-ui/core

内部共享 React UI 组件、语义操作、桌面布局模式。
导入 `@mono-ui/core` 和 `@mono-ui/core/styles.css`，不要深层导入源码文件。
API 见 docs/API.md；构建后的版本规范快照在 dist/guidelines。
此包 private=true；通过内部 .tgz 使用，不向公共注册表发布。

0.3.0 汇总内容 Tabs、ConfirmDialog、数值与搜索字段、小型浮层、受控折叠和装饰占位等兼容能力，具体边界见 [公共 API](docs/API.md) 与 [变更记录](CHANGELOG.md)。旧 0.2.0 归档保持不变，独立应用须显式升级；产品版本与组件版本分别管理。

当前第七轮 PathField/ResizablePanels 属于 Unreleased 源码。源码版本关系沿用 0.3.0，固定 0.3.0 不含这两个接口，app:create 仍消费原归档；没有本轮组件发布。
