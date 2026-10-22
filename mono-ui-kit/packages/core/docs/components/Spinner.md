# Spinner

共享加载图形，提取自现有 Button loading；视觉沿用原有圆环，尚未获用户审美确认。

## 接口与语义

`SpinnerProps`：`size?: 'sm' | 'md' | 'lg'`，默认 md，对应 12 / 16 / 24px。

- 独立加载：必须传 `label: string`，提供当前正在加载什么的说明。外层 `role="status"`，隐藏文字供辅助技术读取，图形自身隐藏。
- 装饰图形：传 `decorative={true}`，类型禁止同时传 label；整体 `aria-hidden`，不生成第二个 live region。适合 Button 内部或已有同义状态播报的组合、静态对照。

```tsx
<Spinner label="正在读取项目内容" />
<Spinner size="lg" label="正在加载预览" />
// 已有可访问的状态文字时，图形只装饰
<Spinner decorative size="sm" />
```

独立 Spinner 按正常 inline-flex 布局，不使用按钮的绝对定位。Button 通过自己的定位容器复用装饰 Spinner，保留 sm/md 尺寸、文字和图标占位、disabled、原名称与 aria-busy，不重复播报。`prefers-reduced-motion: reduce` 停止圆环旋转，保留加载图形和说明。

## 归属与检查

加载图形唯一实现位于 core；业务请求、任务状态与清理属于调用方。UI Lab → 状态与反馈展示静态尺寸对照、准备中独立加载及按钮 loading。`feedback.spec.ts` 检查按钮前后几何尺寸、名称/禁用/busy、独立与装饰语义、正常布局、明暗/最小窗口和减少动态效果；真实包消费检查使用公开组件和 SpinnerProps。实际结果见工程 docs/VALIDATION.md。
