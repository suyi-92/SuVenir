/** Maintained real React/Radix consumer; no product-only test route. */
import React,{StrictMode,forwardRef,useRef,useState,type CSSProperties} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Checkbox,ContextMenu,Dialog,DropdownMenu,Inline,NumberField,Page,Panel,Popover,SelectField,Slider,Stack,Text,TextField,ThemeProvider,type ButtonProps} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

// The same Popover remains mounted while its consumer removes the rendered
// trigger. Whenever present, the trigger is the actual shared Button.
const OptionalTrigger=forwardRef<HTMLButtonElement,ButtonProps&{present:boolean}>(({present,...props},ref)=>present?<Button {...props} ref={ref}/>:null);
const params=new URLSearchParams(location.search);
function PopoverContract(){
 const [open,setOpen]=useState(false),[requests,setRequests]=useState<boolean[]>([]),[mounted,setMounted]=useState(true);
 const [rejectOpen,setRejectOpen]=useState(params.has('rejectOpen')),[rejectClose,setRejectClose]=useState(params.has('rejectClose'));
 const [disabled,setDisabled]=useState(params.has('disabled')),[present,setPresent]=useState(true),[parent,setParent]=useState(false),[details,setDetails]=useState(false);
 const [text,setText]=useState(''),[second,setSecond]=useState(''),[outside,setOutside]=useState(''),[checked,setChecked]=useState(false),[choice,setChoice]=useState('alpha');
 const [number,setNumber]=useState<number|null>(0.2),[range,setRange]=useState(0.2),[commits,setCommits]=useState<number[]>([]);
 const [clicks,setClicks]=useState(0),[pointers,setPointers]=useState(0),[keys,setKeys]=useState(0),[background,setBackground]=useState(0),[menuActions,setMenuActions]=useState(0),[lastActions,setLastActions]=useState(0),[siblingActions,setSiblingActions]=useState(0);
 const [menuOpen,setMenuOpen]=useState(false),[menuMounted,setMenuMounted]=useState(true),[menuRequests,setMenuRequests]=useState<boolean[]>([]);
 const triggerRef=useRef<HTMLButtonElement>(null),inDialog=params.has('dialog'),empty=params.has('empty');
 const closeForDetails=()=>{setOpen(false);setDetails(true);};
 const trigger=<OptionalTrigger ref={triggerRef} present={present} disabled={disabled} loading={params.has('loading')}
  onPointerDown={()=>setPointers(old=>old+1)} onKeyDown={()=>setKeys(old=>old+1)}
  onClick={event=>{setClicks(old=>old+1);if(params.has('prevented'))event.preventDefault();}}>打开契约浮层</OptionalTrigger>;
 const popover=mounted&&<Popover title="契约浮层" description="用于验证公共字段和浮层的实际组合。" open={open} onOpenChange={next=>{setRequests(old=>[...old,next]);if(next?!rejectOpen:!rejectClose)setOpen(next);}} trigger={trigger}>
  {empty?<Text>只有说明文字，没有业务交互控件。</Text>:<Stack gap={4}>
   {params.get('focus')==='hiddenAutofocus'&&<div hidden><TextField label="隐藏自动聚焦字段" autoFocus/></div>}
   {params.get('focus')==='inertAutofocus'&&<div inert><TextField label="不可交互自动聚焦字段" autoFocus/></div>}
   {params.get('focus')==='disabledAutofocus'&&<TextField label="禁用自动聚焦字段" disabled autoFocus/>}
   {params.get('focus')?.startsWith('invisible')&&<div style={{visibility:'hidden'}}><TextField label="不可见首个字段" autoFocus={params.get('focus')==='invisibleAutofocus'}/></div>}
   <TextField label="浮层第一个字段" value={text} onChange={event=>setText(event.target.value)}/>
   <TextField label="浮层自动聚焦字段" value={second} onChange={event=>setSecond(event.target.value)} autoFocus={params.has('autofocus')}/>
   <Button onClick={()=>setSiblingActions(old=>old+1)}>浮层同级动作</Button>
   <Checkbox label="连续调整选项" checked={checked} onCheckedChange={next=>setChecked(next===true)}/>
   <SelectField label="浮层选择" value={choice} onValueChange={setChoice} options={[{value:'alpha',label:'Alpha'},{value:'beta',label:'Beta'}]}/>
   {menuMounted&&<DropdownMenu open={params.has('controlledMenu')?menuOpen:undefined} onOpenChange={next=>{setMenuRequests(old=>[...old,next]);if(next||!params.has('rejectMenu'))setMenuOpen(next);}} trigger={<Button>浮层操作菜单</Button>} items={[{id:'action',label:'执行浮层菜单操作',onSelect:()=>setMenuActions(old=>old+1)},{id:'disabled',label:'禁用浮层菜单操作',disabled:true,onSelect:()=>setMenuActions(old=>old+1)}]}/>}
   <ContextMenu label="浮层右键菜单" trigger={<Button>浮层右键区域</Button>} items={[{id:'context-action',label:'执行浮层右键操作',onSelect:()=>setMenuActions(old=>old+1)}]}/>
   <NumberField label="浮层精确数值" value={number} onValueChange={setNumber} min={-1} max={1} step={0.1}/>
   <Slider label="浮层滑块" value={range} onValueChange={setRange} onValueCommit={next=>setCommits(old=>[...old,next])} min={-1} max={1} step={0.1}/>
   <Checkbox label="拒绝关闭浮层" checked={rejectClose} onCheckedChange={next=>setRejectClose(next===true)}/>
   <Inline wrap><Button onClick={closeForDetails}>打开新详情弹窗</Button><Button onClick={()=>setDisabled(true)}>禁用浮层触发器</Button><Button onClick={()=>setPresent(false)}>移除浮层触发器</Button><Button onClick={()=>{setMounted(false);setOpen(false);}}>卸载浮层</Button></Inline>
   {params.has('long')&&Array.from({length:24},(_,index)=><Text key={index}>第 {index+1} 段：较长的中文说明允许换行，并在可用高度不足时通过浮层内部滚动完整阅读，不遮挡最后的业务操作。</Text>)}
   <Button onClick={()=>setLastActions(old=>old+1)}>末尾操作</Button>
  </Stack>}
 </Popover>;
 const edge=params.get('edge'),position:CSSProperties=edge?{position:'fixed',zIndex:2,[edge.includes('right')?'right':'left']:3,[edge.includes('bottom')?'bottom':'top']:3}:{};
 const anchor=<div data-testid="popover-anchor" style={{maxWidth:params.has('narrow')?240:640,...position}}>{popover}</div>;
 const scrollAnchor=params.has('scroll')?<div data-testid="popover-scroll-host" style={{width:260,height:180,overflow:'auto'}}><div style={{height:240}}/><div style={{padding:12}}>{anchor}</div><div style={{height:240}}/></div>:anchor;
 return <Page><Panel title="Popover 契约"><Stack gap={5}>
  <div style={{position:'fixed',left:12,top:12,zIndex:1}}><Button onClick={()=>setBackground(old=>old+1)}>页面背景动作</Button></div>
  {inDialog?<Button onClick={()=>setParent(true)}>打开父级弹窗</Button>:scrollAnchor}
  <TextField label="页面外部字段" value={outside} onChange={event=>setOutside(event.target.value)}/>
  <Inline wrap>
   <Button onClick={()=>triggerRef.current?.focus()}>通过 ref 聚焦浮层触发器</Button>
   <Button onClick={()=>{setRejectOpen(false);setRejectClose(false);}}>接受浮层请求</Button>
   <Button onClick={()=>setOpen(true)}>外部打开浮层</Button><Button onClick={()=>setOpen(false)}>外部关闭浮层</Button>
   <Button onClick={()=>{setPresent(true);setDisabled(false);}}>恢复浮层触发器</Button>
   <Button onClick={()=>{setOpen(false);setMounted(true);}}>重新挂载浮层</Button>
   <Button onClick={()=>{setOpen(false);setMounted(false);}}>外部卸载浮层</Button>
   <Button onClick={()=>setMenuOpen(false)}>外部关闭子菜单</Button><Button onClick={()=>{setMenuMounted(false);setMenuOpen(false);}}>外部卸载子菜单</Button><Button onClick={()=>{setMenuMounted(true);setMenuOpen(false);}}>恢复子菜单</Button>
  </Inline>
  <output aria-label="浮层开关请求">{JSON.stringify(requests)}</output><output aria-label="浮层触发点击次数">{clicks}</output><output aria-label="浮层触发指针次数">{pointers}</output><output aria-label="浮层触发按键次数">{keys}</output>
  <output aria-label="页面背景动作次数">{background}</output><output aria-label="浮层选择值">{choice}</output><output aria-label="浮层菜单动作次数">{menuActions}</output><output aria-label="浮层末尾动作次数">{lastActions}</output>
  <output aria-label="浮层数值">{String(number)}</output><output aria-label="浮层滑块完成">{JSON.stringify(commits)}</output>
  <output aria-label="子菜单开关请求">{JSON.stringify(menuRequests)}</output>
  <output aria-label="浮层同级动作次数">{siblingActions}</output>
 </Stack></Panel>
 <Dialog open={parent} onOpenChange={setParent} title="父级弹窗" description="包含公共 Popover 的真实模态父层。"><Stack gap={4}><TextField label="父级字段"/>{inDialog&&anchor}<Button onClick={()=>setParent(false)}>关闭父级弹窗</Button></Stack></Dialog>
 <Dialog open={details} onOpenChange={setDetails} title="新详情弹窗" description="新弹窗应持有自己的焦点。"><TextField label="详情焦点字段" autoFocus/></Dialog>
 </Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><PopoverContract/></ThemeProvider></StrictMode>);
