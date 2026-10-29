import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Notice,Page,Panel,Stack,ThemeProvider,type NoticeTone} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const tones:NoticeTone[]=['neutral','info','positive','warning','danger'];
function NoticeTones(){
 const [requests,setRequests]=useState(0);
 return <Page><Panel title="Notice 语义关闭入口"><Stack gap={4}>
  {tones.map(tone=><Notice key={tone} tone={tone} title={`${tone} · 当前任务提示`} dismissLabel={`关闭${tone}提示`} onDismiss={()=>setRequests(value=>value+1)}>当前工程的提示内容，关闭入口使用同一语义色。</Notice>)}
  <output aria-label="关闭请求次数">{requests}</output>
 </Stack></Panel></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><NoticeTones/></ThemeProvider></StrictMode>);
