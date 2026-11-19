import type {DialogActivationOptions} from '@mono-ui/core';
import type {SharedRecoveryEntry} from './shared-recovery';
import type {ToolSnapshot} from './tool-runtime';
import {toolResultText} from './tool-runtime';
import type {SftpBatch,SftpConnection} from './sftp-files';
import {sftpActive,sftpBatchActive,sftpBatchUnverified,sftpConnected,sftpTaskActive} from './sftp-files';
import {sftpPhaseSummary} from './sftp-phase-progress';
import {forwardActive,forwardRoute,type ForwardAttempt} from './port-forwarding';
import type {LinuxMonitorSnapshot} from './linux-monitor-runtime';

export type ToolKind='sftp'|'monitor'|'forward'|'check'|'recovery';
export const toolNames:Record<ToolKind,string>={sftp:'文件',monitor:'Linux 主机监控',forward:'端口转发',check:'主机诊断',recovery:'终端现场恢复'};
export interface ToolTarget {hostId?:string;jobId?:string;ruleId?:string;history?:boolean;consumerId?:string;}
export interface ToolRequest extends ToolTarget,DialogActivationOptions {serial:number;fromHub:boolean;}
export interface ToolRecord {id:string;kind:ToolKind;hostId:string;jobId?:string;ruleId?:string;consumerId?:string;title:string;target:string;status:string;summary:string;active:boolean;attention:boolean;idleFileConnection?:boolean;transferDetails?:readonly string[];}
const jobStates={starting:'连接中',running:'运行中',cancelling:'正在清理',finished:'已结束'};
function attention(job:ToolSnapshot|null|undefined){return !!job&&(!!job.prompts.length||!!job.error||job.result?.reason==='failed'||job.result?.reason==='timedOut'||job.result?.reason==='completed'&&job.result.exitCode!==0);}
function target(host:{user:string;address:string;port:number}){return `${host.user}@${host.address}:${host.port}`;}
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
export function tmuxRecoveryRecords(entries: readonly SharedRecoveryEntry[]): ToolRecord[] {
 const labels = { suspect: "探测中", waiting: "等待恢复", recovering: "恢复中", needsAction: "待核实" };
 return entries.flatMap(entry => {
  const state = entry.state;
  if (entry.kind !== "tmux" || !(state === "suspect" || state === "waiting" || state === "recovering" || state === "needsAction")) return [];
  return [{ id: `tmux:${entry.intentId}`, kind: "recovery", consumerId: entry.id, jobId: entry.intentId,
   hostId: entry.hostId, title: `终端恢复 · ${entry.label}`, target: entry.target, summary: entry.message,
   status: labels[state], active: state !== "needsAction", attention: state === "needsAction" }];
 });
}
export function toolRecords(jobs:readonly ToolSnapshot[],files:readonly SftpConnection[],forwards:readonly ForwardAttempt[],monitors:LinuxMonitorSnapshot|readonly LinuxMonitorSnapshot[]):ToolRecord[]{
 const monitorList:readonly LinuxMonitorSnapshot[]=Array.isArray(monitors)?monitors as readonly LinuxMonitorSnapshot[]:[monitors as LinuxMonitorSnapshot];
 const records:ToolRecord[]=jobs.filter(job=>job.owner==='check').map(job=>({id:`check:${job.id}`,kind:'check',hostId:job.host.id,jobId:job.id,title:`工具连接检查 · ${job.host.name}`,target:target(job.host),status:job.prompts.length?'等待认证':jobStates[job.status],summary:job.error||toolResultText(job.result,job.markerFound)||'独立 SSH 连接检查',active:job.status!=='finished',attention:attention(job)||job.result?.reason==='completed'&&(job.result.exitCode!==0||!job.markerFound)}));
 for(const job of jobs.filter(job=>job.owner==='recovery')){
  const failed=attention(job)||!!job.truncated;
  records.push({id:`recovery:${job.id}`,kind:'recovery',hostId:job.host.id,jobId:job.id,title:`${job.label} · ${job.host.name}`,
   target:target(job.host),status:job.prompts.length?'等待认证':failed?'需核实':jobStates[job.status],
   summary:job.error||job.result?.message||job.label||'终端现场恢复',active:job.status!=='finished',attention:failed});
 }
 for(const file of files){
  const workingStates=['verifying','transferring','completing'];
  const queued=file.tasks.filter(task=>task.state==='queued').length;
  const working=file.tasks.filter(task=>workingStates.includes(task.state));
  const pauseSummary=file.pauseState==='pausing'?'普通文件队列正在暂停':file.pauseState==='paused'?'普通文件队列已暂停':'';
  const batch=file.batch,unverified=sftpBatchUnverified(batch)||sftpBatchUnverified(file.previousBatch);
  const needs=attention(file.job)||!!file.error||!!file.pollingError||!!file.batchPollingError||!!file.batchPageError||unverified||!!file.previousBatch?.residual||file.notices.some(item=>item.uncertain)||[...file.tasks,...file.previousTasks].some(task=>task.state==='uncertain'||!!task.residual)||file.tasks.some(task=>task.state==='failed')||!!batch&&(!!batch.residual||['failed','partial','interrupted'].includes(batch.state)||batch.state==='paused'&&!batch.recoverable||batch.phase==='blocked');
  const idleFileConnection=sftpConnected(file)&&!file.finalizing&&!needs&&!pauseSummary&&!file.batchStarting&&!sftpBatchActive(batch)&&!file.tasks.some(sftpTaskActive);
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
  records.push({id:`sftp:${file.jobId}`,kind:'sftp',hostId:file.host.id,jobId:file.jobId,title:`SFTP · ${file.host.name}`,target:target(file.host),active:sftpActive(file),attention:needs,
   status:file.finalizing?'正在收集最终结果':file.job?.prompts.length?'等待认证':file.job?.status==='cancelling'?'正在断开':file.job?.status==='finished'||file.error&&!file.job?'已断开':file.ready?'已连接':'连接中',
   idleFileConnection,transferDetails,summary:transferDetails.join(' · ')});
 }
 for(const attempt of forwards){const job=attempt.job;records.push({id:`forward:${attempt.jobId}`,kind:'forward',hostId:attempt.host.id,jobId:attempt.jobId,ruleId:attempt.rule.id,title:`端口转发 · ${attempt.rule.name}`,target:`${attempt.host.name} · ${target(attempt.host)}`,status:attempt.retryAt?'等待自动重连':job?.prompts.length?'等待认证':attempt.error?'启动失败':job?.status==='running'?'监听中':job?jobStates[job.status]:'启动中',summary:`${forwardRoute(attempt.rule,job?.forwardReady?.listenPort)}${attempt.error?` · ${attempt.error}`:''}`,active:forwardActive(attempt),attention:!!attempt.error||attention(job)});}
 for(const monitor of monitorList){if(monitor.host){const job=jobs.find(job=>job.id===monitor.attemptId);const states={idle:'未开始',starting:'连接中',running:'采样中',stale:'采样停更',stopping:'正在停止',stopped:'已停止',failed:'连接结束'};records.push({id:`monitor:${monitor.attemptId}`,kind:'monitor',hostId:monitor.host.id,jobId:monitor.attemptId??undefined,title:`Linux 监控 · ${monitor.host.name}`,target:target(monitor.host),status:job?.prompts.length?'等待认证':states[monitor.status],summary:monitor.message,active:['starting','running','stale','stopping'].includes(monitor.status),attention:attention(job)||monitor.status==='failed'||monitor.status==='stale'||!!monitor.protocolError||!!monitor.historyError});}}
 return records.sort((a,b)=>Number(b.attention)-Number(a.attention)||Number(b.active)-Number(a.active));
}
