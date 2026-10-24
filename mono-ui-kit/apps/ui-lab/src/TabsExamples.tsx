import React,{useEffect,useRef,useState} from 'react';
import {Collapsible,ActionButton,Button,Checkbox,CodeBlock,Combobox,Inline,NumberField,Panel,Stack,Tabs,Text,TextField} from '@mono-ui/core';

const configurations=[
 {value:'compact',label:'简洁配置'},
 {value:'complete',label:'包含详细中文说明的完整配置'},
 {value:'english',label:'LocalConfigurationWithContinuousEnglishWordsForNarrowContainers'},
];

// Accepted values belong to the Lab session; panel drafts and queries do not.
export function useTabsExamples(){
 const [title,setTitle]=useState('内容标签页示例'),[copies,setCopies]=useState<number|null>(3),[configuration,setConfiguration]=useState<string|null>('compact');
 const [reject,setReject]=useState(false),[value,setValue]=useState<string|null>('parameters');
 const [request,setRequest]=useState('尚未请求。'),[result,setResult]=useState('尚未提交。'),[submits,setSubmits]=useState(0);
 return {title,setTitle,copies,setCopies,configuration,setConfiguration,reject,setReject,value,setValue,request,setRequest,result,setResult,submits,setSubmits};
}

export function TabsExamples({state}:{state:ReturnType<typeof useTabsExamples>}){
 const form=useRef<HTMLFormElement>(null),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const [scheduled,setScheduled]=useState(false);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 const external=(value:string|null)=>{clearTimeout(timer.current);setScheduled(false);state.setValue(value);};
 const request=(value:string|null)=>{state.setRequest(`${state.reject?'已拒绝':'已接受'}：${value??'无活动项'}`);if(!state.reject)external(value);};
 const accepted=JSON.stringify({title:state.title,copies:state.copies,configuration:state.configuration});
 return <div data-testid="tabs-examples"><Panel title="内容标签页" description="Tabs 用于同一份参数的编辑、预览与说明。水平手动激活：左右键/Home/End 移动焦点，Enter、Space 或点击请求切换；非活动内容卸载。"><Stack gap={5}>
  <Inline gap={3} wrap>
   <Button onClick={()=>external('parameters')}>外部切换到参数</Button><Button onClick={()=>external('preview')}>外部切换到预览</Button>
   <Button onClick={()=>{clearTimeout(timer.current);setScheduled(true);timer.current=setTimeout(()=>{timer.current=undefined;setScheduled(false);state.setValue('preview');},1000);}}>1 秒后程序切换到预览</Button>
  </Inline>
  <Checkbox label="拒绝内容标签页切换请求" checked={state.reject} onCheckedChange={value=>state.setReject(value===true)}/>
  <Text size="small" tone="secondary">最近请求：<output aria-label="内容标签页最近请求">{state.request}</output>{scheduled?' · 已安排程序切换，可输入未提交的份数草稿。':''}</Text>
  <form ref={form} aria-label="内容标签页示例表单" onSubmit={event=>{event.preventDefault();state.setResult(JSON.stringify([...new FormData(event.currentTarget)]));state.setSubmits(count=>count+1);}}><Stack gap={4}>
   <Tabs label="内容标签页" value={state.value} onValueChange={request} items={[
    {value:'parameters',label:'参数',content:<Stack gap={4}>
     <TextField label="标签页标题" name="title" value={state.title} onChange={event=>state.setTitle(event.target.value)} required/>
     <div className="lab-field-states"><NumberField label="标签页份数" name="copies" value={state.copies} onValueChange={state.setCopies} min={1} max={20} required showStepper description="点击标签自然失焦时提交；程序切换先卸载未提交草稿。"/>
      <Combobox label="标签页配置" name="configuration" value={state.configuration} onValueChange={state.setConfiguration} options={configurations} required description="查询与候选 Portal 随参数面板卸载。"/></div>
    </Stack>},
    {value:'preview',label:'预览',content:<Stack gap={3}><Text size="label">{state.title||'未填写标题'}</Text><Text>份数：{state.copies??'未设置'} · 配置：{configurations.find(option=>option.value===state.configuration)?.label??'未选择'}</Text><Text size="small" tone="secondary">这里只读取父级已接受值。预览不复制隐藏字段，原生提交不包含已卸载参数。</Text></Stack>},
    {value:'instructions',label:'说明',content:<Stack gap={3}><Text>参数、预览和说明共享一份实验室状态；标签焦点与活动内容分别由手动激活规则和父级 value 决定。</Text><Text size="small" tone="secondary">切分类保留已接受值；离开实验室重置。需要跨面板完整提交时，由应用根据已接受值构造业务 payload。</Text><Text size="small">LongEnglishContentWithoutBreaksRemainsWithinTheAvailablePanelWidthAndDoesNotCreatePageOverflow.</Text></Stack>},
    {value:'locked',label:'暂不可用',disabled:true,content:<Text>禁用入口不接受用户激活。</Text>},
   ]}/>
   <Inline gap={3} wrap><ActionButton action="confirm" type="submit" label="提交当前标签页面板"/><Button onClick={()=>form.current?.requestSubmit()}>通过 requestSubmit 提交标签页</Button></Inline>
  </Stack></form>
  <Text size="small">提交次数：<output aria-label="标签页表单提交次数">{state.submits}</output></Text>
  <Text as="div" size="mono"><output aria-label="标签页 FormData">{state.result}</output></Text>
  <Text as="div" size="small" tone="secondary">父级已接受值：<output aria-label="标签页已接受值">{accepted}</output></Text>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看 Tabs 调用方式"}><CodeBlock>{`<Tabs label="内容标签页" value={panel} onValueChange={setPanel}
  items={[
    {value:'parameters', label:'参数', content:<ParameterFields />},
    {value:'preview', label:'预览', content:<Preview values={values} />},
    {value:'instructions', label:'说明', content:<Text>使用说明</Text>},
  ]} />
// 手动激活；非活动内容卸载，已接受值由调用方保留。
// Tabs 与导航/筛选用途的 TabBar 分别使用。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
