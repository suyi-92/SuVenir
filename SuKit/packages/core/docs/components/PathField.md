# PathField

状态：第七轮新增，纳入内部固定 `0.4.0`；`0.4.2` 修正清除入口和选择焦点，`0.4.7` 修正 busy 布局跳动，视觉待实际页面确认。旧固定 `0.2.0` 和 `0.3.0` 归档均不包含本组件，原字节保留。

PathField 用共享 TextField、Field 和 IconButton 组合原始路径文本与可选选择入口。不读文件、不检查路径存在或权限，也不导入平台 API；输入用途、校验、异步选择和持久化均由调用方负责。

## 接口

从 `@mono-ui/core` 导入 `PathField` 和 `PathFieldProps`，加载公开的 `@mono-ui/core/styles.css`。

| 参数 | 约定 |
| --- | --- |
| `label/value/onValueChange` | 必填。`value:string` 完全受控，空值仅为 `''`；`onValueChange(value:string)` 请求新值。 |
| `onBrowse?():void` | 可选，仅请求调用方开始选择；不提供时不渲染选择按钮，仍可手动输入和清除。自 0.4.1 支持省略，固定 0.4.0 仍要求回调。 |
| 字段关联 | `id/hideLabel/description/error/required/aria-describedby` 沿用 Field，关联真实输入。 |
| 原生输入 | `name/form/placeholder/autoFocus`；实际输入固定为 `type="text"`。无同名隐藏字段，不开放任意 className/style 或底层事件透传。 |
| 状态 | `disabled/readOnly/busy` 默认 false；状态不会改变已接受值。 |

```tsx
const [path,setPath]=useState('');
<PathField label="资源路径" value={path} onValueChange={setPath}
  onBrowse={chooseResource} name="resourcePath" required
  description="路径由应用解释；此字段只保留输入的文字。" />
```

清除动作的可访问名称为 `清除${label}`；自 `0.4.2` 起仅在 `value!==''` 时渲染。仅提供 `onBrowse` 时显示名为 `选择${label}` 的选择动作。同屏字段使用各自具体 label 区分；附加按钮均为 `type="button"`，不会误提交表单。路径内图标按钮使用 ghost 外观，禁用时保留透明背景和边框，仅弱化图标；键盘焦点仍有可见标记。这是 PathField 的局部规则，不改变其他按钮的禁用样式。

## 原始字符串、受控接受与焦点

输入、粘贴、失焦、清除和提交均不 trim、替换斜杠、改大小写、加引号、展开环境变量或解释 URL。中文、空格、单双引号、反斜杠、UNC 和连续英文长路径保留完整原串。文本始终在真实输入的 value 中，原生选区、复制、Home/End 和输入内部横向浏览保持可用，不用省略文本替换提交值。

输入按 TextField 的逐次文本变化请求调用方；父级拒绝时显示和 FormData 都继续使用 props。组件没有第二份已提交路径。清除仅请求 `onValueChange('')`；空值时不渲染清除按钮，接受或拒绝后只在该动作仍拥有焦点或因动作移除而暂失焦时回到可用输入；父级卸载或禁用字段、明确聚焦别的控件时不抢回。选择结果仍通过调用方更新 value，不由 onBrowse 返回值隐式回填。当前环境不能提供选择器时，省略 onBrowse；不要传入空回调、制作假选择器或在业务页隐藏私有按钮。输入尾部留白随实际动作数量调整。

不增加 Enter 提交或 Esc 清除协议，不把组合输入中的 Enter/Esc/229 映射为路径选择或清除；普通文本输入原有的表单行为保留。自动化 composition 事件只能证明浏览器模拟路径，不能代替 Windows 真实中文输入法验收。

## 状态与原生表单

| 状态 | 输入与动作 | FormData / required |
| --- | --- | --- |
| 正常 | 可编辑；提供 onBrowse 时可请求选择；非空时可清除。 | 有 name 的真实 input 提交完整原串，required 使用原生文本必填校验。 |
| disabled | 输入与已显示的动作按钮均禁用。 | 原生禁用字段不提交、不参与必填校验。 |
| readOnly | 输入可聚焦、选中和复制；选择、清除均禁用。 | 仍提交当前原串；原生只读输入不参与 required 校验。 |
| busy | 文本暂时只读；已显示的动作按钮禁用以阻止重复请求，选择按钮存在时呈 loading；提供“正在选择…”状态说明。自 0.4.7 起该说明仅辅助技术可读，不新增可见行；浏览按钮仍在原尺寸内显示 loading 环。 | 输入保持启用，FormData 不丢值；同样遵循原生 readOnly 的 required 豁免。 |

自 `0.4.2` 起，开始 busy 不主动聚焦路径输入。由本字段选择按钮触发的 busy 结束时，仅在该次选择仍拥有焦点或因按钮禁用暂失焦、且按钮仍可用时恢复到选择按钮；用户已移到其他控件、字段禁用/只读、移除选择入口或卸载时不抢焦。成功、取消和失败共用此规则，不按路径是否改变推断结果。外部直接设置 busy 不建立选择按钮回焦请求；busy 本身不改变路径。业务若要在任务进行时阻止整表提交，必须由调用方明确处理。`form` 可关联组件外的表单；错误和说明通过 Field 的稳定 ID 关联输入，错误持续与清除时机归调用方。

自 `0.4.7` 起，busy 的 status 文本与描述 ID 保留，使用共享隐藏说明样式退出正常排版，避免字段和居中弹窗在打开、关闭选择器时变高或重新定位。不通过删除状态或取消可访问关联来稳定布局；无选择入口的外部 busy 仍提供相同辅助技术状态，不新增尾部图标。旧归档保留原显示方式。

## 应用选择适配示例

下面的 adapter 是应用提供的接口示意；core 没有实现系统选择器。本轮 Lab 只演示明确标注的模拟选择，不读取真实文件，也没有安装 Tauri dialog 插件。

```tsx
// 应用层示意：adapter.pick() 返回成功路径或取消，失败则拒绝 Promise。
// currentOperation()/isCurrent() 由应用的请求代次和目标版本实现。
async function chooseResource() {
  const operation=currentOperation(); // 同步占用请求，保存当前目标/版本和焦点所有权
  if (!operation) return;
  setBusy(true);
  setError(undefined); // 新一轮明确开始重试时清除旧错误
  try {
    const result=await adapter.pick();
    if (!isCurrent(operation)) return;
    if (result.kind==='success') setPath(result.path);
    // cancel 不请求新值，也不回填开始时的路径快照
  } catch (error) {
    if (isCurrent(operation)) setError(toMessage(error));
  } finally {
    if (isCurrent(operation)) finishOperation(operation); // 释放 busy；PathField 仅处理仍有效的选择按钮回焦
  }
}
```

应用还须在外部重置、切目标、显式禁用/只读、分类离开或卸载时作废操作并同步释放请求占用与可取消任务。不要只比较最终路径是否相同；重置后恢复同一字符串也会改变目标版本。迟到的 resolve/reject/finally 不能覆盖新值、错误、busy 或焦点。PathField 仅提供 UI 状态，不维护这一应用生命周期。

## 验证与查看

组件回归定义在 `tests/e2e/path-field.spec.ts` 和 `tests/visual-fixtures/path-field.*`，覆盖原串、受控拒绝、空值清除入口、清除后的输入聚焦与 busy 结束后的选择按钮回焦、按钮类型、单个真实输入的 FormData/required/外部 form、状态、组合事件、正常 Tab 顺序和窄容器，并检查未提供 onBrowse 时无选择按钮且输入、清除、Tab 与 busy 提交正常。当前源码的真实合成 tgz 消费另检查公开类型、CSS 与组合；固定 `0.3.0` 消费使用其已有能力入口。

用户入口为“组件实验室 → 输入与搜索 → 路径选择”，并在“排列与分组 → 可调整双栏与资源预览”共用调用方已接受状态。实际执行结果见工程 `docs/VALIDATION.md`；视觉、原生选择和真实输入法验收分别记录。
