import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Icon,IconButton,Inline,Notice,Page,Panel,Stack,ThemeProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

function NoticeAlignment(){
 const [requests,setRequests]=useState(0);
 const dismiss=()=>setRequests(value=>value+1);
 return <Page><div style={{maxWidth:720}}><Stack gap={6}>
  <Panel title="Notice · 上下居中"><Stack gap={4}>
   <div data-testid="single"><Notice tone="info" onDismiss={dismiss} dismissLabel="关闭单行提示">请选择源工程后开始转换。</Notice></div>
   <div data-testid="multiline" style={{maxWidth:390}}><Notice tone="warning" onDismiss={dismiss} dismissLabel="关闭多行提示">当前工程的输出目录包含已有文件，请检查输出位置与覆盖选项，确认后再开始转换。</Notice></div>
   <div data-testid="titled" style={{maxWidth:480}}><Notice tone="danger" title="转换未完成" onDismiss={dismiss} dismissLabel="关闭标题提示">当前任务遇到可恢复错误，请查看任务日志中的具体原因，修正输入后重新开始。</Notice></div>
   <div data-testid="persistent"><Notice tone="positive">工程检查通过，可开始转换。</Notice></div>
   <output aria-label="关闭请求次数">{requests}</output>
  </Stack></Panel>
  <Panel title="Settings · 共享齿轮图标"><Stack gap={4}>
   <Inline gap={6}>{([14,16,18,20,24,32] as const).map(size=><div key={size} data-icon-size={size}><Stack gap={2} align="center"><Icon name="settings" size={size}/><span>{size}px</span></Stack></div>)}</Inline>
   <Inline gap={3}><IconButton icon="settings" label="页面设置" size="sm"/><IconButton icon="settings" label="应用设置"/></Inline>
  </Stack></Panel>
 </Stack></div></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><NoticeAlignment/></ThemeProvider></StrictMode>);
