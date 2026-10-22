export const initialRecords = [
 {id:'desktop',name:'Desktop Studio',description:'通用桌面工作台 · 第一份视觉样板',kind:'桌面应用',status:'active',updated:'2026-10-18',version:'0.1.0'},
 {id:'files',name:'文件整理助手',description:'批量分类、重命名与本地文件管理',kind:'效率工具',status:'active',updated:'2026-10-17',version:'0.1.0'},
 {id:'assets',name:'素材管理器',description:'用一个轻量工作区整理灵感与素材',kind:'桌面应用',status:'draft',updated:'2026-10-16',version:'0.1.0'},
 {id:'batch',name:'批量处理工作台',description:'列表、详情与任务操作的组合示例',kind:'效率工具',status:'active',updated:'2026-10-15',version:'0.1.0'},
 {id:'notes',name:'个人知识库',description:'内容优先的本地阅读与整理空间',kind:'桌面应用',status:'draft',updated:'2026-10-14',version:'0.1.0'},
 {id:'system',name:'Mono Design System',description:'公共组件、设计参数与页面模式',kind:'组件库',status:'active',updated:'2026-10-13',version:'0.1.0'},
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
export function isRecord(value){return !!value&&typeof value==='object'&&['id','name','description','kind','updated','version'].every(key=>typeof value[key]==='string')&&['active','draft','archived'].includes(value.status);}
export function decodeRecords(raw){
 if(raw===null)return initialRecords.map(x=>({...x}));
 try{const data=JSON.parse(raw);return Array.isArray(data)&&data.every(isRecord)?data:initialRecords.map(x=>({...x}));}catch{return initialRecords.map(x=>({...x}));}
}
/** Device-local calendar date; existing persisted date strings are left unchanged. */
export function formatLocalDate(date=new Date()){
 return `${String(date.getFullYear()).padStart(4,'0')}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
