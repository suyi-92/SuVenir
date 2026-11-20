/** Real React/Radix contract fixture. Served by Vite only in tests; not a product route. */
import React,{StrictMode,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ActionButton,AppShell,Button,Checkbox,Combobox,ContextMenu,DataTable,Dialog,DropdownMenu,IconButton,Inline,Notice,NumberField,Page,Pagination,Panel,PathField,Progress,RadioGroup,SearchField,SelectField,Spinner,Stack,Text,TextArea,TextField,ThemeProvider,ToastProvider,Tooltip,TooltipProvider,useToast,type CheckboxState,type DataTableSort,type DataTableSorting,type MenuItem} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const options=[{value:'alpha',label:'Alpha'},{value:'beta',label:'Beta'},{value:'locked',label:'Locked',disabled:true}];
const params=new URLSearchParams(location.search);
function FieldTypographyContract(){
 const samples=[{value:'chinese',label:'主要操作'},{value:'latin',label:'AgjpQy Save'},{value:'mixed',label:'继续 AgjpQy'}];
 const [choice,setChoice]=useState('chinese'),[text,setText]=useState(samples[0]!.label),[path,setPath]=useState(samples[0]!.label),[compact,setCompact]=useState(false),[number,setNumber]=useState<number|null>(42);
 const sample=samples.find(sample=>sample.value===choice)!;
 const choose=(value:string)=>{const label=samples.find(sample=>sample.value===value)!.label;setChoice(value);setText(label);setPath(label);};
 return <div data-density={compact?'compact':undefined}><Stack gap={4}>
  <span id="noto-font-probe" aria-hidden="true" style={{position:'absolute',opacity:0,pointerEvents:'none',fontFamily:'Noto Sans SC'}}>继续</span>
  <Checkbox label="紧凑字段" checked={compact} onCheckedChange={checked=>setCompact(checked===true)}/>
  <Inline gap={4}><TextField label="对齐文本" name="text" value={text} onChange={event=>setText(event.target.value)} placeholder="字段占位文字"/><SelectField label="对齐选择" value={choice} onValueChange={choose} options={samples}/></Inline>
  <Inline gap={4}><Combobox label="对齐搜索选择" value={choice} onValueChange={value=>{if(value)choose(value);}} options={samples}/><PathField label="对齐路径" value={path} onValueChange={setPath} onBrowse={()=>setPath(sample.label)}/></Inline>
  <NumberField label="对齐数值" value={number} onValueChange={setNumber}/><TextArea label="多行排版" defaultValue="多行正文保留阅读行距。"/>
 </Stack></div>;
}
function Fields(){
 const [text,setText]=useState('保留 selection 文字'),[search,setSearch]=useState('搜索'),[count,setCount]=useState(0),[open,setOpen]=useState(false),[choice,setChoice]=useState('alpha');
 return <Stack gap={5}>
  <TextField label="字段一" value={text} onChange={event=>setText(event.target.value)}/>
  <TextField label="字段二"/><TextArea label="多行说明"/>
  <Inline wrap><Button onPointerDown={event=>event.preventDefault()} onClick={()=>setCount(count+1)}>保留输入焦点</Button><Button onClick={()=>setCount(count+1)}>普通按钮</Button><a href="#link">原生链接</a><span tabIndex={0}>可聚焦内容</span><div contentEditable suppressContentEditableWarning>可编辑内容</div></Inline>
  <output aria-label="动作次数">{count}</output><SearchField label="测试搜索" value={search} onValueChange={setSearch}/>
  <div data-testid="blank">真正的非交互空白</div>
  <Button onClick={()=>setOpen(true)}>打开字段弹窗</Button>
  <Dialog open={open} onOpenChange={setOpen} title="字段 Portal"><TextField label="弹窗字段" autoFocus/><SelectField label="弹窗选择" value={choice} onValueChange={setChoice} options={options}/></Dialog>
 </Stack>;
}
function FormContract(){
 const initial=params.get('value')??'',hasEmpty=params.has('empty'),external=params.has('external'),[value,setValue]=useState(initial),[submitted,setSubmitted]=useState(''),[open,setOpen]=useState(false),[locked,setLocked]=useState(false),[requests,setRequests]=useState<string[]>([]),[mounted,setMounted]=useState(true);
 const choices=hasEmpty?[{value:'',label:'全部选项'},...options]:options;
 const field=mounted&&<SelectField label="表单选择" name={params.has('unnamed')?undefined:'choice'} value={value} onValueChange={next=>{setRequests(previous=>[...previous,next]);if(!locked)setValue(next);}}
  options={params.has('long-list')?[...choices,...Array.from({length:32},(_,index)=>({value:`host-${index+1}`,label:`主机 ${index+1}`}))]:choices}
  required={params.has('required')} disabled={params.has('disabled')} form={external?'contract-form':undefined} autoFocus={params.has('auto')} scrollButtons={params.has('hide-scroll-buttons')?false:undefined}/>;
 const submit=(event:React.FormEvent<HTMLFormElement>)=>{event.preventDefault();setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));};
 return <Stack gap={5}>
  <form id="contract-form" onSubmit={submit} onReset={event=>{
   if(params.has('cancel-reset'))event.preventDefault();
   if(params.has('unmount-reset'))setMounted(false);
   if(params.has('replace-reset'))setValue('beta');
  }}><Stack gap={4}>{params.has('invalid-before')&&<TextField label="前置必填字段" required/>}{!external&&field}{params.has('invalid-after')&&<TextField label="后置必填字段" required/>}<Inline><ActionButton action="confirm" type="submit" label="提交表单"/><Button type="reset">重置表单</Button></Inline></Stack></form>
  {external&&field}<output aria-label="受控值">{JSON.stringify(value)}</output><output aria-label="提交结果">{submitted}</output>
  <output aria-label="选择请求">{JSON.stringify(requests)}</output>
  {params.has('ignore')&&<Button onClick={()=>setLocked(true)}>锁定受控值</Button>}
  <Button onClick={()=>setOpen(true)}>打开初始聚焦弹窗</Button>
  <Dialog open={open} onOpenChange={setOpen} title="Select 初始聚焦"><Stack gap={4}><TextField label="弹窗首个文本框"/><SelectField label="初始选择" value={value} onValueChange={setValue} options={options} autoFocus/></Stack></Dialog>
 </Stack>;
}
function Lifecycle(){
 const [mounted,setMounted]=useState(true),[open,setOpen]=useState(false),[count,setCount]=useState(0),[choice,setChoice]=useState('alpha');
 const fields=(prefix:string)=><Inline wrap>{['A','B','C'].map(id=><SelectField key={id} label={`${prefix}${id}`} value={choice} onValueChange={setChoice} options={options}/>)}</Inline>;
 return <Stack gap={5}>
  {mounted&&fields('页面')}<Inline><Button onClick={()=>setMounted(!mounted)}>切换页面夹具</Button><Button onClick={()=>setOpen(true)}>打开生命周期弹窗</Button><Button onClick={()=>setCount(count+1)}>背景动作</Button></Inline>
  <output aria-label="背景次数">{count}</output><output aria-label="选择结果">{choice}</output>
  <Dialog open={open} onOpenChange={setOpen} title="生命周期弹窗" footer={<ActionButton action="cancel" onClick={()=>setOpen(false)}/>}><Stack gap={4}>{fields('弹窗')}<Button onClick={()=>setOpen(false)}>关闭父弹窗</Button></Stack></Dialog>
 </Stack>;
}
function SharedScrollContract(){
 const [mounted,setMounted]=useState(true),[version,setVersion]=useState(0);
 return <Page><Stack gap={4}>
  <Inline><Button onClick={()=>setMounted(value=>!value)}>切换共享滚动区</Button><Button onClick={()=>setVersion(value=>value+1)}>重渲染共享滚动区</Button></Inline>
  {mounted&&<div role="region" aria-label="应用外层滚动区" className="ui-scroll-area" style={{height:180,overflow:'auto'}}>
   <div style={{height:680,padding:12}}><Text>原生滚动区域 {version}</Text>
    <div role="region" aria-label="应用内层滚动区" className="ui-scroll-area" style={{height:100,overflow:'auto'}}>
     <div style={{height:500}}><TextField label="滚动区原生字段" defaultValue="保留输入值"/></div>
    </div>
   </div>
  </div>}
  {params.has('scroll-edges')&&<>
   <div role="region" aria-label="边框缩放 RTL 滚动区" className="ui-scroll-area" style={{height:110,width:280,overflow:'auto',direction:'rtl',border:'4px solid currentColor',padding:8,scrollbarGutter:'stable both-edges',transform:'scale(.8)',transformOrigin:'top left'}}><div style={{height:500}}><Text>RTL 滚动内容</Text></div></div>
   <div role="region" aria-label="无溢出保留槽位" className="ui-scroll-area" style={{height:80,width:280,overflow:'auto',border:'3px solid currentColor',scrollbarGutter:'stable'}}><Text>短内容</Text></div>
  </>}
 </Stack></Page>;
}
function ScrollContract(){
 const [open,setOpen]=useState(false);
 const paragraphs=(prefix:string)=>Array.from({length:60},(_,index)=><Text key={index}>{prefix} {index+1}：共享 Page 的长内容保留正常滚动。</Text>);
 const content=<Page><Panel title="长 Page 滚动夹具"><Stack gap={5}>
  <Button onClick={()=>setOpen(true)}>打开滚动弹窗</Button>{paragraphs('页面内容')}<Text>页面末尾</Text>
 </Stack></Panel><Dialog open={open} onOpenChange={setOpen} title="长内容滚动弹窗" description="只有内容区滚动，标题和操作区保留。" footer={<ActionButton action="cancel" onClick={()=>setOpen(false)}/>}>
  <Stack gap={5}><TextField label="弹窗初始字段" autoFocus/>{paragraphs('弹窗内容')}<Text>弹窗末尾</Text></Stack>
 </Dialog></Page>;
 if(params.has('shell')){
  return <AppShell items={[{id:'scroll',label:'滚动页面',icon:'layout'}]} activeId="scroll" onNavigate={()=>{}}>{content}</AppShell>;
 }
 return content;
}
function SelectionContract(){
 const [checked,setChecked]=useState<CheckboxState>(params.has('mixed')?'indeterminate':params.has('checked'));
 const [value,setValue]=useState(params.get('value')??''),[changes,setChanges]=useState(0),[submitted,setSubmitted]=useState(''),[locked,setLocked]=useState(false);
 const external=params.has('external'),radio=params.has('radio');
 const common={required:params.has('required'),disabled:params.has('disabled'),name:params.has('unnamed')?undefined:'choice',form:external?'selection-form':undefined,description:'选择说明',error:params.has('error')?'选择错误':undefined};
 const field=radio
  ?<RadioGroup {...common} id="radio-contract" label="测试单选组" value={value} onValueChange={next=>{setChanges(count=>count+1);if(!locked)setValue(next);}} options={[
    ...(params.has('empty-radio')?[{value:'',label:'空值选项'}]:[]),{value:'alpha',label:'选项甲',description:'甲的说明'},{value:'locked',label:'禁用选项',description:'不可选择',disabled:true},{value:'beta',label:'选项乙',description:'乙的说明'},
   ]}/>
  :<Checkbox {...common} id="checkbox-contract" label="测试复选框" value={params.has('default-value')?undefined:'yes'} checked={checked} onCheckedChange={next=>{setChanges(count=>count+1);if(!locked)setChecked(next);}} hideLabel={params.has('hide')}/>;
 return <Stack gap={4}>
  <form id="selection-form" onSubmit={event=>{event.preventDefault();setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));}}><Stack gap={4}>{!external&&field}<ActionButton action="confirm" label="提交选择" type="submit"/></Stack></form>
  {external&&field}<Button onClick={()=>setLocked(true)}>锁定选择</Button><output aria-label="选择变化次数">{changes}</output><output aria-label="选择受控值">{radio?value:String(checked)}</output><output aria-label="选择提交结果">{submitted}</output>
 </Stack>;
}
function TableCheckingContract(){
 const [keys,setKeys]=useState(['hidden']),[selected,setSelected]=useState('b'),[locked,setLocked]=useState(false);
 const rows=[{id:'a',name:'甲'},{id:'b',name:'乙'},{id:'c',name:'禁用行'}];
 return <Stack gap={4}><DataTable caption="勾选契约表格" rows={rows} getKey={row=>row.id} selectedKey={selected}
  checkedKeys={keys} onCheckedKeysChange={next=>{if(!locked)setKeys(next);}} getRowLabel={row=>`勾选${row.name}`} isRowCheckable={row=>row.id!=='c'}
  columns={[{key:'name',heading:'名称',cell:row=><Button onClick={()=>setSelected(row.id)}>{row.name}</Button>}]}/>
  <Button onClick={()=>setLocked(true)}>锁定勾选集合</Button><output aria-label="勾选集合">{JSON.stringify(keys)}</output><output aria-label="详情 key">{selected}</output>
 </Stack>;
}
const sortingRows=Object.freeze([
 Object.freeze({id:'b',name:'项目 10',updated:'2026-10-20',note:'乙'}),
 Object.freeze({id:'a',name:'项目 2',updated:'2026-10-21',note:'甲'}),
 Object.freeze({id:'c',name:'项目 1',updated:'2026-10-19',note:'丙'}),
]);
function TableSortingContract(){
 const [sort,setSort]=useState<DataTableSort|null>(params.has('invalid')?{columnKey:params.get('invalid')!,direction:'desc'}:null);
 const [changes,setChanges]=useState<Array<DataTableSort|null>>([]),[locked,setLocked]=useState(params.has('locked'));
 const [checked,setChecked]=useState(['b']),[checkChanges,setCheckChanges]=useState(0),[submitted,setSubmitted]=useState(0);
 const sorting:DataTableSorting=params.has('legacy')?{}:{sort,onSortChange:next=>{setChanges(previous=>[...previous,next]);if(!locked)setSort(next);}};
 return <Stack gap={4}><form onSubmit={event=>{event.preventDefault();setSubmitted(value=>value+1);}}><DataTable {...sorting} caption="排序契约表格" rows={sortingRows} getKey={row=>row.id} selectedKey="a"
  checkedKeys={checked} onCheckedKeysChange={next=>{setCheckChanges(value=>value+1);setChecked(next);}} getRowLabel={row=>`勾选${row.name}`}
  columns={[{key:'name',heading:'名称',sortable:true,cell:row=>row.name},{key:'updated',heading:'更新日期',sortable:true,cell:row=>row.updated},{key:'note',heading:'说明',cell:row=>row.note}]}/></form>
  <Inline><Button onClick={()=>setLocked(value=>!value)}>切换父组件接受排序</Button><Button onClick={()=>setSort({columnKey:'name',direction:'asc'})}>父组件设置名称升序</Button></Inline>
  <output aria-label="排序受控值">{JSON.stringify(sort)}</output><output aria-label="排序回调">{JSON.stringify(changes)}</output>
  <output aria-label="排序勾选集合">{JSON.stringify(checked)}</output><output aria-label="排序勾选回调次数">{checkChanges}</output>
  <output aria-label="排序输入记录">{JSON.stringify(sortingRows)}</output><output aria-label="排序提交次数">{submitted}</output>
 </Stack>;
}
function PaginationContract(){
 const [page,setPage]=useState(Number(params.get('page')??1)),[size,setSize]=useState(Number(params.get('size')??10)),[total,setTotal]=useState(Number(params.get('total')??23));
 const [pageChanges,setPageChanges]=useState<number[]>([]),[sizeChanges,setSizeChanges]=useState<number[]>([]),[locked,setLocked]=useState(params.has('locked')),[submitted,setSubmitted]=useState(0);
 const sizes=Object.freeze(params.has('invalid-options')?[0,NaN,5,5,2.5,-2,Infinity,Number.MAX_SAFE_INTEGER+1,20]:[5,10,20]);
 return <Stack gap={4}><form onSubmit={event=>{event.preventDefault();setSubmitted(value=>value+1);}}>
  <Pagination page={page} pageSize={size} totalItems={total} label={params.get('label')??undefined} onPageChange={next=>{setPageChanges(previous=>[...previous,next]);if(!locked)setPage(next);}}
   pageSizeOptions={params.has('without-options')?undefined:sizes} onPageSizeChange={params.has('without-size-callback')?undefined:next=>{setSizeChanges(previous=>[...previous,next]);if(!locked)setSize(next);}}/>
 </form><Inline wrap><Button onClick={()=>setLocked(value=>!value)}>切换父组件接受分页</Button><Button onClick={()=>setPage(3)}>父组件设置第 3 页</Button><Button onClick={()=>setTotal(6)}>父组件减少总数为 6</Button></Inline>
 <output aria-label="分页受控值">{String(page)}</output><output aria-label="分页回调">{JSON.stringify(pageChanges)}</output><output aria-label="数量受控值">{String(size)}</output><output aria-label="数量回调">{JSON.stringify(sizeChanges)}</output><output aria-label="分页提交次数">{submitted}</output><output aria-label="数量输入选项">{JSON.stringify(sizes)}</output>
 </Stack>;
}
function OverlayContract(){
 const tip=useRef<HTMLButtonElement>(null),menuTrigger=useRef<HTMLButtonElement>(null);
 const [clicks,setClicks]=useState(0),[pointers,setPointers]=useState(0),[keys,setKeys]=useState(0),[actions,setActions]=useState(0),[background,setBackground]=useState(0);
 const [parent,setParent]=useState(false),[details,setDetails]=useState(false),[mounted,setMounted]=useState(true),[insideMounted,setInsideMounted]=useState(true),[open,setOpen]=useState(false),[select,setSelect]=useState('alpha');
 const menu=(inside=false)=><DropdownMenu open={inside?undefined:open} onOpenChange={inside?undefined:setOpen} trigger={<IconButton ref={inside?undefined:menuTrigger} label={inside?'弹窗菜单':'契约菜单'} icon="more" disabled={params.has('disabled')}/>} tooltip="菜单补充说明" side={params.has('edge')?'right':'bottom'} align="start" items={[
  {id:'count',label:'执行普通操作',icon:'check',onSelect:()=>setActions(n=>n+1)},
  {id:'locked',label:'禁用操作',disabled:true,onSelect:()=>setActions(n=>n+100)},
  {id:'copy',action:'copy',onSelect:()=>setActions(n=>n+1)},
  {id:'long',label:'完整查看包含很长中文说明的菜单项以及LongUnbrokenEnglishTextWithoutSpacesAtTheWindowEdge',onSelect:()=>setActions(n=>n+1)},
  {id:'divider',type:'separator'},
  {id:'details',label:'打开菜单详情',onSelect:()=>setDetails(true)},
  {id:'delete',action:'delete',onSelect:()=>setActions(n=>n+1)},
  ...(inside?[{id:'remove-inside',label:'卸载弹窗菜单',onSelect:()=>setInsideMounted(false)}]:[]),
  {id:'remove-and-details',label:'移除菜单后查看详情',onSelect:()=>{if(inside)setInsideMounted(false);else setMounted(false);setDetails(true);}},
  {id:'unmount',label:inside?'关闭父弹窗':'卸载菜单',onSelect:()=>inside?setParent(false):setMounted(false)},
 ]}/>;
 return <Stack gap={4}>
  <Tooltip content="补充说明，按钮名称独立保留" delayDuration={params.has('slow')?800:300}><IconButton ref={tip} label="提示触发器" icon="info" disabled={params.has('disabled')} onPointerDown={()=>setPointers(n=>n+1)} onKeyDown={()=>setKeys(n=>n+1)} onClick={()=>setClicks(n=>n+1)}/></Tooltip>
  <Button onClick={()=>tip.current?.focus()}>通过 ref 聚焦提示</Button><Button onClick={()=>menuTrigger.current?.focus()}>通过 ref 聚焦菜单</Button>
  {mounted&&menu()}<Button onClick={()=>setParent(true)}>打开菜单外层弹窗</Button><Button onClick={()=>setBackground(n=>n+1)}>背景操作</Button><Button onClick={()=>setMounted(value=>!value)}>切换菜单挂载</Button>
  <output aria-label="提示点击次数">{clicks}</output><output aria-label="指针事件次数">{pointers}</output><output aria-label="按键事件次数">{keys}</output><output aria-label="菜单动作次数">{actions}</output><output aria-label="背景操作次数">{background}</output>
  <Dialog open={parent} onOpenChange={setParent} title="菜单外层弹窗"><Stack gap={4}><TextField label="外层字段" autoFocus/>{insideMounted&&menu(true)}<SelectField label="外层 Select" value={select} onValueChange={setSelect} options={options}/></Stack></Dialog>
  <Dialog open={details} onOpenChange={setDetails} title="菜单详情"><TextField label="菜单详情字段" autoFocus/></Dialog>
 </Stack>;
}
function ContextContract(){
 const regionRef=useRef<HTMLDivElement>(null);
 const [actions,setActions]=useState(0),[clicks,setClicks]=useState(0),[changes,setChanges]=useState(0),[background,setBackground]=useState(0);
 const [mounted,setMounted]=useState(true),[parent,setParent]=useState(false),[details,setDetails]=useState(false),[confirm,setConfirm]=useState(false),[insideMounted,setInsideMounted]=useState(true);
 const region=(inside=false)=>{
  const items:MenuItem[]=[
   {id:'count',label:'执行右键动作',icon:'check',onSelect:()=>setActions(n=>n+1)},
   {id:'locked',label:'禁用的右键动作',disabled:true,onSelect:()=>setActions(n=>n+100)},
   {id:'copy',action:'copy',onSelect:()=>setActions(n=>n+1)},
   {id:'long',label:'完整查看包含很长中文说明的右键菜单项以及LongUnbrokenEnglishTextWithoutSpacesAtTheWindowEdge',onSelect:()=>setActions(n=>n+1)},
   {id:'line',type:'separator'},
   {id:'details',label:'打开右键详情',onSelect:()=>setDetails(true)},
   {id:'delete',action:'delete',onSelect:()=>setConfirm(true)},
   {id:'remove',label:inside?'卸载弹窗右键区域':'卸载右键区域',onSelect:()=>inside?setInsideMounted(false):setMounted(false)},
   ...(inside?[{id:'parent',label:'关闭右键父弹窗',onSelect:()=>setParent(false)}]:[]),
  ];
  return <ContextMenu label={inside?'弹窗右键菜单':'契约右键菜单'} items={items} disabled={params.has('disabled')} onOpenChange={()=>setChanges(n=>n+1)} trigger={<div ref={inside?undefined:regionRef} data-testid={inside?'inner-region':'context-region'} aria-label={inside?'弹窗右键区域':'契约右键区域'} onClick={()=>setClicks(n=>n+1)}><Stack gap={3}><Text>右键区域：普通点击只记录原生 click</Text><TextField label={inside?'弹窗原生输入':'区域原生输入'}/></Stack></div>}/>;
 };
 return <Stack gap={4}>
  {mounted&&region()}<Button onClick={()=>setParent(true)}>打开右键外层弹窗</Button><Button onClick={()=>regionRef.current?.focus()}>通过 ref 聚焦右键区域</Button><Button onClick={()=>setBackground(n=>n+1)}>右键背景操作</Button><TextField label="区域外原生输入"/>
  <output aria-label="右键动作次数">{actions}</output><output aria-label="右键区域点击次数">{clicks}</output><output aria-label="右键开关次数">{changes}</output><output aria-label="右键背景次数">{background}</output>
  <Dialog open={parent} onOpenChange={setParent} title="右键外层弹窗"><Stack gap={4}><TextField label="右键外层字段" autoFocus/>{insideMounted&&region(true)}<Button onClick={()=>setInsideMounted(false)}>移除外层右键目标</Button></Stack></Dialog>
  <Dialog open={details} onOpenChange={setDetails} title="右键详情"><Stack gap={4}><TextField label="右键详情字段" autoFocus/><Button onClick={()=>{setMounted(false);setInsideMounted(false);}}>移除右键返回目标</Button></Stack></Dialog>
  <Dialog open={confirm} onOpenChange={setConfirm} title="右键删除确认" footer={<><ActionButton action="cancel" onClick={()=>setConfirm(false)}/><ActionButton action="delete" label="确认移除区域" onClick={()=>{setActions(n=>n+1);setMounted(false);setConfirm(false);}}/></>}><Text>取消时不删除区域。</Text></Dialog>
 </Stack>;
}
function FeedbackControls(){
 const {toast,dismiss}=useToast(),last=useRef('');
 const [loading,setLoading]=useState(false),[open,setOpen]=useState(false),[message,setMessage]=useState('测试短消息');
 const value=params.get('value'),max=params.get('max');
 const send=()=>{last.current=toast(message,{tone:'positive'});};
 return <Stack gap={4}>
  <Checkbox label="加载按钮" checked={loading} onCheckedChange={value=>setLoading(value===true)}/>
  <Inline wrap>{(['sm','md'] as const).map(size=><Button key={size} size={size} loading={loading} icon="save">{size} 保存原有文字占位</Button>)}<IconButton label="加载图标按钮" icon="refresh" loading={loading}/></Inline>
  <Inline gap={4}><Spinner size="sm" label="小内容加载中"/><Spinner label="内容加载中"/><Spinner size="lg" label="大内容加载中"/></Inline>
  <Progress label="契约进度" {...(params.has('omit-value')?{}:{value:value===null||value==='null'?null:Number(value)})} max={max===null?undefined:Number(max)} description="受控进度说明，不执行任务。"/>
  <TextField label="通知内容" value={message} onChange={event=>setMessage(event.target.value)}/>
  <Inline wrap><Button onClick={send}>发送通知</Button><Button onClick={()=>{for(let i=0;i<5;i++)send();}}>重复发送</Button><Button onClick={()=>{for(let i=1;i<=4;i++)toast(`连续消息 ${i}`);}}>连续发送</Button><Button onClick={()=>dismiss(last.current)}>通过接口关闭</Button><Button onClick={()=>{dismiss(last.current);send();}}>关闭并重发</Button><Button onClick={()=>{send();dismiss(last.current);}}>发送后立即关闭</Button><Button onClick={()=>setOpen(true)}>打开通知弹窗</Button></Inline>
  <Notice tone="danger" title="持久错误">需要持续处理，不因成功通知消失。</Notice>
  <DropdownMenu trigger={<Button>通知菜单</Button>} items={[{id:'notify',label:'从菜单发送通知',onSelect:send}]}/>
  <Dialog open={open} onOpenChange={setOpen} title="通知共存弹窗"><Stack gap={4}><TextField label="通知弹窗字段" autoFocus/><Button onClick={()=>toast('弹窗内通知')}>发送弹窗通知</Button><DropdownMenu trigger={<Button>弹窗内通知菜单</Button>} items={[{id:'notify',label:'菜单内发送通知',onSelect:()=>toast('弹窗菜单通知')}]}/><ContextMenu label="通知右键菜单" trigger={<div tabIndex={0} aria-label="通知右键区域">弹窗内右键区域</div>} items={[{id:'notify',label:'右键发送通知',onSelect:()=>toast('弹窗右键通知')}]}/></Stack></Dialog>
 </Stack>;
}
function FeedbackContract(){
 const [mounted,setMounted]=useState(true);
 return <Stack gap={4}><Button onClick={()=>setMounted(value=>!value)}>切换通知 Provider</Button>{mounted&&<ToastProvider duration={Number(params.get('duration')??1000)}><FeedbackControls/></ToastProvider>}</Stack>;
}
const content=params.get('case')==='scroll'?<ScrollContract/>:params.get('case')==='shared-scroll'?<SharedScrollContract/>:<Page narrow><Panel title="共享组件行为夹具（非完整应用）">{params.get('case')==='field-typography'?<FieldTypographyContract/>:params.get('case')==='pagination'?<PaginationContract/>:params.get('case')==='feedback'?<FeedbackContract/>:params.get('case')==='context'?<ContextContract/>:params.get('case')==='overlays'?<OverlayContract/>:params.get('case')==='selection'?<SelectionContract/>:params.get('case')==='table-checking'?<TableCheckingContract/>:params.get('case')==='table-sorting'?<TableSortingContract/>:params.get('case')==='form'?<FormContract/>:params.get('case')==='lifecycle'?<Lifecycle/>:<Fields/>}</Panel></Page>;
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><TooltipProvider>{content}</TooltipProvider></ThemeProvider></StrictMode>);
