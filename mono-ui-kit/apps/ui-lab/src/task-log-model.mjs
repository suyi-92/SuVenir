// Lab-only finite simulations. There is no scheduler, persistence or system task.
export const taskLogCapacity=500;
const definitions=[
 {id:'prepare',title:'生成合成预览',description:'确定进度，完成五个本地模拟步骤。'},
 {id:'inspect',title:'检查合成内容',description:'先报告未知进度，再演示持久失败；可选择重试结果。'},
 {id:'waiting',title:'等待中的合成任务',description:'等待后开始，可在等待或运行时请求取消。'},
];
const initialTasks=()=>definitions.map(item=>({...item,status:'queued',attempt:0,progress:{value:item.id==='prepare'?0:null},actions:['cancel','retry','view'],pendingAction:null,error:'',entries:[],discardedCount:0,sequence:0}));
const activeStatus=status=>status==='queued'||status==='running';
export const filterTaskLogs=(entries,level='all')=>level==='all'?entries:entries.filter(entry=>entry.level===level);
export const serializeLogEntries=entries=>entries.map(entry=>`${entry.timestamp} [${entry.level}] ${entry.message}`).join('\n');

/** Scheduling and request adapters are injected by deterministic lifecycle tests. */
export function createTaskLogModel({schedule=(callback,delay)=>{const id=setTimeout(callback,delay);return()=>clearTimeout(id);},now=()=>new Date().toLocaleTimeString('zh-CN',{hour12:false}),requestOperation,waitForExecution}={}){
 let alive=true,epoch=0,operationId=0,copyId=0;
 let state={tasks:initialTasks(),selectedId:'prepare',started:false,announcement:'等待开始模拟批处理。',streamRevision:0,copyPending:false,copyError:''};
 const listeners=new Set(),executions=new Map(),operations=new Map();
 const getTask=id=>state.tasks.find(task=>task.id===id);
 const emit=()=>{for(const listener of listeners)listener();};
 const publish=patch=>{if(!alive)return;state={...state,...patch};emit();};
 const updateTask=(id,change,patch={})=>publish({...patch,tasks:state.tasks.map(task=>task.id===id?change(task):task)});
 const append=(task,messages)=>{
  const entries=[...task.entries,...messages.map((entry,index)=>({id:`entry-${task.sequence+index+1}`,timestamp:now(),...entry}))];
  const dropped=Math.max(0,entries.length-taskLogCapacity);
  return {...task,entries:entries.slice(dropped),discardedCount:task.discardedCount+dropped,sequence:task.sequence+messages.length};
 };
 const invalidateCopy=()=>{copyId++;return {copyPending:false,copyError:''};};
 const stopExecution=id=>{const run=executions.get(id);executions.delete(id);run?.cancel?.();};
 const stopOperation=id=>{const operation=operations.get(id);operations.delete(id);operation?.cancel?.();};
 const stopAll=()=>{epoch++;for(const id of [...executions.keys()])stopExecution(id);for(const id of [...operations.keys()])stopOperation(id);invalidateCopy();};
 function wait(owner,delay){
  return new Promise(resolve=>{
   let settled=false;
   const finish=value=>{if(settled)return;settled=true;owner.cancel=undefined;resolve(value);};
   const cancelTimer=schedule(()=>finish(true),delay);
   owner.cancel=()=>{cancelTimer();finish(false);};
  });
 }
 function finishTask(id,run,status,error=''){
  if(!isRun(id,run))return;
  stopExecution(id);stopOperation(id);
  const task=getTask(id),word=status==='succeeded'?'完成':'失败';
  updateTask(id,current=>append({...current,status,error,pendingAction:null},[{level:status==='succeeded'?'info':'error',message:error||'合成任务已完成；没有真实文件操作。'}]),{announcement:`${task.title}第 ${task.attempt} 次执行${word}。${error}`});
 }
 const isRun=(id,run)=>alive&&epoch===run.epoch&&executions.get(id)===run&&getTask(id)?.attempt===run.attempt;
 const executionWait=(id,run,step,delay)=>waitForExecution?waitForExecution({id,attempt:run.attempt,step,delay}):wait(run,delay);
 async function execute(id,run,outcome){
  try{
   if(await executionWait(id,run,0,id==='waiting'?1800:700)===false||!isRun(id,run))return;
   updateTask(id,task=>append({...task,status:'running'},[{level:'info',message:'开始处理合成内容。'}]));
   for(let step=1;step<=5;step++){
    if(await executionWait(id,run,step,600)===false||!isRun(id,run))return;
    if(outcome==='failed'&&step===3)throw new Error('模拟内容检查失败；请选择重试结果后重试，原尝试日志保留。');
    updateTask(id,task=>append({...task,progress:{value:outcome==='failed'?null:step*20}},[{level:step===2?'warning':step===1?'debug':'info',message:`合成步骤 ${step}/5：只更新本页内存状态。`} ]));
   }
   finishTask(id,run,'succeeded');
  }catch(problem){
   if(isRun(id,run))finishTask(id,run,'failed',problem instanceof Error?problem.message:'模拟执行失败。');
  }finally{
   // A late finally never clears another attempt or an operation's pending.
   if(isRun(id,run))executions.delete(id);
  }
 }
 function begin(id,outcome){
  if(!alive)return;
  stopExecution(id);stopOperation(id);
  const previous=getTask(id),attempt=previous.attempt+1,run={epoch,attempt,cancel:undefined};
  executions.set(id,run);
  const selected=state.selectedId===id;
  updateTask(id,task=>append({...task,attempt,status:'queued',progress:{value:id==='prepare'?0:null},pendingAction:null,error:'',entries:[],discardedCount:0,sequence:0},[{level:'info',message:`第 ${attempt} 次合成执行已接受，等待开始。`}]),{
   announcement:`${previous.title}第 ${attempt} 次执行已接受。`,
   ...(selected?{streamRevision:state.streamRevision+1,...invalidateCopy()}:{}),
  });
  void execute(id,run,outcome);
 }
 function reset(){
  stopAll();publish({tasks:initialTasks(),selectedId:'prepare',started:false,announcement:'已重置模拟批处理；所有旧执行和请求均已失效。',streamRevision:state.streamRevision+1,copyPending:false,copyError:''});
 }
 function start(){
  reset();publish({started:true});
  for(const task of definitions)begin(task.id,task.id==='inspect'?'failed':'succeeded');
  publish({announcement:'已接受三个模拟任务；没有执行真实下载、扫描或文件操作。'});
 }
 function select(id){
  if(!getTask(id)||state.selectedId===id)return;
  publish({selectedId:id,streamRevision:state.streamRevision+1,...invalidateCopy()});
 }
 function request(id,action,{cancelFails=false,retryRequestFails=false,retryOutcome='succeeded'}={}){
  if(action==='view'){select(id);return;}
  const task=getTask(id);
  if(!alive||!task||task.disabled||operations.has(id)||!(action==='cancel'?activeStatus(task.status):action==='retry'&&(task.status==='failed'||task.status==='cancelled')))return;
  const operation={id:++operationId,epoch,attempt:task.attempt,cancel:undefined};
  // Claim before publishing pending: double click/keyboard cannot start twice.
  operations.set(id,operation);
  const current=()=>alive&&epoch===operation.epoch&&operations.get(id)===operation&&getTask(id)?.attempt===operation.attempt;
  updateTask(id,item=>({...item,pendingAction:action}));
  void(async()=>{
   try{
    if(requestOperation)await requestOperation(action,{...task});
    else if(!await wait(operation,800))return;
    if(!current())return;
    if(action==='cancel'&&cancelFails)throw new Error('模拟取消请求失败；原有效执行继续，可再次请求取消。');
    if(action==='retry'&&retryRequestFails)throw new Error('模拟重试请求失败；原状态与日志保留，可再次重试。');
    if(action==='cancel'){
     if(!activeStatus(getTask(id).status))return;
     stopExecution(id);operations.delete(id);
     updateTask(id,item=>append({...item,status:'cancelled',pendingAction:null,error:''},[{level:'warning',message:'取消请求已接受，当前尝试已结束。'}]),{announcement:`${task.title}已取消。`});
    }else{
     operations.delete(id);begin(id,retryOutcome);
    }
   }catch(problem){
    if(!current())return;
    const error=problem instanceof Error?problem.message:'模拟操作请求失败，请重试。';
    updateTask(id,item=>({...item,error}),{announcement:`${task.title}：${error}`});
   }finally{
    if(current()){operations.delete(id);updateTask(id,item=>({...item,pendingAction:null}));}
   }
  })();
 }
 async function copy(level,writeText,onSuccess){
  if(!alive||state.copyPending)return;
  const request=++copyId,revision=state.streamRevision,copyEpoch=epoch,task=getTask(state.selectedId);
  const entries=filterTaskLogs(task.entries,level),snapshot=serializeLogEntries(entries);
  const current=()=>alive&&epoch===copyEpoch&&copyId===request&&state.streamRevision===revision;
  publish({copyPending:true});
  try{
   await writeText(snapshot);
   if(current()){publish({copyError:''});onSuccess(entries.length);}
  }catch{
   if(current())publish({copyError:'复制筛选日志失败，请检查剪贴板权限后重试。'});
  }finally{
   if(current())publish({copyPending:false});
  }
 }
 return {
  getSnapshot:()=>state,
  subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);},
  activate:()=>{alive=true;},
  dispose:()=>{stopAll();alive=false;listeners.clear();},
  start,reset,select,request,copy,
  clear:()=>{const id=state.selectedId;updateTask(id,task=>({...task,entries:[]}));},
  appendSynthetic:(count=520)=>{const id=state.selectedId;updateTask(id,task=>append(task,Array.from({length:count},(_,index)=>({level:index%7===0?'warning':index%3===0?'debug':'info',message:`合成容量日志 ${task.sequence+index+1}：长中文与纯文本 <script>window.shouldNotRun=true</script> \\path\\file\n第二行保留换行。`}))));},
 };
}
