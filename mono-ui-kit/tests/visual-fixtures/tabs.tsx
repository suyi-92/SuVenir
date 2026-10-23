import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Combobox,Inline,NumberField,Page,Panel,Stack,Tabs,Text,TextField,ThemeProvider,type TabsItem} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
function ChangingContent(){
 const [mode,setMode]=useState(0);
 React.useEffect(()=>{
  const change=(event:KeyboardEvent)=>{if(event.key==='F2')setMode(old=>(old+1)%3);};
  document.addEventListener('keydown',change);return()=>document.removeEventListener('keydown',change);
 },[]);
 return mode===0?<TextField label="动态面板字段"/>:mode===1?<Text>子组件独立切换为纯文字。</Text>:<TextField label="动态禁用字段" disabled/>;
}
function NestedContent(){
 const [value,setValue]=useState<string|null>('inner-a');
 return <Tabs label="内部内容" value={value} onValueChange={setValue} items={[{value:'inner-a',label:'内部一',content:'内部文字一'},{value:'inner-b',label:'内部二',content:'内部文字二'}]}/>;
}
function TabsContract(){
 const [value,setValue]=useState<string|null>(params.has('null')?null:params.has('disabled')?'disabled':'parameters');
 const [reject,setReject]=useState(params.has('reject')),[firstDisabled,setFirstDisabled]=useState(false),[allDisabled,setAllDisabled]=useState(params.has('all-disabled'));
 const [removed,setRemoved]=useState(false),[empty,setEmpty]=useState(false),[invalid,setInvalid]=useState(false),[reverse,setReverse]=useState(false),[autofocus,setAutofocus]=useState(false);
 const [copies,setCopies]=useState<number|null>(3),[project,setProject]=useState<string|null>(params.has('required')?null:'alpha');
 const [requests,setRequests]=useState<(string|null)[]>([]),[numberRequests,setNumberRequests]=useState<(number|null)[]>([]),[submits,setSubmits]=useState(0);
 let items:TabsItem[]=[
  {value:'parameters',label:params.has('long')?'参数：长中文标签用于局部横向滚动与焦点完整可见的测试入口':'参数',disabled:firstDisabled||allDisabled,content:<Stack gap={3}>
   <NumberField label="标签份数" name="copies" value={copies} onValueChange={next=>{setNumberRequests(old=>[...old,next]);setCopies(next);}}/>
   <Combobox label="标签项目" name="project" required={params.has('required')} value={project} onValueChange={setProject} options={[{value:'alpha',label:'Alpha 项目'},{value:'beta',label:'Beta 项目'}]}/>
  </Stack>},
  {value:'preview',label:params.has('long')?'ContinuousEnglishTabLabelWithoutSpacesForHorizontalOverflowAndFocusVisibility':params.has('duplicate-label')?'参数':'预览',disabled:allDisabled,content:params.has('dynamic')?<ChangingContent/>:<Text as="p">已接受份数 {copies}，项目 {project??'未选择'}。LongEnglishContentWithoutSpacesForPanelWrappingAndNoPageOverflow</Text>},
  {value:'description with space',label:'说明',disabled:allDisabled,content:params.has('nested')?<NestedContent/>:<Stack gap={3}><Text>纯文字面板有可到达的焦点入口。</Text>{autofocus&&<TextField label="新面板自动焦点" autoFocus/>}</Stack>},
  {value:'disabled',label:'禁用入口',disabled:true,content:<TextField label="禁用项可用字段" name="disabled-panel" defaultValue="parent-authority"/>},
 ];
 if(removed)items=items.filter(item=>item.value!=='parameters');
 if(reverse)items=[...items].reverse();
 if(invalid)items=[...items,{value:'',label:'空身份',content:'排除空身份'},{value:'duplicate',label:'歧义一',content:'排除歧义一'},{value:'duplicate',label:'歧义二',content:'排除歧义二'}];
 if(empty)items=[];
 const commands:[string,()=>void][]=[
  ['父级预览',()=>setValue('preview')],['父级参数',()=>setValue('parameters')],['父级空值',()=>setValue(null)],['父级未知',()=>setValue('unknown')],['父级禁用项',()=>setValue('disabled')],
  ['父级自动焦点说明',()=>{setAutofocus(true);setValue('description with space');}],['切换参数禁用',()=>setFirstDisabled(old=>!old)],['切换全部禁用',()=>setAllDisabled(old=>!old)],
  ['切换拒绝',()=>setReject(old=>!old)],['移除参数',()=>setRemoved(old=>!old)],['重排标签',()=>setReverse(old=>!old)],['注入异常身份',()=>setInvalid(true)],['清空标签',()=>setEmpty(true)],
 ];
 return <Page><Panel title="内容 Tabs 契约"><div data-testid="tabs-contract" style={{maxWidth:params.has('narrow')?250:680,minWidth:0}}><Stack gap={5}>
  <Button>标签组之前</Button>
  <form id="tabs-form" onSubmit={event=>{event.preventDefault();setSubmits(old=>old+1);}}><Stack gap={3}>
   <Tabs label="内容参数示例" value={value} items={items} onValueChange={next=>{setRequests(old=>[...old,next]);if(!reject)setValue(next);}}/>
   <TextField label="外部表单字段" name="outside" defaultValue="outside-value"/>
   <Button type="submit">提交标签表单</Button>
  </Stack></form>
  <Inline wrap>{commands.map(([label,run])=><Button key={label} onPointerDown={event=>event.preventDefault()} onClick={run}>{label}</Button>)}</Inline>
  <Button onClick={()=>setValue('preview')}>自然失焦切换</Button><TextField label="标签外部焦点"/>
  <output aria-label="Tabs父值">{String(value)}</output><output aria-label="Tabs请求">{JSON.stringify(requests)}</output>
  <output aria-label="Tabs已接受值">{JSON.stringify({copies,project})}</output><output aria-label="Tabs数值请求">{JSON.stringify(numberRequests)}</output><output aria-label="Tabs提交次数">{submits}</output>
 </Stack></div></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><TabsContract/></ThemeProvider></StrictMode>);
