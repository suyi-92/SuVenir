import React,{StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Inline,Notice,Page,Panel,Progress,Stack,Text,TextField,ThemeProvider} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

function PageFill(){
 const [height,setHeight]=useState(500),[long,setLong]=useState(false);
 return <><Inline><Button onClick={()=>setHeight(780)}>增高页面容器</Button><Button onClick={()=>setLong(true)}>显示长页面内容</Button></Inline>
 <div data-testid="page-fill-host" style={{height}}><Page fill><section data-testid="page-fill-content" style={{flex:1,minWidth:0}}>{long?Array.from({length:90},(_,i)=><Text as="p" key={i}>完整内容第 {i+1} 行</Text>):<Text>短页面内容</Text>}</section></Page></div>
 <div data-testid="page-default-host" style={{height:500}}><Page><Text>默认自然高度</Text></Page></div></>;
}
function PanelFill(){
 const [long,setLong]=useState(false);
 return <Page><style>{`.panel-fill-grid,.panel-default-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:stretch;gap:20px}.panel-fill-shell{display:grid;min-width:0}.panel-default-grid{margin-top:24px}@media(max-width:760px){.panel-fill-grid{grid-template-columns:1fr}}`}</style><Stack gap={4}>
  <Inline><Button onClick={()=>setLong(value=>!value)}>切换长内容</Button><Text>同一 Grid 的卡片与底部操作对齐</Text></Inline>
  <div className="panel-fill-grid" data-testid="fill-grid">
   <Panel fill title="转换配置" footer={<Button>开始转换</Button>}><Stack gap={4}>
    <TextField label="源工程" defaultValue={'D:\\cases\\antenna.aedt'}/>
    <TextField label="输出位置" defaultValue={'D:\\out\\antenna-new'}/>
    <TextField label="材料库" defaultValue={'D:\\materials'}/>
   </Stack></Panel>
   <section className="panel-fill-shell" aria-label="转换进度容器"><Panel fill title="转换进度" footer={<Button>查看产物</Button>}><Stack gap={4}>
    <Progress label="阶段进度" value={0}/><Notice announce={false}>确认配置后开始转换。</Notice>
    {long&&<div data-testid="extended-copy"><Notice announce={false} tone="danger"><Stack gap={4}>{Array.from({length:18},(_,index)=><Text as="p" key={index}>第 {index+1} 项实际检查说明：长内容完整显示，自然增高，不在卡片内裁切。</Text>)}<Text as="p">全部说明已完整显示。</Text></Stack></Notice></div>}
   </Stack></Panel></section>
  </div>
  <div className="panel-default-grid" data-testid="default-grid">
   <Panel title="默认短卡片" footer={<Button>默认操作</Button>}><Text>未传 fill，保持原有排版。</Text></Panel>
   <Panel fill={false} title="显式关闭填充" footer={<Button>保持默认</Button>}><Stack gap={4}>{Array.from({length:5},(_,index)=><Text as="p" key={index}>默认正文第 {index+1} 行。</Text>)}</Stack></Panel>
  </div>
 </Stack></Page>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider>{new URLSearchParams(location.search).has('pagefill')?<PageFill/>:<PanelFill/>}</ThemeProvider></StrictMode>);
