import React,{useState} from 'react';
import {Collapsible,ActionButton,Button,Checkbox,CodeBlock,Combobox,Dialog,Divider,Inline,NumberField,Panel,Stack,Text,TextField,type ComboboxOption} from '@mono-ui/core';

const initialProject='project-ui';
const sampleOptions:readonly ComboboxOption[]=[
 {value:initialProject,label:'界面组件工作区'},
 {value:'project-notes',label:'项目笔记'},
 {value:'project-guide',label:'中文帮助中心'},
 {value:'project-report-a',label:'研究报告'},
 {value:'project-report-b',label:'研究报告'},
 {value:'project-api',label:'API 工具台'},
 {value:'project-locked',label:'暂不可用的归档项目',disabled:true},
 {value:'project-library',label:'共享资料库'},
 {value:'project-experiment',label:'数值实验记录'},
 {value:'project-planning',label:'工作区计划'},
 {value:'project-assets',label:'图标与资源整理'},
 {value:'project-long',label:'用于检查长中文名称与窄窗口候选列表换行的共享组件工程以及连续英文 LongProjectNameWithoutBreaksAndMoreText'},
 {value:'project-desktop',label:'桌面应用样板'},
 {value:'project-review',label:'交互复核清单'},
 {value:'project-theme',label:'明暗主题对照'},
 {value:'project-release',label:'版本发布记录'},
];
type Submission={id:string;label:string;copies:string;data:string;count:number};

// Only accepted sample values live across categories. Query and open layers stay
// inside the mounted shared control / example; this never writes application data.
export function useComboboxExamples(){
 const [value,setValue]=useState<string|null>(initialProject),[copies,setCopies]=useState<number|null>(3);
 const [reject,setReject]=useState(false),[disabled,setDisabled]=useState(false);
 const [removed,setRemoved]=useState<string|null>(null),[relabelled,setRelabelled]=useState<string|null>(null);
 const [request,setRequest]=useState('尚未请求');
 const [pageResult,setPageResult]=useState<Submission|null>(null),[dialogResult,setDialogResult]=useState<Submission|null>(null);
 return {value,setValue,copies,setCopies,reject,setReject,disabled,setDisabled,removed,setRemoved,relabelled,setRelabelled,request,setRequest,pageResult,setPageResult,dialogResult,setDialogResult};
}
type ExampleState=ReturnType<typeof useComboboxExamples>;

function ProjectForm({state,options,dialog=false}:{state:ExampleState;options:readonly ComboboxOption[];dialog?:boolean}){
 const {value,setValue,copies,setCopies,reject,disabled,setRequest}=state;
 const result=dialog?state.dialogResult:state.pageResult,setResult=dialog?state.setDialogResult:state.setPageResult;
 const prefix=dialog?'弹窗项目':'本地项目';
 const requestValue=(next:string|null)=>{setRequest(`${reject?'已拒绝':'已接受'}：${next===null?'null（清除选择）':next}`);if(!reject)setValue(next);};
 return <form aria-label={`${prefix}选择表单`} onSubmit={event=>{
  event.preventDefault();const data=new FormData(event.currentTarget),id=String(data.get('projectId')??'');
  setResult({id,label:options.find(option=>option.value===id)?.label??'未选择',copies:String(data.get('copies')??''),data:JSON.stringify([...data]),count:(result?.count??0)+1});
 }}><Stack gap={4}>
  <div className="lab-field-states">
   <Combobox label={prefix} value={value} onValueChange={requestValue} options={options} name="projectId" required disabled={disabled} placeholder="输入中文或 API 搜索项目" description="打开时展示全部候选，输入后过滤；高亮和查询不会更改已提交的 ID。"/>
   <NumberField label={`${prefix}份数`} value={copies} onValueChange={setCopies} min={1} max={20} step={1} showStepper name="copies" required disabled={disabled} description="份数由此表单持有；失焦或 Enter 后提交数值。"/>
  </div>
  {dialog&&<TextField label="弹窗原生输入" placeholder="候选打开时可直接点击并继续输入"/>}
  <Inline gap={3} wrap><ActionButton action="confirm" type="submit" label={dialog?'提交弹窗项目选择':'提交本地项目选择'} disabled={disabled}/><Button type="reset" disabled={disabled}>{dialog?'重置弹窗表单':'重置本地表单'}</Button></Inline>
  <Text size="small" tone="secondary">提交次数：<output aria-label={`${prefix}提交次数`}>{result?.count??0}</output></Text>
  <Text as="div" size="small"><output aria-label={`${prefix}提交结果`}>{result?`ID：${result.id||'未选择'} · 标签：${result.label} · 份数：${result.copies}`:'尚未提交。结果只读取表单的已提交 ID 和份数。'}</output></Text>
  {result&&<Text as="div" size="mono"><output aria-label={`${prefix}FormData`}>{result.data}</output></Text>}
 </Stack></form>;
}

export function ComboboxExamples({state}:{state:ExampleState}){
 const [dialogOpen,setDialogOpen]=useState(false);
 const {value,setValue,copies,setCopies,reject,setReject,disabled,setDisabled,removed,setRemoved,relabelled,setRelabelled,request}=state;
 const options=sampleOptions.filter(option=>option.value!==removed).map(option=>option.value===relabelled?{...option,label:`${option.label}（标签已更新）`}:option);
 const current=options.find(option=>option.value===value);
 return <div data-testid="combobox-examples"><Panel title="本地项目选择 / Combobox 表单" description="16 个本地中文候选，包含同名不同 ID、禁用项和长名称。组件能力随本轮 0.3.0 交付，旧 0.2.0 不包含；此处只作表单组合，不执行真实任务。"><Stack gap={5}>
  <ProjectForm state={state} options={options}/>
  <Text size="small" tone="secondary">已接受的选择：<output aria-label="项目受控 ID">{value??'null'}</output> · <output aria-label="项目受控标签">{current?.label??(value===null?'未选择':'当前选项不可用')}</output> · 份数：{copies===null?'未设置':copies}</Text>
  <Inline gap={4} wrap><Checkbox label="拒绝项目选择请求" checked={reject} onCheckedChange={next=>setReject(next===true)}/><Checkbox label="禁用项目选择组合" checked={disabled} onCheckedChange={next=>setDisabled(next===true)}/></Inline>
  <Inline gap={3} wrap>
   <Button onClick={()=>{setValue(initialProject);setCopies(3);setRemoved(null);setRelabelled(null);}}>外部重置项目选择</Button>
   <Button disabled={!current} onClick={()=>setRemoved(value)}>移除当前候选</Button>
   <Button disabled={!current} onClick={()=>setRelabelled(value)}>替换当前候选标签</Button>
   <Button onClick={()=>{setRemoved(null);setRelabelled(null);}}>恢复全部候选</Button>
  </Inline>
  <Text size="small" tone="secondary">最近选择请求：<output aria-label="项目选择请求">{request}</output>。移除当前候选保留父级 ID，但表单投影为空值，必填校验阻止提交；只有明确清除才请求 null。</Text>
  <Divider/>
  <Inline gap={3} wrap><Button onClick={()=>setDialogOpen(true)}>打开项目选择组合弹窗</Button><Text size="small" tone="secondary">与页面共用受控值和候选；Esc 先取消候选查询，再关闭弹窗并返回入口。</Text></Inline>
  <Dialog open={dialogOpen} onOpenChange={setDialogOpen} title="本地项目选择组合弹窗" description="真实表单组合 Combobox、NumberField、原生输入和 ActionButton；不保存项目或偏好。">
   <ProjectForm state={state} options={options} dialog/>
  </Dialog>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看 Combobox 表单调用方式"}><CodeBlock>{`const [projectId, setProjectId] = useState<string | null>('project-ui');
<form onSubmit={event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  // projectId 仅来自已提交的稳定 ID；输入的 query 不进入 FormData。
}}>
  <Combobox label="本地项目" name="projectId" required
    value={projectId} onValueChange={setProjectId} options={localOptions} />
  <NumberField label="份数" name="copies" required
    value={copies} onValueChange={setCopies} min={1} max={20} />
  <ActionButton action="confirm" type="submit" label="提交选择" />
</form>
// 打开展示完整候选；输入只过滤。清空查询不清除选择，明确清除才请求 null。
// label 可以重复，value 必须唯一；父组件拒绝请求时仍显示、提交原已接受值。
// 当前已选项变为 disabled 仍可显示和提交；被移除后投影为空并参与 required 校验。
// 此能力随 0.3.0 交付，旧 0.2.0 固定归档不包含。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
