import type {DialogActivationOptions} from '@sukit/primitives';
import type {SharedRecoveryEntry} from './shared-recovery';
import type {ToolSnapshot} from './tool-runtime';
import type {SftpBatch,SftpConnection} from './sftp-files';
import {sftpBatchActive,sftpBatchUnverified,sftpTaskActive} from './sftp-files';
import {sftpPhaseSummary} from './sftp-phase-progress';

export type ToolKind='sftp'|'monitor'|'forward'|'check'|'recovery';
export const toolNames:Record<ToolKind,string>={sftp:'文件',monitor:'Linux 主机监控',forward:'端口转发',check:'主机诊断',recovery:'终端现场恢复'};
export interface ToolTarget {hostId?:string;jobId?:string;ruleId?:string;history?:boolean;}
export interface ToolRequest extends ToolTarget,DialogActivationOptions {serial:number;}
function attention(job:ToolSnapshot|null|undefined){return !!job&&(!!job.prompts.length||!!job.error||job.result?.reason==='failed'||job.result?.reason==='timedOut'||job.result?.reason==='completed'&&job.result.exitCode!==0);}
export function recentToolJobs(jobs: readonly ToolSnapshot[], owner: "check" | "recovery") {
 return jobs.filter(job => job.owner === owner && (job.status !== "finished" || attention(job)
  || job.result?.reason === "completed" && (owner === "recovery" || !job.markerFound)))
  .reverse().sort((a, b) => Number(b.status !== "finished") - Number(a.status !== "finished"));
}
function progress(bytes:number,total:number|null){return `${bytes.toLocaleString('zh-CN')} / ${total===null?'未知':total.toLocaleString('zh-CN')} 字节`;}
const batchStates:Record<string,string>={scanning:'扫描中',baselining:'正在建立完整基线',preflighting:'正在整批校验',queued:'排队',transferring:'传输中',completed:'已完成',partial:'部分失败',failed:'失败',uncertain:'结果未确定',paused:'已暂停',interrupted:'已中断',cancelled:'已取消'};
function batchStatus(batch:SftpBatch):string{
 const phase:Record<string,string>={baseline:'建立完整基线',baselining:'建立完整基线',preflight:'整批校验',preflighting:'整批校验',blocked:'整批校验存在差异'};
 const stage=phase[batch.phase];
 if(batch.state==='paused')return batch.recoverable?`已安全暂停（仍占批次槽）${stage?` · 阶段：${stage}`:''}`:'已中断';
 if(sftpBatchActive(batch)){
  if(batch.pauseState==='pausing')return `正在暂停${stage?` · 阶段：${stage}`:''}`;
  if(stage)return `正在${stage}`;
 }
 return batchStates[batch.state]??batch.state;
}
/** Shared tmux verification belongs to its original recovery intent, including while waiting or after failure. */
export function pendingTmuxRecoveries(entries: readonly SharedRecoveryEntry[]) {
 return entries.filter(entry => entry.kind === "tmux" && ["suspect", "waiting", "recovering", "needsAction"].includes(entry.state));
}
export function fileTransferSummary(file: SftpConnection) {
  const workingStates=['verifying','transferring','completing'];
  const queued=file.tasks.filter(task=>task.state==='queued').length;
  const working=file.tasks.filter(task=>workingStates.includes(task.state));
  const pauseSummary=file.pauseState==='pausing'?'普通文件队列正在暂停':file.pauseState==='paused'?'普通文件队列已暂停':'';
  const batch=file.batch,unverified=sftpBatchUnverified(batch)||sftpBatchUnverified(file.previousBatch);
  const needs=!!file.pollingError||!!file.batchPollingError||!!file.batchPageError||unverified||!!file.previousBatch?.residual||file.notices.some(item=>item.uncertain)||[...file.tasks,...file.previousTasks].some(task=>task.state==='uncertain'||!!task.residual)||file.tasks.some(task=>['failed','interrupted'].includes(task.state))||!!batch&&(!!batch.residual||['failed','partial','interrupted'].includes(batch.state)||batch.state==='paused'&&!batch.recoverable||batch.phase==='blocked');
  if (!needs && !pauseSummary && !file.batchStarting && !sftpBatchActive(batch) && !file.tasks.some(sftpTaskActive)) return null;
  const transferDetails:string[]=[];
  if(queued||working.length||pauseSummary)transferDetails.push(`普通文件排队 ${queued} · 执行中 ${working.length}`);
  if(pauseSummary)transferDetails.push(pauseSummary);
  for(const task of file.tasks.filter(task=>workingStates.includes(task.state)||task.state==='paused')){
   const transferred=`传输量 ${progress(task.bytes,task.total)}`;
   const phase=task.phaseProgress?sftpPhaseSummary(task.phaseProgress,task.state==='paused'):
    task.state==='verifying'?'正在校验内容':task.state==='paused'?'已暂停':task.state==='completing'?'正在保存结果':'';
   transferDetails.push(`${task.name}：${phase?`${phase} · `:''}${transferred}`);
  }
  if(file.batchStarting)transferDetails.push('等待目录选择器或批次摘要');
  if(batch)transferDetails.push(`目录批次${batchStatus(batch)}，完成 ${batch.completed}/${batch.totalItems} 项${sftpBatchActive(batch)&&batch.phaseProgress?` · ${sftpPhaseSummary(batch.phaseProgress,batch.state==='paused'||batch.pauseState==='paused')}`:''} · 传输量 ${progress(batch.bytes,batch.totalBytes)}`);
  if(unverified)transferDetails.push('有目录批次待人工核实');
  if(needs)transferDetails.push(file.error||file.pollingError||file.batchPollingError||file.batchPageError||'请打开查看需关注结果');
  return { attention: needs, details: transferDetails };
}
