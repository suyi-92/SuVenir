import React,{useState} from 'react';
import {Collapsible,Notice,Stack,TaskList,Text,type TaskListItem} from '@mono-ui/core';
import {TaskLogExamples} from './TaskLogExamples.js';
import {SimulatedContent,type ContentOutcome} from './SimulatedContent.js';

const statusSamples:readonly TaskListItem[]=[
 {id:'sample-queued',title:'等待 · 合成资源索引',status:'queued',actions:['cancel','view']},
 {id:'sample-running',title:'运行 · 生成长中文批处理预览与资源映射说明',status:'running',progress:{value:46},actions:['cancel','view']},
 {id:'sample-succeeded',title:'成功 · 参数校验已完成',status:'succeeded',progress:{value:100},actions:['view']},
 {id:'sample-failed',title:'失败 · 合成输出检查',status:'failed',error:'模拟失败：结果保留，允许请求重试。',actions:['retry','view']},
 {id:'sample-cancelled',title:'取消 · 导出合成预览',status:'cancelled',progress:{value:null},actions:['retry','view']},
];
export function ShowcaseTasks(){
 const [samplesOpen,setSamplesOpen]=useState(false),[loadingOpen,setLoadingOpen]=useState(false),[outcome,setOutcome]=useState<ContentOutcome>('success'),[sampleRequest,setSampleRequest]=useState('');
 return <Stack gap={5}><TaskLogExamples showcase/>
  <Collapsible title="查看任务五态样例" description="静态状态对照；实际执行、取消与失败重试在上方体验。" open={samplesOpen} onOpenChange={setSamplesOpen}>
   <Stack gap={4}><TaskList label="任务五态样例" tasks={statusSamples} onAction={(id,action)=>setSampleRequest(`已收到“${statusSamples.find(item=>item.id===id)?.title}”的${action==='view'?'查看':action==='retry'?'重试':'取消'}演示请求；静态样例保持原状态。`)}/>{sampleRequest&&<Notice title="静态样例请求" announce={false}>{sampleRequest}</Notice>}</Stack>
  </Collapsible>
  <Collapsible title="体验加载、空结果与失败恢复" open={loadingOpen} onOpenChange={setLoadingOpen}><SimulatedContent outcome={outcome} onOutcomeChange={setOutcome}/></Collapsible>
  <Text size="small" tone="muted">全部为本次演示内存状态；离开或重置会停止模拟并作废旧请求，复制结果只按实际剪贴板反馈。</Text>
 </Stack>;
}
