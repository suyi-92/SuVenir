import React,{useLayoutEffect,useRef,useState} from 'react';
import {Accordion,ActionButton,Badge,Button,Checkbox,Collapsible,Combobox,DetailList,Divider,Inline,Notice,NumberField,Panel,RadioGroup,SegmentedControl,SelectField,SettingRow,Slider,Stack,Tabs,Text,TextArea,TextField,Toggle,useToast} from '@mono-ui/core';
import './showcase-settings.css';

const presets=[
 {value:'balanced',label:'通用批处理 · 均衡预设'},
 {value:'archive',label:'归档整理 · 保留完整中文说明与元数据'},
 {value:'preview',label:'快速预览 · PreviewOnlyWithoutExternalOperations'},
 {value:'remote',label:'远端执行（未接入）',disabled:true},
];
type Parameters={name:string;description:string;preset:string|null;mode:string;concurrency:number|null;priority:'speed'|'balanced'|'quality';onError:string;prefix:string;format:string;summary:boolean;compression:boolean;retries:number|null};
type Errors=Partial<Record<'name'|'preset'|'concurrency'|'prefix',string>>;
const initial:Parameters={name:'设计资源批处理',description:'整理合成资源，生成可预览的演示输出。',preset:'balanced',mode:'parallel',concurrency:4,priority:'balanced',onError:'continue',prefix:'demo-batch',format:'json',summary:true,compression:false,retries:2};

/** An independent memory-only configuration; never reads or writes real preferences. */
export function ShowcaseSettings(){
 const [values,setValues]=useState<Parameters>(initial),[tab,setTab]=useState<string|null>('basic');
 const [advanced,setAdvanced]=useState(false),[explanation,setExplanation]=useState<string|null>('accepted');
 const [demoOpen,setDemoOpen]=useState(false),[failNext,setFailNext]=useState(false);
 const [errors,setErrors]=useState<Errors>({}),[busy,setBusy]=useState(false),[failure,setFailure]=useState('');
 const [saved,setSaved]=useState<Parameters|null>(null),[completed,setCompleted]=useState<number|null>(null);
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),generation=useRef(0),active=useRef(false),saving=useRef(false),focusFrame=useRef<number|undefined>(undefined);
 const api=useToast(),toastApi=useRef(api),toastIds=useRef(new Set<string>());toastApi.current=api;
 useLayoutEffect(()=>{
  active.current=true;
  return()=>{active.current=false;saving.current=false;generation.current++;clearTimeout(timer.current);if(focusFrame.current!==undefined)cancelAnimationFrame(focusFrame.current);for(const id of toastIds.current)toastApi.current.dismiss(id);toastIds.current.clear();};
 },[]);
 const change=<K extends keyof Parameters>(key:K,value:Parameters[K])=>setValues(previous=>({...previous,[key]:value}));
 const validate=()=>{
  const next:Errors={};
  if(!values.name.trim())next.name='请输入配置名称。';
  if(!values.preset)next.preset='请选择一个有效预设。';
  if(values.concurrency===null)next.concurrency='请设置并发数，空值不会自动保存为 1。';
  if(!values.prefix.trim())next.prefix='请输入输出前缀。';
  setErrors(next);
  const first=Object.keys(next)[0] as keyof Errors|undefined;
  if(first){
   setTab(first==='prefix'?'output':'basic');
   if(focusFrame.current!==undefined)cancelAnimationFrame(focusFrame.current);
   focusFrame.current=requestAnimationFrame(()=>document.getElementById(`showcase-parameter-${first}`)?.focus());
  }
  return !first;
 };
 const save=()=>{
  if(saving.current||!validate())return;
  saving.current=true;setBusy(true);
  const request=++generation.current,snapshot={...values},shouldFail=failNext;
  setFailNext(false);
  timer.current=setTimeout(()=>{
   if(!active.current||generation.current!==request)return;
   saving.current=false;setBusy(false);timer.current=undefined;
   if(shouldFail){setFailure('本次演示保存失败，参数仍保留。修改后可按当前已接受值重试。');return;}
   setSaved(snapshot);setFailure('');
   toastIds.current.add(toastApi.current.toast('参数展厅：演示参数已保存（本次内存）',{tone:'positive'}));
  },800);
 };
 const dirty=saved===null||JSON.stringify(saved)!==JSON.stringify(values);
 const fieldError=(key:keyof Errors)=>errors[key];
 const basic=<Stack gap={4}>
  <div className="showcase-parameter-fields">
   <TextField id="showcase-parameter-name" label="配置名称" name="name" value={values.name} onChange={event=>change('name',event.target.value)} required error={fieldError('name')}/>
   <Combobox id="showcase-parameter-preset" label="处理预设" name="preset" value={values.preset} onValueChange={value=>change('preset',value)} options={presets} required error={fieldError('preset')} description="可搜索本地预设，明确清除后为空值。"/>
  </div>
  <div className="showcase-parameter-fields">
   <NumberField id="showcase-parameter-concurrency" label="并发数" name="concurrency" value={values.concurrency} onValueChange={value=>change('concurrency',value)} min={1} max={16} showStepper required error={fieldError('concurrency')} description="草稿在失焦或 Enter 后提交；可清空为未设置。"/>
   <Slider label="调整并发数" value={values.concurrency??1} onValueChange={value=>change('concurrency',value)} onValueCommit={setCompleted} min={1} max={16} disabled={values.concurrency===null} description={values.concurrency===null?'未设置，先在左侧输入已接受值。':'方向键微调，Home / End 到范围两端。'}/>
  </div>
  <Text size="small" tone="secondary">当前已接受并发数：<output aria-label="批处理已接受并发数">{values.concurrency??'未设置'}</output>{completed!==null?` · 最近滑块完成值：${completed}`:''}</Text>
  <Divider/>
  <div className="showcase-parameter-fields">
   <SelectField label="执行方式" name="mode" value={values.mode} onValueChange={value=>change('mode',value)} options={[{value:'parallel',label:'并行处理'},{value:'sequential',label:'顺序处理'},{value:'remote',label:'远端执行（未接入）',disabled:true}]}/>
   <div><Text size="label">优先目标</Text><div className="showcase-parameter-control"><SegmentedControl label="处理优先目标" value={values.priority} onValueChange={value=>change('priority',value)} options={[{value:'speed',label:'速度'},{value:'balanced',label:'均衡'},{value:'quality',label:'质量'}]}/></div></div>
  </div>
  <TextArea label="配置说明（可选）" name="description" rows={2} value={values.description} onChange={event=>change('description',event.target.value)} placeholder="说明此次演示的处理目标"/>
  <Collapsible title="高级参数" description="收起后字段卸载，已接受值由本场景保留。" open={advanced} onOpenChange={setAdvanced}>
   <Stack gap={4}>
    <RadioGroup label="遇到错误时" name="onError" value={values.onError} onValueChange={value=>change('onError',value)} options={[{value:'continue',label:'记录错误，继续其余项目'},{value:'stop',label:'停止当前批次'},{value:'notify',label:'通知远端服务（未接入）',disabled:true}]}/>
    <div className="showcase-parameter-fields">
     <NumberField label="最大重试次数" name="retries" value={values.retries} onValueChange={value=>change('retries',value)} min={0} max={5} showStepper description="可留空，表示使用预设。"/>
     <TextField label="演示配置 ID" name="demoId" value="demo-batch-001" readOnly description="只读文字，可以聚焦和复制。"/>
     <TextField label="远端队列" value="未接入远端服务" disabled description="禁用字段，不参与演示保存。"/>
    </div>
   </Stack>
  </Collapsible>
 </Stack>;
 const output=<Stack gap={5}>
  <div className="showcase-parameter-fields">
   <TextField id="showcase-parameter-prefix" label="输出前缀" name="prefix" value={values.prefix} onChange={event=>change('prefix',event.target.value)} required error={fieldError('prefix')} description="仅用于演示快照，不创建文件。"/>
   <SelectField label="结果格式" name="format" value={values.format} onValueChange={value=>change('format',value)} options={[{value:'json',label:'JSON · 保留结构'},{value:'csv',label:'CSV · 表格摘要'}]}/>
  </div>
  <Checkbox label="包含处理摘要" checked={values.summary} onCheckedChange={value=>change('summary',value===true)} description="复选框用于可选的输出内容。"/>
  <Divider/>
  <SettingRow label="压缩演示输出" description="即时开关，只改变本次演示的已接受参数。"><Toggle label="压缩演示输出" checked={values.compression} onCheckedChange={value=>change('compression',value)}/></SettingRow>
  <Notice tone="info" announce={false}>输出设置随标签页切换保留。保存从场景已接受值构造快照，不读取未挂载字段或输入草稿。</Notice>
 </Stack>;
 const instructions=<Accordion value={explanation} onValueChange={setExplanation} headingLevel={3} items={[
  {id:'accepted',title:'草稿、已接受参数与已保存快照',content:<Text as="p">数值输入可保留临时草稿，失焦或 Enter 才请求更新。滑块读取同一个已接受并发数。保存只记录点击时已接受的完整参数；处理中继续编辑，会显示仍有未保存更改。</Text>},
  {id:'panels',title:'标签页与高级参数的字段参与规则',content:<Text as="p">Tabs 采用手动激活：方向键移动焦点，Enter 或 Space 切换内容。未活动的标签页和已收起的高级参数卸载，局部草稿和搜索查询随之清理，父级已接受值继续保留。</Text>},
  {id:'memory',title:'本次演示的保存与重置范围',content:<Text as="p">保存、错误和快照仅存在于当前场景内存，不写入工作区偏好、项目存档或磁盘。离开或重置此场景，会作废旧保存并清理本场景的通知。</Text>},
 ]}/>;
 return <div className="showcase-parameter-layout" data-testid="showcase-settings">
  <form aria-label="批处理参数演示表单" noValidate onSubmit={event=>{event.preventDefault();save();}}>
   <Panel title="批处理参数" description="配置一次资源处理的执行与输出；所有保存仅在本次演示内存中有效。">
    <Stack gap={5}>
     <Inline gap={3} justify="between" wrap><Badge tone={busy?'accent':dirty?'neutral':'positive'}>{busy?'正在演示保存':dirty?'有未保存更改':'已保存到本次内存'}</Badge><ActionButton action="save" type="submit" label="保存演示参数" loading={busy}/></Inline>
     {failure&&<Notice tone="danger" title="演示保存失败"><Stack gap={3}><Text>{failure}</Text><Inline><Button onClick={save} disabled={busy}>按当前值重试保存</Button></Inline></Stack></Notice>}
     <Tabs label="批处理配置内容" value={tab} onValueChange={setTab} items={[{value:'basic',label:'基础参数',content:basic},{value:'output',label:'输出选项',content:output},{value:'instructions',label:'说明',content:instructions}]}/>
    </Stack>
   </Panel>
  </form>
  <div className="showcase-parameter-aside">
   <Panel title="已保存快照" description="只显示上一次成功保存的已接受参数。">
    <Stack gap={4}>
     <Inline><Badge tone={saved?'positive':'neutral'}>{saved?'本次内存快照':'尚未保存'}</Badge></Inline>
     {saved?<DetailList items={[{label:'配置名称',value:saved.name},{label:'处理预设',value:presets.find(preset=>preset.value===saved.preset)?.label??'未选择'},{label:'执行方式',value:saved.mode==='parallel'?'并行处理':'顺序处理'},{label:'并发数',value:saved.concurrency??'未设置'},{label:'输出',value:`${saved.prefix} · ${saved.format.toUpperCase()}`},{label:'附加选项',value:[saved.summary?'处理摘要':'',saved.compression?'压缩':''].filter(Boolean).join('、')||'无'}]}/>:<Text as="p" size="small" tone="secondary">调整参数后点击“保存演示参数”，体验加载、成功与错误重试。</Text>}
     <Text as="p" size="small" tone="secondary">不会修改真实“设置”页面的工作区名、主题、密度或版本列。</Text>
    </Stack>
   </Panel>
   <Collapsible title="演示设置" open={demoOpen} onOpenChange={setDemoOpen}>
    <Stack gap={4}>
     <Checkbox label="下次演示保存失败" checked={failNext} onCheckedChange={value=>setFailNext(value===true)} description="失败只作用于下一次有效保存；重试默认成功。"/>
     <Button onClick={()=>toastIds.current.add(toastApi.current.toast('参数展厅：提示不会清除保存错误。'))}>发送普通演示提示</Button>
     <Text as="p" size="small" tone="secondary">每次保存等待 0.8 秒。普通提示、切换标签和修改参数不会清除持续错误；成功保存后才清除。</Text>
    </Stack>
   </Collapsible>
  </div>
 </div>;
}
