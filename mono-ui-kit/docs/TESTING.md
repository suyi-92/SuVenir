# 检查命令

`npm test`：纯逻辑与脚本生命周期，使用 Node 内置测试，无需 React。
`npm run ui:check`：AST 复用报告；加 --strict 可在发布时检查明确边界，不检查美丑。
`npm run typecheck`：需要安装真实依赖，检查组件和应用类型。
`npm run build`：编译组件并构建 Vite 应用。
`npx playwright install chromium` 然后 `npm run test:e2e`：在实际 Vite origin 检查交互与持久化。
需要指定 worker 时核对日志中的实际数量；本机 npm 曾吞掉转发参数，可直接运行 `node node_modules/@playwright/test/cli.js test --workers=4`。4 worker 是收尾全套回归的执行配置，不是新的全局限制。
`npm run desktop:dev` / `npm run desktop:build`：Windows 工具链下验证原生应用。

自动检查不负责审美批准；视觉变化按 VISUAL_REVIEW.md 处理。
已执行与未执行的区别在 VALIDATION.md 中，不要因为存在测试文件就声称它运行过。

`npm run test:package`：可选的真实包消费检查，先构建组件，再在独立 `.local/package-consumer-*` 中编译和打两个明确标注的测试版本、安装、生产构建，验证导出、类型、CSS、规范、焦点与真实 Portal，并执行升级 dry-run / apply / 回退。只使用测试项目，不写正式 releases 或真实项目；可能需要 npm 缓存或网络。脚本及合成页面在 `scripts/check-package-consumer.mjs`，不依赖已清理的旧本地材料。日志保留在该次输出目录，失败不会自动覆盖上次结果。

`tests/e2e/field-focus.spec.ts`、`select-contract.spec.ts`、`select-lifecycle.spec.ts` 使用 `tests/visual-fixtures/behavior.html` 中的真实 React/Radix 组合，借用 Vite 的 `/@fs/` 入口，不新增产品测试路由，也不模拟浮层实现；这些是隔离契约测试，不替代完整应用。`records-persistence.spec.ts` 在完整应用的隔离浏览器会话中注入写入失败，并使用固定时间、明确时区检查新建日期。Node 模型测试另覆盖跨月跨年与历史日期保留。
