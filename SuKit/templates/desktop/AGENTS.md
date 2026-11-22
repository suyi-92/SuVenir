# 独立业务项目入口
先读 `docs/UI.md`、`ui-system.json`，以及安装后该版本库携带的 `node_modules/@mono-ui/core/docs/API.md` 与 `node_modules/@mono-ui/core/dist/guidelines/` 中的相关规范。
不要默认引用另一仓库最新文档；这里的依赖版本固定。
相同功能控件复用 @mono-ui/core；新建/保存/删除等用 ActionButton。
本项目负责业务与布局，不复制库源码，不添加直连源码 alias，不平行实现 Button/Dialog。
缺能力可提出最小共享扩展；局部兼容可逆修改自主推进，不逐项审批间距。
公共 API 不兼容或明显视觉转向才确认。最终审美看真实页面，不用类型通过代替视觉确认。
发布前检查 Windows 窗口、DPI、键盘、安装包与真实依赖许可。

## Git 提交与推送

- 本机安装了 `su-git-commit-push` 时，读取当前 `SKILL.md`，用技能生成提交信息、提交并默认推送当前分支。用户明确要求不推送时，仅本地提交。用户限定提交范围时，只纳入该范围的改动。
- 本机未安装该技能时，在提交标题前加 `【分支名】`。取当前 Git 分支最后一段并转为大写，例如 `feature/yzx` 用 `【YZX】`，`main` 用 `【MAIN】`。
- 改写已发布的提交历史或强推须取得用户的明确授权。
