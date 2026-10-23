# Toast

基于 Radix Toast 的短消息；外观复用主题 tokens、Icon 和关闭 IconButton。持久错误继续使用 Notice。

## Provider 与调用

根配置一次 `ToastProvider`，内部包含统一展示容器。`ToastProviderProps`：children、可选 duration（默认 5000ms；非有限或不大于 0 时回退 5000）。`useToast(): ToastApi` 只能在 Provider 内调用：

```tsx
<ThemeProvider><ToastProvider><App /></ToastProvider></ThemeProvider>

const { toast, dismiss } = useToast();
await navigator.clipboard.writeText(name);
const id = toast('已复制项目名称', { tone: 'positive' });
// 必要时主动关闭
dismiss(id);
```

`toast(message: string, options?: ToastOptions): string` 返回本 Provider 内的 id；tone 为 neutral（默认）或 positive。空白文本忽略并返回空字符串。`dismiss(id)` 对不存在的 id 无副作用。

同时最多 3 条，按调用顺序展示；达到上限时优先清理正在退出的条目，否则淘汰最旧一条。活动中的相同文本（去除首尾空白）与 tone 合并，返回相同 id，不叠加、不续时、不重新播报；已关闭后可再次发送。同文不同 tone 视为不同消息。不保留队列、历史或跨窗口状态。

进场使用轻微上移与淡入，Provider 管理的手动、接口及自动关闭使用轻微下移与淡出，沿用公共 motion tokens（当前进入 180ms、退出 120ms）。关闭请求立即生效：退出项不可点击、不可聚焦、不参与活动消息去重；仅保留视觉退出过程，Radix Presence 完成或取消动画后卸载。关闭幂等，动画结束不重复回焦。连续新通知仍遵守三条上限，容量不足时可提前淘汰最旧项；Provider 卸载立即清理。`prefers-reduced-motion: reduce` 下不播放 Toast 动画，也不等待退出时长。没有新增公开参数或第二个寿命计时器。

公开的 `Toast` 是 Provider 使用的单条展示，`ToastProps` 为 `message`、`onClose()`、可选 `id/tone`。常规应用通过 useToast 调用，无需自行管理 Radix Root 或第二套容器。所有相关组件、Props、ToastOptions 和 ToastApi 从 `@mono-ui/core` 公开导出。

## 生命周期、焦点与播报

自动关闭、悬停/聚焦/窗口失焦暂停和恢复剩余时间由 Radix 管理；关闭、淘汰与 Provider 卸载会卸载对应计时器。通知出现保持当前焦点。F8 进入通知容器，Tab 进入单条及关闭按钮；聚焦通知时 Esc 关闭当前条并保留 Dialog。焦点位于普通控件时，Esc 遵循 Radix 当前浮层顺序；新出现的 Toast 可能先于 Dialog 关闭，不能把一次 Esc 同时用于两层。

容器在页面右下角；有打开的 Dialog 时，将稳定容器移入最内层 Dialog 的可访问与焦点范围，在内容下方展示。移动保留同一 Toast 实例、剩余时间和播报；新通知不会打断 Dialog 的初始焦点。关闭已聚焦的通知时移向剩余通知，否则返回真实来源；来源已卸载时使用当前 Dialog 或页面可用目标。菜单动作直接调用 toast，不合成或重放 click。

滚动容器为阴影和焦点环预留绘制空间，连续通知不会在卡片边缘形成硬裁切；卡片原有宽度与页面右下间距保持不变。长消息继续换行并受限滚动，进入 Dialog 前已存在的通知仍可滚动到关闭入口并正常操作。

统一使用 Radix background/polite 播报；不另加竞争 live region。重要错误不使用短消息：复制失败有持久 Notice 与重试入口；记录读取异常、记录未保存和设置保存失败保留原有可读处理入口。模拟任务成功同时保留可见 Notice 时 `announce={false}`，由 Toast 播报一次；失败由 danger Notice 播报并保留重试。

业务页面按信息用途选择：保存成功、复制成功等短暂结果用 Toast；保存失败、未保存、权限或数据异常等需要持续阅读与处理的状态用 Notice。同一次保存成功不同时显示两份反馈；项目列表保存成功已只显示 Toast，失败仍保留页面 Notice 与重试。这允许同一页面展示不同问题，不代表同一消息重复通知。

## 检查

UI Lab → 状态与反馈展示普通、连续、长中文通知及模拟任务；所有项目的更多/右键复制在剪贴板 Promise 成功后才通知。`feedback.spec.ts` 检查数量、重复、不续时、接口/手动关闭、暂停、卸载、F8/Esc、Dialog 与两种菜单、已有长通知移入 Dialog 后滚动关闭、焦点/锁清理、明暗长中文最小窗口及减少动态效果；`toast-motion.spec.ts` 检查实际动画中间帧、关闭后清理、关闭中重发、重复关闭、Dialog 迁移及减少动态效果；`simulated-task.spec.ts` 检查旧任务隔离与持久错误保留。真实包消费覆盖公开类型、CSS、单一播报、暂停与键盘。实际结果及原生限制见工程 docs/VALIDATION.md。
