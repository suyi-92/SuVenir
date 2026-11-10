export const initialRecords = [
 {id:'desktop',name:'Desktop Studio',description:'通用桌面工作台 · 第一份视觉样板',kind:'桌面应用',status:'active',updated:'2026-10-18',version:'0.1.0'},
 {id:'files',name:'文件整理助手',description:'批量分类、重命名与本地文件管理',kind:'效率工具',status:'active',updated:'2026-10-17',version:'0.1.0'},
 {id:'assets',name:'素材管理器',description:'用一个轻量工作区整理灵感与素材',kind:'桌面应用',status:'draft',updated:'2026-10-16',version:'0.1.0'},
 {id:'batch',name:'批量处理工作台',description:'列表、详情与任务操作的组合示例',kind:'效率工具',status:'active',updated:'2026-10-15',version:'0.1.0'},
 {id:'notes',name:'个人知识库',description:'内容优先的本地阅读与整理空间',kind:'桌面应用',status:'draft',updated:'2026-10-14',version:'0.1.0'},
 {id:'system',name:'SuKit Design System',description:'公共组件、设计参数与页面模式',kind:'组件库',status:'active',updated:'2026-10-13',version:'0.1.0'},
 {id:'starter',name:'项目启动模板',description:'固定依赖版本，从同一套界面开始',kind:'项目模板',status:'archived',updated:'2026-10-10',version:'0.1.0'},
];
export function validateName(name,records){
 const value=name.trim();
 if(!value)return '请输入项目名称。';
 if(value.length>40)return '项目名称不能超过 40 个字符。';
 if(records.some(x=>x.name.toLocaleLowerCase()===value.toLocaleLowerCase()))return '已有同名项目，请使用另一个名称。';
 return '';
}
export function filterRecords(records,query='',status='all',kind='all'){
 const q=query.trim().toLocaleLowerCase();
 return records.filter(x=>(status==='all'||x.status===status)&&(kind==='all'||x.kind===kind)&&`${x.name} ${x.description} ${x.kind}`.toLocaleLowerCase().includes(q));
}
const projectNameCollator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
function calendarDateValue(value){
 // Records permit historical strings. Only compare actual YYYY-MM-DD dates;
 // leave unknown values unchanged and stable at the end in either direction.
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const time=Date.parse(`${value}T00:00:00.000Z`);
 return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value?time:null;
}
/** Sort a copy of the full filtered list; records and persistence keep their default order. */
export function sortProjectRecords(records,sort=null){
 if(!sort||!['name','updated'].includes(sort.columnKey))return [...records];
 const direction=sort.direction==='asc'?1:-1;
 return records.map((record,index)=>({record,index,date:sort.columnKey==='updated'?calendarDateValue(record.updated):null})).sort((a,b)=>{
  if(sort.columnKey==='name')return direction*projectNameCollator.compare(a.record.name,b.record.name)||a.index-b.index;
  if(a.date===null||b.date===null)return a.date===b.date?a.index-b.index:a.date===null?1:-1;
  return direction*(a.date-b.date)||a.index-b.index;
 }).map(({record})=>record);
}
/** Slice only after filtering and sorting the complete result; empty lists retain page 1. */
export function paginateProjectRecords(records,page=1,pageSize=10){
 const size=Number.isFinite(pageSize)&&pageSize>=1?Math.floor(pageSize):10;
 const totalPages=Math.max(1,Math.ceil(records.length/size));
 const currentPage=Number.isFinite(page)?Math.min(totalPages,Math.max(1,Math.floor(page))):1;
 return {page:currentPage,rows:records.slice((currentPage-1)*size,currentPage*size)};
}
export function isRecord(value){return !!value&&typeof value==='object'&&['id','name','description','kind','updated','version'].every(key=>typeof value[key]==='string')&&value.id.trim().length>0&&['active','draft','archived'].includes(value.status);}
export function decodeRecords(raw){
 if(raw===null){
  return initialRecords.map(record=>({...record}));
 }
 const data=JSON.parse(raw);
 if(!Array.isArray(data)){
  throw new TypeError('存档必须是项目记录数组。');
 }
 const invalidIndex=data.findIndex(record=>!isRecord(record));
 if(invalidIndex!==-1){
  throw new TypeError(`第 ${invalidIndex+1} 条项目记录格式异常；整份存档未加载。`);
 }
 const ids=new Set();
 for(const [index,record] of data.entries()){
  if(ids.has(record.id)){
   throw new TypeError(`第 ${index+1} 条项目记录 ID 重复；整份存档未加载。`);
  }
  ids.add(record.id);
 }
 return data;
}

export const recordsStorageKey='mono-records-v1';
const errorMessage=error=>error instanceof Error?error.message:String(error);

/** Absence may use examples; malformed or unreadable archives are protected as a whole. */
export function loadRecords(storage){
 let raw;
 try{
  raw=(storage??globalThis.localStorage).getItem(recordsStorageKey);
 }catch(error){
  return {status:'read-error',records:[],message:errorMessage(error)};
 }
 try{
  return {status:raw===null?'missing':'ready',records:decodeRecords(raw)};
 }catch(error){
  return {status:'invalid',records:[],raw,message:errorMessage(error)};
 }
}

/** Called only after explicit confirmation. Keep the exact original before replacing it. */
export function restoreDefaultRecords(loaded,storage){
 let backupKey;
 try{
  if(loaded.status!=='invalid'){
   throw new Error('请先成功读取异常存档，再恢复示例。');
  }
  const target=storage??globalThis.localStorage;
  if(target.getItem(recordsStorageKey)!==loaded.raw){
   throw new Error('原存档已变化，请重新读取后再决定是否恢复示例。');
  }
  const records=decodeRecords(null);
  const replacement=JSON.stringify(records);
  const candidate=`${recordsStorageKey}-backup-${globalThis.crypto.randomUUID()}`;
  if(target.getItem(candidate)!==null){
   throw new Error('备份位置已存在，未修改原存档。');
  }
  target.setItem(candidate,loaded.raw);
  backupKey=candidate;
  target.setItem(recordsStorageKey,replacement);
  return {ok:true,records,backupKey};
 }catch(error){
  return {ok:false,message:errorMessage(error),backupKey};
 }
}
/** Device-local calendar date; existing persisted date strings are left unchanged. */
export function formatLocalDate(date=new Date()){
 return `${String(date.getFullYear()).padStart(4,'0')}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
