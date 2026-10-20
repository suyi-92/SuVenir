# 检查命令

`npm test`：纯逻辑与脚本生命周期，使用 Node 内置测试，无需 React。
`npm run ui:check`：AST 复用报告；加 --strict 可在发布时检查明确边界，不检查美丑。
`npm run typecheck`：需要安装真实依赖，检查组件和应用类型。
`npm run build`：编译组件并构建 Vite 应用。
`npx playwright install chromium` 然后 `npm run test:e2e`：在实际 Vite origin 检查交互与持久化。
`npm run desktop:dev` / `npm run desktop:build`：Windows 工具链下验证原生应用。

自动检查不负责审美批准；视觉变化按 VISUAL_REVIEW.md 处理。
已执行与未执行的区别在 VALIDATION.md 中，不要因为存在测试文件就声称它运行过。
