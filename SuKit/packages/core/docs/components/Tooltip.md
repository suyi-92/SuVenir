# Tooltip

状态：首版实现；外观沿用共享参数，尚未获用户审美确认。

## 当前需求
为少量图标操作提供补充说明；原生 title 无法统一键盘聚焦、Esc 与边缘避让。使用 Radix Tooltip，触发器采用 asChild，不新增按钮或合成点击。

## 接口
`TooltipProps`：`content: string` 与单个 `children: ReactElement` 必填；可选 `side=top|right|bottom|left`（默认 top）、`align=start|center|end`（默认 center）、`delayDuration`、`disabled`。

应用根统一放置 `TooltipProvider`，支持 `delayDuration`（默认 500 ms）和 `skipDelayDuration`（默认 300 ms）。正常键盘聚焦立即显示，悬停遵循延迟；Esc、点击、失焦与移出提示区域关闭。允许指针移入说明内容后阅读，内容仅接受字符串，不包含链接或其他交互控件。禁用或 loading 的直接 Button/IconButton 不展示提示。

触发器须传递 ref、事件与 aria 属性；现有 Button/IconButton/ActionButton 在 React 19 中直接透传 `ref`。IconButton 的 `label` 必须独立说明操作；Tooltip 只补充 aria-describedby，不代替名称。关键错误、必读说明保留在页面或字段 description/error。

```tsx
import {ThemeProvider,TooltipProvider,Tooltip,IconButton} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

<ThemeProvider><TooltipProvider delayDuration={500}>
  <Tooltip content="查看当前项目的补充说明" side="top">
    <IconButton icon="info" label="查看说明" onClick={showInfo}/>
  </Tooltip>
</TooltipProvider></ThemeProvider>
```

菜单和提示共用触发器时使用 `DropdownMenu.tooltip`，由共享组件统一关闭提示并抑制菜单返回焦点造成的重开；不要另包第二个 Tooltip。Portal 使用 body，应用需加载共享 CSS；Tauri 的内联定位样式 CSP 沿用现有 Select/Dialog 配置。

## 验证
UI Lab → 组件实验室 → 提示与浮层，包含位置/延迟、键盘、禁用、代码；真实列表的更多图标提供提示。`action-overlays.spec.ts` 覆盖延迟、名称/说明、ref/事件、Space、Esc、边界及菜单组合；真实包消费同时检查类型、CSS 与 Portal。执行记录见工程 docs/VALIDATION.md。
