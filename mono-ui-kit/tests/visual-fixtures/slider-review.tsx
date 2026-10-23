/** Real controlled Slider fixture; query state belongs to this consumer. */
import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Dialog,Inline,Page,Panel,Slider,Stack,ThemeProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

function SliderReview(){
 const [value,setValue]=useState(0.2),[changes,setChanges]=useState<number[]>([]),[commits,setCommits]=useState<number[]>([]);
 const [disabled,setDisabled]=useState(false),[open,setOpen]=useState(false),[openRequests,setOpenRequests]=useState<boolean[]>([]);
 const params=new URLSearchParams(location.search),reject=params.has('reject'),inDialog=params.has('dialog');
 const control=<Slider label="混合输入滑块" value={value} onValueChange={next=>{setChanges(old=>[...old,next]);if(!reject)setValue(next);}} onValueCommit={next=>setCommits(old=>[...old,next])} min={-1} max={1} step={0.1} disabled={disabled}/>;
 return <Page><Panel title="Slider 混合输入生命周期"><div style={{maxWidth:640}}><Stack gap={5}>
  {inDialog?<Button onClick={()=>setOpen(true)}>打开滑块弹窗</Button>:control}
  <Inline wrap>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setValue(-0.4)}>外部设置为 -0.4</Button>
   <Button onPointerDown={event=>event.preventDefault()} onClick={()=>setDisabled(old=>!old)}>切换禁用</Button>
   <Button>移出焦点</Button>
  </Inline>
  <output aria-label="混合输入受控值">{value}</output><output aria-label="混合输入变化">{JSON.stringify(changes)}</output><output aria-label="混合输入完成">{JSON.stringify(commits)}</output>
  <output aria-label="滑块弹窗开关请求">{JSON.stringify(openRequests)}</output>
  {inDialog&&<Dialog open={open} onOpenChange={next=>{setOpenRequests(old=>[...old,next]);setOpen(next);}} title="滑块取消弹窗" description="第一次 Esc 取消当前滑块操作，闲置后 Esc 关闭弹窗。">{control}</Dialog>}
 </Stack></div></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><SliderReview/></ThemeProvider></StrictMode>);
