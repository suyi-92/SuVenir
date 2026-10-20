# 2026-10-20 控件与浮层修复

[打开实际明暗截图总览](index.html) · [源码对比与校验值](source-diff.json) · [实际测量](measurements.json)

截图来自当前工程的真实 Vite 页面；40 张原图 + 4 张仅并排的对照图，不替换 preview/first-pass 或批准基线。视觉状态仍为 draft。

## 本轮改动

- 按钮变体定义 default/hover/pressed 配色；loading 保留内容占位；IconButton 为显式方形，移除上下文 padding 和 aria-label/:has 尺寸猜测。
- 字段共用 label/id/description/error/required，补齐贴边 halo、错误聚焦、禁用和只读；保留强制颜色模式系统描边。
- SelectField/Dialog 内部统一 Radix Primitives；菜单等宽、长文本换行、空值和禁用项、窗口避让、逐层关闭、焦点返回；弹窗只有内容区滚动。
- 页面仍从 @mono-ui/core 公共入口使用同一实现；实验室补充真实可交互状态和长表单。Tauri Lab/模板同步内联样式 CSP（浮层定位与滚动锁）。

## 实际运行

- `npm run verify`：通过（UI 检查、类型、14 项 Node 测试、core/Lab 构建），[日志](verify.log)。
- `npm run test:e2e`：22/22，通过，[日志](e2e.log)。
- `node scripts/check-ui.mjs --strict`：通过。
- `node scripts/check-ui-csp.mjs`：正式构建在 production CSP 下的明暗 Chromium 检查通过，[结果](production-csp.json)。
- `npm audit`：0 项通告，[结果](npm-audit.json)。
- `node scripts/capture-ui-audit.mjs`：40 张原图，无 console error/pageerror。
- `npm run desktop:dev`：失败，缺少 Cargo，[日志](desktop-dev.log)。

| 主按钮状态 | 浅色对比度 | 深色对比度 |
|---|---:|---:|
| 默认 | 16.07:1 | 15.01:1 |
| hover | 11.69:1 | 12.37:1 |
| pressed | 18.87:1 | 10.34:1 |

md/sm IconButton 为 36×36 / 30×30；短/长文案、带/不带图标和纯图标的 loading 宽高均保持不变。

## 本轮修改文件

- [package-lock.json](../../package-lock.json)
- [apps/ui-lab/src/App.tsx](../../apps/ui-lab/src/App.tsx)
- [apps/ui-lab/src-tauri/tauri.conf.json](../../apps/ui-lab/src-tauri/tauri.conf.json)
- [docs/VALIDATION.md](../../docs/VALIDATION.md)
- [packages/core/CHANGELOG.md](../../packages/core/CHANGELOG.md)
- [packages/core/package.json](../../packages/core/package.json)
- [packages/core/docs/API.md](../../packages/core/docs/API.md)
- [packages/core/src/components.tsx](../../packages/core/src/components.tsx)
- [packages/core/src/styles.css](../../packages/core/src/styles.css)
- [packages/core/src/tokens.css](../../packages/core/src/tokens.css)
- [templates/desktop/src-tauri/tauri.conf.json](../../templates/desktop/src-tauri/tauri.conf.json)
- [tests/e2e/workbench.spec.ts](../../tests/e2e/workbench.spec.ts)
- [apps/ui-lab/src/lab.css](../../apps/ui-lab/src/lab.css)
- [tests/e2e/controls.spec.ts](../../tests/e2e/controls.spec.ts)
- [tests/e2e/overlays.spec.ts](../../tests/e2e/overlays.spec.ts)
- [scripts/capture-ui-audit.mjs](../../scripts/capture-ui-audit.mjs)
- [scripts/check-ui-csp.mjs](../../scripts/check-ui-csp.mjs)

## 未验证与后续

未执行 desktop:build、NSIS/签名、发布/真实 npm pack、生成业务项目安装构建；未验证 Tauri/WebView2 原生窗口或 100/125/150% Windows DPI。Chromium 的最小视口检查不能替代这些验证。

第三批列表选择与详情响应式、桌面壳滚动、设置重复保存入口、Tooltip/搜索清除/Toggle 仍待处理。本轮的页面截图如实保留现状。

用户重点查看：组件实验室的按钮/字段状态、项目列表的下拉筛选、新建弹窗中的菜单、960×680 长表单；确认整体 halo、菜单密度与明暗层级。
