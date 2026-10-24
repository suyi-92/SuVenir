// Application-owned resources, durable rules and finite resource processing.
// Neither navigation nor a view subscription owns these executions.
export const workspaceStorageKey='mono-workbench-v1';
export const workspaceLogCapacity=500;
export const defaultProcessingConfig={prefix:'resource-list',format:'json',includeSummary:true,mode:'preserve',concurrency:2};
const clone=value=>JSON.parse(JSON.stringify(value));
const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
const active=status=>status==='queued'||status==='running';
const message=error=>error instanceof Error?error.message:String(error);
const id=prefix=>`${prefix}-${globalThis.crypto.randomUUID()}`;
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const validConfig=value=>value&&typeof value==='object'&&typeof value.prefix==='string'&&['json','markdown'].includes(value.format)&&typeof value.includeSummary==='boolean'&&['preserve','trim'].includes(value.mode)&&Number.isInteger(value.concurrency)&&value.concurrency>=1&&value.concurrency<=4;
const validResource=value=>value&&typeof value==='object'&&['id','name','path','content','description','note'].every(key=>typeof value[key]==='string')&&value.id.length>0&&['text','json'].includes(value.kind);
function decode(raw){
 if(raw===null)return {};
 const archive=JSON.parse(raw);
 if(!archive||archive.version!==1||!archive.projects||typeof archive.projects!=='object'||Array.isArray(archive.projects))throw new Error('工作区存档必须是版本 1 的项目映射。');
 for(const value of Object.values(archive.projects)){
  if(!value||!Array.isArray(value.resources)||!value.resources.every(validResource)||new Set(value.resources.map(resource=>resource.id)).size!==value.resources.length||!validConfig(value.savedConfig))throw new Error('资源或处理配置格式异常；整份工作区存档未加载。');
 }
 return archive.projects;
}
function projectFromDurable(value){
 const resources=clone(value?.resources??[]),config=clone(value?.savedConfig??defaultProcessingConfig);
 return {resources,selectedResourceId:resources[0]?.id??'',checkedResourceIds:resources.map(resource=>resource.id),draftConfig:clone(config),savedConfig:config,savePending:false,saveError:'',resourcesDirty:false,resourceSavePending:false,resourceSaveError:'',runs:[],selectedRunId:'',selectedTaskId:''};
}
const emptyState=()=>({projects:{},storageIssue:null});

/** Adapters allow lifecycle and failure tests without production failure switches. */
export function createWorkspaceModel({storage,schedule=(callback,delay)=>{const timer=setTimeout(callback,delay);return()=>clearTimeout(timer);},now=()=>new Date().toISOString(),requestOperation,beforeSave}={}){
 let alive=true,epoch=0,state=emptyState(),durable={},saveSerial=0;
 const listeners=new Set(),executions=new Map(),operations=new Map(),resourceSaveAgain=new Set(),saveTokens=new Map();
 const targetStorage=()=>storage??globalThis.localStorage;
 const publish=patch=>{if(!alive)return;state={...state,...patch};for(const listener of listeners)listener();};
 const project=projectId=>own(state.projects,projectId)?state.projects[projectId]:undefined;
 const changeProject=(projectId,change)=>{const current=project(projectId);if(current)publish({projects:{...state.projects,[projectId]:change(current)}});};
 const taskAt=(projectId,runId,taskId)=>project(projectId)?.runs.find(run=>run.id===runId)?.tasks.find(task=>task.id===taskId);
 const runAt=(projectId,runId)=>project(projectId)?.runs.find(run=>run.id===runId);
 const changeRun=(projectId,runId,change)=>changeProject(projectId,value=>({...value,runs:value.runs.map(run=>run.id===runId?change(run):run)}));
 const changeTask=(projectId,runId,taskId,change)=>changeRun(projectId,runId,run=>({...run,tasks:run.tasks.map(task=>task.id===taskId?change(task):task)}));
 function load(){
  let raw;
  try{raw=targetStorage().getItem(workspaceStorageKey);}catch(error){durable={};state={...state,storageIssue:{status:'read-error',message:message(error)}};return;}
  try{durable=decode(raw);state={...state,storageIssue:null};}catch(error){durable={};state={...state,storageIssue:{status:'invalid',message:message(error),raw}};}
 }
 load();
 function ensureProject(projectId){if(!project(projectId))publish({projects:{...state.projects,[projectId]:projectFromDurable(own(durable,projectId)?durable[projectId]:undefined)}});}
 function writeDurable(projectId,patch){
  if(state.storageIssue)throw new Error('原工作区存档受保护；请先重新读取或备份恢复。当前更改仅在本次会话中保留。');
  const next={...durable,[projectId]:{resources:[],savedConfig:clone(defaultProcessingConfig),...(own(durable,projectId)?durable[projectId]:{}),...patch}};
  targetStorage().setItem(workspaceStorageKey,JSON.stringify({version:1,projects:next}));durable=next;
 }
 function validSave(projectId,kind,token,saveEpoch){return alive&&saveEpoch===epoch&&project(projectId)&&saveTokens.get(`${projectId}:${kind}`)===token;}
 async function saveResources(projectId){
  const value=project(projectId);if(!value)return false;
  if(value.resourceSavePending){resourceSaveAgain.add(projectId);return false;}
  if(!value.resourcesDirty&&!value.resourceSaveError)return true;
  const submitted=clone(value.resources),token=++saveSerial,saveEpoch=epoch;
  saveTokens.set(`${projectId}:resources`,token);changeProject(projectId,current=>({...current,resourceSavePending:true}));
  let succeeded=false;
  try{
   if(beforeSave)await beforeSave('resources',projectId,clone(submitted));
   if(!validSave(projectId,'resources',token,saveEpoch))return false;
   writeDurable(projectId,{resources:submitted});succeeded=true;
   changeProject(projectId,current=>({...current,resourcesDirty:!same(current.resources,submitted),resourceSaveError:''}));
  }catch(error){if(validSave(projectId,'resources',token,saveEpoch))changeProject(projectId,current=>({...current,resourcesDirty:true,resourceSaveError:`资源尚未保存：${message(error)}`}));}
  finally{
   if(validSave(projectId,'resources',token,saveEpoch)){
    saveTokens.delete(`${projectId}:resources`);changeProject(projectId,current=>({...current,resourceSavePending:false}));
    if(resourceSaveAgain.delete(projectId)&&succeeded)void saveResources(projectId);
   }
  }
  return succeeded;
 }
 async function saveConfig(projectId){
  const value=project(projectId);if(!value||value.savePending)return false;
  if(same(value.draftConfig,value.savedConfig)&&!value.saveError)return true;
  const submitted=clone(value.draftConfig),token=++saveSerial,saveEpoch=epoch;
  saveTokens.set(`${projectId}:config`,token);changeProject(projectId,current=>({...current,savePending:true}));
  try{
   if(!validConfig(submitted)||!submitted.prefix.trim())throw new Error('请填写输出前缀，并选择有效的格式、处理方式与 1–4 并发数。');
   if(beforeSave)await beforeSave('config',projectId,clone(submitted));
   if(!validSave(projectId,'config',token,saveEpoch))return false;
   writeDurable(projectId,{savedConfig:submitted});
   changeProject(projectId,current=>({...current,savedConfig:submitted,saveError:''}));return true;
  }catch(error){if(validSave(projectId,'config',token,saveEpoch))changeProject(projectId,current=>({...current,saveError:`配置尚未保存：${message(error)}`}));return false;}
  finally{if(validSave(projectId,'config',token,saveEpoch)){saveTokens.delete(`${projectId}:config`);changeProject(projectId,current=>({...current,savePending:false}));}}
 }
 function mutateResources(projectId,change){ensureProject(projectId);changeProject(projectId,current=>{const resources=change(current.resources);return {...current,resources,resourcesDirty:true,selectedResourceId:resources.some(resource=>resource.id===current.selectedResourceId)?current.selectedResourceId:resources[0]?.id??'',checkedResourceIds:current.checkedResourceIds.filter(key=>resources.some(resource=>resource.id===key))};});void saveResources(projectId);}
 function addResource(projectId,data){const resourceId=id('resource');mutateResources(projectId,resources=>[...resources,{...data,id:resourceId,note:data.note??''}]);changeProject(projectId,value=>({...value,selectedResourceId:resourceId,checkedResourceIds:[...value.checkedResourceIds,resourceId]}));return resourceId;}
 function updateResource(projectId,resourceId,patch){mutateResources(projectId,resources=>resources.map(resource=>resource.id===resourceId?{...resource,...patch,id:resourceId}:resource));}
 const selectResource=(projectId,resourceId)=>changeProject(projectId,value=>value.resources.some(resource=>resource.id===resourceId)?{...value,selectedResourceId:resourceId}:value);
 const checkResources=(projectId,ids)=>changeProject(projectId,value=>({...value,checkedResourceIds:[...new Set(ids)].filter(key=>value.resources.some(resource=>resource.id===key))}));
 const updateConfig=(projectId,patch)=>{ensureProject(projectId);changeProject(projectId,value=>({...value,draftConfig:{...value.draftConfig,...patch}}));};
 function append(task,entries){const next=[...task.entries,...entries.map((entry,index)=>({id:`${task.attemptId}-entry-${task.sequence+index+1}`,timestamp:now(),...entry}))],dropped=Math.max(0,next.length-workspaceLogCapacity);return {...task,entries:next.slice(dropped),discardedCount:task.discardedCount+dropped,sequence:task.sequence+entries.length};}
 function stopOwner(map,key){const owner=map.get(key);map.delete(key);owner?.cancel?.();}
 function wait(owner,delay){return new Promise(resolve=>{let settled=false;const finish=value=>{if(settled)return;settled=true;owner.cancel=undefined;resolve(value);};const cancelTimer=schedule(()=>finish(true),delay);owner.cancel=()=>{cancelTimer();finish(false);};});}
 const taskKey=(runId,taskId)=>`${runId}:${taskId}`;
 const isExecution=(projectId,runId,taskId,owner)=>alive&&epoch===owner.epoch&&executions.get(taskKey(runId,taskId))===owner&&taskAt(projectId,runId,taskId)?.attemptId===owner.attemptId;
 function buildResult(run){
  const resources=run.tasks.filter(task=>task.status==='succeeded').map(task=>task.result);
  const output={projectId:run.projectId,runId:run.id,prefix:run.config.prefix,mode:run.config.mode,resources,...(run.config.includeSummary?{summary:{resourceCount:resources.length,totalCharacters:resources.reduce((sum,item)=>sum+item.characters,0),totalLines:resources.reduce((sum,item)=>sum+item.lines,0)}}:{})};
  if(run.config.format==='json')return JSON.stringify(output,null,2);
  const escape=value=>String(value).replace(/[\\`*_{}[\]<>#|]/g,'\\$&');
  return `# ${escape(run.config.prefix)}\n\n项目：${escape(run.projectId)}\n\n批次：${escape(run.id)}\n\n处理方式：${run.config.mode==='trim'?'去除首尾空白':'保留原文'}\n\n${resources.map(item=>`## ${escape(item.name)}\n\n- 逻辑路径：${escape(item.path)}\n- 类型：${item.kind}\n- 字符数：${item.characters}\n- 行数：${item.lines}${run.config.includeSummary?`\n- 摘要：${escape(item.summary)}`:''}\n\n${item.content.replace(/^/gm,'> ')}`).join('\n\n')}\n${run.config.includeSummary?`\n## 汇总\n\n资源数量：${resources.length}；总字符数：${output.summary.totalCharacters}；总行数：${output.summary.totalLines}。\n`:''}`;
 }
 function settleRun(projectId,runId){
  const run=runAt(projectId,runId);if(!run)return;
  const busy=run.tasks.some(task=>active(task.status)),status=busy?'running':run.tasks.some(task=>task.status==='failed')?'failed':run.tasks.some(task=>task.status==='cancelled')?'cancelled':'succeeded';
  changeRun(projectId,runId,current=>({...current,status,result:busy?'':buildResult(current)}));
 }
 function finishTask(projectId,runId,taskId,owner,status,error='',result=null){
  if(!isExecution(projectId,runId,taskId,owner))return;
  const key=taskKey(runId,taskId);stopOwner(executions,key);stopOwner(operations,key);
  changeTask(projectId,runId,taskId,task=>append({...task,status,error,result,pendingAction:null,operationError:'',progress:{value:status==='succeeded'?100:task.progress?.value??null}},[{level:status==='failed'?'error':'info',message:error||`已完成 ${task.title}。`}]));
  settleRun(projectId,runId);pump(projectId,runId);
 }
 async function execute(projectId,runId,taskId,owner){
  try{
   const run=runAt(projectId,runId),task=taskAt(projectId,runId,taskId),resource=run.resources.find(value=>value.id===task.resourceId);
   if(!await wait(owner,700)||!isExecution(projectId,runId,taskId,owner))return;
   changeTask(projectId,runId,taskId,value=>append({...value,progress:{value:25}},[{level:'info',message:`校验 ${resource.name}（${resource.kind==='json'?'JSON':'文本'}，逻辑路径 ${resource.path||'未填写'}）。`} ]));
   if(!resource.name.trim())throw new Error('资源名称不能为空。');
   const content=run.config.mode==='trim'?resource.content.trim():resource.content;
   let parsed;
   if(resource.kind==='json'){try{parsed=JSON.parse(content);}catch(error){throw new Error(`${resource.name} 的 JSON 语法无效：${message(error)}`);}}
   if(!await wait(owner,700)||!isExecution(projectId,runId,taskId,owner))return;
   const lines=content===''?[]:content.split(/\r\n|\r|\n/),characters=Array.from(content).length;
   changeTask(projectId,runId,taskId,value=>append({...value,progress:{value:70}},[{level:'info',message:`读取 ${resource.name}：${characters} 字符，${lines.length} 行。`},...lines.map((line,index)=>({level:'debug',message:`第 ${index+1} 行：${Array.from(line).length} 字符。`}))]));
   if(!await wait(owner,700)||!isExecution(projectId,runId,taskId,owner))return;
   const result={id:resource.id,name:resource.name,path:resource.path,kind:resource.kind,description:resource.description,note:resource.note,characters,lines:lines.length,content,...(resource.kind==='json'?{value:parsed}:{}),...(run.config.includeSummary?{summary:Array.from(content.replace(/\s+/g,' ')).slice(0,120).join('')}: {})};
   finishTask(projectId,runId,taskId,owner,'succeeded','',result);
  }catch(error){finishTask(projectId,runId,taskId,owner,'failed',message(error));}
 }
 function pump(projectId,runId){
  const run=runAt(projectId,runId);if(!run||!alive)return;
  let available=run.config.concurrency-run.tasks.filter(task=>task.status==='running').length;
  for(const task of run.tasks){
   if(available<=0)break;if(task.status!=='queued')continue;available--;
   const owner={epoch,attemptId:task.attemptId},key=taskKey(runId,task.id);executions.set(key,owner);
   changeTask(projectId,runId,task.id,value=>append({...value,status:'running'},[{level:'info',message:`开始处理 ${value.title}，并发上限 ${run.config.concurrency}。`} ]));
   void execute(projectId,runId,task.id,owner);
  }
 }
 const hasActiveRun=projectId=>project(projectId)?.runs.some(run=>run.tasks.some(task=>active(task.status)||task.pendingAction==='retry'))??false;
 function startRun(projectId){
  const value=project(projectId);if(!value)return {ok:false,error:'请先打开项目。'};
  if(hasActiveRun(projectId))return {ok:false,error:'此项目已有正在执行的批次；请等待完成或先取消。'};
  if(value.savePending||value.saveError||!same(value.draftConfig,value.savedConfig))return {ok:false,error:'处理配置尚未保存，请先保存当前配置。'};
  const resources=clone(value.resources.filter(resource=>value.checkedResourceIds.includes(resource.id)));
  if(!resources.length)return {ok:false,error:'请至少选择一份资源。'};
  const runId=id('run'),config=clone(value.savedConfig),tasks=resources.map(resource=>({id:id('task'),resourceId:resource.id,title:resource.name,description:resource.path||'文本内容',status:'queued',attempt:1,attemptId:id('attempt'),progress:{value:0},actions:['cancel','retry','view'],pendingAction:null,error:'',operationError:'',entries:[],discardedCount:0,sequence:0,result:null}));
  const run={id:runId,projectId,createdAt:now(),resources,config,tasks,status:'running',result:'',resultName:`${config.prefix}-${runId.slice(-8)}.${config.format==='json'?'json':'md'}`};
  changeProject(projectId,current=>({...current,runs:[run,...current.runs],selectedRunId:runId,selectedTaskId:tasks[0].id}));pump(projectId,runId);return {ok:true,runId};
 }
 function requestTask(projectId,runId,taskId,action){
  if(action==='view'){selectTask(projectId,runId,taskId);return;}
  const task=taskAt(projectId,runId,taskId),key=taskKey(runId,taskId);
  if(!alive||!task||operations.has(key)||!(action==='cancel'?active(task.status):action==='retry'&&(task.status==='failed'||task.status==='cancelled')))return;
  // A retry must not create a second active batch alongside a newer run.
  if(action==='retry'&&project(projectId).runs.some(run=>run.id!==runId&&run.tasks.some(value=>active(value.status)||value.pendingAction==='retry')))return;
  const owner={epoch,attemptId:task.attemptId};operations.set(key,owner);
  const current=()=>alive&&epoch===owner.epoch&&operations.get(key)===owner&&taskAt(projectId,runId,taskId)?.attemptId===owner.attemptId;
  changeTask(projectId,runId,taskId,value=>({...value,pendingAction:action}));
  void(async()=>{
   try{
    if(requestOperation)await requestOperation(action,clone(task));else if(!await wait(owner,400))return;
    if(!current())return;
    if(action==='cancel'){
     if(!active(taskAt(projectId,runId,taskId).status))return;
     stopOwner(executions,key);operations.delete(key);
     changeTask(projectId,runId,taskId,value=>append({...value,status:'cancelled',pendingAction:null,error:'',operationError:''},[{level:'warning',message:'取消请求已接受，本次尝试结束。'}]));settleRun(projectId,runId);pump(projectId,runId);
    }else{
     operations.delete(key);const attemptId=id('attempt');
     changeTask(projectId,runId,taskId,value=>append({...value,status:'queued',attempt:value.attempt+1,attemptId,pendingAction:null,error:'',operationError:'',result:null,progress:{value:0},entries:[],sequence:0,discardedCount:0},[{level:'info',message:'已接受重试；使用本批次原始资源与已保存配置快照。'}]));settleRun(projectId,runId);pump(projectId,runId);
    }
   }catch(error){if(current())changeTask(projectId,runId,taskId,value=>({...value,operationError:`${action==='cancel'?'取消':'重试'}请求失败：${message(error)}`,error:`${value.error?`${value.error}\n`:''}${action==='cancel'?'取消':'重试'}请求失败：${message(error)}`}));}
   finally{if(current()){operations.delete(key);changeTask(projectId,runId,taskId,value=>({...value,pendingAction:null}));}}
  })();
 }
 function selectRun(projectId,runId){const run=runAt(projectId,runId);if(run)changeProject(projectId,value=>({...value,selectedRunId:runId,selectedTaskId:run.tasks[0]?.id??''}));}
 function selectTask(projectId,runId,taskId){if(taskAt(projectId,runId,taskId))changeProject(projectId,value=>({...value,selectedRunId:runId,selectedTaskId:taskId}));}
 function removeProject(projectId){
  if(hasActiveRun(projectId))return false;
  if(state.storageIssue){changeProject(projectId,value=>({...value,resourceSaveError:'项目资源存档受保护，请先重新读取或备份恢复后再删除。'}));return false;}
  if(own(durable,projectId)){
   const nextDurable={...durable};delete nextDurable[projectId];
   try{targetStorage().setItem(workspaceStorageKey,JSON.stringify({version:1,projects:nextDurable}));durable=nextDurable;}
   catch(error){changeProject(projectId,value=>({...value,resourcesDirty:true,resourceSaveError:`项目资源移除尚未保存：${message(error)}。请重试删除。`}));return false;}
  }
  for(const run of project(projectId)?.runs??[])for(const task of run.tasks){const key=taskKey(run.id,task.id);stopOwner(executions,key);stopOwner(operations,key);}
  saveTokens.delete(`${projectId}:resources`);saveTokens.delete(`${projectId}:config`);
  resourceSaveAgain.delete(projectId);
  const next={...state.projects};delete next[projectId];publish({projects:next});
  return true;
 }
 function stopAll(){epoch++;for(const key of [...executions.keys()])stopOwner(executions,key);for(const key of [...operations.keys()])stopOwner(operations,key);saveTokens.clear();resourceSaveAgain.clear();}
 function reloadStorage(){
  if(Object.keys(state.projects).some(hasActiveRun))return false;
  stopAll();const previous=state.projects;load();publish({projects:Object.fromEntries(Object.keys(previous).map(projectId=>[projectId,{...projectFromDurable(own(durable,projectId)?durable[projectId]:undefined),runs:previous[projectId].runs,selectedRunId:previous[projectId].selectedRunId,selectedTaskId:previous[projectId].selectedTaskId}])),storageIssue:state.storageIssue});return !state.storageIssue;
 }
 function recoverStorage(){
  if(state.storageIssue?.status!=='invalid')return {ok:false,error:'请先重新读取异常存档。'};
  if(Object.keys(state.projects).some(hasActiveRun))return {ok:false,error:'请先完成或取消正在运行的批次。'};
  let backupKey;
  try{
   const target=targetStorage();
   if(target.getItem(workspaceStorageKey)!==state.storageIssue.raw)throw new Error('原存档已变化，请重新读取。');
   backupKey=`${workspaceStorageKey}-backup-${id('archive')}`;if(target.getItem(backupKey)!==null)throw new Error('备份键已存在。');
   const nextDurable=Object.fromEntries(Object.entries(state.projects).map(([projectId,value])=>[projectId,{resources:clone(value.resources),savedConfig:clone(value.savedConfig)}]));
   target.setItem(backupKey,state.storageIssue.raw);target.setItem(workspaceStorageKey,JSON.stringify({version:1,projects:nextDurable}));
   stopAll();durable=nextDurable;publish({storageIssue:null,projects:Object.fromEntries(Object.entries(state.projects).map(([projectId,value])=>[projectId,{...value,savePending:false,resourceSavePending:false,resourcesDirty:false,resourceSaveError:''}]))});return {ok:true,backupKey};
  }catch(error){return {ok:false,error:message(error),backupKey};}
 }
 function activate(){
  if(alive)return;alive=true;
  // React effect replay may reactivate this owner. Old continuations are already
  // invalidated; resume only the same accepted snapshots and attempt identities.
  for(const [projectId,value] of Object.entries(state.projects)){
   changeProject(projectId,current=>({...current,savePending:false,resourceSavePending:false,runs:current.runs.map(run=>({...run,tasks:run.tasks.map(task=>({...task,pendingAction:null,...(task.status==='running'?{status:'queued'}:{})}))}))}));
   for(const run of value.runs)if(run.tasks.some(task=>active(task.status)))pump(projectId,run.id);
  }
 }
 return {getSnapshot:()=>state,subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);},activate,dispose:()=>{stopAll();alive=false;listeners.clear();},ensureProject,addResource,updateResource,deleteResources:(projectId,ids)=>mutateResources(projectId,resources=>resources.filter(resource=>!ids.includes(resource.id))),selectResource,checkResources,updateConfig,saveConfig,saveResources,startRun,requestTask,selectRun,selectTask,hasActiveRun,removeProject,reloadStorage,recoverStorage};
}
