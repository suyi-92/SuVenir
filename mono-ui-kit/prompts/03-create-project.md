请使用当前模板创建我指定的新项目，不重新复制一套 UI 代码。
先确认已有可用的版本发布包；没有则在验证通过后用 npm run ui:release 生成。
使用 npm run app:create -- project-name，业务项目保持固定 .tgz 依赖和 ui-system.json，不添加源码 alias。
阅读项目自己的 AGENTS.md 和该依赖版本携带的规范。只添加当前指定业务，公共显示能力走 @mono-ui/core。
安装后保留 lockfile，运行检查/真实界面/Windows 构建，说明未验证部分。
