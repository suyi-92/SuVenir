请接手当前 Mono UI 工程，先验证并运行已有实现，不要重新设计一套组件库。

先阅读根 AGENTS.md、START_HERE.md、docs/DECISIONS.md、docs/VALIDATION.md，以及本次要修改目录的 AGENTS.md。查看 preview/projects-light.png、projects-dark.png、settings-light.png 和 create-dialog.png；这些是未获用户批准的初始草案，不是不可更改的标准答案。

本轮目标：
1. 检查开发机环境，安装声明依赖；生成并保留 package-lock.json。核对依赖安全通告，仅做必要、兼容的修正，不批量升级或换框架。
2. 运行 npm run verify；修正实际出现的类型/构建问题，再运行 UI Lab 和端到端检查。离线 preview 是旧快照，不要当作当前源码的验证结果。
3. 在 Windows 上运行 Tauri 窗口；当前环境不支持时如实标明，不因此阻止其余前端验证。
4. 展示真实列表页、设置页、操作弹窗的明暗主题。先处理明显的布局/焦点/状态问题，再让用户确认审美方向。

边界：相同控件复用 @mono-ui/core；新建/保存/删除走 ActionButton。缺能力可小范围扩展公共组件，不复制 Button2/LocalDialog；不引入另一整套 UI 外观库。局部兼容可逆调整自主推进，不为每个间距询问用户，也不因一般警告停工。

不要扩展到拖拽编辑器、移动端、云服务、插件系统。不要自动把初始截图标记为 approved，不宣称构建成功等于好看。涉及公共接口不兼容、明显视觉转向、相互冲突的需求才单独确认。

本轮完成后简要汇报：能运行什么、修了什么、实际检查结果、未验证项，以及需要用户看哪几个页面。先把这一轮做完，不自行执行所有后续阶段。
