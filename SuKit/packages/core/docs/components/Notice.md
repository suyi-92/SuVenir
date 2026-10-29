# Notice

页面内持续可见的提示，适合未保存、读取失败、权限限制或需要反复参照的说明。Notice 不使用计时器；由调用方保留显示，直到用户手动关闭或对应业务状态结束。短暂的保存成功、复制成功等结果使用 [Toast](Toast.md)。同一个结果通常只选择一种反馈。

## 接口

`NoticeProps` 与 `NoticeTone` 从 `@mono-ui/core` 公开导出。

| 参数 | 说明 |
| --- | --- |
| `children: ReactNode` | 提示正文，必填。 |
| `tone?: NoticeTone` | neutral（默认）、info、positive、warning 或 danger。 |
| `title?: ReactNode` | 可选强调标题。 |
| `announce?: boolean` | 默认 true：danger 使用 alert，其余使用 status。静态展示可设 false。 |
| `onDismiss?: () => void` | 提供时显示右侧关闭按钮；点击、Enter 或 Space 只发出一次关闭请求。 |
| `dismissLabel?: string` | 关闭按钮的可访问名称，默认“关闭提示”。 |

不提供 `onDismiss` 时，保留原有无关闭入口的外观。组件没有内部隐藏状态；父组件若不接受关闭请求，提示仍显示。不自动关闭、不在出现时抢焦点，也不监听全局 Esc。调用方负责条件渲染、业务状态，以及卸载后需要返回的焦点。

自 0.4.8 起，前导图标、文字内容块及关闭按钮上下居中；单行、多行和标题加正文使用同一规则，正文仍保持左对齐，不强制换行或固定高度。

关闭图标默认透明，使用对应 tone 的强调语义色：浅色主题比正文更深，深色主题提高亮度以维持对比度；悬停/按下使用同一语义色的浅背景，不切换为通用灰底黑色图标。neutral 使用中性强调色。键盘焦点沿用可见焦点环，高对比模式使用系统按钮/高亮色；此样式不改变受控关闭、按钮名称或关闭回调。

```tsx
import {useRef, useState} from 'react';
import {Button, Notice, Stack} from '@mono-ui/core';

function NoticeExample() {
  const [visible, setVisible] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <Stack>
    <Button ref={trigger} onClick={() => setVisible(true)}>查看工作区说明</Button>
    {visible && <Notice tone="info" title="此工作区保存在当前设备"
      dismissLabel="关闭工作区说明"
      onDismiss={() => {
        setVisible(false);
        trigger.current?.focus();
      }}>
      你可以继续操作列表；这条说明会一直保留，直到手动关闭。
    </Notice>}
  </Stack>;
}
```

关闭只隐藏提示，不表示错误已解决或数据已保存。必须持续提醒的错误可以继续不提供 `onDismiss`，由调用方在修复成功后移除，并在正文组合公共 ActionButton 提供重试。core 不执行保存、重试或存储。持续可见不表示跨页面或重启自动恢复；此类状态由应用管理。

## Lab 体验

所有项目页提供“体验 Notice”入口，可在真实列表旁反复打开、操作列表并手动关闭；组件实验室的“状态与反馈”展示各语义与可关闭示例。页面实例使用同一个共享 Notice。
