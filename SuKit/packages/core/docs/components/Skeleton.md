# Skeleton

文本、列表行和内容块的装饰性占位，沿用共享中性色、间距、圆角与密度参数。外观仍待真实页面确认；本能力纳入 0.3.0，固定 `0.2.0` 归档不包含。

## 接口

`SkeletonProps`：`variant?: 'text' | 'list' | 'block'`，默认 `text`；`size?: 'sm' | 'md' | 'lg'`，默认 `md`；`lines?: number`，默认 3。

- `text` 的 `lines` 是文字行数，`list` 是列表行数；取向下整数后限制在 1–6，非有限值回退为 3。`block` 不使用 `lines`。
- 尺寸只表达既定占位密度，不接受自由宽高、`className` 或 `style`。调用方用现有布局组件组合接近真实内容的结构。
- 纯展示组件，不读取数据、启动定时器、解析内容、决定加载结果或保存状态。

## 加载与辅助技术

整体 `aria-hidden="true"`，没有 role、按钮、可聚焦元素或逐行播报。调用方在有名称的内容区域设置 `aria-busy={loading}`，结束、空结果和失败都清除 busy。一个组合只维护一条状态播报，放在 busy 内容区域外；若复用 Notice，使用 `announce={false}`，避免重复 live region。

动画只表达等待，`prefers-reduced-motion: reduce` 下明确 `animation: none`；没有动画也能依靠块状结构辨认占位。动画结束不触发加载完成。成功、空内容和持久失败提示由调用方替换 Skeleton，错误不会由 Skeleton 自动消失。

```tsx
<p role="status" aria-live="polite">{loading ? '正在加载示例内容。' : message}</p>
<section aria-label="示例内容" aria-busy={loading}>
  {loading ? <Skeleton variant="list" lines={3} /> : content}
</section>
```

## 验证
Lab 入口：组件实验室 → 状态与反馈 → 模拟内容加载。它只使用本地记录和 Lab 定时器，覆盖成功、空结果、失败与按当前条件重试；重新开始或卸载作废旧任务。浏览器专项在 `tests/e2e/round5-lab.spec.ts`，纯占位契约在 `tests/e2e/skeleton.spec.ts`；真实 tgz 公开入口、类型和 CSS 由 `test:package` 消费。实际执行结果见工程 VALIDATION.md，浏览器语义检查不等同读屏器或 Windows 原生验收。
