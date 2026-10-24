import React,{useEffect,useRef,useState} from 'react';
import {Accordion,ActionButton,Button,Checkbox,CodeBlock,Collapsible,Combobox,Inline,NumberField,Panel,Stack,Text,TextField} from '@mono-ui/core';

const options=[
 {value:'compact',label:'简洁说明'},
 {value:'complete',label:'包含完整参数与较长中文说明的本地配置'},
 {value:'english',label:'LocalConfigurationWithLongEnglishWordsAndNoExternalOperations'},
 {value:'unavailable',label:'暂不可用的配置',disabled:true},
];

/** Accepted values live with ComponentsPage, above category and content unmounts. */
export function useFoldingExamples(){
 const [open,setOpen]=useState(true),[reject,setReject]=useState(false),[disabled,setDisabled]=useState(false);
 const [title,setTitle]=useState('本地折叠示例'),[include,setInclude]=useState(true),[copies,setCopies]=useState<number|null>(3),[configuration,setConfiguration]=useState<string|null>('compact');
 const [request,setRequest]=useState('尚未请求。'),[result,setResult]=useState('尚未提交。'),[submits,setSubmits]=useState(0);
 const [group,setGroup]=useState<string|null>('submission');
 return {open,setOpen,reject,setReject,disabled,setDisabled,title,setTitle,include,setInclude,copies,setCopies,configuration,setConfiguration,request,setRequest,result,setResult,submits,setSubmits,group,setGroup};
}
type FoldingState=ReturnType<typeof useFoldingExamples>;

export function FoldingExamples({state}:{state:FoldingState}){
 const form=useRef<HTMLFormElement>(null),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const [scheduled,setScheduled]=useState(false);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 const close=()=>{clearTimeout(timer.current);setScheduled(false);state.setOpen(false);};
 const requestOpen=(next:boolean)=>{
  state.setRequest(`${state.reject?'已拒绝':'已接受'}：${next?'展开':'收起'}`);
  if(!state.reject){clearTimeout(timer.current);setScheduled(false);state.setOpen(next);}
 };
 return <Stack gap={5}>
  <div data-testid="folding-examples"><Panel title="高级选项" description="Collapsible 受控展开；已接受值由实验室会话持有。关闭时卸载字段，原生 FormData 与 required 只包含当前挂载的字段。"><Stack gap={5}>
   <Inline gap={3} wrap>
    <Button onClick={()=>state.setOpen(true)}>外部展开高级选项</Button>
    <Button onClick={close}>外部收起高级选项</Button>
    <Button onClick={()=>{
     clearTimeout(timer.current);setScheduled(true);timer.current=setTimeout(()=>{timer.current=undefined;setScheduled(false);state.setOpen(false);},1000);
    }}>1 秒后程序收起高级选项</Button>
   </Inline>
   <Inline gap={4} wrap>
    <Checkbox label="拒绝高级选项切换请求" checked={state.reject} onCheckedChange={value=>state.setReject(value===true)}/>
    <Checkbox label="禁用高级选项触发器" checked={state.disabled} onCheckedChange={value=>state.setDisabled(value===true)}/>
   </Inline>
   <Text size="small" tone="secondary">最近请求：<output aria-label="高级选项切换请求">{state.request}</output>{scheduled?' · 已安排程序收起，可立即在份数中输入未提交草稿。':''}</Text>
   <form ref={form} aria-label="高级选项示例表单" onSubmit={event=>{
    event.preventDefault();state.setResult(JSON.stringify([...new FormData(event.currentTarget)]));state.setSubmits(count=>count+1);
   }}><Stack gap={4}>
    <TextField label="基础标题" name="title" value={state.title} onChange={event=>state.setTitle(event.target.value)} required/>
    <Collapsible title="高级参数：包含项目说明、份数与本地配置选择" description="折叠只控制显示与卸载，不会替应用保存高级参数。" open={state.open} onOpenChange={requestOpen} disabled={state.disabled}>
     <Stack gap={4}>
      <Checkbox label="包含项目说明" name="includeDescription" value="yes" checked={state.include} onCheckedChange={value=>state.setInclude(value===true)}/>
      <div className="lab-field-states">
       <NumberField label="高级份数" name="copies" value={state.copies} onValueChange={state.setCopies} min={1} max={20} showStepper required description="合法失焦或 Enter 会提交；程序卸载前未提交的局部草稿丢弃。"/>
       <Combobox label="高级配置" name="configuration" value={state.configuration} onValueChange={state.setConfiguration} options={options} required description="明确清除后，展开时必填阻止提交；关闭后该字段不参与原生校验。"/>
      </div>
     </Stack>
    </Collapsible>
    <Inline gap={3} wrap>
     <ActionButton action="confirm" type="submit" label="提交高级选项示例"/>
     <Button onClick={()=>form.current?.requestSubmit()}>通过 requestSubmit 提交高级表单</Button>
    </Inline>
    <Text size="small">提交次数：<output aria-label="高级表单提交次数">{state.submits}</output></Text>
    <Text as="div" size="mono"><output aria-label="高级表单 FormData">{state.result}</output></Text>
   </Stack></form>
   <Text as="div" size="small" tone="secondary">父级已接受值：<output aria-label="高级参数已接受值">{JSON.stringify({includeDescription:state.include,copies:state.copies,configuration:state.configuration})}</output></Text>
   <Text size="small" tone="secondary">点击其他控件产生的合法失焦仍会提交份数；直接程序收起先卸载草稿，再处理内容内焦点。重新展开恢复已接受值，查询与未提交草稿不会保留。外部已获焦点时不抢回；禁用触发器时回退到可程序聚焦的局部分组。若业务要求始终提交高级参数，应基于自己持有的值构造 payload。</Text>
   <div className="lab-code-example"><Collapsible keepMounted title={"查看 Collapsible 表单调用方式"}><CodeBlock>{`const [open, setOpen] = useState(true);
const [copies, setCopies] = useState<number | null>(3);
<form onSubmit={event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
}}>
  <Collapsible title="高级选项" open={open} onOpenChange={setOpen}>
    <NumberField label="份数" name="copies" required
      value={copies} onValueChange={setCopies} />
  </Collapsible>
  <ActionButton action="confirm" type="submit" />
</form>
// 关闭时卸载：字段不在 FormData，也不参加 required。
// 已接受值由父级保留；未提交草稿与候选查询不由折叠缓存。
// 此能力随 0.3.0 交付，旧 0.2.0 不包含。`}</CodeBlock></Collapsible></div>
  </Stack></Panel></div>
  <div id="lab-example-accordion" tabIndex={-1} role="region" aria-label="Accordion 分组示例定位" data-testid="accordion-examples"><Panel title="分组说明" description="Accordion 只允许一项展开，也允许全部收起。方向键、Home 与 End 只移动标题焦点；Enter 或 Space 请求切换。"><Stack gap={4}>
   <Accordion value={state.group} onValueChange={state.setGroup} headingLevel={3} items={[
    {id:'submission',title:'参数提交规则：区分父级已接受值、未提交草稿与当前参与表单的字段',content:<Stack gap={3}><Text>基础标题始终参与表单；高级参数仅在展开时挂载。父级继续持有已接受值，关闭区域不会偷偷添加隐藏字段。</Text><Text size="small" tone="secondary">原生校验通过后，提交按钮和 requestSubmit 都读取真实 FormData。需要完整高级参数时由应用构造业务 payload。</Text></Stack>},
    {id:'loading',title:'加载状态规则',content:<Stack gap={3}><Text>Skeleton 只呈现占位。示例负责等待、成功、空结果、失败与按当前条件重试，离开分类就作废旧任务。</Text><Text size="small" tone="secondary">LongEnglishContentWithoutBreaksMustWrapWithinTheAvailableWidthAndNeverCreateHorizontalOverflow.</Text></Stack>},
    {id:'boundary',title:'使用边界（暂不可用）',disabled:true,content:<Text>此禁用项用于演示跳过标题；不包含真实项目任务。</Text>},
   ]}/>
   <Text size="small" tone="secondary">当前展开 ID：<output aria-label="分组说明当前 ID">{state.group??'null（全部收起）'}</output>。标题使用 h3，禁用项阻止新切换；父级仍可更新受控状态。</Text>
   <div className="lab-code-example"><Collapsible keepMounted title={"查看 Accordion 调用方式"}><CodeBlock>{`<Accordion value={expandedId} onValueChange={setExpandedId}
  headingLevel={3} items={[
    {id: 'submission', title: '参数提交规则', content: <Text>说明</Text>},
    {id: 'loading', title: '加载状态规则', content: <Text>说明</Text>},
    {id: 'boundary', title: '使用边界', disabled: true, content: <Text>说明</Text>},
  ]} />
// string | null：单开，null 表示全部收起；关闭时卸载内容。
// ID 稳定唯一，方向导航不改变展开项。`}</CodeBlock></Collapsible></div>
  </Stack></Panel></div>
 </Stack>;
}
