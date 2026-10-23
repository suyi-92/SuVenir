/** Public consumer fixture: accepted values outlive every folded subtree. */
import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Accordion,Button,Checkbox,Collapsible,Combobox,Inline,NumberField,Page,Panel,Stack,Text,TextField,ThemeProvider,type AccordionItem} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
function FoldingContract(){
 const [open,setOpen]=useState(!params.has('closed')),[reject,setReject]=useState(params.has('reject')),[disabled,setDisabled]=useState(params.has('disabled'));
 const [copies,setCopies]=useState<number|null>(3),[checked,setChecked]=useState(true),[project,setProject]=useState<string|null>(params.has('required')?null:'alpha');
 const [openRequests,setOpenRequests]=useState<boolean[]>([]),[numberRequests,setNumberRequests]=useState<(number|null)[]>([]),[submits,setSubmits]=useState(0),[submitted,setSubmitted]=useState('');
 const [accordion,setAccordion]=useState<string|null>('form'),[accordionRequests,setAccordionRequests]=useState<(string|null)[]>([]),[itemDisabled,setItemDisabled]=useState(false),[removed,setRemoved]=useState(false),[reverse,setReverse]=useState(false),[invalid,setInvalid]=useState(false);
 const [groupCopies,setGroupCopies]=useState<number|null>(5);
 const title=params.has('long')?'高级选项：这是一个非常长的中文标题，用于验证窄窗口中的完整名称、文字换行、共享按钮焦点和表单内容不横向溢出':'高级选项';
 let items:AccordionItem[]=[
  {id:'form',title:'第一组参数提交规则',disabled:itemDisabled,content:<Stack gap={3}><TextField label="分组内字段"/><NumberField label="分组份数" value={groupCopies} onValueChange={setGroupCopies}/><Text>关闭内容立即卸载，字段值由调用方持有。</Text></Stack>},
  {id:'loading',title:'第二组加载状态规则',content:<Stack gap={3}><TextField label="加载说明字段"/><Text>LongEnglishContentWithoutSpacesForLayoutAndDisclosureSemanticsAndStableIdentity</Text></Stack>},
  {id:'disabled',title:'第三组禁用说明',disabled:true,content:<Text>父级仍可以展开此禁用分组。</Text>},
 ];
 if(removed)items=items.filter(item=>item.id!=='form');
 if(reverse)items=[...items].reverse();
 if(invalid)items=[...items,{id:'',title:'空身份',content:'不应显示'},{id:'duplicate',title:'歧义一',content:'不应显示'},{id:'duplicate',title:'歧义二',content:'不应显示'}];
 return <Page><Panel title="折叠行为契约"><div data-testid="folding-contract" style={{maxWidth:params.has('narrow')?250:680,overflowWrap:'anywhere'}}><Stack gap={5}>
  <form id="folding-form" onSubmit={event=>{event.preventDefault();setSubmits(old=>old+1);setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));}}><Stack gap={3}>
   <Collapsible title={title} description="已接受值保留；关闭字段不参加原生表单。" open={open} disabled={disabled} onOpenChange={next=>{setOpenRequests(old=>[...old,next]);if(!reject)setOpen(next);}}>
    <Stack gap={3}>
     <Checkbox label="附加说明" name="include" value="yes" checked={checked} onCheckedChange={next=>setChecked(next===true)}/>
     <NumberField label="高级份数" name="copies" value={copies} onValueChange={next=>{setNumberRequests(old=>[...old,next]);setCopies(next);}}/>
     <Combobox label="高级项目" name="project" required={params.has('required')} value={project} onValueChange={setProject} options={[{value:'alpha',label:'Alpha 项目'},{value:'beta',label:'Beta 项目'}]}/>
    </Stack>
   </Collapsible>
   <TextField label="表单外层字段" name="outside" defaultValue="outside-value"/>
   <Button type="submit">提交折叠表单</Button>
  </Stack></form>
  <Inline wrap>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOpen(false)}>父级直接收起</Button>
   <Button onClick={()=>setOpen(false)}>正常点击外部收起</Button>
   <Button onClick={()=>setOpen(true)}>父级展开</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setDisabled(old=>!old)}>切换折叠禁用</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setReject(old=>!old)}>切换受控拒绝</Button>
  </Inline>
  <TextField label="外部焦点目标"/>
  <output aria-label="折叠状态">{String(open)}</output><output aria-label="折叠请求">{JSON.stringify(openRequests)}</output>
  <output aria-label="高级受控值">{JSON.stringify({copies,checked,project})}</output><output aria-label="数值请求">{JSON.stringify(numberRequests)}</output>
  <output aria-label="折叠表单次数">{submits}</output><output aria-label="折叠表单结果">{submitted}</output>
  <Accordion headingLevel={4} value={accordion} items={items} onValueChange={next=>{setAccordionRequests(old=>[...old,next]);if(!reject)setAccordion(next);}}/>
  <Inline wrap>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setAccordion(null)}>父级收起分组</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setAccordion('loading')}>父级切到第二组</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setAccordion('unknown')}>父级未知分组</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setAccordion('form')}>父级恢复第一组</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setAccordion('disabled')}>父级展开禁用分组</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setItemDisabled(old=>!old)}>切换当前分组禁用</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setReverse(old=>!old)}>重排分组</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setRemoved(old=>!old)}>移除第一组</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setInvalid(true)}>注入异常身份</Button>
  </Inline>
  <output aria-label="分组受控值">{String(accordion)}</output><output aria-label="分组请求">{JSON.stringify(accordionRequests)}</output><output aria-label="分组份数值">{String(groupCopies)}</output>
 </Stack></div></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><FoldingContract/></ThemeProvider></StrictMode>);
