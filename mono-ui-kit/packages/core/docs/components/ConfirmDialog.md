# ConfirmDialog

受控的模态确认提示，语义为 `alertdialog`，必填标题和说明分别关联到面板。沿用 Dialog 的遮罩、表面、标题、正文、底部和 ActionButton；普通输入弹窗继续使用 Dialog。当前外观仍待用户确认。

## 接口

`ConfirmDialogProps` 包含 `open`、`onOpenChange`、`title`、`description`、`onConfirm`，以及可选 `confirmLabel`、`intent: 'confirm' | 'delete'`、`busy`、`error`、`children`。`intent` 默认 `confirm`，默认确认文字为“确认”或“删除”；取消固定为“取消”。`children` 只用于展示目标名称等上下文，首版不提供自定义 footer、任意 className/style 或底层事件透传。

`open` 是实际状态，`onOpenChange` 只提出请求；父级拒绝后保留面板。初始焦点在取消按钮。取消按钮与 Escape 请求关闭；遮罩不关闭、不穿透背景，无右上角关闭按钮。共享模态识别兼容 dialog/alertdialog，并继续区分非模态 Popover；从菜单进入确认后，退出菜单不抢焦点，关闭时回到存活入口或存活父弹窗/页面控件。

确认按钮只调用 `onConfirm`，不会先关闭。调用方负责执行、持久化、目标 ID、备份及成功/失败处理，并决定何时设置 `open=false`。同步本地操作不需要伪装异步。

与 Dialog 共用退出呈现机制：打开时 title、description、children、按钮文案、busy 和 error 实时更新；父级接受关闭后，Radix 的真实退出期保留最后一次已提交的打开呈现。此时可同步清空业务目标或选择，无需猜动画时长。重新打开立即使用当前目标，旧动作通过 inert 与回调门禁失效。所属呈现作用域始终读取当前已接受的 open，立即撤销子 Select/Popover/Combobox/菜单及嵌套模态 Portal，释放子层拥有的焦点、指针、ARIA 和滚动锁；外层本身继续按真实退出卸载。父级拒绝关闭时子层交互保持有效，兄弟/独立区域不受影响。不会延迟 onConfirm/onOpenChange，也不替应用保存、回滚或作废业务请求。

与 Dialog 共用焦点会话，快速关闭再重开即使复用已挂载内容也重新建立有效内部焦点，仍优先取消，busy 时聚焦面板。关闭期的 body 或旧退出节点不覆盖真实返回入口；从 B 入口打开后程序重开/换目标，最终仍回 B。新的真实入口按当前身份更新；入口移除、禁用或隐藏时沿用存活父模态/页面后备控件。延迟回焦不抢走已进入其他有效浮层或合理外部控件的焦点。

保证范围是公共呈现输入及由这些输入构造的 React 子树；保存 ReactNode 不会冻结后代自身的 state、effect、context 或异步更新。后代仍须履行自己的取消/代次契约；不要在关闭时自行将内部正文清零，再期待父层快照冻结它。外层组件真正卸载也会直接结束呈现。减少动态效果下按公共规则立即退出，嵌套 Select/Popover、Toast 和返回焦点沿用原有契约。

`busy` 显示“处理中…”，禁用确认与取消并阻止 Escape 关闭请求。调用方必须在异步工作开始前同步设置 busy；不要等 Promise 完成才设置。确认按钮继续保留原有可访问名称和尺寸。按钮禁用后焦点留在当前面板；忙碌结束后恢复取消入口，父级仍可主动关闭或卸载。

`error` 由调用方持有、清除和重试，非空时以框内持久 Notice 的单一 alert 播报；相同错误的普通 rerender 保留同一节点，避免 Toast 与 Notice 重复播报。调用方须捕获异步异常，并以运行代次和目标身份作废关闭、重开/换目标、分类变化或卸载后的迟到结果。组件不建立全局 Promise 队列或推测业务结果。

## 验证

正式回归使用真实 React/Radix 组合，覆盖取消初始焦点、受控拒绝、确认不自动关闭、Esc/遮罩保护、busy 防重/焦点、持续错误与重试、菜单/详情回焦和 Toast/Select/Popover/Combobox 共存。Lab“提示与浮层”的模拟确认不写真实存档；完整业务迁移在“所有项目”的删除和恢复入口。实际执行结果见源码工程验证记录。
