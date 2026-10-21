# 当前交接：0.1.1 现有界面打磨

先读 [START_HERE.md](START_HERE.md) 和 [本轮改动与验证](docs/CURRENT-POLISH.md)。
`preview/index.html` 已换成当前截图索引；旧离线 App 不代表本轮。

---

# Mono UI Kit · 0.1.0

内部 React 组件库、桌面样板工作台和项目模板。
**先阅读 [START_HERE.md](START_HERE.md)。**

- `packages/core`：唯一共享组件实现、语义动作、设计参数和页面模式。
- `apps/ui-lab`：真实组件使用者；源码联动，支持明暗主题。
- `templates/desktop`：使用固定组件包的独立业务项目模板。
- `scripts`：复用检查、组件脚手架、发布、创建项目、升级计划。
- `docs`：规范单一来源；`AGENTS.md` 是入口，不是第二份设计规范。
- `prompts`：Codex 的分阶段任务。
- `preview`：实际源码渲染的离线快照和截图，初始草案而非用户已批准基线。

没有直接复制 Dub/Polar/ReUI 的产品代码，没有捆绑字体文件，没有业务后端和自动更新服务。
当前已做的验证及环境限制详见 `docs/VALIDATION.md`。
