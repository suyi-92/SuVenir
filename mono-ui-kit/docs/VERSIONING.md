# 版本、更新与回退

## 采用的流程
开发时 Lab 用源码 alias，其他项目使用独立 .tgz。
包内含具体 JS/类型/CSS/API 和当时的规范；项目记录确切版本与 SHA-256。
同版本发布物不可覆盖。校验值用于检测内容改变，不等于签名/可信发布者认证。

## 发布
1. 当前 0.1.0 是起点。修改后同时更新 core/package.json、src/version.ts 和 Lab 的开发依赖版本。
2. 更新 CHANGELOG，写清 API 与视觉变化。
3. `npm run ui:release`：复用边界严格检查、类型检查、纯逻辑测试、组件编译与 npm pack。
4. 产物 `releases/mono-ui-core-X.Y.Z.tgz` 和对应 `.json`。命令不向公共 npm 发布。
5. 构建成功不代表视觉/安全已确认。版本发布和视觉批准分开记录。

首次没有完成依赖安装前不能声称已经成功发布；本交接包不附虚构的初始 .tgz。

## 业务项目升级
```powershell
npm run app:upgrade -- ./projects/my-desktop-app ./releases/mono-ui-core-0.1.1.tgz
npm run app:upgrade -- ./projects/my-desktop-app ./releases/mono-ui-core-0.1.1.tgz --apply
```
默认只展示计划；--apply 复制并检查包，备份 package.json、lockfile 和 ui-system.json，再改依赖。
脚本不自动运行安装/执行脚本，不将“改依赖文件”冒充“升级成功”。
随后进入业务项目 npm install，npm run verify，查看代表界面，然后重新编译原生应用。
记录中标明 pending-install-and-review，最终确认由开发流程完成。

## 回退
可以对旧 vendor 包执行同一升级脚本并 --apply，再安装构建。
也可以恢复 .ui-history 对应备份中的 manifest/lockfile/版本记录，再 npm ci。
保留旧版本包和 lockfile；不要依赖已经消失的 latest 标签。
UI 依赖回退不负责业务数据库迁移，也不会自动替换用户已经安装的成品软件。

## 版本策略
先保持少量发布。补丁：兼容修复；次版本：新增兼容能力；重大版本：公共 API/行为不兼容。
0.x 阶段同样写清不兼容变化，不把“还没 1.0”当随意破坏接口的理由。
CSS/布局变化也可能影响页面，应该在变更说明和代表截图中体现。
