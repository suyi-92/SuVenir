import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Checkbox,Dialog,Inline,Page,Panel,ResizablePanels,Stack,Text,TextField,ThemeProvider,type ResizablePanelsProps} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

function PersistentContent(){
 const [count,setCount]=useState(0),[selected,setSelected]=useState(false);
 return <Stack><TextField label="面板内草稿" defaultValue="保留的本地草稿"/>
  <Button onClick={()=>setCount(old=>old+1)}>局部计数 {count}</Button><Checkbox label="保留资源选择" checked={selected} onCheckedChange={setSelected}/>
  <div aria-label="主栏溢出内容" style={{width:1100,height:120}}><Text>局部横向滚动内容，不扩张整页。</Text></div>
 </Stack>;
}
function ResizableReview(){
 const params=new URLSearchParams(location.search),uncontrolled=params.has('uncontrolled'),inDialog=params.has('dialog');
 const invalid=params.get('invalid'),initial=params.has('oversize')?95:40;
 const [value,setValue]=useState(invalid==='nan'?NaN:invalid==='infinity'?Infinity:initial),[defaultSize,setDefaultSize]=useState(initial);
 const [changes,setChanges]=useState<number[]>([]),[commits,setCommits]=useState<number[]>([]),[renderCount,setRenderCount]=useState(0);
 const [disabled,setDisabled]=useState(false),[max,setMax]=useState(invalid==='range'?110:params.has('fixed')?40:80);
 const [narrow,setNarrow]=useState(params.has('narrow')),[hidden,setHidden]=useState(params.has('hidden')),[zero,setZero]=useState(params.has('zero'));
 const [mounted,setMounted]=useState(true),[growing,setGrowing]=useState(false),[open,setOpen]=useState(false),[modeSwitch,setModeSwitch]=useState(false);
 const [openRequests,setOpenRequests]=useState<boolean[]>([]);
 const change=(next:number)=>{
  setChanges(old=>[...old,next]);
  if(params.has('reject')||(params.has('partial')&&next>65))return;
  if(params.has('delayed'))setTimeout(()=>setValue(next),100);else setValue(next);
 };
 const slots={primaryLabel:'资源设置',secondaryLabel:'资源预览',primary:<PersistentContent/>,secondary:<Stack><Text>同一份已接受资源状态的预览</Text>{growing&&<div style={{height:250}}>新增内容仅改变高度</div>}</Stack>,minSize:params.has('fixed')?40:20,maxSize:max,disabled,onSizeChange:change,onSizeCommit:(next:number)=>setCommits(old=>[...old,next])};
 const sizeProps=uncontrolled?{defaultPrimarySize:defaultSize}:modeSwitch?{}:{primarySize:value};
 const mixed=invalid==='mixed'?{defaultPrimarySize:50}:{};
 const control=<div aria-label="双栏容器" hidden={hidden} style={{width:zero?0:narrow?280:680,maxWidth:'100%'}}>
  {mounted&&<ResizablePanels {...({...slots,...sizeProps,...mixed} as ResizablePanelsProps)}/>}
 </div>;
 return <Page><Panel title="ResizablePanels 生命周期"><Stack gap={5}>
  {inDialog?<Button onClick={()=>setOpen(true)}>打开双栏弹窗</Button>:control}
  <Inline wrap>
   <Button onClick={()=>setValue(35)}>外部比例重置</Button>
   <Button onClick={()=>setDisabled(old=>!old)}>切换禁用</Button>
   <Button onClick={()=>setMax(old=>old===80?70:80)}>切换约束</Button>
   <Button onClick={()=>setNarrow(old=>!old)}>切换窄容器</Button>
   <Button onClick={()=>setGrowing(old=>!old)}>只改变内容高度</Button>
   <Button onClick={()=>setHidden(old=>!old)}>切换隐藏</Button>
   <Button onClick={()=>setZero(old=>!old)}>切换零宽</Button>
   <Button onClick={()=>setMounted(old=>!old)}>切换挂载</Button>
   <Button onClick={()=>setDefaultSize(65)}>改变默认比例</Button>
   <Button onClick={()=>setRenderCount(old=>old+1)}>普通重渲染 {renderCount}</Button>
   <Button onClick={()=>setModeSwitch(old=>!old)}>切换尺寸模式</Button>
   <Button>移出焦点</Button>
  </Inline>
  <output aria-label="父级比例">{String(value)}</output><output aria-label="尺寸请求">{JSON.stringify(changes)}</output><output aria-label="尺寸完成">{JSON.stringify(commits)}</output>
  <output aria-label="双栏开关请求">{JSON.stringify(openRequests)}</output>
  {inDialog&&<Dialog title="双栏取消弹窗" description="活动拖动优先消费 Esc，闲置后交给父层。" open={open} onOpenChange={next=>{setOpenRequests(old=>[...old,next]);setOpen(next);}}>{control}</Dialog>}
 </Stack></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><ResizableReview/></ThemeProvider></StrictMode>);
