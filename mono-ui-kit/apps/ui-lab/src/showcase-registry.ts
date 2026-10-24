/** Application-owned discovery data. Every target is an actual mounted example. */
export const labCategories = ['buttons','fields','selection','feedback','overlays','display','layout','data'] as const;
export type LabCategory = typeof labCategories[number];
export interface LabJumpRequest { category:LabCategory; exampleId:string; requestId:number; }
export type ShowcaseExampleRequest = Omit<LabJumpRequest,'requestId'>;
export const labExampleTargets = {
 buttons:'buttons', actions:'buttons', textfield:'fields', textarea:'fields', search:'fields', numeric:'fields', combobox:'fields', path:'fields',
 checkbox:'selection', radio:'selection', select:'selection', toggle:'selection', segmented:'selection', tabbar:'selection',
 spinner:'feedback', progress:'feedback', toast:'feedback', badge:'feedback', notice:'feedback', empty:'feedback', skeleton:'feedback', tasks:'feedback', logs:'feedback',
 tooltip:'overlays', dropdown:'overlays', context:'overlays', dialog:'overlays', popover:'overlays', confirm:'overlays',
 text:'display', icons:'display', swatches:'display', tree:'layout', resizable:'layout', tabs:'layout', folding:'layout', accordion:'layout',
 layout:'layout', panel:'layout', cards:'layout', split:'layout', table:'data', pagination:'data', details:'data',
} as const satisfies Record<string,LabCategory>;
export type LabExampleId=keyof typeof labExampleTargets;
export const labExampleDomId=(id:string)=>`lab-example-${id}`;
export const showcaseGroups=['基础动作','基础字段','基础选择与切换','基础浮层与反馈','文字、基础布局与主题','扩展组件','页面模式','图标'] as const;
export type ShowcaseGroup=typeof showcaseGroups[number];
type PublicExport=keyof typeof import('@mono-ui/core');
export const visualExportNames=[
 'Button','ActionButton','IconButton','TextField','SearchField','TextArea','SelectField','Toggle','SegmentedControl','TabBar','Dialog','Notice','EmptyState',
 'Badge','Text','Stack','Inline','Divider','Panel','ThemeToggle','Checkbox','RadioGroup','Tooltip','DropdownMenu','ContextMenu','Spinner','Progress','Toast',
 'Pagination','NumberField','Slider','Popover','Combobox','Collapsible','Accordion','Skeleton','Tabs','ConfirmDialog','PathField','ResizablePanels','TreeView','TaskList','LogView',
 'AppShell','PageHeader','Page','Toolbar','DataTable','ItemIdentity','SplitView','DetailHeader','DetailList','SettingRow','CardGrid','PatternCard','CodeBlock','SwatchGrid','Icon',
] as const satisfies readonly PublicExport[];
export type VisualExport=typeof visualExportNames[number];
type Target={kind:'lab';exampleId:LabExampleId}|{kind:'catalog';exampleId:'shell'|'page'|'layout'|'patterns'|'code'|'theme'};
export interface ShowcaseEntry {name:VisualExport;chinese:string;aliases:string;group:ShowcaseGroup;scene:string;purpose:string;states:string;target:Target;}
type Details=[chinese:string,group:ShowcaseGroup,scene:string,purpose:string,states:string,target:Target,aliases?:string];
const lab=(exampleId:LabExampleId):Target=>({kind:'lab',exampleId});
const local=(exampleId:Extract<Target,{kind:'catalog'}>['exampleId']):Target=>({kind:'catalog',exampleId});
const entries:Record<VisualExport,Details>={
 Button:['通用按钮','基础动作','项目工作台 / 实验室','主要、次要、轻量与危险操作','四种变体 · 两种尺寸 · 加载 · 禁用 · 长文案',lab('buttons'),'点击 动作'],
 ActionButton:['语义操作','基础动作','四个场景 / 实验室','统一新建、保存、删除、取消、确认、刷新和复制','七种登记动作 · 键盘焦点',lab('actions'),'保存 删除 新建'],
 IconButton:['图标按钮','基础动作','项目工作台 / 实验室','带可访问名称的紧凑按钮','两种尺寸 · 禁用 · 加载',lab('buttons'),'更多 关闭'],
 TextField:['单行输入','基础字段','参数与设置 / 实验室','有标签的文字字段','默认 · 必填错误 · 禁用 · 只读',lab('textfield'),'文本 名称'],
 SearchField:['搜索输入','基础字段','项目工作台 / 图鉴','受控搜索和一键清空','空值 · 已输入 · 清除回焦',lab('search'),'查找 筛选'],
 TextArea:['多行输入','基础字段','参数与设置 / 实验室','填写说明和多行文字','默认 · 必填错误 · 禁用 · 只读',lab('textarea'),'描述 文本'],
 SelectField:['下拉选择','基础字段','四个场景 / 实验室','从已知选项选择一个值','空值 · 错误 · 禁用 · 长选项',lab('select'),'筛选 预设'],
 Toggle:['开关','基础选择与切换','参数与设置 / 实验室','切换独立布尔设置','开 · 关 · 禁用 · Space',lab('toggle'),'启用 关闭'],
 SegmentedControl:['分段选择','基础选择与切换','参数与设置 / 实验室','在少量互斥模式间切换','文字与图标 · 选中 · 焦点',lab('segmented'),'模式 切换'],
 TabBar:['页签导航','基础选择与切换','展厅 / 项目工作台 / 实验室','在页面或筛选视图之间导航','计数 · 选中 · 窄窗换行',lab('tabbar'),'分类 导航'],
 Dialog:['弹窗与侧层','基础浮层与反馈','项目工作台 / 实验室','带焦点管理的居中或侧层内容','居中 · 侧层 · 长表单 · Esc',lab('dialog'),'对话框 详情'],
 Notice:['页面提示','基础浮层与反馈','四个场景 / 实验室','保留需处理的原因和下一步','五种语义 · 可关闭 · 持续错误',lab('notice'),'警告 错误 反馈'],
 EmptyState:['空状态','基础浮层与反馈','项目工作台 / 资源浏览','空内容中的说明和恢复入口','空内容 · 明确操作',lab('empty'),'无结果 暂无'],
 Badge:['状态标签','文字、基础布局与主题','项目工作台 / 实验室','用文字与语义颜色标注状态','普通 · 成功 · 强调 · 危险',lab('badge'),'标记 徽章'],
 Text:['文字层级','文字、基础布局与主题','所有页面 / 实验室','正文、说明和等宽文字','正文 · 标签 · 辅助 · 等宽',lab('text'),'字体 文本'],
 Stack:['纵向排列','文字、基础布局与主题','四个场景 / 图鉴小样','以共享间距纵向组织内容','间距 · 对齐',local('layout'),'布局 垂直'],
 Inline:['横向排列','文字、基础布局与主题','四个场景 / 图鉴小样','横向对齐操作并按需换行','横向 · 换行 · 对齐',local('layout'),'布局 水平'],
 Divider:['分隔线','文字、基础布局与主题','四个场景 / 图鉴小样','分隔相关内容组','主题语义边框',local('layout'),'分组 分割'],
 Panel:['内容面板','文字、基础布局与主题','四个场景 / 图鉴小样','组织标题、说明与内容','卡片 · 普通表面',local('layout'),'容器 分组'],
 ThemeToggle:['主题切换','文字、基础布局与主题','应用顶栏 / 图鉴小样','真实切换整个应用明暗主题','明亮 · 深色',local('theme'),'外观 颜色'],
 Checkbox:['复选框','扩展组件','项目工作台 / 参数与设置','独立选择和集合的部分选中','未选 · 已选 · 半选 · 禁用 · 错误',lab('checkbox'),'勾选 选择'],
 RadioGroup:['单选组','扩展组件','参数与设置 / 实验室','从带说明的一组选项中单选','长标签 · 单项禁用 · 整组禁用',lab('radio'),'互斥 选择'],
 Tooltip:['说明提示','扩展组件','图鉴 / 实验室','悬停或聚焦时补充短说明','位置 · 延迟 · 键盘 · 禁用',lab('tooltip'),'悬浮 提示'],
 DropdownMenu:['操作菜单','扩展组件','项目工作台 / 实验室','从按钮打开动作列表','文字与图标 · 分隔 · 禁用 · 危险',lab('dropdown'),'更多 菜单'],
 ContextMenu:['右键菜单','扩展组件','项目工作台 / 实验室','右键或菜单键打开同一记录动作','指针 · Shift+F10 · 禁用',lab('context'),'菜单 操作'],
 Spinner:['加载圆环','扩展组件','任务与日志 / 实验室','表示正在进行且时长未知','小 · 默认 · 大 · 装饰语义',lab('spinner'),'忙碌 加载'],
 Progress:['进度条','扩展组件','任务与日志 / 实验室','表达确定或未知进度','零 · 完成 · 未知 · 数值边界',lab('progress'),'百分比 执行'],
 Toast:['短时通知','扩展组件','四个场景 / 实验室','实际操作结果的短消息','普通 · 成功 · 合并 · 数量限制',lab('toast'),'消息 反馈'],
 Pagination:['分页','扩展组件','项目工作台 / 实验室','浏览分页并调整每页数量','多页 · 末页 · 禁用 · 每页数量',lab('pagination'),'翻页 条数'],
 NumberField:['数值输入','扩展组件','参数与设置 / 实验室','提交数值草稿并处理范围步长','整数 · 小数 · 空值 · 只读 · 错误',lab('numeric'),'数字 参数'],
 Slider:['数值滑块','扩展组件','参数与设置 / 实验室','与数值输入共享已接受值','指针 · 键盘 · 完成 · 禁用',lab('numeric'),'滑动 范围'],
 Popover:['交互浮层','扩展组件','项目工作台 / 实验室','在小面板内连续编辑多个字段','打开 · 关闭 · 拒绝 · 嵌套 Esc',lab('popover'),'列设置 弹出'],
 Combobox:['可搜索单选','扩展组件','参数与设置 / 实验室','过滤本地候选后提交稳定 ID','必填 · 清除 · 禁用 · 长候选',lab('combobox'),'搜索 选择 候选'],
 Collapsible:['可折叠区域','扩展组件','参数与设置 / 实验室','按需显示高级参数','展开 · 收起 · 草稿与字段卸载',lab('folding'),'高级 折叠'],
 Accordion:['手风琴分组','扩展组件','参数与设置 / 实验室','一次查看一组说明内容','单开 · 全收起 · 标题键盘导航',lab('accordion'),'分组 折叠'],
 Skeleton:['加载占位','扩展组件','任务与日志 / 实验室','加载期间保持内容结构','文本 · 列表 · 块 · 减少动态效果',lab('skeleton'),'骨架屏 加载'],
 Tabs:['内容标签页','扩展组件','参数与设置 / 实验室','手动激活互斥内容面板','方向键移焦 · Enter激活 · 卸载',lab('tabs'),'选项卡 标签页'],
 ConfirmDialog:['确认对话框','扩展组件','项目工作台 / 实验室','取消优先的明确操作确认','普通 · 删除 · 处理中 · 失败重试',lab('confirm'),'删除 确认 弹窗'],
 PathField:['路径字段','扩展组件','资源浏览 / 实验室','显示路径文字并请求模拟选择','输入 · 清除 · 忙碌 · 只读 · 失败',lab('path'),'文件 目录 路径'],
 ResizablePanels:['可调整双栏','扩展组件','资源浏览 / 实验室','拖动或键盘调整左右栏比例','指针 · 方向键 · Home/End · 稳定实例',lab('resizable'),'分栏 拖动'],
 TreeView:['树形资源','扩展组件','资源浏览 / 实验室','已接受展开与单选的内存树','多层 · 禁用 · 不可选 · 长名称',lab('tree'),'文件夹 目录 树'],
 TaskList:['任务列表','扩展组件','任务与日志 / 实验室','显示任务快照并请求动作','五态 · 进度 · 请求pending · 重试',lab('tasks'),'批处理 执行 取消'],
 LogView:['文本日志','扩展组件','任务与日志 / 实验室','有界纯文本与局部阅读滚动','筛选 · 跟随 · 暂停 · 换行 · 复制',lab('logs'),'记录 日志 阅读'],
 AppShell:['应用外壳','页面模式','当前应用','当前顶栏、主导航与独立滚动内容区','明暗主题 · 当前导航',local('shell'),'窗口 导航 框架'],
 PageHeader:['页面标题','页面模式','展厅 / 图鉴小样','页面标题、说明与主要动作','标题 · 描述 · 操作',local('code'),'页头 标题'],
 Page:['页面内容','页面模式','所有页面 / 图鉴小样','在应用内容区中组织页面','默认 · 窄内容',local('code'),'布局 页面'],
 Toolbar:['工具栏','页面模式','项目工作台 / 图鉴','对齐搜索筛选与右侧动作','搜索 · 筛选 · 换行',local('page'),'操作栏 搜索'],
 DataTable:['数据表格','页面模式','项目工作台 / 实验室','受控显示记录、排序和勾选','排序 · 选中 · 行动作',lab('table'),'列表 表格'],
 ItemIdentity:['条目名称','页面模式','项目工作台 / 实验室','图标、名称入口与补充说明','名称 · 描述 · 长内容',lab('table'),'项目 名称'],
 SplitView:['列表详情布局','页面模式','项目工作台 / 实验室','主内容与窄窗优先的详情区','并排 · 窄窗 · 关闭恢复',lab('split'),'分栏 详情'],
 DetailHeader:['详情标题','页面模式','项目工作台 / 实验室','详情名称、补充说明与关闭','标题 · 关闭 · 长名称',lab('split'),'详情 页头'],
 DetailList:['详情信息列表','页面模式','项目工作台 / 实验室','标签与对应内容的成对展示','文字 · 状态 · 等宽值',lab('details'),'属性 元数据'],
 SettingRow:['设置行','页面模式','参数与设置 / 实验室','标签说明与字段对齐','输入 · 开关 · 说明',lab('panel'),'表单 设置 对齐'],
 CardGrid:['卡片排列','页面模式','图鉴原有页面入口 / 实验室','根据可用宽度排列内容卡片','宽窗多列 · 窄窗收敛',local('patterns'),'网格 布局'],
 PatternCard:['页面模式卡','页面模式','图鉴原有页面入口','结构缩略图与真实页面入口','列表详情 · 设置 · 操作弹窗',local('patterns'),'模板 缩略图'],
 CodeBlock:['代码块','页面模式','图鉴小样 / 实验室','等宽展示只读调用文本','多行 · 横向局部滚动',local('code'),'源码 调用 示例'],
 SwatchGrid:['语义配色','页面模式','实验室','查看当前主题的真实语义色值','画布 · 表面 · 边框 · 文字 · 状态',lab('swatches'),'颜色 色板'],
 Icon:['图标','图标','四个场景 / 实验室','当前公开的全部26个图标','全部图标 · 名称 · 实际尺寸',lab('icons'),'符号 图形'],
};
export const showcaseRegistry:readonly ShowcaseEntry[]=visualExportNames.map(name=>{
 const [chinese,group,scene,purpose,states,target,aliases='']=entries[name];
 return {name,chinese,group,scene,purpose,states,target,aliases};
});
export const supportApis=[
 ['ThemeProvider','为当前应用提供真实主题状态'],['TooltipProvider','统一当前应用说明提示的延迟与作用域'],['ToastProvider','统一通知容器、数量与焦点范围'],
 ['useTheme','主题切换读取并更新当前主题'],['useToast','操作后发送通知并按示例身份清理'],['actionRegistry','为七类语义动作提供一致文案、图标与外观'],['uiVersion','显示当前维护源码版本'],
] as const satisfies readonly (readonly [PublicExport,string])[];
