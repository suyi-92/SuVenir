# Combobox

状态：纳入 0.3.0，视觉草案待确认；固定 0.2.0 归档不包含此能力。

## 当前需求
本地文本过滤的可编辑单选字段。公共 Popover 的按钮/dialog/转移焦点语义和 SelectField 的只选交互都不能代替它。复用私有 Field、输入外观、IconButton，以及已安装 Radix Popover 1.3.1 的 Anchor、非模态定位、Portal 与关闭协调；候选使用 listbox 语义，打开不转移输入焦点。无新增依赖。

## 接口
公开 `Combobox`、`ComboboxProps`、`ComboboxOption`。

| 参数 | 约定 |
| --- | --- |
| `label/value/onValueChange/options` | 必填；`value: string \| null` 完全受控，null 唯一表示未选择。options 为只读 `{value:string,label:string,disabled?:boolean}[]`。 |
| 字段属性 | `id/hideLabel/description/error/aria-describedby/required` 沿用 Field，名称和帮助关联实际输入。 |
| 显示与表单 | `size=sm\|md`（默认 md）、`disabled/name/form/placeholder/autoFocus`。不提供 readOnly、任意 className/style 或底层事件透传。 |
| `clearable` | 默认 true；显式“清除{label}选择”按钮请求 null，父拒绝仍保留 props。按钮可 Tab 聚焦，展开按钮不另占 Tab 位置，可用输入方向键打开列表。 |
| `allowCustomValue` | 默认 false。开启后可直接输入任意文本，也可选择已有候选。 |
| `maxLength` | 原生文本输入长度限制。受控值和候选 value 保留原字符串。 |

```tsx
const [project,setProject]=useState<string|null>(null);
<Combobox label="本地项目" value={project} onValueChange={setProject}
 options={[{value:'ui',label:'组件工作台'},{value:'memo',label:'笔记桌面'}]}
 name="projectId" required description="仅从本地候选中选择"/>
```

## 选择、搜索与身份

此节与表单节说明默认的候选选择模式。

- 收起显示已选标签；打开先显示完整候选，输入后按去除首尾空白、大小写不敏感的子串比较过滤，支持中文，保留原顺序。仅比较文本被规范化，用户 query、label、ID 不改写。仅本地数据，无拼音、模糊排序、请求、多选、分组、新建或虚拟列表。
- props value 是唯一业务值；query 和活动候选独立。方向键/鼠标高亮不提交；非 IME Enter 或真实点击可用项请求选项 ID。相同值不重复回调，单匹配不自动提交，无结果的 Enter 不提交文字或旧活动项。
- 清空 query 只恢复候选；明确清除才请求 null。Esc、Tab/Shift+Tab、真正失焦取消 query 并恢复标签，不按同名文本或首项提交。父拒绝选择/清除时显示与 FormData 一致恢复 props。
- value 只能是唯一非空字符串，label 可重复。空/缺失/非字符串 value、重复 value 的所有副本和非字符串 label 均排除；Field 显示可诊断说明，不借助索引选择歧义项，其余合法候选仍可用。字符串 ID 不修剪，候选 DOM ID 由稳定 value 编码。
- 父 value 或整组 disabled 变化取消编辑；卸载不提交。内容相同的新 options 数组及普通 rerender 保留 query。候选重排/替换后活动项按 value 保持或回退可用项，aria-activedescendant 只指向当前存在项；关闭/空候选清理它。高亮只滚动列表自身。
- 当前 value 被删除时不回写、不选择首项，显示“当前选项不可用”。标签改变会更新展示。已选项转为 disabled 仍表示和提交原有选择、满足 required，但不能由用户新选；这与 RadioGroup 的规则有意不同。

## 表单

有 name 且整组启用时，恰好一个隐藏字段提交有效已选 ID；null、缺失或歧义 ID 提交一个空串，禁止提交过期 ID。query/活动候选均不提交。无 name 不提交，但 required 仍校验；整组 disabled 不提交、不校验。form 可关联外部表单。

required 使用可见输入的 custom validity 判断有效已选项，失败聚焦该输入，不给 query 添加第二套原生 required。有效选择配空或无效 query 仍可 requestSubmit/点击提交；缺失项与 null 必填失败，非必填允许提交空串。error 继续由调用方控制。

form.reset() 在完整事件结束后请求挂载时 value，父拒绝仍保留当前受控值。preventDefault、随后 value/options/disabled 更新和卸载会撤销迟来 reset；不在 reset 中请求查询字符串，不建新表单框架。

## 键盘、输入法与浮层

输入承担 combobox 名称、展开状态、listbox 关联及活动候选关联；选项声明 selected/disabled。焦点保留在输入，↑/↓导航跳过禁用项并在首尾停止；Home/End、左右、选区、剪贴板保持文本编辑。候选行不占 Tab 顺序，Tab 正常关闭列表并离开输入，不复用公共 Popover 的面板 Tab 循环。

compositionstart/end、isComposing、229 兼容路径下 Enter 不选择/提交表单，方向键不导航，Esc 不关闭外层。外部更新、禁用、失焦会作废旧组合输入；模拟事件只证明程序路径，不代表 Windows 输入法通过。候选打开时第一次 Esc 先取消列表/query，下一次闲置 Esc 才按父 Dialog 正常规则关闭；复用共享 capture 阶段取消入口，不在页面加 document 监听。外部原生点击保留目标动作/焦点；选择与列表滚动不因 blur 丢失。关闭/卸载不残留列表或指针锁。

列表采用共享浮层表面、边框、阴影、层级与主题参数，宽度跟随输入并受视口约束，高度取 320px 与可用高度较小值，长中文自然换行并内部滚动。业务含义、候选数据、参数、持久化与任务由调用方维护。

## 自由输入

0.4.28 起可传 `allowCustomValue`。输入显示受控 `value`，列表显示候选 `label`，选择时请求候选 `value`。打开先显示所有候选，编辑时按当前输入继续过滤。不自动高亮首项，方向键或鼠标可高亮。Enter 选择高亮项，无高亮项时关闭候选并保留原生表单提交。Escape、Tab 和失焦只关闭候选，保留已接受的输入。

普通编辑即时请求原样文本，空字符串请求 null。输入法组合完成后才请求；父组件拒绝时，输入和表单继续显示父组件持有的值。开启 `required` 时，任意非空受控文本都可通过校验。`name`、`form` 和 `form.reset()` 继续沿用共有规则。

## 验证
Lab“组件实验室 → 输入与搜索 → 本地项目选择”使用真实表单、NumberField 与 ActionButton，并在公共 Dialog 中复用。专项定义在 `tests/e2e/combobox.spec.ts` 和 `combobox-lab.spec.ts`，当前源码真实 tgz 的公开类型、CSS、表单/Dialog 消费纳入 test:package；实际结果见工程 VALIDATION.md。

语义与交互参考 [WAI-ARIA Combobox 模式](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/)、[可编辑示例](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/examples/combobox-autocomplete-list/) 与 [Radix Popover 官方文档](https://www.radix-ui.com/primitives/docs/components/popover)。

0.4.12 起，候选展开期间输入框与展开按钮保留选中背景；关闭后恢复输入表面。aria-expanded 仍表示实际展开状态，错误、禁用和键盘焦点边框优先。
