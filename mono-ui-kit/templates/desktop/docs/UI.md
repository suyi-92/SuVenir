# UI 使用入口
本项目由模板生成，组件依赖记录在 ui-system.json，实际依赖固定在 package.json 与 lockfile。
安装后的 node_modules/@mono-ui/core/dist/guidelines 是这个发布包携带的规范快照；API 在其 docs/API.md。
不要从开发仓库复制最新文档覆盖旧版本说明。
修改业务页面使用公开组件。需要共享新能力，回组件库开发/验证/发布，再显式升级本项目。
未经过用户确认的界面仍为草案；不自行记为 approved。
本模板没有真实业务存储、自动升级或签名配置。发布前更换 com.example.* 应用标识。
