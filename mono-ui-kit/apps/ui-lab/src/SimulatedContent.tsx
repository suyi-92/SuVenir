import React,{useEffect,useRef,useState} from 'react';
import {Collapsible,ActionButton,Button,CodeBlock,EmptyState,Icon,Inline,Notice,Panel,RadioGroup,Skeleton,Stack,Text} from '@mono-ui/core';

export type ContentOutcome='success'|'empty'|'failed';
type Phase='idle'|'loading'|ContentOutcome;
const records=[
 {id:'parameters',title:'参数组合说明',description:'已接受参数和当前 FormData 分别展示。'},
 {id:'structure',title:'折叠与标题结构',description:'单开分组与高级字段沿用公共组件。'},
 {id:'lifecycle',title:'加载示例生命周期',description:'所有记录均为本地示例，不读取真实项目。'},
];

/** Timers, result decisions and generations are owned only by this Lab sample. */
export function SimulatedContent({outcome,onOutcomeChange}:{outcome:ContentOutcome;onOutcomeChange:(value:ContentOutcome)=>void}){
 const [phase,setPhase]=useState<Phase>('idle'),[runs,setRuns]=useState(0);
 const generation=useRef(0),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 useEffect(()=>()=>{generation.current++;clearTimeout(timer.current);},[]);
 const start=()=>{
  generation.current++;clearTimeout(timer.current);
  const run=generation.current,result=outcome;
  setRuns(count=>count+1);setPhase('loading');
  timer.current=setTimeout(()=>{
   if(run!==generation.current)return;
   timer.current=undefined;setPhase(result);
  },1200);
 };
 const busy=phase==='loading';
 const announcement=phase==='idle'?'等待开始模拟内容加载。':phase==='loading'?`第 ${runs} 次：正在加载本地示例内容。`:phase==='success'?`第 ${runs} 次：加载完成，共 ${records.length} 条本地示例。`:phase==='empty'?`第 ${runs} 次：加载完成，没有匹配的本地示例。`:`第 ${runs} 次：模拟内容加载失败，请调整结果条件后重试。`;
 return <div data-testid="simulated-content"><Panel title="模拟内容加载" description="只使用少量本地记录和 1.2 秒定时器，未执行真实下载、扫描、项目读取或文件操作。组件能力随本轮 0.3.0 交付，旧 0.2.0 不包含。"><Stack gap={5}>
  <RadioGroup label="模拟内容结果" value={outcome} onValueChange={value=>onOutcomeChange(value as ContentOutcome)} options={[
   {value:'success',label:'成功：显示 3 条本地记录'},
   {value:'empty',label:'空结果：没有匹配内容'},
   {value:'failed',label:'失败：保持错误直到重试'},
  ]}/>
  <Inline gap={3} wrap><Button variant="primary" onClick={start}>{phase==='idle'?'开始模拟内容加载':'重新加载模拟内容'}</Button><Text size="small" tone="secondary">执行次数：<span aria-label="内容加载次数">{runs}</span></Text></Inline>
  <div role="status" aria-live="polite" aria-atomic="true"><Text size="small">{announcement}</Text></div>
  <section aria-label="模拟内容区域" aria-busy={busy} className="lab-content-preview">
   {phase==='idle'&&<EmptyState title="等待加载示例" description="选择一种结果后开始；这不会读写应用存档。" icon="layers"/>}
   {busy&&<Stack gap={5}><Skeleton variant="text" lines={2}/><Skeleton variant="list" lines={3}/><Skeleton variant="block" size="sm"/></Stack>}
   {phase==='success'&&<Stack gap={5}>
    <Stack gap={2}><Text size="label">本地示例内容</Text><Text size="small" tone="secondary">以下 3 条记录只用于检查占位替换与加载状态。</Text></Stack>
    <ul className="lab-content-records">{records.map(record=><li key={record.id}><Icon name="file" size={20}/><Stack gap={2}><Text>{record.title}</Text><Text size="small" tone="secondary">{record.description}</Text></Stack></li>)}</ul>
    <Notice announce={false} title="示例内容已就绪">可重新加载以检查空结果或失败；不会触发真实项目操作。</Notice>
   </Stack>}
   {phase==='empty'&&<EmptyState title="没有匹配的示例内容" description="本次模拟已结束。可以选择成功结果后重新加载，不需要创建真实项目。" icon="search" action={<ActionButton action="refresh" label="重新加载空结果示例" onClick={start}/>}/>}
   {phase==='failed'&&<Notice announce={false} tone="danger" title="模拟内容加载失败"><Stack gap={3}>
    <Text>错误会持续显示。重试仍按当前选择的模拟结果执行；如需成功，请先把“模拟内容结果”改为成功。</Text>
    <Inline><ActionButton action="refresh" label="重试模拟内容加载" onClick={start}/></Inline>
   </Stack></Notice>}
  </section>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看 Skeleton 加载组合调用方式"}><CodeBlock>{`// 调用方管理 loading、结果、定时器与 generation。
<div role="status" aria-live="polite">{message}</div>
<section aria-label="示例内容" aria-busy={loading}>
  {loading ? <>
    <Skeleton variant="text" lines={2} />
    <Skeleton variant="list" lines={3} />
    <Skeleton variant="block" size="sm" />
  </> : content}
</section>
// Skeleton 对辅助技术隐藏，无交互；唯一播报留在 busy 区域外。
// Notice 使用 announce={false}，失败持久显示，重试按当前条件执行。
// 重新开始、切分类、离开页面和卸载作废旧代次并清理定时器。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
