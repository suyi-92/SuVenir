# Panel

内容分组容器。默认按内容自然排版，包含可选标题、说明和底部操作区。

## 接口

| 参数 | 说明 |
| --- | --- |
| `children: ReactNode` | 正文，必填。 |
| `title?: string` | 可选标题。 |
| `description?: string` | 随标题显示的说明。 |
| `footer?: ReactNode` | 可选底部操作区。 |
| `surface?: 'card' \| 'plain'` | 默认 card；plain 保留原有无卡片表面的组合。 |
| `fill?: boolean` | 自 0.4.9 提供，默认 false。启用后根元素纵向 flex，正文吸收父布局提供的剩余高度，使 footer 靠近底部。 |

`fill` 不设置固定高度，不自动调整任意兄弟容器。应用负责 Grid/flex 的拉伸；中间包装容器也要将可用高度传给 Panel。默认 false 的排版和已有调用保持原样。长内容自然增高，没有内部裁切或新增滚动容器。窄屏改成单列时，每个卡片仍按自身内容排版。

```tsx
<div style={{display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', alignItems: 'stretch', gap: 20}}>
  <Panel fill title="转换配置" footer={<Button>开始转换</Button>}>
    <ConversionFields />
  </Panel>
  <section style={{display: 'grid', minWidth: 0}} aria-label="转换进度">
    <Panel fill title="转换进度" footer={<Button>查看产物</Button>}>
      <ConversionSummary />
    </Panel>
  </section>
</div>
```

示例中的 Grid 和 section 是应用自己的布局容器，不覆盖 Panel 的私有样式。相邻 footer 的顶部要完全对齐，还需它们有相同的内容高度；按钮换行或真实错误增长仍应自然扩展。
