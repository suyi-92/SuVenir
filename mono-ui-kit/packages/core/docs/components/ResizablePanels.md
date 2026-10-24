# ResizablePanels

第七轮新增，纳入内部固定 `0.4.0`。旧固定 `0.3.0` 与 `0.2.0` 归档不包含此组件，原字节保留。首版固定 LTR 物理左右双栏、左侧主栏与一个垂直分隔条；不提供嵌套、上下分栏、折叠、拖动排序或持久化。原有静态 SplitView 保留。

## 接口和尺寸

从 `@mono-ui/core` 导入 `ResizablePanels`、`ResizablePanelsProps`、`ResizablePanelsSize`，加载公开样式。必填 `primary/secondary: ReactNode` 和 `primaryLabel: string`；可选 `secondaryLabel='副栏'`、`minSize=20`、`maxSize=80`、`disabled=false`、`onSizeCommit(size)`。

两种模式互斥，挂载后不能切换：

- 受控：`primarySize: number` 与 `onSizeChange(size): void` 必填。父值是唯一显示来源，回调只是请求；拒绝时显示与 ARIA 保持父值。
- 非受控：`defaultPrimarySize=50` 仅初始化一次，可选 `onSizeChange` 接收通知；之后修改 default 不重置已接受尺寸。需要重置时使用受控模式。

所有尺寸数字统一表示主栏占**扣除分隔条自身宽度之后**可分配横向宽度的百分比，例如 `40` 表示 40%。不接受 px、百分比字符串、CSS 表达式；指针请求最多保留四位小数。有效范围满足 `0 < minSize ≤ maxSize < 100`。`minSize=maxSize` 是合法固定比例，禁用调整。有限 size 越界按范围投影显示，不主动回写；后续操作从实际显示尺寸开始。显示、回调和 ARIA 使用同一口径。

非法范围、非有限尺寸、空主栏名称、互斥参数或挂载后模式切换会显示定位明确的配置说明并禁用调整。布局使用有限回退值与有效默认范围，不输出 NaN 或负宽度，不发纠正回调。

```tsx
const [size, setSize] = useState(40);
<ResizablePanels primaryLabel="资源设置" secondaryLabel="资源预览"
  primarySize={size} onSizeChange={setSize}
  primary={<ResourceSettings/>} secondary={<ResourcePreview/>}/>
```

## 操作、完成和取消

主指针左键在分隔条开始拖动，捕获对应 pointerId，组件外释放仍完成。右键、非主指针或零可用宽度不开始。拖动期间忽略键盘尺寸调整，Esc 仍取消；开始指针操作会取消尚未结束的键盘操作。

分隔条可 Tab 聚焦，左右键每次移动一个百分点，Home/End 到允许边界；键保持与重复属于一次操作，启动键释放或普通失焦正常结束。Tab/Shift+Tab 正常离开，不设焦点陷阱。没有 Enter 折叠或 F6 协议。禁用与固定比例用 `aria-disabled`，保留焦点节点。

`onSizeCommit` 只表示一次正常操作结束：最终**已接受并显示**的尺寸不同于操作起点时调用一次。受控全程拒绝、无变化、回到起点均不完成；最后请求被拒绝但先前已有接受变化时，完成值为最后接受的显示值。结束后才到达的父值不补发历史完成。

pointercancel、意外 lostpointercapture、窗口失焦、分隔条在拖动中失焦、活动 Esc、外部尺寸更新、约束变化、禁用、卸载及可分配横向宽度变化取消操作，保留已接受比例，不回滚、不调用完成。所有退出路径释放本组件的指针捕获、临时事件监听及局部光标状态；只有分隔条自身禁止选取，不设置全局或内容区选区锁。正常释放后的 lostpointercapture 不再完成或取消一次。活动 Esc 通过公共私有协调先取消，在 Dialog/Popover 中不会同时关闭父层；闲置 Esc 正常交给外层。

## 布局和可访问性

两栏内容一直挂载，不因拖动、拒绝、尺寸变化或隐藏重显重建 key；字段、草稿、选择与滚动位置仍由原实例持有。面板 `min-width:0` 并局部滚动，窄容器保持比例和副栏，不改方向、不承诺固定像素最小宽度。实际内容适配仍由调用方负责。

分隔器使用透明拖动槽和居中短双线把手，两侧内容留出间距；悬停、拖动与键盘焦点仅突出把手附近区域。尺寸计算继续扣除实际测量的拖动槽宽度，两栏滚动共用公共滚动区行为。

隐藏、初始零宽及重新显示不发 change/commit。ResizeObserver 只比较实际可分配横宽，内容换行导致高度变化、拖动引发面板自身宽度变化不取消；恢复测量后继续按已有比例布局。挂载、测量、普通 rerender、初始投影都不发回调。

分隔条提供 `role="separator"`、`aria-orientation="vertical"`、与主栏相同的名称、稳定主栏 `aria-controls`、范围、当前百分比和 `aria-valuetext`。两个内容区有独立 region 名称，焦点环与颜色使用共享设计参数；无调整动画，减少动态效果下行为一致。此组件不伪装成 Slider，也不参与表单字段提交。

回归夹具与正式检查见 `tests/visual-fixtures/resizable-panels.*`、`tests/e2e/resizable-panels.spec.ts`；真实 Lab 的资源预览组合与合成包消费另覆盖跨组件行为。实际执行结果与 Windows 原生限制以工程 `docs/VALIDATION.md` 为准。
