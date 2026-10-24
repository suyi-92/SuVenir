# 日常开发流程

本文命令在 `mono-ui-kit` 工程根执行；总根的跨工程约定见 [SuVenir AGENTS](../../AGENTS.md)。临时探针、正式测试和产物清理见 [FILES.md](FILES.md)。文档任务核对链接、目录、参数和 diff，不默认运行整套构建或创建新截图归档。

## 修改一个界面

读入口 → 找现有组件/模板 → 组合界面 → 运行 → 修明显问题 → 必要时让用户看实际效果。
日常 `npm run ui:check` 是报告模式，帮助找平行实现；不会把主观审美当失败。
类型/运行错误要解决，但可以继续与其无关的工作，不无限停工。

## 改一个公共组件

确认问题确实属于公共层；增加最小兼容 props/变体。
在实验室和至少一个真实页面观察结果。保留旧调用方式，除非明确进行不兼容版本升级。
改动有视觉影响时记录，不默认“只有 CSS 就没有破坏性”。

## 新增组件

先查 `packages/core/docs/API.md` 和当前 index.ts，避免平行实现。
`npm run component:create -- ImportSummary` 创建源码、公开导出和一份简短说明。
这个脚手架不是成品：实现具体需求，在 ComponentsPage 添加实例，检查明暗/焦点/空内容等。
生成前通过 TypeScript 公共导出表（包含 `export *`、类型与别名）检查组件名及对应 `NameProps`，并检查源文件和设计说明目标冲突；拒绝时不写入。写入前备份和准备全部内容，失败时尝试恢复；生成器的恢复材料位于 `packages/core/.ui-history/`，不作为组件发布内容。
需要业务函数就用回调输入，不把服务请求塞进 UI 组件。

## 创建项目

正式交付并校验归档后，直接使用固定包：`npm.cmd run app:create -- my-desktop-app ./releases/mono-ui-core-0.4.0.tgz`。命令在 `mono-ui-kit` 工程根执行；每次创建应用无需重新运行 `ui:release`。只有组件维护者交付新版本时才按 [版本流程](VERSIONING.md) 发布新归档，不能覆盖已存在的版本。
生成在 `projects/my-desktop-app`，不自动加入源码联动工作区。
后续正式业务项目可与 `mono-ui-kit` 放在 SuVenir 总根下的同级目录；当前脚本没有输出目录参数。如需迁移生成项目，完整保留 vendor、ui-system.json、源码和已有锁文件，再检查配置路径与运行，不把生成位置误写成已支持同级输出。
它复制的是项目骨架与固定组件发布包，不复制 core 的实现源文件。
进入 `projects/my-desktop-app`，首次无锁文件执行 `npm.cmd install`，然后 `npm.cmd run verify`、`npm.cmd run dev`；保存 lockfile，后续安装使用 `npm.cmd ci`。Windows 构建执行 `npm.cmd run desktop:build`，EXE、NSIS、原生操作与安装验收分别记录。显示名含 ASCII 单引号的 Windows NSIS 限制及预检说明见 [版本流程](VERSIONING.md)。
已有生成目录会被保护，不覆盖用户工作。

## 从本地验证进入回归

一次性探针和输出放工程根 `.local/<任务名>/`，持续维护的测试与固定夹具放 `tests/`。工具已有的 `test-results/`、系统临时 fixture 和自动清理机制继续使用；需要保留的视觉证据进入现有 `preview/` 体系并说明来源。

清理或整理目录不自动提交、推送、打包或升级。改动范围与授权按当前任务判断，不能沿用上一次已完成的提交授权。

## 完成标准

说明已验证/未验证内容；不给“我已按规范实现所以一定好看”的结论。
新视觉样板需要用户确认；改文案、局部可逆布局无需每次停下来审批。
