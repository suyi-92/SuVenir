import type {TaskListItem,TaskAction,LogEntry} from '@mono-ui/core';
export interface WorkspaceResource {id:string;name:string;path:string;kind:'text'|'json';content:string;description:string;note:string;}
export interface ProcessingConfig {prefix:string;format:'json'|'markdown';includeSummary:boolean;mode:'preserve'|'trim';concurrency:number;}
export interface WorkspaceTask extends TaskListItem {resourceId:string;attempt:number;attemptId:string;entries:readonly LogEntry[];discardedCount:number;sequence:number;result:Record<string,unknown>|null;operationError:string;}
export interface WorkspaceRun {id:string;projectId:string;createdAt:string;resources:WorkspaceResource[];config:ProcessingConfig;tasks:WorkspaceTask[];status:'running'|'succeeded'|'failed'|'cancelled';result:string;resultName:string;}
export interface ProjectWorkspace {resources:WorkspaceResource[];selectedResourceId:string;checkedResourceIds:string[];draftConfig:ProcessingConfig;savedConfig:ProcessingConfig;savePending:boolean;saveError:string;resourcesDirty:boolean;resourceSavePending:boolean;resourceSaveError:string;runs:WorkspaceRun[];selectedRunId:string;selectedTaskId:string;}
export interface WorkspaceSnapshot {projects:Record<string,ProjectWorkspace>;storageIssue:null|{status:'invalid'|'read-error';message:string;raw?:string};}
export const workspaceStorageKey:'mono-workbench-v1';
export const workspaceLogCapacity:500;
export const defaultProcessingConfig:ProcessingConfig;
export function createWorkspaceModel(options?:{storage?:Pick<Storage,'getItem'|'setItem'>;schedule?:(callback:()=>void,delay:number)=>()=>void;now?:()=>string;requestOperation?:(action:'cancel'|'retry',task:WorkspaceTask)=>Promise<unknown>;beforeSave?:(kind:'resources'|'config',projectId:string,snapshot:unknown)=>Promise<unknown>}):{
 getSnapshot:()=>WorkspaceSnapshot;subscribe:(listener:()=>void)=>()=>void;activate:()=>void;dispose:()=>void;
 ensureProject:(projectId:string)=>void;addResource:(projectId:string,resource:Omit<WorkspaceResource,'id'|'note'> & {note?:string})=>string;
 updateResource:(projectId:string,resourceId:string,patch:Partial<Omit<WorkspaceResource,'id'>>)=>void;deleteResources:(projectId:string,ids:readonly string[])=>void;
 selectResource:(projectId:string,resourceId:string)=>void;checkResources:(projectId:string,ids:readonly string[])=>void;
 updateConfig:(projectId:string,patch:Partial<ProcessingConfig>)=>void;saveConfig:(projectId:string)=>Promise<boolean>;saveResources:(projectId:string)=>Promise<boolean>;
 startRun:(projectId:string)=>{ok:boolean;runId?:string;error?:string};requestTask:(projectId:string,runId:string,taskId:string,action:TaskAction)=>void;
 selectRun:(projectId:string,runId:string)=>void;selectTask:(projectId:string,runId:string,taskId:string)=>void;hasActiveRun:(projectId:string)=>boolean;removeProject:(projectId:string)=>boolean;
 reloadStorage:()=>boolean;recoverStorage:()=>{ok:boolean;error?:string;backupKey?:string};
};
