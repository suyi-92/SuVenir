/** Maintained real React/Radix fixture, served through Vite /@fs only. */
import React,{StrictMode,useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ActionButton,Button,Combobox,ConfirmDialog,ContextMenu,Dialog,DropdownMenu,Inline,Page,Panel,Popover,SelectField,Stack,Text,TextField,ThemeProvider,ToastProvider,useToast,type ConfirmDialogProps} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const params=new URLSearchParams(location.search);
declare global {interface Window {confirmFixture:{close:()=>void;target:()=>void;unmount:()=>void;finish:()=>void;rerender:()=>void}}}
function ConfirmContract(){
 const {toast}=useToast();
 const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[target,setTarget]=useState('甲');
 const [reject,setReject]=useState(params.has('reject')),[requests,setRequests]=useState(0),[actions,setActions]=useState(0),[background,setBackground]=useState(0),[settled,setSettled]=useState('');
 const [parent,setParent]=useState(false),[entry,setEntry]=useState(true),[mounted,setMounted]=useState(true),[value,setValue]=useState('alpha'),[combo,setCombo]=useState<string|null>('alpha'),[popover,setPopover]=useState(false),[render,setRender]=useState(0);
 const run=useRef(0),currentTarget=useRef(target),timers=useRef(new Set<ReturnType<typeof setTimeout>>());currentTarget.current=target;
 const close=()=>{run.current++;setBusy(false);setError('');setOpen(false);};
 const start=()=>{run.current++;setBusy(params.has('initialBusy'));setError('');setOpen(true);};
 const confirm=()=>{
  if(busy)return;
  setActions(count=>count+1);
  if(params.has('manual'))return;
  if(params.has('remove')){setEntry(false);setParent(false);close();return;}
  setBusy(true);setError('');const token=++run.current,identity=target;
  const timer=setTimeout(()=>{timers.current.delete(timer);if(token!==run.current||identity!==currentTarget.current)return;setBusy(false);setSettled(identity);if(params.has('success'))close();else setError(`目标${identity}处理失败，请重试。`);},800);
  timers.current.add(timer);
 };
 useEffect(()=>()=>{run.current++;timers.current.forEach(clearTimeout);timers.current.clear();},[]);
 useEffect(()=>{window.confirmFixture={close,target:()=>{run.current++;setBusy(false);setError('');setTarget(value=>value==='甲'?'乙':'甲');setOpen(true);},unmount:()=>{run.current++;setMounted(false);},finish:()=>{run.current++;setBusy(false);},rerender:()=>setRender(value=>value+1)};});
 const menus=(inside=false)=><Inline wrap>
  <DropdownMenu trigger={<Button>{inside?'侧栏更多':'更多确认入口'}</Button>} items={[{id:'confirm',label:'菜单请求确认',onSelect:start}]}/>
  <ContextMenu label={inside?'侧栏右键':'确认右键'} trigger={<div tabIndex={0} aria-label={inside?'侧栏右键区域':'确认右键区域'}>右键确认入口</div>} items={[{id:'confirm',label:'右键请求确认',onSelect:start}]}/>
 </Inline>;
 const props:ConfirmDialogProps={open,onOpenChange:next=>{setRequests(count=>count+1);if(!reject){if(next)start();else close();}},title:`处理目标${target}？`,description:params.has('long')?'确认处理这条很长很长的中文示例记录，此操作只演示提示以及LongUnbrokenEnglishTextWithoutSpacesThatMustRemainWithinTheDialogAtNarrowWidths。':'确认只提出请求，实际结果由调用方决定。',intent:params.has('delete')?'delete':'confirm',confirmLabel:'执行确认',busy,error,onConfirm:confirm,draggable:params.has('fixed')?false:undefined};
 return <Page><Panel title="确认框契约"><Stack gap={4}>
  {entry&&<Button onClick={start}>打开确认框</Button>}{entry&&menus()}
  <Inline wrap><Button onClick={()=>setParent(true)}>打开详情侧栏</Button><Button onClick={()=>setBackground(count=>count+1)}>背景计数操作</Button><Button onClick={()=>setReject(value=>!value)}>切换受控拒绝</Button><Button onClick={()=>toast('确认前已有通知')}>发送已有通知</Button></Inline>
  <output aria-label="确认请求次数">{requests}</output><output aria-label="确认动作次数">{actions}</output><output aria-label="背景动作次数">{background}</output><output aria-label="完成目标">{settled}</output><output aria-label="渲染次数">{render}</output>
  <Dialog open={parent} onOpenChange={setParent} title="确认父侧栏" placement="side" footer={<ActionButton action="cancel" label="关闭侧栏" onClick={()=>setParent(false)}/>}><Stack gap={4}><TextField label="侧栏字段" autoFocus/>{entry&&<Button onClick={start}>侧栏删除入口</Button>}{entry&&menus(true)}</Stack></Dialog>
  {mounted&&<ConfirmDialog {...props}><Stack gap={4}><Text>目标：{target}</Text>{params.has('controls')&&<>
   <SelectField label="确认内选择" value={value} onValueChange={setValue} options={[{value:'alpha',label:'选项甲'},{value:'beta',label:'选项乙'}]}/><TextField label="确认内后继字段"/>
   <Combobox label="确认内搜索" value={combo} onValueChange={setCombo} options={[{value:'alpha',label:'候选甲'},{value:'beta',label:'候选乙'}]}/>
   <Popover open={popover} onOpenChange={setPopover} title="确认内浮层" trigger={<Button>打开确认内浮层</Button>}><TextField label="确认浮层字段"/></Popover>
  </>}</Stack></ConfirmDialog>}
 </Stack></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><ToastProvider duration={1000}><ConfirmContract/></ToastProvider></ThemeProvider></StrictMode>);
