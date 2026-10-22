# 版本、更新与回退

## 采用的流程

开发时 Lab 用源码 alias，其他项目使用独立 .tgz。
SuVenir 总根可以容纳多个应用和库，它们分别管理自己的版本；共处一个 Git 仓库不意味着依赖或版本全部同步。本文命令均在 `mono-ui-kit` 工程根执行。
包内含具体 JS/类型/CSS/API 和当时的规范；项目记录确切版本与 SHA-256。
同版本发布物不可覆盖。校验值用于检测内容改变，不等于签名/可信发布者认证。

## 发布

1. 以 `packages/core/package.json` 为组件版本来源，保持 `packages/core/src/version.ts`、UI Lab 的 core 依赖和受影响的 workspace/锁文件信息一致。应用自身版本、Tauri 产品版本和模板示例版本分别判断，不批量替换所有版本号。
2. 更新 CHANGELOG，写清 API 与视觉变化。
3. `npm run ui:release`：复用边界严格检查、类型检查、纯逻辑测试、组件编译与 npm pack。
4. 产物 `releases/mono-ui-core-X.Y.Z.tgz` 和对应 `.json`。命令不向公共 npm 发布。
5. 构建成功不代表视觉/安全已确认。版本发布和视觉批准分开记录。

`ui:release` 生成的组件包、Tauri `target/release/` 中的桌面程序、NSIS 安装包和源码 ZIP 是不同产物。EXE 已生成不等于完整打包成功，组件包存在也不等于消费项目已经升级；实际执行范围见 [VALIDATION.md](VALIDATION.md)。

只有当前任务明确包含打包或发布时才生成新发布物；纯文档、整理目录或源码提交不自动运行 `ui:release`、打标签或发布。组件 `.tgz` 与对应 `.json` 按交付需要明确跟踪，不全局忽略；临时依赖和构建缓存按 [FILES.md](FILES.md) 管理。

## 业务项目升级

下面以总根下与 `mono-ui-kit` 同级的业务项目为例，目录与版本号替换为实际目标及已有发布包。当前脚手架输出在本工程 `projects/`，升级那里的项目时将目标改为 `./projects/<名称>`；升级脚本支持显式项目路径。

```powershell
npm run app:upgrade -- ../my-desktop-app ./releases/mono-ui-core-0.1.1.tgz
npm run app:upgrade -- ../my-desktop-app ./releases/mono-ui-core-0.1.1.tgz --apply
```
默认只展示计划，不创建目录或备份。只有 ui-system.json 的版本、archive、SHA-256，package.json 中精确的 `file:vendor/...` 依赖，以及目标 vendor 包和元数据全部一致，才报告已经固定到目标版本；缺失、损坏或路径不一致都会逐项列出。

`--apply` 先校验输入、保存 package.json / lockfile / ui-system.json 与被替换 vendor 文件的原始内容，再准备所有替换文件，最后逐文件替换。备份位于项目 `.ui-history/<时间戳与唯一后缀>/`；`recovery.json` 记录哪些目标原来不存在，已有回退材料保留。同名本地 vendor 文件损坏时，可用明确提供且已校验的发布包修复，原内容先备份；这不允许覆盖正式 releases 的同版本发布物。

中途写入失败会逐项尝试恢复；若恢复也失败，错误信息列出受影响路径及备份位置，不能继续当作已完成升级。每个文件单独替换不等于跨文件绝对原子性，进程终止、断电或其他进程同时修改仍需依据备份人工核对。
脚本不自动运行安装/执行脚本，不将“改依赖文件”冒充“升级成功”。
随后进入业务项目 npm install，npm run verify，查看代表界面，然后重新编译原生应用。
记录中标明 pending-install-and-review，最终确认由开发流程完成。
尚未运行 npm install 时，node_modules / lockfile 仍指向旧版本是预期的待安装状态，不据此把依赖文件修复判为失败。

## 包内规范

`dist/guidelines/` 提供固定版本规范快照，API 与包入口使用包内相对路径。源码仓库的总根约定、验证记录与历史截图明确标为源码专属，不随包补齐历史报告；构建复制资源后和真实包安装后分别校验包内规范链接。规范快照不代表视觉批准。

## 回退

可以对旧 vendor 包执行同一升级脚本并 --apply，再安装构建。
也可以恢复 .ui-history 对应备份中的 manifest/lockfile/版本记录，再 npm ci。
保留旧版本包和 lockfile；不要依赖已经消失的 latest 标签。
只有核对各消费项目、交付和回退需要后才能清理旧包或 `.ui-history`；不因生成日期早就自动删除，也不每轮另存整份源码树作为版本管理。
UI 依赖回退不负责业务数据库迁移，也不会自动替换用户已经安装的成品软件。

## 版本策略

先保持少量发布。补丁：兼容修复；次版本：新增兼容能力；重大版本：公共 API/行为不兼容。
0.x 阶段同样写清不兼容变化，不把“还没 1.0”当随意破坏接口的理由。
CSS/布局变化也可能影响页面，应该在变更说明和代表截图中体现。
