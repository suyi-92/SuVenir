import type {TaskListItem,TaskAction,LogEntry} from '@mono-ui/core';
export interface SimulatedTaskRecord extends TaskListItem {attempt:number;entries:readonly LogEntry[];discardedCount:number;sequence:number;}
export interface TaskLogSnapshot {tasks:SimulatedTaskRecord[];selectedId:string;started:boolean;announcement:string;streamRevision:number;copyPending:boolean;copyError:string;}
export type LogFilter='all'|LogEntry['level'];
export interface TaskRequestOptions {cancelFails?:boolean;retryRequestFails?:boolean;retryOutcome?:'succeeded'|'failed';}
export const taskLogCapacity:500;
export function filterTaskLogs(entries:readonly LogEntry[],level?:LogFilter):readonly LogEntry[];
export function serializeLogEntries(entries:readonly LogEntry[]):string;
export function createTaskLogModel(options?:{schedule?:(callback:()=>void,delay:number)=>()=>void;now?:()=>string;requestOperation?:(action:'cancel'|'retry',task:SimulatedTaskRecord)=>Promise<unknown>;waitForExecution?:(step:{id:string;attempt:number;step:number;delay:number})=>Promise<boolean|void>}):{
 getSnapshot:()=>TaskLogSnapshot;subscribe:(listener:()=>void)=>()=>void;activate:()=>void;dispose:()=>void;
 start:()=>void;reset:()=>void;select:(id:string)=>void;request:(id:string,action:TaskAction,options?:TaskRequestOptions)=>void;
 clear:()=>void;appendSynthetic:(count?:number)=>void;
 copy:(level:LogFilter,writeText:(snapshot:string)=>Promise<void>,onSuccess:(count:number)=>void)=>Promise<void>;
};
