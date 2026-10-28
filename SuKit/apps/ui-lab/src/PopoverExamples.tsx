import React,{useState} from 'react';
import {Collapsible,Button,Checkbox,CodeBlock,Dialog,Inline,NumberField,Panel,Popover,SelectField,Slider,Stack,Text,TextField} from '@mono-ui/core';

// Example values belong to the Lab session; open layers belong to their mounted
// category so switching categories always removes temporary interaction state.
export function usePopoverExamples(){
 const [name,setName]=useState('项目列表显示设置'),[details,setDetails]=useState(true);
 const [mode,setMode]=useState('summary'),[value,setValue]=useState<number|null>(0.2),[completed,setCompleted]=useState<number|null>(null);
 const [rejectOpen,setRejectOpen]=useState(false),[rejectClose,setRejectClose]=useState(false);
 const [lastRequest,setLastRequest]=useState('尚未请求');
 return {name,setName,details,setDetails,mode,setMode,value,setValue,completed,setCompleted,rejectOpen,setRejectOpen,rejectClose,setRejectClose,lastRequest,setLastRequest};
}

export function PopoverExamples({state}:{state:ReturnType<typeof usePopoverExamples>}){
 const [open,setOpen]=useState(false),[controlledOpen,setControlledOpen]=useState(false);
 const [dialogOpen,setDialogOpen]=useState(false),[nestedOpen,setNestedOpen]=useState(false);
 const {name,setName,details,setDetails,mode,setMode,value,setValue,completed,setCompleted,rejectOpen,setRejectOpen,rejectClose,setRejectClose,lastRequest,setLastRequest}=state;
 const options=[{value:'summary',label:'摘要'},{value:'complete',label:'完整信息'},{value:'long',label:'包含较长中文说明、额外字段与完整上下文的显示方式'}];
 const requestOpen=(next:boolean)=>{setLastRequest(next?'请求打开':'请求关闭');if(next?!rejectOpen:!rejectClose)setControlledOpen(next);};
 return <div data-testid="popover-examples"><Panel title="Popover / 交互浮层" description="点击打开小型设置面板。可连续编辑，Tab 正常移动；Esc 或关闭按钮返回入口，点击其他控件保留其正常操作。"><Stack gap={5}>
  <Inline gap={3} wrap>
   <Popover open={open} onOpenChange={setOpen} title="显示设置示例" description="设置只属于当前实验室示例。" align="start" trigger={<Button icon="sliders">打开 Popover 示例</Button>}><Stack gap={4}>
    <TextField label="浮层标题" value={name} onChange={event=>setName(event.target.value)}/>
    <Checkbox label="显示说明" checked={details} onCheckedChange={checked=>setDetails(checked===true)}/>
    <SelectField label="显示方式" value={mode} onValueChange={setMode} options={options}/>
    <Text size="small" tone="secondary">长说明会自然换行，面板在窗口边缘避让；内容较多时在面板内部滚动。</Text>
    <Button onClick={()=>setOpen(false)}>完成设置</Button>
   </Stack></Popover>
   <Button onClick={()=>setDialogOpen(true)}>打开 Popover 组合弹窗</Button>
  </Inline>
  <Text size="small" tone="secondary">当前标题：{name} · {details?'显示说明':'隐藏说明'} · {options.find(option=>option.value===mode)?.label}</Text>
  <TextField label="浮层外输入" placeholder="浮层打开时点击这里，继续输入"/>
  <Panel title="受控打开与拒绝" surface="plain"><Stack gap={4}>
   <Inline gap={4} wrap><Checkbox label="拒绝打开请求" checked={rejectOpen} onCheckedChange={checked=>setRejectOpen(checked===true)}/><Checkbox label="拒绝关闭请求" checked={rejectClose} onCheckedChange={checked=>setRejectClose(checked===true)}/></Inline>
   <Inline gap={3} wrap><Popover open={controlledOpen} onOpenChange={requestOpen} title="受控浮层" description="是否接受打开和关闭请求由示例决定。" trigger={<Button>受控 Popover 入口</Button>}><Stack gap={4}>
    <Text>可以用 Esc、右上角关闭或再次点击入口发出关闭请求。</Text>
    <Text size="small" tone="secondary">若拒绝关闭，可取消面板外的“拒绝关闭请求”，或使用“外部关闭浮层”。</Text>
   </Stack></Popover><Button onClick={()=>setControlledOpen(true)}>外部打开浮层</Button><Button onClick={()=>setControlledOpen(false)}>外部关闭浮层</Button></Inline>
   <Text size="small" tone="secondary">最近请求：<output aria-label="Popover 最近请求">{lastRequest}</output> · 当前{controlledOpen?'打开':'关闭'}</Text>
  </Stack></Panel>
  <Dialog open={dialogOpen} onOpenChange={next=>{setDialogOpen(next);if(!next)setNestedOpen(false);}} title="Popover 组合弹窗" description="体验 Dialog 内的 Popover、数值字段和选择框。">
   <Stack gap={5}><TextField label="外层名称" defaultValue="浮层组合示例" autoFocus/>
    <Popover open={nestedOpen} onOpenChange={setNestedOpen} title="数值与选择" description="有数值草稿或活动操作时，第一次 Esc 先取消内部编辑。" align="start" trigger={<Button>打开弹窗内 Popover</Button>}><Stack gap={4}>
     <NumberField label="浮层数值" value={value} onValueChange={setValue} min={-1} max={1} step={0.1} showStepper/>
     <Slider label="浮层滑块" value={value??-1} onValueChange={setValue} onValueCommit={setCompleted} min={-1} max={1} step={0.1} disabled={value===null}/>
     <SelectField label="浮层类型" value={mode} onValueChange={setMode} options={options}/>
     <Checkbox label="包含完整说明" checked={details} onCheckedChange={checked=>setDetails(checked===true)}/>
     <Text size="small">已提交：<output aria-label="浮层已提交值">{value===null?'未设置':value}</output> · 最近滑块完成：<output aria-label="浮层滑块完成值">{completed===null?'尚未完成':completed}</output></Text>
    </Stack></Popover>
    <Text size="small" tone="secondary">先关闭最上层选择框，再关闭 Popover，最后关闭弹窗；非模态浮层不会锁住外层表单。</Text>
   </Stack>
  </Dialog>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看 Popover 调用方式"}><CodeBlock>{`const [open, setOpen] = useState(false);
<Popover open={open} onOpenChange={setOpen} title="显示设置"
  trigger={<Button icon="sliders">显示列</Button>}>
  <Checkbox label="状态" checked={showStatus}
    onCheckedChange={value => setShowStatus(value === true)} />
</Popover>
// 显示值、是否接受请求与保存策略由调用方持有。
// 此能力随 0.3.0 交付，旧 0.2.0 固定归档不包含。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
