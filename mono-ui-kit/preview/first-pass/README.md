# 首轮真实页面实拍 · 2026-10-19

来源为运行中的 UI Lab：`http://127.0.0.1:5173/`。本目录截图来自浏览器实际渲染，没有使用 `preview/index.html`，没有更新旧截图或批准状态。

标准视口为 1280×880，最小窗口检查为 960×680。列表、详情与设置使用整页截图；弹窗使用当前视口截图。图片像素尺寸由浏览器截图输出决定，可能与 CSS 视口尺寸略有差异。

| 页面 | 明亮原图 | 深色原图 | 对照图（左明亮、右深色） |
| --- | --- | --- | --- |
| 所有项目 | [明亮](projects-light.jpg) | [深色](projects-dark.jpg) | [对照](projects-comparison.png) |
| 设置 | [明亮](settings-light.jpg) | [深色](settings-dark.jpg) | [对照](settings-comparison.png) |
| 新建弹窗 | [明亮](create-dialog-light.jpg) | [深色](create-dialog-dark.jpg) | [对照](create-dialog-comparison.png) |
| 项目详情 | [明亮](detail-light.jpg) | [深色](detail-dark.jpg) | — |

`*-minimum-*` 为最小视口实拍；其中设置页保留 30 个连续英文字符的工作区名，用于观察换行边界。调试后的可操作页面已恢复默认示例设置，未新建或删除其中的记录。

`browser-observations.json` 记录运行中 DOM 的视口、主题、页面横向边界与弹窗焦点；`source-manifest.json` 记录本轮源码和截图摘要。完整检查结果与未验证项见 [VALIDATION](../../docs/VALIDATION.md)。

这些是待确认的浏览器视觉草案；Windows 原生窗口与 DPI 尚未验证。
