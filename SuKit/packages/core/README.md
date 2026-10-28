# @mono-ui/core

SuKit 的内部共享 React UI 组件、语义操作、桌面布局模式。工程品牌改名后，包身份仍为 `@mono-ui/core`，已有固定归档与消费方式继续保留。
导入 `@mono-ui/core` 和 `@mono-ui/core/styles.css`，不要深层导入源码文件。
API 见 docs/API.md；构建后的版本规范快照在 dist/guidelines。
此包 private=true；通过内部 .tgz 使用，不向公共注册表发布。

当前维护源码为 0.4.1（未归档），修补 TaskList 在全部任务 ID 被替换且新列表非空时回焦第一条新任务；外部焦点保护保持原有行为。已固定 0.4.0 及更早归档和元数据保留，本次不生成新组件发布包，独立应用不自动升级。

0.3.0 汇总内容 Tabs、ConfirmDialog、数值与搜索字段、小型浮层、受控折叠和装饰占位等兼容能力，具体边界见 [公共 API](docs/API.md) 与 [变更记录](CHANGELOG.md)。旧 0.2.0 归档保持不变，独立应用须显式升级；产品版本与组件版本分别管理。

0.4.0 汇总第七轮 PathField/ResizablePanels、第八轮 [TreeView](docs/components/TreeView.md) 和第九轮 [TaskList](docs/components/TaskList.md)/[LogView](docs/components/LogView.md)。树的展开/单选、任务快照/操作请求与日志数据/自动跟随均有清楚的受控边界。任务执行、500 条等容量策略、筛选、复制、持久化和平台适配由应用管理；本包不包含 scheduler、终端、ANSI 或虚拟化。LogView 的输入须有界，以 500 条代表规模验收，不承诺无限日志性能。

```tsx
import {TaskList, LogView, type TaskListItem, type LogEntry} from '@mono-ui/core';
import '@mono-ui/core/styles.css';
// 这些快照由应用持有；接到请求后由应用决定是否接受。
const tasks: readonly TaskListItem[] = [{id:'build', title:'生成预览', status:'running', progress:{value:null}, actions:['cancel','view']}];
const entries: readonly LogEntry[] = [{id:'build:1', timestamp:'10:00:00', level:'info', message:'准备中'}];
<TaskList label="构建任务" tasks={tasks} onAction={requestTaskAction}/>;
<LogView label="构建日志" streamKey="build:attempt-1" entries={entries}
  follow={follow} onFollowChange={setFollow} discardedCount={0}/>;
```

内部归档同版本不可覆盖。0.3.0 仅含前六轮，0.2.0 保持历史能力，二者不因源码或 EXE 更新改变；使用新接口的应用须明确采用 0.4.0。包构建不代表原生、读屏器或视觉批准，实际执行结果由源码工程验证记录维护。
