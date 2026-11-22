// Optional real archive regression. Synthetic projects stay in a unique ignored task directory.
import fs from 'node:fs/promises';import path from 'node:path';import crypto from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';import {chromium} from 'playwright';import assert from 'node:assert/strict';
import {root,verifyArchive,pinnedArchive} from './lib.mjs';
import {checkInstalledArchive} from './consumer-archive.mjs';
import {checkGuidelineLinks} from './guideline-links.mjs';
import {checkTemplateConsumer} from './check-template-consumer.mjs';
import {checkRound7Consumer} from './package-consumer-round7.mjs';
import {checkRound8Consumer} from './package-consumer-round8.mjs';
import {checkRound9Consumer} from './package-consumer-round9.mjs';
import {checkConsistencyConsumer} from './package-consumer-consistency.mjs';
import {packageCapabilities} from './package-capabilities.mjs';
import {checkInputFocusConsumer} from './package-consumer-input-focus.mjs';
import {checkLongSelectConsumer} from './package-consumer-select-long-value.mjs';
import {checkDialogDismissConsumer} from './package-consumer-dialog-dismiss.mjs';
const npmCli=process.env.npm_execpath;
const previewPort=Number(process.env.SUKIT_CONSUMER_PORT??5186);
if(!Number.isInteger(previewPort)||previewPort<1024||previewPort>65535)throw new Error('SUKIT_CONSUMER_PORT must be an integer from 1024 to 65535.');
const previewUrl=`http://127.0.0.1:${previewPort}`;
if(process.argv.length>3)throw new Error('Usage: npm run test:package -- [path/to/sukit-core-X.Y.Z.tgz]');
const suppliedArchive=process.argv[2]?path.resolve(process.argv[2]):null;
if(!npmCli||!path.isAbsolute(npmCli))throw new Error('Run this check with npm run test:package.');
await fs.access(npmCli);
await fs.mkdir(path.join(root,'.local'),{recursive:true});
const base=await fs.mkdtemp(path.join(root,'.local/package-consumer-')),packages=path.join(base,'test-packages'),consumer=path.join(base,'consumer'),out=path.join(base,'output');
await fs.mkdir(out,{recursive:true});
console.log(`Isolated package check: ${base}`);
const hash=async file=>crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
const json=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const write=async(file,value)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');};
const records=[];let preview,browser;
// Controlled React commits may follow a timer without advancing the deliberately
// paused page clock. Poll the observable value from Node before strict checks.
async function waitText(locator,expected){
 const deadline=Date.now()+5000;
 while(await locator.innerText()!==expected){
  if(Date.now()>=deadline){assert.equal(await locator.innerText(),expected);return;}
  await new Promise(resolve=>setTimeout(resolve,20));
 }
}
function run(label,command,args,cwd=root){
 console.log(`START ${label}`);
 const result=spawnSync(command,args,{cwd,encoding:'utf8',windowsHide:true,maxBuffer:12*1024*1024});
 const output=(result.stdout??'')+(result.stderr??'');
 records.push({label,status:result.status});
 // The output directory already exists; retain the exact command result for this experiment.
 return fs.writeFile(path.join(out,`package-${label}.log`),output).then(()=>{
  if(result.error)throw result.error;if(result.status!==0)throw new Error(`${label} failed (${result.status})\n${output}`);
  console.log(`PASS ${label}`);return output;
 });
}
const npm=(label,args,cwd)=>run(label,process.execPath,[npmCli,...args],cwd);
const suppliedOnly=!!suppliedArchive&&process.env.SUKIT_PROTECT_SUPPLIED_RELEASE_ONLY==='1';
const protectedFiles=['package.json','package-lock.json','packages/core/package.json','packages/core/src/version.ts'];
if(!suppliedOnly)protectedFiles.push(...(await fs.readdir(path.join(root,'releases'))).map(file=>path.join('releases',file)));
if(suppliedArchive)protectedFiles.push(suppliedArchive,suppliedArchive+'.json');
const protectedBefore=await Promise.all(protectedFiles.map(async file=>[file,await hash(path.resolve(root,file))]));
const core=await json(path.join(root,'packages/core/package.json'));
const versions=[],archives=[];
try{
 if(suppliedArchive){const meta=await verifyArchive(suppliedArchive);archives.push({archive:suppliedArchive,meta});versions.push(meta.version);}
 else {
 versions.push(`${core.version}-consumer-a`,`${core.version}-consumer-b`);
 await fs.mkdir(packages,{recursive:true});
 for(const version of versions){
  const copy=path.join(packages,version);await fs.mkdir(copy,{recursive:true});
  for(const name of ['src','docs','README.md','AGENTS.md','CHANGELOG.md'])await fs.cp(path.join(root,'packages/core',name),path.join(copy,name),{recursive:true});
  const manifest=await json(path.join(root,'packages/core/package.json'));manifest.version=version;await write(path.join(copy,'package.json'),manifest);
  await write(path.join(copy,'src/version.ts'),`// Isolated test version; not an official release.\nexport const uiVersion = '${version}' as const;\n`);
  const config=await json(path.join(root,'tsconfig.base.json'));Object.assign(config.compilerOptions,{declaration:true,outDir:'dist',rootDir:'src'});config.include=['src'];await write(path.join(copy,'tsconfig.json'),config);
  await run(`compile-${version}`,process.execPath,[path.join(root,'node_modules/typescript/bin/tsc'),'-p',path.join(copy,'tsconfig.json')],copy);
  for(const file of ['styles.css','tokens.css'])await fs.copyFile(path.join(copy,'src',file),path.join(copy,'dist',file));
  await fs.cp(path.join(root,'packages/core/dist/guidelines'),path.join(copy,'dist/guidelines'),{recursive:true});
  await npm(`pack-${version}`,['pack',copy,'--ignore-scripts','--workspaces=false','--pack-destination',packages],base);
  const archive=path.join(packages,pinnedArchive(version,manifest.name)),meta={name:manifest.name,version,sha256:await hash(archive),notes:'Isolated test package from current modified source. Not a historical or official release.'};
  await write(archive+'.json',meta);archives.push({archive,meta});
 }
 }
 const {capabilityScope,round7Capabilities,round8Capabilities,round9Capabilities,consistencyCapabilities,compactLogCapabilities=false,logToolbarCapabilities=false,stablePathBusyCapabilities=false,panelFillCapabilities=false,workbenchSizingCapabilities=false,modelessDialogCapabilities=false,inlineCheckboxCapabilities=false,logToneCapabilities=false,inputModalityCapabilities=false,formFocusCapabilities=false,defaultDialogDragCapabilities=false,dialogActivationCapabilities=false,selectLongValueCapabilities=false,dialogDismissCapabilities=false,dialogContainerFocus=false}=packageCapabilities({suppliedArchive,version:versions[0]});
 console.log(`Consumer capability scope: ${capabilityScope}`);
 const first=archives[0],pkgName=first.meta.name;
 const adaptPkg=text=>pkgName==='@sukit/core'?text:text.replaceAll('@sukit/core',pkgName);
 await fs.mkdir(path.join(consumer,'src'),{recursive:true});await fs.mkdir(path.join(consumer,'vendor'),{recursive:true});
 // Current source and exact fixed 0.4.1 share this contract; older archives do not.
 await write(path.join(consumer,'src/input-focus.tsx'),inputModalityCapabilities
  ?adaptPkg(await fs.readFile(path.join(root,'tests/package-consumer/input-focus.tsx'),'utf8'))
  :'export function InputFocusSample(_props:{formFocus:boolean}){return null;}\n');
 await write(path.join(consumer,'src/consistency.tsx'),consistencyCapabilities
  ?adaptPkg(await fs.readFile(path.join(root,'tests/package-consumer/consistency.tsx'),'utf8'))
  :'// Fixed archives keep their original API contract.\nexport function ConsistencySample(){return null;}\n');
 await write(path.join(consumer,'src/round7.tsx'),round7Capabilities
  ?adaptPkg(await fs.readFile(path.join(root,'tests/package-consumer/round7.tsx'),'utf8'))
  :'// Fixed 0.3.0 predates PathField and ResizablePanels; all existing fixtures remain active.\nexport function Round7Sample(){return null;}\n');
 await write(path.join(consumer,'src/round8.tsx'),round8Capabilities
  ?adaptPkg(await fs.readFile(path.join(root,'tests/package-consumer/round8.tsx'),'utf8'))
  :'// Fixed 0.3.0 predates TreeView, PathField and ResizablePanels; the complete previous suite stays active.\nexport function Round8Sample(){return null;}\n');
 await write(path.join(consumer,'src/round9.tsx'),round9Capabilities
  ?adaptPkg(await fs.readFile(path.join(root,'tests/package-consumer/round9.tsx'),'utf8')).replace('/* COMPACT_LOG_PROPS */',compactLogCapabilities?"density: 'compact',":'').replace('/* LOG_TOOLBAR_PROPS */',logToolbarCapabilities?"followControl: 'icon', actions: <IconButton icon=\"download\" label=\"请求包内日志导出\" size=\"sm\" onClick={() => setActionRequests(count => count + 1)}/>,":'')
  :'// Fixed 0.3.0 predates TaskList and LogView; the complete Rounds 1–6 suite stays active.\nexport function Round9Sample(){return null;}\n');
 await write(path.join(consumer,'src/select-long-value.tsx'),selectLongValueCapabilities?adaptPkg(await fs.readFile(path.join(root,'tests/package-consumer/select-long-value.tsx'),'utf8')):'export function SelectLongValueSample(){return null;}\n');
 await write(path.join(consumer,'src/dialog-activation.tsx'),dialogActivationCapabilities?adaptPkg(await fs.readFile(path.join(root,'tests/package-consumer/dialog-activation.tsx'),'utf8')):'export function DialogActivationSample(){return null;}\n');
 await write(path.join(consumer,'src/dialog-dismiss.tsx'),dialogDismissCapabilities?adaptPkg(await fs.readFile(path.join(root,'tests/package-consumer/dialog-dismiss.tsx'),'utf8')):'export function DialogDismissSample(){return null;}\n');
 for(const suffix of ['', '.json'])await fs.copyFile(first.archive+suffix,path.join(consumer,'vendor',path.basename(first.archive)+suffix));
 await write(path.join(consumer,'package.json'),{
  name:'sukit-isolated-consumer',version:'0.0.0',private:true,type:'module',
  scripts:{build:'tsc --noEmit && vite build'},dependencies:{[pkgName]:`file:vendor/${path.basename(first.archive)}`,react:'19.1.1','react-dom':'19.1.1'},
  devDependencies:{'@types/react':'19.1.10','@types/react-dom':'19.1.9','@types/node':'22.15.30',typescript:'5.8.3',vite:'7.3.6','@vitejs/plugin-react':'5.0.4'},
 });
 await write(path.join(consumer,'ui-system.json'),{schemaVersion:1,package:pkgName,version:first.meta.version,archive:`vendor/${path.basename(first.archive)}`,sha256:first.meta.sha256,history:[]});
 const config=await json(path.join(root,'tsconfig.base.json'));config.compilerOptions.noEmit=true;config.include=['src','vite.config.ts'];await write(path.join(consumer,'tsconfig.json'),config);
 await write(path.join(consumer,'vite.config.ts'),`import {defineConfig} from 'vite';import react from '@vitejs/plugin-react';export default defineConfig({plugins:[react()],base:'./',build:{target:'es2022'}});\n`);
 await write(path.join(consumer,'index.html'),'<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>隔离真实包消费测试（非完整应用）</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>');
 await write(path.join(consumer,'src/main.tsx'),`import React,{StrictMode,useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
import {Accordion,ActionButton,Badge,Button,Checkbox,Collapsible,Combobox,ConfirmDialog,ContextMenu,DataTable,Dialog,DropdownMenu,IconButton,${workbenchSizingCapabilities?'LogView,':''}Notice,NumberField,Page,Pagination,Panel,Popover,Progress,RadioGroup,SelectField,Skeleton,Slider,Spinner,Stack,Tabs,Text,TextField,ThemeProvider,ThemeToggle,Toast,ToastProvider,Tooltip,TooltipProvider,useToast,uiVersion,type AccordionItem,type AccordionProps,type CollapsibleProps,type Column,type ComboboxOption,type ComboboxProps,type ConfirmDialogProps,type DataTableProps,type DataTableSort,type DataTableSorting,type PaginationProps,type PopoverProps,type SelectFieldProps,type CheckboxProps,type CheckboxState,type RadioGroupProps,type TabsItem,type TabsProps,type TooltipProps,type DropdownMenuProps,type ContextMenuProps,type ContextMenuItem,type MenuItem,type NoticeProps,type NumberFieldProps,type SkeletonProps,type SliderProps,type SpinnerProps,type ProgressProps,type ToastProps,type ToastProviderProps,type ToastOptions,type ToastApi} from '${pkgName}';
import packageInfo from '${pkgName}/package.json';import '${pkgName}/styles.css';import '${pkgName}/tokens.css';
import {Round7Sample} from './round7';
import {Round8Sample} from './round8';
import {Round9Sample} from './round9';
import {ConsistencySample} from './consistency';
import {InputFocusSample} from './input-focus';
import {DialogActivationSample} from './dialog-activation';
import {DialogDismissSample} from './dialog-dismiss';
import {SelectLongValueSample} from './select-long-value';
const options:SelectFieldProps['options']=[{value:'desktop',label:'桌面应用'},{value:'tools',label:'效率工具'}];
const choices:RadioGroupProps['options']=[{value:'summary',label:'包内摘要',description:'纵向单选说明'},{value:'locked',label:'包内禁用单选',disabled:true},{value:'detail',label:'包内完整说明'}];
const checkboxLabel:CheckboxProps['label']='包内复选框';const tipSide:TooltipProps['side']='right';
const spinner:SpinnerProps={label:'包内内容加载中',size:'sm'},progress:ProgressProps={label:'包内确定进度',value:25,max:50,description:'仅展示调用方数值'},toastOptions:ToastOptions={tone:'positive'},duration:ToastProviderProps['duration']=1000;
const toastComponent:React.ComponentType<ToastProps>=Toast;if(typeof toastComponent!=='function')throw new Error('Missing public Toast export');
function Feedback(){const {toast,dismiss}:ToastApi=useToast(),last=useRef('');return <Stack gap={4}><Spinner {...spinner}/><Progress {...progress}/><Progress label="包内未知进度" value={null}/><Button loading size="sm">包内加载按钮</Button><Button onClick={()=>{last.current=toast('包内短通知',toastOptions);toast('包内短通知',toastOptions);}}>包内发送通知</Button><Button onClick={()=>{for(let index=1;index<=4;index++)toast('包内连续通知 '+index);}}>包内连续通知</Button><Button onClick={()=>dismiss(last.current)}>包内接口关闭通知</Button></Stack>;}
${panelFillCapabilities ? `function PanelFillSample(){const fill:NonNullable<React.ComponentProps<typeof Panel>['fill']>=true;return <div data-panel-fill-consumer style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',alignItems:'stretch',gap:20}}><Panel fill={fill} title="包内填充配置" footer={<Button>包内配置动作</Button>}><Stack gap={4}><Text>第一行完整配置。</Text><Text>第二行完整配置。</Text><Text>第三行完整配置。</Text></Stack></Panel><section style={{display:'grid',minWidth:0}}><Panel fill={fill} title="包内填充进度" footer={<Button>包内进度动作</Button>}><Text>短摘要。</Text></Panel></section></div>;}` : 'function PanelFillSample(){return null;}'}
${modelessDialogCapabilities ? `function ModelessSample(){const [open,setOpen]=useState(false),[runs,setRuns]=useState(0);return <Stack><Button onClick={()=>setOpen(true)}>打开包内参数工具</Button><Button onClick={()=>setRuns(n=>n+1)}>包内工作区动作</Button><output aria-label="包内工具求解次数">{runs}</output><Dialog modal={false} draggable size="wide" open={open} onOpenChange={setOpen} title="包内参数工具" description="非模态工具与主区共享一个页面。"><TextField label="包内工具线程" defaultValue="24"/><DropdownMenu trigger={<IconButton label="包内工具菜单" icon="more"/>} items={[{id:'read',label:'包内工具检查',onSelect:()=>{}}]}/></Dialog></Stack>;}` : 'function ModelessSample(){return null;}'}
${inlineCheckboxCapabilities ? `function InlineCheckboxSample(){const [checked,setChecked]=useState(false);const layout:CheckboxProps['descriptionLayout']='inline';return <Checkbox label="包内行内说明" description="标签右侧说明" descriptionLayout={layout} checked={checked} onCheckedChange={next=>setChecked(next===true)}/>;}` : 'function InlineCheckboxSample(){return null;}'}
${workbenchSizingCapabilities ? `function SizingSample(){const [open,setOpen]=useState(false);return <><div data-page-fill-host style={{height:280}}><Page fill><div style={{flex:1}}>包内满高页面</div></Page></div><LogView viewportHeight={410} label="包内尺寸日志" streamKey="sizing" follow={false} onFollowChange={()=>{}} entries={[{id:"info",timestamp:"10:00",level:"info",message:"信息日志"},${logToneCapabilities?'{id:"progress",timestamp:"10:01",level:"progress",message:"进度日志"},':''}{id:"warning",timestamp:"10:01",level:"warning",message:"警告日志"},{id:"error",timestamp:"10:02",level:"error",message:"错误日志"}]} density="compact"/><Button onClick={()=>setOpen(true)}>打开包内宽弹窗</Button><Dialog open={open} onOpenChange={setOpen} title="包内宽弹窗" size="wide" draggable><Text>宽表单内容保留视口边界。</Text></Dialog></>;}` : 'function SizingSample(){return null;}'}
function NoticeSample(){const [visible,setVisible]=useState(true),[requests,setRequests]=useState(0);
const notice:NoticeProps={tone:'info',title:'包内可关闭提示',children:'等待使用者手动关闭，不随通知计时消失。',dismissLabel:'关闭包内可关闭提示',onDismiss:()=>setVisible(false)};
return <Stack gap={4}><Notice title="包内旧提示">未提供关闭回调的原有用法。</Notice><Notice title="包内拒绝关闭提示" onDismiss={()=>setRequests(value=>value+1)}>父组件保留提示，关闭只发送请求。</Notice><output aria-label="包内提示关闭请求">{requests}</output>{visible&&<Notice {...notice}/>}<Button onClick={()=>setVisible(true)}>恢复包内提示</Button></Stack>;}
type SortRow={id:string;name:string};
const sortRows:readonly SortRow[]=Object.freeze([Object.freeze({id:'two-first',name:'项目 2'}),Object.freeze({id:'ten',name:'项目 10'}),Object.freeze({id:'two-second',name:'项目 2'})]);
const sortColumns:readonly Column<SortRow>[]=[{key:'name',heading:'包内名称',sortable:true,cell:row=>row.name},{key:'id',heading:'记录标识',cell:row=>row.id}];
const nameCollator=new Intl.Collator('zh-CN',{numeric:true});
function SortingSample(){const [sort,setSort]=useState<DataTableSort|null>(null);const sorting:DataTableSorting={sort,onSortChange:setSort};
// The consumer owns comparison and copy sorting; the package only renders the controlled state.
const rows=sort?[...sortRows].sort((a,b)=>(sort.direction==='asc'?1:-1)*nameCollator.compare(a.name,b.name)):sortRows;
const legacy:DataTableProps<SortRow>={rows:sortRows,columns:sortColumns,getKey:row=>row.id,caption:'包内旧表格'};
return <Stack gap={4}><DataTable rows={rows} columns={sortColumns} getKey={row=>row.id} caption="包内排序表格" {...sorting}/><DataTable {...legacy}/></Stack>;}
const pageSizes:PaginationProps['pageSizeOptions']=[5,10,20];
const paginationItems=Array.from({length:12},(_,index)=>index+1);
function PaginationSample(){const [page,setPage]=useState(1),[pageSize,setPageSize]=useState(5),[rejectedPages,setRejectedPages]=useState<number[]>([]),[emptyRequests,setEmptyRequests]=useState(0);
const pagination:PaginationProps={label:'包内分页',page,pageSize,totalItems:paginationItems.length,onPageChange:setPage,pageSizeOptions:pageSizes,onPageSizeChange:value=>{setPageSize(value);setPage(1);}};
// The consumer owns slicing and resets; the public control only requests changes.
return <Stack gap={4}><Pagination {...pagination}/><output aria-label="包内当前页记录">{paginationItems.slice((page-1)*pageSize,page*pageSize).join(',')}</output>
<Pagination label="包内拒绝分页" page={1} pageSize={5} totalItems={12} onPageChange={value=>setRejectedPages(values=>[...values,value])}/><output aria-label="包内分页请求">{rejectedPages.join(',')}</output>
<Pagination label="包内空分页" page={1} pageSize={5} totalItems={0} onPageChange={()=>setEmptyRequests(value=>value+1)}/><output aria-label="包内空分页请求">{emptyRequests}</output></Stack>;}
function NumericSample(){const [value,setValue]=useState<number|null>(null),[reject,setReject]=useState(false),[requests,setRequests]=useState<(number|null)[]>([]),[commits,setCommits]=useState<number[]>([]);
const request:NumberFieldProps['onValueChange']=next=>{setRequests(values=>[...values,next]);if(!reject)setValue(next);};
const number:NumberFieldProps={label:'包内精确数值',value,onValueChange:request,min:-1,max:1,step:0.1,showStepper:true,description:'输入草稿在提交时归一化，消费方决定是否接受。'};
// Null is a consumer decision: display an unset state and disable the numeric-only Slider without emitting a value.
const slider:SliderProps={label:'包内滑块数值',value:value??-1,onValueChange:request,onValueCommit:next=>setCommits(values=>[...values,next]),min:-1,max:1,step:0.1,disabled:value===null,unit:'倍'};
return <Stack gap={4}><NumberField {...number}/><Slider {...slider}/><output aria-label="包内已提交数值">{value===null?'未设置':String(value)}</output><output aria-label="包内数值请求">{JSON.stringify(requests)}</output><output aria-label="包内滑块完成">{JSON.stringify(commits)}</output>
<Checkbox label="拒绝包内数值更新" checked={reject} onCheckedChange={next=>setReject(next===true)}/><Button onClick={()=>{setValue(0.2);setReject(false);setRequests([]);setCommits([]);}}>重置包内数值</Button><Button onClick={()=>setValue(null)}>清空包内数值</Button></Stack>;}
function PopoverSample({prefix}:{prefix:string}){const [open,setOpen]=useState(false),[checked,setChecked]=useState(true),[value,setValue]=useState<number|null>(0.2),[kind,setKind]=useState('desktop');
const [rejectOpen,setRejectOpen]=useState(false),[rejectClose,setRejectClose]=useState(false),[requests,setRequests]=useState<boolean[]>([]),[commits,setCommits]=useState<number[]>([]),[clicks,setClicks]=useState(0),[triggerClicks,setTriggerClicks]=useState(0);const triggerRef=useRef<HTMLButtonElement>(null);
const popover:PopoverProps={title:prefix+'列设置',description:'复选框可连续调整，输入与选择复用公共组件。',open,onOpenChange:next=>{setRequests(values=>[...values,next]);if(!(next?rejectOpen:rejectClose))setOpen(next);},trigger:<Button ref={triggerRef} onClick={()=>{if(triggerRef.current)setTriggerClicks(count=>count+1);}}>打开{prefix}</Button>,children:<Stack gap={4}>
<TextField label={prefix+'说明'} autoFocus defaultValue="包内组合"/><Checkbox label={prefix+'状态列'} checked={checked} onCheckedChange={next=>setChecked(next===true)}/>
<NumberField label={prefix+'精确值'} value={value} onValueChange={setValue} min={-1} max={1} step={0.1} showStepper/><Slider label={prefix+'滑块'} value={value??-1} disabled={value===null} onValueChange={setValue} onValueCommit={next=>setCommits(values=>[...values,next])} min={-1} max={1} step={0.1}/>
<SelectField label={prefix+'类型'} value={kind} onValueChange={setKind} options={options}/><Checkbox label={prefix+'拒绝关闭'} checked={rejectClose} onCheckedChange={next=>setRejectClose(next===true)}/><Button onClick={()=>setOpen(false)}>完成{prefix}</Button></Stack>};
return <Stack gap={4}><Checkbox label={prefix+'拒绝打开'} checked={rejectOpen} onCheckedChange={next=>setRejectOpen(next===true)}/><Popover {...popover}/><TextField label={prefix+'外部输入'}/><Button onClick={()=>setClicks(count=>count+1)}>{prefix}外部动作</Button>
<output aria-label={prefix+'开关请求'}>{JSON.stringify(requests)}</output><output aria-label={prefix+'完成值'}>{JSON.stringify(commits)}</output><output aria-label={prefix+'点击次数'}>{clicks}</output><output aria-label={prefix+'触发次数'}>{triggerClicks}</output>
<Button onClick={()=>{setOpen(false);setValue(0.2);setChecked(true);setKind('desktop');setRejectOpen(false);setRejectClose(false);setRequests([]);setCommits([]);setClicks(0);setTriggerClicks(0);}}>重置{prefix}</Button></Stack>;}
const localProjects:readonly ComboboxOption[]=Object.freeze([{value:'desktop',label:'桌面应用'},{value:'pin',label:'Pin 工作台'},{value:'disabled',label:'禁用项目',disabled:true},{value:'duplicate-a',label:'同名项目'},{value:'duplicate-b',label:'同名项目'},{value:'long',label:'中文长名称项目用于检查真实包候选列表可读性与内部滚动'}]);
function ComboboxSample({prefix}:{prefix:string}){const [value,setValue]=useState<string|null>('desktop'),[reject,setReject]=useState(false),[disabled,setDisabled]=useState(false),[removed,setRemoved]=useState(false),[requests,setRequests]=useState<(string|null)[]>([]),[result,setResult]=useState(''),[submits,setSubmits]=useState(0);
const formId=prefix+'-form';const combobox:ComboboxProps={label:prefix+'项目',value,onValueChange:next=>{setRequests(values=>[...values,next]);if(!reject)setValue(next);},options:removed?localProjects.filter(option=>option.value!==value):localProjects,name:'project',form:formId,required:true,disabled,clearable:true,size:'md',placeholder:'输入本地项目名称',description:'只提交有效的已选 ID，查询文本不进入表单。'};
return <Stack gap={4}><Combobox {...combobox}/><output aria-label={prefix+'已选ID'}>{value===null?'null':value}</output><output aria-label={prefix+'选择请求'}>{JSON.stringify(requests)}</output>
<form id={formId} onSubmit={event=>{event.preventDefault();setResult(JSON.stringify([...new FormData(event.currentTarget)]));setSubmits(count=>count+1);}}><Button type="submit">提交{prefix}</Button><Button type="reset">原生重置{prefix}</Button><output aria-label={prefix+'表单结果'}>{result}</output><output aria-label={prefix+'提交次数'}>{submits}</output></form>
<Checkbox label={prefix+'拒绝更新'} checked={reject} onCheckedChange={next=>setReject(next===true)}/><Checkbox label={prefix+'整组禁用'} checked={disabled} onCheckedChange={next=>setDisabled(next===true)}/><Button onClick={()=>setRemoved(true)}>移除{prefix}当前项</Button><Button onClick={()=>{setValue('desktop');setReject(false);setDisabled(false);setRemoved(false);setRequests([]);setResult('');setSubmits(0);}}>重置{prefix}</Button><Button>离开{prefix}</Button></Stack>;}
function FoldingSample(){const [open,setOpen]=useState(true),[reject,setReject]=useState(false),[disabled,setDisabled]=useState(false),[requests,setRequests]=useState<boolean[]>([]),[include,setInclude]=useState(true),[copies,setCopies]=useState<number|null>(3),[project,setProject]=useState<string|null>('desktop'),[details,setDetails]=useState(''),[result,setResult]=useState(''),[submits,setSubmits]=useState(0);
const [group,setGroup]=useState<string|null>('rules'),[rejectGroup,setRejectGroup]=useState(false),[groupRequests,setGroupRequests]=useState<(string|null)[]>([]);
const collapsible:CollapsibleProps={title:'包内高级选项',description:'关闭时卸载字段，值由消费方持有。',open,onOpenChange:next=>{setRequests(values=>[...values,next]);if(!reject)setOpen(next);},disabled,children:<Stack gap={4}><Checkbox label="包内高级启用" checked={include} onCheckedChange={next=>setInclude(next===true)} name="include" value="yes"/><NumberField label="包内高级份数" value={copies} onValueChange={setCopies} min={1} max={10} name="copies"/><Combobox label="包内高级项目" value={project} onValueChange={setProject} options={localProjects} name="project" required/><TextField label="包内高级必填说明" name="details" required value={details} onChange={event=>setDetails(event.target.value)}/></Stack>};
const items:readonly AccordionItem[]=[{id:'rules',title:'包内参数规则',content:<Text>包内参数规则内容</Text>},{id:'loading',title:'包内加载规则',content:<Text>包内加载规则内容</Text>},{id:'locked',title:'包内禁用分组',content:<Text>包内禁用分组内容</Text>,disabled:true}];
const accordion:AccordionProps={value:group,onValueChange:next=>{setGroupRequests(values=>[...values,next]);if(!rejectGroup)setGroup(next);},items,headingLevel:4};
return <Stack gap={4}><form aria-label="包内折叠表单" onSubmit={event=>{event.preventDefault();setResult(JSON.stringify([...new FormData(event.currentTarget)]));setSubmits(value=>value+1);}}><Stack gap={4}><TextField label="包内基础说明" name="base" defaultValue="always"/><Collapsible {...collapsible}/><Button type="submit">提交包内折叠表单</Button></Stack></form>
<Checkbox label="拒绝包内折叠切换" checked={reject} onCheckedChange={next=>setReject(next===true)}/><Checkbox label="禁用包内折叠触发器" checked={disabled} onCheckedChange={next=>setDisabled(next===true)}/><Button onClick={()=>setOpen(false)}>包内外部收起</Button><Button onClick={()=>setOpen(true)}>包内外部展开</Button><Button onPointerDown={event=>event.preventDefault()} onClick={()=>setOpen(false)}>包内程序收起</Button>
<output aria-label="包内折叠请求">{JSON.stringify(requests)}</output><output aria-label="包内折叠已接受份数">{copies}</output><output aria-label="包内折叠表单结果">{result}</output><output aria-label="包内折叠提交次数">{submits}</output>
<Accordion {...accordion}/><Checkbox label="拒绝包内分组切换" checked={rejectGroup} onCheckedChange={next=>setRejectGroup(next===true)}/><Button onClick={()=>setGroup('locked')}>包内外部展开禁用组</Button><Button onClick={()=>setGroup('missing')}>包内外部未知组</Button><output aria-label="包内分组值">{group??'null'}</output><output aria-label="包内分组请求">{JSON.stringify(groupRequests)}</output>
<Button onClick={()=>{setOpen(true);setReject(false);setDisabled(false);setRequests([]);setInclude(true);setCopies(3);setProject('desktop');setDetails('');setResult('');setSubmits(0);setGroup('rules');setRejectGroup(false);setGroupRequests([]);}}>重置包内折叠组合</Button></Stack>;}
const skeletonText:SkeletonProps={variant:'text',size:'sm',lines:2},skeletonList:SkeletonProps={variant:'list',size:'md',lines:2},skeletonBlock:SkeletonProps={variant:'block',size:'lg'};
function SkeletonSample(){return <div data-testid="package-skeletons"><Stack gap={4}><Skeleton {...skeletonText}/><Skeleton {...skeletonList}/><Skeleton {...skeletonBlock}/></Stack></div>;}
function TabsSample(){const [value,setValue]=useState<string|null>('parameters'),[reject,setReject]=useState(false),[requests,setRequests]=useState<(string|null)[]>([]),[copies,setCopies]=useState<number|null>(3),[project,setProject]=useState<string|null>('desktop'),[details,setDetails]=useState(''),[submits,setSubmits]=useState(0);
const items:readonly TabsItem[]=[{value:'parameters',label:'包内参数',content:<Stack><NumberField label="包内标签份数" value={copies} onValueChange={setCopies} name="copies" min={1} max={10}/><Combobox label="包内标签项目" value={project} onValueChange={setProject} name="project" options={localProjects} required/><TextField label="包内标签必填" name="details" value={details} onChange={event=>setDetails(event.target.value)} required/></Stack>},{value:'preview',label:'包内预览',content:<Text>包内预览已接受份数 {copies}</Text>},{value:'locked',label:'包内禁用标签',disabled:true,content:<Text>包内外部禁用内容</Text>}];
const tabs:TabsProps={label:'包内内容标签',value,onValueChange:next=>{setRequests(values=>[...values,next]);if(!reject)setValue(next);},items};
return <Stack><form aria-label="包内标签表单" onSubmit={event=>{event.preventDefault();setSubmits(count=>count+1);}}><Tabs {...tabs}/><Button type="submit">提交包内标签表单</Button></form><Checkbox label="拒绝包内标签切换" checked={reject} onCheckedChange={next=>setReject(next===true)}/><Button onPointerDown={event=>event.preventDefault()} onClick={()=>setValue('preview')}>包内程序切换标签</Button><Button onClick={()=>setValue('locked')}>包内显示禁用标签</Button><Button onClick={()=>setValue('missing')}>包内显示未知标签</Button><Button onClick={()=>{setValue('parameters');setReject(false);setRequests([]);setCopies(3);setProject('desktop');setDetails('');setSubmits(0);}}>重置包内标签组合</Button><output aria-label="包内标签值">{value??'null'}</output><output aria-label="包内标签请求">{JSON.stringify(requests)}</output><output aria-label="包内标签提交次数">{submits}</output><output aria-label="包内标签已接受份数">{copies}</output></Stack>;}
function ConfirmSample(){const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[reject,setReject]=useState(false),[fail,setFail]=useState(true),[intent,setIntent]=useState<'confirm'|'delete'>('delete'),[count,setCount]=useState(0),[closeRequests,setCloseRequests]=useState(0);
const confirm:ConfirmDialogProps={open,onOpenChange:next=>{if(!next)setCloseRequests(value=>value+1);if(!reject)setOpen(next);},title:'包内确认动作',description:'动作与完成状态由消费方管理。',confirmLabel:'执行包内动作',intent,busy,error,onConfirm:()=>{setBusy(true);setError('');setCount(value=>value+1);window.setTimeout(()=>{setBusy(false);if(fail)setError('包内模拟失败，请重试');else setOpen(false);},300);},children:<Text>当前目标：包内示例记录</Text>};
return <Stack><Checkbox label="包内确认拒绝关闭" checked={reject} onCheckedChange={next=>setReject(next===true)}/><Checkbox label="包内确认模拟失败" checked={fail} onCheckedChange={next=>setFail(next===true)}/><Button onClick={()=>{setIntent('confirm');setOpen(true);setError('');}}>打开包内普通确认</Button><Button onClick={()=>{setIntent('delete');setOpen(true);setError('');}}>打开包内删除确认</Button><output aria-label="包内确认执行次数">{count}</output><output aria-label="包内确认关闭请求">{closeRequests}</output><ConfirmDialog {...confirm}/></Stack>;}
function Consumer(){const [open,setOpen]=useState(false),[name,setName]=useState('tgz 字段'),[kind,setKind]=useState('desktop');
const [checked,setChecked]=useState<CheckboxState>('indeterminate'),[display,setDisplay]=useState('summary'),[formResult,setFormResult]=useState(''),[menuCount,setMenuCount]=useState(0);
const actions:DropdownMenuProps['items']=[{id:'open',label:'从消费包菜单打开弹窗',onSelect:()=>setOpen(true)},{id:'locked',label:'包内禁用菜单项',disabled:true,onSelect:()=>setMenuCount(100)},{id:'copy',action:'copy',onSelect:()=>setMenuCount(n=>n+1)},{id:'separator',type:'separator'},{id:'delete',action:'delete',onSelect:()=>setMenuCount(n=>n+1)}];
const contextItems:readonly ContextMenuItem[]=actions satisfies readonly MenuItem[];const contextLabel:ContextMenuProps['label']='包内右键操作';
return <Page narrow><Panel title="隔离真实包消费测试（非完整应用）"><Stack gap={5}>
<Text>仅安装测试 .tgz；没有源码 alias</Text><Badge>渲染标识 {uiVersion}</Badge><output aria-label="安装版本">{packageInfo.version}</output><ThemeToggle/>
<TextField label="消费项目名称" value={name} onChange={event=>setName(event.target.value)}/><Button onPointerDown={event=>event.preventDefault()}>消费包保留焦点</Button>
<SelectField label="消费项目类型" value={kind} onValueChange={setKind} options={options}/><Button onClick={()=>setOpen(true)}>打开消费包弹窗</Button>
<form onSubmit={event=>{event.preventDefault();setFormResult(JSON.stringify([...new FormData(event.currentTarget)]));}}><Stack gap={4}>
<Checkbox label={checkboxLabel} checked={checked} onCheckedChange={setChecked} name="include" value="yes"/><RadioGroup label="包内单选组" value={display} onValueChange={setDisplay} options={choices} name="display" required/>
<Button type="submit">提交包内选择</Button><output aria-label="包内表单结果">{formResult}</output></Stack></form>
<Tooltip content="包内说明提示" side={tipSide}><IconButton label="包内提示触发器" icon="info"/></Tooltip>
<DropdownMenu trigger={<IconButton label="包内更多操作" icon="more"/>} tooltip="包内菜单提示" items={actions}/><output aria-label="包内菜单次数">{menuCount}</output>
<ContextMenu label={contextLabel} items={contextItems} trigger={<div tabIndex={0} aria-label="包内右键区域"><Text>在此右键或使用菜单键</Text></div>}/>
<Feedback/>
<NoticeSample/>
<PanelFillSample/><SizingSample/><ModelessSample/><InlineCheckboxSample/>
<SortingSample/>
<PaginationSample/>
<NumericSample/>
<PopoverSample prefix="包内浮层"/>
<ComboboxSample prefix="包内搜索"/>
<FoldingSample/>
<SkeletonSample/>
<TabsSample/>
<ConfirmSample/>
<Round7Sample/>
<Round8Sample/>
<Round9Sample/>
<ConsistencySample/>
<InputFocusSample formFocus={${formFocusCapabilities}}/>
<DialogActivationSample/>
<DialogDismissSample/>
<SelectLongValueSample/>
<Dialog open={open} onOpenChange={setOpen} title="消费包 Portal" footer={<ActionButton action="cancel" onClick={()=>setOpen(false)}/>}><Stack gap={4}><TextField label="包内弹窗名称" autoFocus/><SelectField label="包内弹窗类型" value={kind} onValueChange={setKind} options={options}/><PopoverSample prefix="包内弹窗浮层"/><ComboboxSample prefix="包内弹窗搜索"/>{Array.from({length:40},(_,index)=><Text key={index}>包内弹窗长内容 {index+1}</Text>)}</Stack></Dialog>
</Stack></Panel><Stack gap={5}>{Array.from({length:60},(_,index)=><Text key={index}>包内独立 Page 长内容 {index+1}</Text>)}<Text>消费 Page 末尾</Text></Stack></Page>;}
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><TooltipProvider><ToastProvider duration={duration}><Consumer/></ToastProvider></TooltipProvider></ThemeProvider></StrictMode>);\n`);

 const install=label=>npm(`install-${label}`,['install','--prefer-offline','--ignore-scripts','--no-audit','--no-fund','--workspaces=false'],consumer);
 const build=label=>npm(`build-${label}`,['run','build'],consumer);
 const installed=async()=>json(path.join(consumer,'node_modules',pkgName,'package.json'));
 const checks=async(expected,label)=>{
  const location=path.join(consumer,'node_modules',pkgName),manifest=await installed();assert.equal(manifest.version,expected);assert.equal((await fs.lstat(location)).isSymbolicLink(),false);
  const archive=archives.find(entry=>entry.meta.version===expected).archive;
  records.push({label:`installed-archive-${label}`,...await checkInstalledArchive(consumer,archive)});
  for(const file of [manifest.exports['.'].import,manifest.exports['.'].types,manifest.exports['./styles.css'],manifest.exports['./tokens.css'],'README.md','docs/API.md','docs/components/Collapsible.md','docs/components/Accordion.md','docs/components/Skeleton.md','docs/components/Tabs.md','docs/components/ConfirmDialog.md','dist/guidelines/DESIGN.md'])await fs.access(path.join(location,file));
  if(round7Capabilities)for(const file of ['docs/components/PathField.md','docs/components/ResizablePanels.md'])await fs.access(path.join(location,file));
  if(round8Capabilities)await fs.access(path.join(location,'docs/components/TreeView.md'));
  if(round9Capabilities){
   for(const file of ['docs/components/TaskList.md','docs/components/LogView.md','dist/extensions/TaskList.js','dist/extensions/TaskList.d.ts','dist/extensions/LogView.js','dist/extensions/LogView.d.ts'])await fs.access(path.join(location,file));
   const api=await fs.readFile(path.join(location,'docs/API.md'),'utf8');assert.match(api,/TaskList/);assert.match(api,/LogView/);
   const declarations=await fs.readFile(path.join(location,'dist/index.d.ts'),'utf8');assert.match(declarations,/extensions\/TaskList/);assert.match(declarations,/extensions\/LogView/);
  }
  const guidance=await fs.readdir(path.join(location,'dist/guidelines'));
  assert.ok(!guidance.some(name=>/VALIDATION|CHANGED-FILES|CURRENT-POLISH|ui-audit/.test(name)),'Historical reports must not be shipped as consumer guidance');
  const guidelineLinks = await checkGuidelineLinks(location);
  records.push({label:`guideline-links-${label}`,checked:guidelineLinks});
  console.log(`PASS guideline-links-${label}: ${guidelineLinks} package-local links`);
  const state=await json(path.join(consumer,'ui-system.json'));assert.equal(state.version,expected);
  const context=await browser.newContext({viewport:{width:1120,height:800}}),page=await context.newPage(),errors=[];
  const focused=async locator=>{await page.waitForFunction(el=>document.activeElement===el,await locator.elementHandle());assert.equal(await locator.evaluate(el=>document.activeElement===el),true);};
  page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  await page.goto(previewUrl+'/');await page.getByText('渲染标识 '+expected,{exact:true}).waitFor();assert.equal(await page.getByLabel('安装版本').innerText(),expected);
  assert.equal(await page.getByRole('spinbutton',{name:'包内精确数值',exact:true}).inputValue(),'');assert.equal(await page.getByRole('slider',{name:'包内滑块数值',exact:true}).isDisabled(),true);assert.equal(await page.getByLabel('包内数值请求',{exact:true}).innerText(),'[]');assert.equal(await page.getByLabel('包内滑块完成',{exact:true}).innerText(),'[]');
  await page.mouse.move(900,700);
  await page.mouse.wheel(0,600);
  await page.waitForFunction(()=>window.scrollY>100);
  await page.getByText('消费 Page 末尾',{exact:true}).scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
  await page.evaluate(()=>window.scrollTo(0,0));
  const field=page.getByRole('textbox',{name:'消费项目名称'});await field.focus();await field.evaluate(element=>element.setSelectionRange(1,4));await page.getByRole('button',{name:'消费包保留焦点'}).click();
  assert.equal(await field.evaluate(element=>document.activeElement===element&&element.selectionStart===1&&element.selectionEnd===4),true);
  // A flex item blockifies inline-flex; both computed values indicate the actual shared CSS.
  assert.ok(['flex','inline-flex'].includes(await page.getByRole('button',{name:'消费包保留焦点'}).evaluate(element=>getComputedStyle(element).display)));
  assert.ok(await field.evaluate(element=>getComputedStyle(element).getPropertyValue('--ui-control').trim()));
  await page.clock.install();
  const checkPopover=async(prefix,insideDialog=false)=>{
   const trigger=page.getByRole('button',{name:'打开'+prefix,exact:true}),panel=page.getByRole('dialog',{name:prefix+'列设置',exact:true});
   const close=panel.getByRole('button',{name:'关闭'+prefix+'列设置',exact:true}),openRequests=page.getByLabel(prefix+'开关请求',{exact:true});
   const parentRemains=async()=>{if(insideDialog)assert.equal(await page.locator('.ui-dialog[data-state="open"]').count(),1);};
   // A closing panel remains mounted during its 120 ms exit. Check beyond that
   // interval so an unexpected first-Escape dismissal cannot pass by presence alone.
   const remainsOpen=async()=>{await page.clock.runFor(200);assert.equal(await panel.count(),1);assert.equal(await panel.getAttribute('data-state'),'open');await parentRemains();};
   await page.getByRole('button',{name:'重置'+prefix,exact:true}).click();await page.getByRole('checkbox',{name:prefix+'拒绝打开',exact:true}).click();await trigger.click();
   assert.equal(await panel.count(),0);assert.equal(await trigger.getAttribute('aria-expanded'),'false');assert.deepEqual(JSON.parse(await openRequests.innerText()),[true]);assert.equal(await page.getByLabel(prefix+'触发次数',{exact:true}).innerText(),'1');
   await page.getByRole('checkbox',{name:prefix+'拒绝打开',exact:true}).click();await trigger.click();await panel.waitFor();
   assert.equal(await trigger.getAttribute('class'),'ui-button');assert.equal(await trigger.getAttribute('aria-haspopup'),'dialog');assert.equal(await trigger.getAttribute('aria-expanded'),'true');assert.equal(await trigger.getAttribute('aria-controls'),await panel.getAttribute('id'));
   assert.equal(await trigger.locator('button').count(),0);assert.equal(await panel.evaluate(el=>document.getElementById('root').contains(el)),false);assert.notEqual(await panel.getAttribute('aria-modal'),'true');
   assert.equal(await panel.evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');assert.ok(await panel.evaluate(el=>getComputedStyle(el).getPropertyValue('--ui-surface').trim()));
   await focused(panel.getByRole('textbox',{name:prefix+'说明',exact:true}));assert.equal(await close.getAttribute('class'),'ui-button');
   const column=panel.getByRole('checkbox',{name:prefix+'状态列',exact:true});await column.click();assert.equal(await column.getAttribute('aria-checked'),'false');await column.press('Space');assert.equal(await column.getAttribute('aria-checked'),'true');assert.equal(await panel.count(),1);
   const select=panel.getByRole('combobox',{name:prefix+'类型',exact:true});await select.click();await page.getByRole('listbox').waitFor();await page.keyboard.press('Escape');await page.locator('.ui-select-menu').waitFor({state:'detached'});assert.equal(await panel.count(),1);await focused(select);await parentRemains();
   const numeric=panel.getByRole('spinbutton',{name:prefix+'精确值',exact:true});await numeric.fill('0.8');await page.keyboard.press('Escape');await remainsOpen();assert.equal(await numeric.inputValue(),'0.2');
   await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});await focused(trigger);await parentRemains();
   await trigger.click();await panel.waitFor();const numericSlider=panel.getByRole('slider',{name:prefix+'滑块',exact:true});await numericSlider.focus();await page.keyboard.down('ArrowRight');assert.equal(await numericSlider.inputValue(),'0.3');await page.keyboard.press('Escape');await page.keyboard.up('ArrowRight');
   await remainsOpen();assert.equal(await page.getByLabel(prefix+'完成值',{exact:true}).innerText(),'[]');await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});await focused(trigger);
   await trigger.click();await panel.waitFor();const rejectClose=panel.getByRole('checkbox',{name:prefix+'拒绝关闭',exact:true});await rejectClose.click();await close.click();await remainsOpen();assert.equal(await trigger.getAttribute('aria-expanded'),'true');assert.equal(JSON.parse(await openRequests.innerText()).at(-1),false);
   await rejectClose.click();await close.click();await panel.waitFor({state:'detached'});await focused(trigger);await parentRemains();
   await trigger.click();await panel.waitFor();await panel.getByRole('button',{name:'完成'+prefix,exact:true}).click();await panel.waitFor({state:'detached'});await focused(trigger);
   await trigger.click();await panel.waitFor();await trigger.click();await panel.waitFor({state:'detached'});await focused(trigger);
   await trigger.click();await panel.waitFor();const outsideInput=page.getByRole('textbox',{name:prefix+'外部输入',exact:true});await outsideInput.click();await panel.waitFor({state:'detached'});await focused(outsideInput);await parentRemains();
   await trigger.click();await panel.waitFor();const outsideAction=page.getByRole('button',{name:prefix+'外部动作',exact:true});await outsideAction.click();await panel.waitFor({state:'detached'});assert.equal(await page.getByLabel(prefix+'点击次数',{exact:true}).innerText(),'1');await focused(outsideAction);await parentRemains();
   if(insideDialog){await trigger.click();await panel.waitFor();await remainsOpen();await page.locator('.ui-dialog-overlay[data-state="open"]').click({position:{x:8,y:8}});await panel.waitFor({state:'detached'});await parentRemains();}
   else{assert.equal(await page.locator('body').getAttribute('data-scroll-locked'),null);assert.notEqual(await page.locator('body').evaluate(el=>getComputedStyle(el).pointerEvents),'none');}
  };
  const checkCombobox=async(prefix,insideDialog=false)=>{
   const input=page.getByRole('combobox',{name:prefix+'项目',exact:true}),requests=page.getByLabel(prefix+'选择请求',{exact:true}),value=page.getByLabel(prefix+'已选ID',{exact:true});
   const submit=page.getByRole('button',{name:'提交'+prefix,exact:true}),form=page.locator('form').filter({has:submit}),result=page.getByLabel(prefix+'表单结果',{exact:true}),submits=page.getByLabel(prefix+'提交次数',{exact:true});
   const list=page.getByRole('listbox'),closed=async()=>{await page.locator('.ui-combobox-list').waitFor({state:'detached'});assert.equal(await input.getAttribute('aria-expanded'),'false');assert.equal(await input.getAttribute('aria-activedescendant'),null);};
   const formData=()=>form.evaluate(element=>[...new FormData(element)]);
   await page.getByRole('button',{name:'重置'+prefix,exact:true}).click();assert.equal(await input.inputValue(),'桌面应用');assert.equal(await value.innerText(),'desktop');assert.equal(await requests.innerText(),'[]');assert.deepEqual(await formData(),[['project','desktop']]);
   assert.equal(await input.getAttribute('name'),null);assert.ok(await input.getAttribute('aria-describedby'));assert.equal(await input.getAttribute('aria-autocomplete'),'list');assert.ok(await input.evaluate(el=>getComputedStyle(el).getPropertyValue('--ui-control').trim()));assert.equal(await input.evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');
   await input.click();await list.waitFor();assert.equal(await input.getAttribute('aria-expanded'),'true');assert.equal(await input.getAttribute('aria-controls'),await list.getAttribute('id'));assert.equal(await list.evaluate(el=>document.getElementById('root').contains(el)),false);assert.equal(await list.evaluate(el=>el.classList.contains('ui-combobox-list')),true);assert.equal(await list.evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');assert.equal(await list.getByRole('option').count(),6);assert.equal(await list.getByRole('option',{name:'禁用项目',exact:true}).getAttribute('aria-disabled'),'true');await focused(input);
   await input.fill('PIN');assert.equal(await list.getByRole('option').count(),1);assert.equal(await list.getByRole('option',{name:'Pin 工作台',exact:true}).count(),1);assert.deepEqual(await formData(),[['project','desktop']]);assert.equal(await requests.innerText(),'[]');
   await input.press('ArrowDown');assert.equal(await requests.innerText(),'[]');const activeId=await input.getAttribute('aria-activedescendant');assert.ok(activeId);assert.equal(await list.getByRole('option').getAttribute('id'),activeId);await focused(input);
   await input.press('Enter');await closed();assert.equal(await input.inputValue(),'Pin 工作台');assert.equal(await value.innerText(),'pin');assert.deepEqual(JSON.parse(await requests.innerText()),['pin']);assert.deepEqual(await formData(),[['project','pin']]);
   await input.click();await list.getByRole('option',{name:'Pin 工作台',exact:true}).click();await closed();assert.deepEqual(JSON.parse(await requests.innerText()),['pin']);await input.fill('');assert.equal(await list.getByRole('option').count(),6);assert.deepEqual(await formData(),[['project','pin']]);assert.deepEqual(JSON.parse(await requests.innerText()),['pin']);
   await input.fill('未命中的查询');assert.equal(await list.getByRole('option').count(),0);assert.equal(await input.getAttribute('aria-activedescendant'),null);await input.press('Enter');assert.deepEqual(JSON.parse(await requests.innerText()),['pin']);assert.equal(await submits.innerText(),'0');assert.deepEqual(await formData(),[['project','pin']]);
   await input.press('Escape');await closed();assert.equal(await input.inputValue(),'Pin 工作台');await focused(input);if(insideDialog){await page.clock.runFor(200);assert.equal(await page.locator('.ui-dialog[data-state="open"]').count(),1);}
   await input.fill('未提交编辑');await input.press('Tab');await closed();assert.equal(await input.inputValue(),'Pin 工作台');assert.deepEqual(await formData(),[['project','pin']]);
   await submit.click();assert.deepEqual(JSON.parse(await result.innerText()),[['project','pin']]);assert.equal(await submits.innerText(),'1');
   await input.fill('同名');assert.equal(await list.getByRole('option',{name:'同名项目',exact:true}).count(),2);await list.getByRole('option',{name:'同名项目',exact:true}).nth(1).click();await closed();assert.equal(await value.innerText(),'duplicate-b');assert.deepEqual(await formData(),[['project','duplicate-b']]);
   await page.getByRole('checkbox',{name:prefix+'拒绝更新',exact:true}).click();await input.fill('Pin');await list.getByRole('option',{name:'Pin 工作台',exact:true}).click();await closed();assert.equal(await input.inputValue(),'同名项目');assert.equal(await value.innerText(),'duplicate-b');assert.deepEqual(await formData(),[['project','duplicate-b']]);assert.equal(JSON.parse(await requests.innerText()).at(-1),'pin');
   const clear=page.getByRole('button',{name:'清除'+prefix+'项目选择',exact:true});await clear.click();assert.equal(await value.innerText(),'duplicate-b');assert.deepEqual(await formData(),[['project','duplicate-b']]);assert.equal(JSON.parse(await requests.innerText()).at(-1),null);
   await page.getByRole('checkbox',{name:prefix+'拒绝更新',exact:true}).click();await clear.click();assert.equal(await value.innerText(),'null');assert.equal(await input.inputValue(),'');assert.deepEqual(await formData(),[['project','']]);
   await form.evaluate(element=>element.requestSubmit());assert.equal(await submits.innerText(),'1');await focused(input);await submit.click();assert.equal(await submits.innerText(),'1');await focused(input);
   await input.fill('Pin');await list.getByRole('option',{name:'Pin 工作台',exact:true}).click();await closed();await waitText(value,'pin');await page.getByRole('button',{name:'原生重置'+prefix,exact:true}).click();await page.clock.runFor(1);await waitText(value,'desktop');assert.equal(await value.innerText(),'desktop');assert.equal(await input.inputValue(),'桌面应用');assert.deepEqual(await formData(),[['project','desktop']]);
   await page.getByRole('button',{name:'移除'+prefix+'当前项',exact:true}).click();assert.equal(await value.innerText(),'desktop');assert.equal(await input.inputValue(),'当前选项不可用');assert.deepEqual(await formData(),[['project','']]);await form.evaluate(element=>element.requestSubmit());assert.equal(await submits.innerText(),'1');await focused(input);
   await page.getByRole('checkbox',{name:prefix+'整组禁用',exact:true}).click();assert.equal(await input.isDisabled(),true);assert.deepEqual(await formData(),[]);await submit.click();assert.equal(await submits.innerText(),'2');assert.deepEqual(JSON.parse(await result.innerText()),[]);
   await page.getByRole('button',{name:'重置'+prefix,exact:true}).click();await closed();assert.equal(await requests.innerText(),'[]');assert.equal(await input.inputValue(),'桌面应用');if(insideDialog)assert.equal(await page.locator('.ui-dialog[data-state="open"]').count(),1);
  };
  const checkFolding=async()=>{
   const trigger=page.getByRole('button',{name:'包内高级选项',exact:true}),form=page.getByRole('form',{name:'包内折叠表单',exact:true}),submits=page.getByLabel('包内折叠提交次数',{exact:true}),result=page.getByLabel('包内折叠表单结果',{exact:true});
   const count=page.getByRole('spinbutton',{name:'包内高级份数',exact:true}),project=page.getByRole('combobox',{name:'包内高级项目',exact:true}),details=page.getByRole('textbox',{name:'包内高级必填说明',exact:true});
   const formData=()=>form.evaluate(element=>[...new FormData(element)]),requestSubmit=()=>form.evaluate(element=>element.requestSubmit());
   await page.getByRole('button',{name:'重置包内折叠组合',exact:true}).click();
   assert.equal(await trigger.getAttribute('type'),'button');assert.equal(await trigger.getAttribute('aria-expanded'),'true');assert.ok(await trigger.getAttribute('aria-controls'));assert.equal(await page.locator('[id="'+await trigger.getAttribute('aria-controls')+'"]').count(),1);assert.equal(await trigger.locator('button').count(),0);assert.equal(await trigger.evaluate(el=>el.classList.contains('ui-button')),true);
   assert.equal(await page.getByRole('group',{name:'包内高级选项',exact:true}).evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');assert.deepEqual(await formData(),[['base','always'],['include','yes'],['copies','3'],['project','desktop'],['details','']]);
   assert.equal(await form.evaluate(element=>element.checkValidity()),false);await requestSubmit();assert.equal(await submits.innerText(),'0');await focused(details);
   await trigger.focus();await page.keyboard.press('Space');assert.equal(await trigger.getAttribute('aria-expanded'),'false');assert.equal(await details.count(),0);assert.equal(await count.count(),0);assert.equal(await project.count(),0);await focused(trigger);assert.equal(await submits.innerText(),'0');
   assert.deepEqual(await formData(),[['base','always']]);assert.equal(await form.evaluate(element=>element.checkValidity()),true);await requestSubmit();assert.equal(await submits.innerText(),'1');assert.deepEqual(JSON.parse(await result.innerText()),[['base','always']]);
   await trigger.press('Enter');assert.equal(await trigger.getAttribute('aria-expanded'),'true');assert.equal(await count.inputValue(),'3');assert.equal(await project.inputValue(),'桌面应用');assert.equal(await form.evaluate(element=>element.checkValidity()),false);
   await details.fill('包内字段已展开');await page.getByRole('button',{name:'提交包内折叠表单',exact:true}).click();assert.equal(await submits.innerText(),'2');assert.deepEqual(JSON.parse(await result.innerText()),[['base','always'],['include','yes'],['copies','3'],['project','desktop'],['details','包内字段已展开']]);
   const reject=page.getByRole('checkbox',{name:'拒绝包内折叠切换',exact:true});await reject.click();await trigger.click();assert.equal(await trigger.getAttribute('aria-expanded'),'true');assert.equal(await details.inputValue(),'包内字段已展开');assert.equal(JSON.parse(await page.getByLabel('包内折叠请求',{exact:true}).innerText()).at(-1),false);await reject.click();
   const disabled=page.getByRole('checkbox',{name:'禁用包内折叠触发器',exact:true});await disabled.click();assert.equal(await trigger.isDisabled(),true);assert.equal(await trigger.getAttribute('aria-expanded'),'true');
   const outsideClose=page.getByRole('button',{name:'包内外部收起',exact:true});await outsideClose.click();assert.equal(await details.count(),0);await focused(outsideClose);await page.getByRole('button',{name:'包内外部展开',exact:true}).click();assert.equal(await details.inputValue(),'包内字段已展开');assert.equal(await trigger.isDisabled(),true);await disabled.click();
   // Programmatic accepted close unmounts before returning focus, so an uncommitted draft is discarded.
   await count.fill('8');await page.getByRole('button',{name:'包内程序收起',exact:true}).evaluate(element=>element.click());await count.waitFor({state:'detached'});await focused(trigger);assert.equal(await page.getByLabel('包内折叠已接受份数',{exact:true}).innerText(),'3');
   await trigger.click();assert.equal(await count.inputValue(),'3');await project.fill('PIN');await page.getByRole('listbox').waitFor();assert.equal(await page.getByRole('option',{name:'Pin 工作台',exact:true}).count(),1);
   await page.getByRole('button',{name:'包内程序收起',exact:true}).evaluate(element=>element.click());await project.waitFor({state:'detached'});await page.locator('.ui-combobox-list').waitFor({state:'detached'});await focused(trigger);assert.notEqual(await page.locator('body').evaluate(el=>getComputedStyle(el).pointerEvents),'none');
   await trigger.click();assert.equal(await project.inputValue(),'桌面应用');assert.equal(await project.getAttribute('aria-expanded'),'false');assert.equal(await page.getByRole('listbox').count(),0);
   const first=page.getByRole('button',{name:'包内参数规则',exact:true}),second=page.getByRole('button',{name:'包内加载规则',exact:true}),locked=page.getByRole('button',{name:'包内禁用分组',exact:true}),groupValue=page.getByLabel('包内分组值',{exact:true}),groupRequests=page.getByLabel('包内分组请求',{exact:true});
   assert.equal(await page.getByRole('heading',{name:'包内参数规则',level:4,exact:true}).getByRole('button').count(),1);assert.equal(await first.getAttribute('aria-expanded'),'true');assert.equal(await second.getAttribute('aria-expanded'),'false');assert.equal(await locked.isDisabled(),true);assert.equal(await first.getAttribute('type'),'button');assert.equal(await first.evaluate(el=>el.classList.contains('ui-button')),true);assert.equal(await page.locator('.ui-accordion').evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');
   const controlledPanel=await first.getAttribute('aria-controls');assert.ok(controlledPanel);assert.equal(await page.locator('[id="'+controlledPanel+'"]').getAttribute('aria-labelledby'),await first.getAttribute('id'));
   await first.focus();await page.keyboard.press('ArrowDown');await focused(second);assert.equal(await groupValue.innerText(),'rules');await page.keyboard.press('End');await focused(second);await page.keyboard.press('Home');await focused(first);await page.keyboard.press('ArrowDown');await page.keyboard.press('Space');
   assert.equal(await groupValue.innerText(),'loading');assert.equal(await first.getAttribute('aria-expanded'),'false');assert.equal(await second.getAttribute('aria-expanded'),'true');assert.equal(await page.getByText('包内参数规则内容',{exact:true}).count(),0);await focused(second);
   await second.click();assert.equal(await groupValue.innerText(),'null');assert.equal(await second.getAttribute('aria-expanded'),'false');assert.equal(await page.getByText('包内加载规则内容',{exact:true}).count(),0);
   const rejectGroup=page.getByRole('checkbox',{name:'拒绝包内分组切换',exact:true});await rejectGroup.click();await first.click();assert.equal(await groupValue.innerText(),'null');assert.equal(await first.getAttribute('aria-expanded'),'false');assert.equal(JSON.parse(await groupRequests.innerText()).at(-1),'rules');await rejectGroup.click();await first.press('Enter');assert.equal(await groupValue.innerText(),'rules');
   const requestsBefore=await groupRequests.innerText();await page.getByRole('button',{name:'包内外部展开禁用组',exact:true}).click();assert.equal(await locked.isDisabled(),true);assert.equal(await locked.getAttribute('aria-expanded'),'true');assert.equal(await page.getByText('包内禁用分组内容',{exact:true}).count(),1);assert.equal(await groupRequests.innerText(),requestsBefore);
   await page.getByRole('button',{name:'包内外部未知组',exact:true}).click();assert.equal(await page.locator('.ui-accordion button[aria-expanded="true"]').count(),0);assert.equal(await page.getByText('包内禁用分组内容',{exact:true}).count(),0);assert.equal(await groupRequests.innerText(),requestsBefore);
  };
  const checkSkeleton=async()=>{
   const sample=page.getByTestId('package-skeletons'),skeletons=sample.locator('.ui-skeleton');assert.equal(await skeletons.count(),3);assert.equal(await sample.locator('button,input,select,textarea,a[href],[tabindex],[contenteditable="true"],[role="status"],[role="alert"]').count(),0);
   assert.deepEqual(await skeletons.evaluateAll(elements=>elements.map(el=>({variant:el.getAttribute('data-variant'),size:el.getAttribute('data-size'),hidden:el.getAttribute('aria-hidden'),role:el.getAttribute('role')}))),[{variant:'text',size:'sm',hidden:'true',role:null},{variant:'list',size:'md',hidden:'true',role:null},{variant:'block',size:'lg',hidden:'true',role:null}]);
   assert.equal(await sample.locator('.ui-skeleton[data-variant="text"] .ui-skeleton-bar').count(),2);assert.equal(await sample.locator('.ui-skeleton[data-variant="list"] .ui-skeleton-row').count(),2);
   assert.equal(await skeletons.evaluateAll(elements=>elements.every(el=>el.getBoundingClientRect().height>0&&getComputedStyle(el).animationName!=='none')),true);assert.ok(await skeletons.first().evaluate(el=>getComputedStyle(el).getPropertyValue('--ui-surface').trim()));
   await page.emulateMedia({reducedMotion:'reduce'});assert.deepEqual(await skeletons.evaluateAll(elements=>elements.map(el=>getComputedStyle(el).animationName)),['none','none','none']);assert.equal(await skeletons.evaluateAll(elements=>elements.every(el=>el.getBoundingClientRect().height>0)),true);await page.emulateMedia({reducedMotion:'no-preference'});
  };
  const checkTabs=async()=>{
   await page.getByRole('button',{name:'重置包内标签组合',exact:true}).click();
   const list=page.getByRole('tablist',{name:'包内内容标签',exact:true}),parameters=list.getByRole('tab',{name:'包内参数',exact:true}),next=list.getByRole('tab',{name:'包内预览',exact:true}),locked=list.getByRole('tab',{name:'包内禁用标签',exact:true});
   const form=page.getByRole('form',{name:'包内标签表单',exact:true}),count=page.getByRole('spinbutton',{name:'包内标签份数',exact:true}),project=page.getByRole('combobox',{name:'包内标签项目',exact:true}),details=page.getByRole('textbox',{name:'包内标签必填',exact:true}),requests=page.getByLabel('包内标签请求',{exact:true});
   assert.equal(await parameters.getAttribute('aria-selected'),'true');assert.equal(await parameters.getAttribute('type'),'button');assert.equal(await parameters.locator('button').count(),0);assert.equal(await locked.isDisabled(),true);assert.equal(await requests.innerText(),'[]');
   const panel=page.getByRole('tabpanel',{name:'包内参数',exact:true});assert.equal(await parameters.getAttribute('aria-controls'),await panel.getAttribute('id'));assert.equal(await panel.getAttribute('aria-labelledby'),await parameters.getAttribute('id'));
   assert.ok(await parameters.evaluate(el=>getComputedStyle(el).getPropertyValue('--ui-control').trim()));
   assert.deepEqual(await form.evaluate(el=>[...new FormData(el)]),[['copies','3'],['project','desktop'],['details','']]);assert.equal(await form.evaluate(el=>el.checkValidity()),false);await form.evaluate(el=>el.requestSubmit());await focused(details);assert.equal(await page.getByLabel('包内标签提交次数',{exact:true}).innerText(),'0');
   await parameters.focus();await page.keyboard.press('ArrowRight');await focused(next);assert.equal(await parameters.getAttribute('aria-selected'),'true');assert.equal(await requests.innerText(),'[]');await page.keyboard.press('End');await focused(next);await page.keyboard.press('Home');await focused(parameters);
   await page.getByRole('checkbox',{name:'拒绝包内标签切换',exact:true}).click();await next.click();await focused(next);assert.equal(await parameters.getAttribute('aria-selected'),'true');assert.equal(await count.inputValue(),'3');assert.deepEqual(JSON.parse(await requests.innerText()),['preview']);
   await page.getByRole('checkbox',{name:'拒绝包内标签切换',exact:true}).click();await next.focus();await page.keyboard.press('Space');assert.equal(await next.getAttribute('aria-selected'),'true');assert.equal(await details.count(),0);assert.deepEqual(await form.evaluate(el=>[...new FormData(el)]),[]);assert.equal(await form.evaluate(el=>el.checkValidity()),true);await form.evaluate(el=>el.requestSubmit());assert.equal(await page.getByLabel('包内标签提交次数',{exact:true}).innerText(),'1');
   await parameters.click();await count.fill('8');await page.getByRole('button',{name:'包内程序切换标签',exact:true}).evaluate(el=>el.click());await count.waitFor({state:'detached'});await focused(next);assert.equal(await page.getByLabel('包内标签已接受份数',{exact:true}).innerText(),'3');
   await parameters.click();assert.equal(await count.inputValue(),'3');await project.fill('PIN');await page.getByRole('listbox').waitFor();await page.getByRole('button',{name:'包内程序切换标签',exact:true}).evaluate(el=>el.click());await project.waitFor({state:'detached'});await page.locator('.ui-combobox-list').waitFor({state:'detached'});await focused(next);await parameters.click();assert.equal(await project.inputValue(),'桌面应用');assert.equal(await project.getAttribute('aria-expanded'),'false');
   const before=await requests.innerText();await page.getByRole('button',{name:'包内显示禁用标签',exact:true}).click();assert.equal(await locked.getAttribute('aria-selected'),'true');assert.equal(await page.getByText('包内外部禁用内容',{exact:true}).count(),1);assert.equal(await requests.innerText(),before);
   await page.getByRole('button',{name:'包内显示未知标签',exact:true}).click();assert.equal(await list.getByRole('tab',{selected:true}).count(),0);assert.equal(await page.getByRole('tabpanel',{name:'包内禁用标签',exact:true}).count(),0);assert.equal(await requests.innerText(),before);
   await page.getByRole('button',{name:'重置包内标签组合',exact:true}).click();
  };
  const checkConfirm=async()=>{
   const open=page.getByRole('button',{name:'打开包内删除确认',exact:true}),dialog=page.getByRole('alertdialog',{name:'包内确认动作',exact:true}),calls=page.getByLabel('包内确认执行次数',{exact:true});
   const request=page.getByLabel('包内确认关闭请求',{exact:true}),reject=page.getByRole('checkbox',{name:'包内确认拒绝关闭',exact:true,includeHidden:true}),fail=page.getByRole('checkbox',{name:'包内确认模拟失败',exact:true});
   const initial=Number(await calls.innerText());await page.getByRole('button',{name:'打开包内普通确认',exact:true}).click();await dialog.waitFor();const cancel=dialog.getByRole('button',{name:'取消',exact:true}),confirm=dialog.getByRole('button',{name:'执行包内动作',exact:true});await focused(dialogContainerFocus ? dialog : cancel);assert.equal(await dialog.getAttribute('aria-modal'),'true');assert.ok(await dialog.getAttribute('aria-describedby'));await cancel.click();await dialog.waitFor({state:'detached'});
   await reject.click();const beforeRejectedClose=Number(await request.innerText());await open.click();await dialog.waitFor();await focused(dialogContainerFocus ? dialog : cancel);await page.keyboard.press('Escape');assert.equal(await dialog.count(),1);assert.equal(await calls.innerText(),String(initial));await cancel.click();assert.equal(await dialog.count(),1);assert.equal(await request.innerText(),String(beforeRejectedClose+2));
   // Change only the consumer's controlled rejection flag while preserving the open dialog.
   await reject.evaluate(el=>el.click());await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});await focused(open);
   await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+1000)));
   if(await fail.getAttribute('aria-checked')!=='true')await fail.click();await open.click();await dialog.waitFor();await confirm.dblclick();assert.equal(await calls.innerText(),String(initial+1));assert.equal(await cancel.isDisabled(),true);assert.equal(await confirm.isDisabled(),true);assert.equal(await dialog.getByRole('status').count(),1);
   const beforeBusyClose=await request.innerText();await page.keyboard.press('Escape');await page.mouse.click(2,2);assert.equal(await request.innerText(),beforeBusyClose);assert.equal(await dialog.count(),1);assert.equal(await dialog.evaluate(el=>el.contains(document.activeElement)),true);
   await page.clock.runFor(400);assert.equal(await confirm.isDisabled(),false);assert.equal(await cancel.isDisabled(),false);await dialog.getByText('包内模拟失败，请重试',{exact:true}).waitFor();await page.clock.runFor(2000);assert.equal(await dialog.getByText('包内模拟失败，请重试',{exact:true}).count(),1);assert.equal(await calls.innerText(),String(initial+1));await cancel.click();await dialog.waitFor({state:'detached'});await page.clock.runFor(1);await focused(open);
   await fail.click();await open.click();await dialog.waitFor();await confirm.click();await page.clock.runFor(400);await dialog.waitFor({state:'detached'});await page.clock.runFor(1);assert.equal(await calls.innerText(),String(initial+2));await focused(open);await page.clock.resume();
  };
  for(const theme of ['light','dark']){
   if(theme==='dark')await page.getByRole('button',{name:'切换深色模式'}).click();
   const numberField=page.getByRole('spinbutton',{name:'包内精确数值',exact:true}),slider=page.getByRole('slider',{name:'包内滑块数值',exact:true});
   const numberValue=page.getByLabel('包内已提交数值',{exact:true}),numberRequests=page.getByLabel('包内数值请求',{exact:true}),sliderCommits=page.getByLabel('包内滑块完成',{exact:true});
   await page.getByRole('button',{name:'重置包内数值',exact:true}).click();await page.getByRole('button',{name:'清空包内数值',exact:true}).click();
   assert.equal(await numberValue.innerText(),'未设置');assert.equal(await numberField.inputValue(),'');assert.equal(await slider.isDisabled(),true);assert.equal(await numberRequests.innerText(),'[]');assert.equal(await sliderCommits.innerText(),'[]');
   await page.getByRole('button',{name:'重置包内数值',exact:true}).click();assert.equal(await numberField.inputValue(),'0.2');assert.equal(await slider.inputValue(),'0.2');assert.equal(await slider.isDisabled(),false);assert.equal(await numberRequests.innerText(),'[]');
   assert.equal(await numberField.getAttribute('aria-valuemin'),'-1');assert.equal(await numberField.getAttribute('aria-valuemax'),'1');
   assert.ok(await numberField.evaluate(el=>getComputedStyle(el).getPropertyValue('--ui-control').trim()));
   assert.equal(await numberField.evaluate(el=>getComputedStyle(el.parentElement).display),'flex');assert.equal(await slider.evaluate(el=>getComputedStyle(el).appearance),'none');
   await numberField.fill('-');assert.equal(await numberField.inputValue(),'-');assert.equal(await numberValue.innerText(),'0.2');assert.equal(await numberRequests.innerText(),'[]');
   await slider.focus();assert.equal(await numberField.inputValue(),'0.2');assert.equal(await numberRequests.innerText(),'[]');
   await numberField.fill('0.31');assert.equal(await numberValue.innerText(),'0.2');await numberField.press('Enter');assert.equal(await numberField.inputValue(),'0.3');assert.equal(await slider.inputValue(),'0.3');
   await numberField.press('ArrowUp');assert.equal(await numberField.inputValue(),'0.4');assert.equal(await numberValue.innerText(),'0.4');
   await numberField.press('ArrowDown');assert.equal(await numberField.inputValue(),'0.3');assert.equal(await numberValue.innerText(),'0.3');assert.deepEqual(JSON.parse(await numberRequests.innerText()),[0.3,0.4,0.3]);
   const increment=page.getByRole('button',{name:'增加包内精确数值',exact:true}),decrement=page.getByRole('button',{name:'减少包内精确数值',exact:true});assert.equal(await increment.getAttribute('class'),'ui-button');
   await increment.click();assert.equal(await numberField.inputValue(),'0.4');await decrement.click();assert.equal(await numberField.inputValue(),'0.3');assert.deepEqual(JSON.parse(await numberRequests.innerText()),[0.3,0.4,0.3,0.4,0.3]);
   await slider.focus();await page.keyboard.down('ArrowRight');assert.equal(await numberValue.innerText(),'0.4');assert.equal(await numberField.inputValue(),'0.4');assert.equal(await sliderCommits.innerText(),'[]');
   await page.keyboard.up('ArrowRight');assert.deepEqual(JSON.parse(await sliderCommits.innerText()),[0.4]);await numberField.focus();assert.deepEqual(JSON.parse(await sliderCommits.innerText()),[0.4]);
   await page.getByRole('checkbox',{name:'拒绝包内数值更新',exact:true}).click();await numberField.fill('0.8');await numberField.press('Enter');
   assert.equal(await numberField.inputValue(),'0.4');assert.equal(await numberValue.innerText(),'0.4');assert.equal(await slider.inputValue(),'0.4');assert.equal(JSON.parse(await numberRequests.innerText()).at(-1),0.8);
   await slider.focus();await page.keyboard.press('ArrowRight');assert.equal(await slider.inputValue(),'0.4');assert.equal(await numberValue.innerText(),'0.4');assert.equal(JSON.parse(await numberRequests.innerText()).at(-1),0.5);assert.deepEqual(JSON.parse(await sliderCommits.innerText()),[0.4]);
   await page.getByRole('button',{name:'重置包内数值',exact:true}).click();await numberField.fill('');await numberField.press('Enter');
   assert.equal(await numberValue.innerText(),'未设置');assert.equal(await slider.isDisabled(),true);assert.deepEqual(JSON.parse(await numberRequests.innerText()),[null]);assert.equal(await sliderCommits.innerText(),'[]');
   await checkPopover('包内浮层');
   await checkCombobox('包内搜索');
   await checkFolding();
   await checkSkeleton();
   console.log(`START browser-${label}-${theme}-tabs`);
   await checkTabs();
   console.log(`START browser-${label}-${theme}-confirm`);
   await checkConfirm();
   if(selectLongValueCapabilities){await page.clock.resume();await page.setViewportSize({width:920,height:620});records.push({label:`browser-${label}-${theme}-select-long-value`,...await checkLongSelectConsumer(page,{screenshot:path.join(out,`select-long-value-${label}-${theme}.png`)})});await page.setViewportSize({width:1120,height:800});}
   if(dialogDismissCapabilities){await page.clock.resume();console.log(`START browser-${label}-${theme}-dialog-dismiss`);records.push({label:`browser-${label}-${theme}-dialog-dismiss`,...await checkDialogDismissConsumer(page,dialogContainerFocus)});}
   if(round7Capabilities){console.log(`START browser-${label}-${theme}-round7`);records.push({label:`browser-${label}-${theme}-round7`,...await checkRound7Consumer(page,{stablePathBusyCapabilities})});}
   if(round8Capabilities){console.log(`START browser-${label}-${theme}-round8`);records.push({label:`browser-${label}-${theme}-round8`,...await checkRound8Consumer(page)});}
   if(round9Capabilities){console.log(`START browser-${label}-${theme}-round9`);records.push({label:`browser-${label}-${theme}-round9`,...await checkRound9Consumer(page,{compactLogCapabilities,logToolbarCapabilities})});}
   if(consistencyCapabilities){console.log(`START browser-${label}-${theme}-consistency`);records.push({label:`browser-${label}-${theme}-consistency`,...await checkConsistencyConsumer(page,dialogContainerFocus)});}
   if(inputModalityCapabilities){console.log(`START browser-${label}-${theme}-input-focus`);records.push({label:`browser-${label}-${theme}-input-focus`,...await checkInputFocusConsumer(page,{formFocusCapabilities,dialogContainerFocus})});}
   const sortedTable=page.getByRole('table',{name:'包内排序表格',exact:true}),legacyTable=page.getByRole('table',{name:'包内旧表格',exact:true});
   const sortHeader=sortedTable.getByRole('columnheader',{name:/包内名称/}),sortButton=sortHeader.getByRole('button');
   const rowIds=table=>table.locator('tbody tr td:last-child').allTextContents(),defaultOrder=['two-first','ten','two-second'];
   assert.deepEqual(await rowIds(sortedTable),defaultOrder);assert.equal(await sortedTable.locator('[aria-sort]').count(),0);
   assert.equal(await legacyTable.getByRole('button').count(),0);assert.equal(await legacyTable.locator('[aria-sort]').count(),0);
   assert.equal(await sortButton.getAttribute('class'),'ui-button');assert.match(await sortButton.getAttribute('aria-label'),/包内名称/);
   await sortButton.click();assert.equal(await sortHeader.getAttribute('aria-sort'),'ascending');assert.equal(await sortedTable.locator('th[aria-sort]').count(),1);assert.equal(await sortButton.getAttribute('aria-sort'),null);
   assert.deepEqual(await rowIds(sortedTable),['two-first','two-second','ten']);await focused(sortButton);
   await page.keyboard.press('Enter');assert.equal(await sortHeader.getAttribute('aria-sort'),'descending');assert.deepEqual(await rowIds(sortedTable),['ten','two-first','two-second']);await focused(sortButton);
   await page.keyboard.press('Space');assert.equal(await sortedTable.locator('[aria-sort]').count(),0);assert.deepEqual(await rowIds(sortedTable),defaultOrder);await focused(sortButton);
   assert.deepEqual(await rowIds(legacyTable),defaultOrder);
   const pagination=page.getByRole('navigation',{name:'包内分页',exact:true}),previous=pagination.getByRole('button',{name:'上一页',exact:true}),next=pagination.getByRole('button',{name:'下一页',exact:true});
   const currentItems=page.getByLabel('包内当前页记录',{exact:true});
   assert.equal(await pagination.getByText('第 1 / 3 页',{exact:true}).count(),1);assert.equal(await pagination.getByText('第 1–5 条，共 12 条',{exact:true}).count(),1);
   assert.equal(await previous.isDisabled(),true);assert.equal(await next.isDisabled(),false);assert.equal(await currentItems.innerText(),'1,2,3,4,5');
   assert.equal(await next.getAttribute('class'),'ui-button');assert.equal(await next.getAttribute('type'),'button');assert.equal(await pagination.evaluate(el=>getComputedStyle(el).display),'flex');
   await next.focus();await page.keyboard.press('Enter');assert.equal(await pagination.getByText('第 2 / 3 页',{exact:true}).count(),1);assert.equal(await currentItems.innerText(),'6,7,8,9,10');await focused(next);
   await page.keyboard.press('Space');assert.equal(await pagination.getByText('第 3 / 3 页',{exact:true}).count(),1);assert.equal(await pagination.getByText('第 11–12 条，共 12 条',{exact:true}).count(),1);assert.equal(await currentItems.innerText(),'11,12');
   assert.equal(await next.isDisabled(),true);assert.equal(await previous.isDisabled(),false);
   await previous.click();assert.equal(await pagination.getByText('第 2 / 3 页',{exact:true}).count(),1);assert.equal(await currentItems.innerText(),'6,7,8,9,10');
   const pageSize=pagination.getByRole('combobox',{name:'每页数量',exact:true});await pageSize.click();await page.getByRole('option',{name:'10 条 / 页',exact:true}).click();await page.locator('.ui-select-menu').waitFor({state:'detached'});
   assert.equal(await pagination.getByText('第 1 / 2 页',{exact:true}).count(),1);assert.equal(await pagination.getByText('第 1–10 条，共 12 条',{exact:true}).count(),1);assert.equal(await currentItems.innerText(),'1,2,3,4,5,6,7,8,9,10');assert.equal(await previous.isDisabled(),true);
   await pageSize.click();await page.getByRole('option',{name:'20 条 / 页',exact:true}).click();await page.locator('.ui-select-menu').waitFor({state:'detached'});
   assert.equal(await pagination.getByText('第 1 / 1 页',{exact:true}).count(),1);assert.equal(await pagination.getByText('第 1–12 条，共 12 条',{exact:true}).count(),1);assert.equal(await previous.isDisabled(),true);assert.equal(await next.isDisabled(),true);assert.equal(await currentItems.innerText(),'1,2,3,4,5,6,7,8,9,10,11,12');
   await pageSize.click();await page.getByRole('option',{name:'5 条 / 页',exact:true}).click();await page.locator('.ui-select-menu').waitFor({state:'detached'});
   assert.equal(await pagination.getByText('第 1 / 3 页',{exact:true}).count(),1);assert.equal(await currentItems.innerText(),'1,2,3,4,5');
   const rejectedPagination=page.getByRole('navigation',{name:'包内拒绝分页',exact:true}),rejectedNext=rejectedPagination.getByRole('button',{name:'下一页',exact:true});
   assert.equal(await rejectedPagination.getByRole('combobox').count(),0);assert.equal(await page.getByLabel('包内分页请求',{exact:true}).innerText(),theme==='light'?'':'2,2');
   await rejectedNext.click();await rejectedNext.click();assert.equal(await rejectedPagination.getByText('第 1 / 3 页',{exact:true}).count(),1);assert.equal(await page.getByLabel('包内分页请求',{exact:true}).innerText(),theme==='light'?'2,2':'2,2,2,2');
   assert.equal(await rejectedPagination.getByRole('button',{name:'上一页',exact:true}).isDisabled(),true);assert.equal(await rejectedNext.isDisabled(),false);
   const emptyPagination=page.getByRole('navigation',{name:'包内空分页',exact:true});assert.equal(await emptyPagination.getByText('共 0 条',{exact:true}).count(),1);assert.equal(await emptyPagination.getByText('暂无数据',{exact:true}).count(),1);
   assert.equal(await emptyPagination.getByText(/第.*页/).count(),0);assert.equal(await emptyPagination.getByRole('button',{name:'上一页',exact:true}).isDisabled(),true);assert.equal(await emptyPagination.getByRole('button',{name:'下一页',exact:true}).isDisabled(),true);assert.equal(await page.getByLabel('包内空分页请求',{exact:true}).innerText(),'0');
   const checkbox=page.getByRole('checkbox',{name:'包内复选框',exact:true});
   if(theme==='light')assert.equal(await checkbox.getAttribute('aria-checked'),'mixed');
   assert.equal(await checkbox.evaluate(el=>getComputedStyle(el).width),'18px');
   await checkbox.click();
   if(await checkbox.getAttribute('aria-checked')!=='true')await checkbox.click();
   const radio=page.getByRole('radio',{name:'包内摘要',exact:true});await radio.focus();await page.keyboard.press('ArrowDown');
   await page.waitForFunction(id=>document.getElementById(id)?.getAttribute('aria-checked')==='true',await page.getByRole('radio',{name:'包内完整说明',exact:true}).getAttribute('id'));
   assert.equal(await page.getByRole('radio',{name:'包内完整说明',exact:true}).getAttribute('aria-checked'),'true');
   await page.getByRole('button',{name:'提交包内选择'}).click();assert.deepEqual(JSON.parse(await page.getByLabel('包内表单结果').innerText()),[['include','yes'],['display','detail']]);
   const tip=page.getByRole('button',{name:'包内提示触发器'});await page.keyboard.press('Tab');await focused(tip);await page.getByRole('tooltip',{name:'包内说明提示'}).waitFor();
   assert.equal(await page.locator('.ui-tooltip').evaluate(el=>document.getElementById('root').contains(el)),false);assert.equal(await page.locator('.ui-tooltip').evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');
   await page.keyboard.press('Escape');await page.locator('.ui-tooltip').waitFor({state:'detached'});
   const menuTrigger=page.getByRole('button',{name:'包内更多操作'});await menuTrigger.click();const menu=page.getByRole('menu');await menu.waitFor();
   assert.equal(await menu.evaluate(el=>document.getElementById('root').contains(el)),false);assert.equal(await menu.evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');
   assert.equal(await menu.getByRole('menuitem',{name:'包内禁用菜单项'}).getAttribute('aria-disabled'),'true');assert.equal(await menu.locator('button').count(),0);
   assert.equal(await menu.locator('[data-ui-action="delete"]').getAttribute('data-danger'),'true');
   await menu.getByRole('menuitem',{name:'复制',exact:true}).click();assert.equal(await page.getByLabel('包内菜单次数').innerText(),theme==='light'?'1':'3');
   await menuTrigger.click();await page.getByRole('menuitem',{name:'从消费包菜单打开弹窗'}).click();await page.getByRole('dialog').waitFor();
   const menuDialog=page.getByRole('dialog',{name:'消费包 Portal',exact:true});
   await focused(dialogContainerFocus?menuDialog:menuDialog.getByRole('textbox',{name:'包内弹窗名称',exact:true}));
   await page.keyboard.press('Escape');await page.locator('.ui-dialog').waitFor({state:'detached'});
   assert.equal(await menuTrigger.evaluate(el=>document.activeElement===el),true);assert.equal(await page.getByRole('tooltip').count(),0);
   const contextRegion=page.getByLabel('包内右键区域',{exact:true});await contextRegion.click({button:'right'});const contextMenu=page.getByRole('menu',{name:'包内右键操作',exact:true});await contextMenu.waitFor();
   assert.equal(await contextMenu.evaluate(el=>document.getElementById('root').contains(el)),false);assert.equal(await contextMenu.evaluate(el=>getComputedStyle(el).borderTopStyle),'solid');
   assert.equal(await contextMenu.getByRole('menuitem',{name:'包内禁用菜单项'}).getAttribute('aria-disabled'),'true');assert.equal(await contextMenu.locator('[data-ui-action="delete"]').getAttribute('data-danger'),'true');
   await page.keyboard.press('Home');await page.waitForFunction(()=>document.activeElement?.textContent==='从消费包菜单打开弹窗');
   await page.keyboard.press('ArrowDown');await page.waitForFunction(()=>document.activeElement?.textContent==='复制');assert.equal(await contextMenu.getByRole('menuitem',{name:'复制',exact:true}).evaluate(el=>document.activeElement===el),true);
   await page.keyboard.press('Enter');await page.locator('.ui-context-menu').waitFor({state:'detached'});assert.equal(await page.getByLabel('包内菜单次数').innerText(),theme==='light'?'2':'4');await focused(contextRegion);
   await page.keyboard.press('Shift+F10');await contextMenu.waitFor();await contextMenu.getByRole('menuitem',{name:'从消费包菜单打开弹窗'}).click();await page.getByRole('dialog').waitFor();
   await page.locator('.ui-context-menu').waitFor({state:'detached'});await focused(dialogContainerFocus?menuDialog:menuDialog.getByRole('textbox',{name:'包内弹窗名称',exact:true}));
   await page.keyboard.press('Escape');await page.locator('.ui-dialog').waitFor({state:'detached'});await focused(contextRegion);
   await page.keyboard.press('ContextMenu');await contextMenu.waitFor();await page.keyboard.press('Escape');await page.locator('.ui-context-menu').waitFor({state:'detached'});await focused(contextRegion);
   await page.getByRole('button',{name:'打开消费包弹窗'}).click();const dialog=page.getByRole('dialog');await dialog.waitFor();
   assert.equal(await dialog.evaluate(element=>document.getElementById('root').contains(element)),false);
   if(defaultDialogDragCapabilities){
    await dialog.evaluate(async element=>{await Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
    assert.equal(await dialog.getAttribute('data-draggable'),'true');
    if(dialogContainerFocus){await focused(dialog);await dialog.getByRole('textbox',{name:'包内弹窗名称',exact:true}).click();}
    const before=await dialog.boundingBox(),header=await dialog.locator('.ui-dialog-header').boundingBox();
    assert.ok(before);assert.ok(header);
    const x=header.x+80,y=header.y+24;
    await page.mouse.move(x,y);await page.mouse.down();
    try{await page.mouse.move(x+80,y+30,{steps:6});}finally{await page.mouse.up();}
    const moved=await dialog.boundingBox();assert.ok(moved);
    assert.ok(Math.abs(moved.x-before.x-80)<1,'The installed Dialog must drag by default');
    await focused(dialog.getByRole('textbox',{name:'包内弹窗名称',exact:true}));
    await dialog.getByRole('heading',{name:'消费包 Portal',exact:true}).dblclick();
    const recentered=await dialog.boundingBox();assert.ok(recentered);
    assert.ok(Math.abs(recentered.x-before.x)<1&&Math.abs(recentered.y-before.y)<1,'Double-clicking the installed Dialog title must recenter it');
    records.push({label:`browser-${label}-${theme}-default-dialog-drag`,status:'passed'});
   }
   assert.equal(await page.locator('body').getAttribute('data-scroll-locked'),'1');
   assert.equal(await page.locator('body').evaluate(element=>getComputedStyle(element).overflow),'hidden');
   const backgroundScroll=await page.evaluate(()=>window.scrollY);
   const dialogBody=dialog.locator('.ui-dialog-body');
   await dialogBody.hover();
   await page.mouse.wheel(0,500);
   await page.waitForFunction(()=>document.querySelector('.ui-dialog-body').scrollTop>100);
   assert.equal(await page.evaluate(()=>window.scrollY),backgroundScroll);
   await page.getByRole('textbox',{name:'包内弹窗名称'}).waitFor();await page.getByRole('combobox',{name:'包内弹窗类型'}).click();
   await page.getByRole('option',{name:'效率工具',exact:true}).waitFor();assert.equal(await page.getByRole('listbox').evaluate(element=>document.getElementById('root').contains(element)),false);
   await page.screenshot({path:path.join(out,`consumer-${label}-${theme}.png`)});
   await page.getByRole('option',{name:'效率工具',exact:true}).click();await page.locator('.ui-select-menu').waitFor({state:'detached'});assert.equal(await page.getByRole('combobox',{name:'包内弹窗类型'}).innerText(),'效率工具');
   await checkPopover('包内弹窗浮层',true);
   await checkCombobox('包内弹窗搜索',true);
   await page.keyboard.press('Escape');await page.locator('.ui-dialog').waitFor({state:'detached'});
   assert.equal(await page.locator('body').getAttribute('data-scroll-locked'),null);
   assert.notEqual(await page.locator('body').evaluate(element=>getComputedStyle(element).overflow),'hidden');
   const spinner=page.getByRole('status').filter({hasText:'包内内容加载中'});await spinner.waitFor();assert.equal(await spinner.locator('.ui-spinner').evaluate(el=>getComputedStyle(el).position),'static');assert.equal(await spinner.locator('.ui-spinner').evaluate(el=>getComputedStyle(el).width),'12px');
   const progress=page.getByRole('progressbar',{name:'包内确定进度',exact:true});assert.equal(await progress.getAttribute('aria-valuenow'),'25');assert.equal(await progress.getAttribute('aria-valuemax'),'50');assert.equal(await progress.getAttribute('aria-valuetext'),'50%');assert.equal(await page.getByRole('progressbar',{name:'包内未知进度'}).getAttribute('aria-valuenow'),null);
   const loading=page.getByRole('button',{name:'包内加载按钮',exact:true});assert.equal(await loading.isDisabled(),true);assert.equal(await loading.getAttribute('aria-busy'),'true');assert.equal(await loading.getByRole('status').count(),0);
   await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+1000)));
   if(inlineCheckboxCapabilities){
    const checkbox=page.getByRole('checkbox',{name:'包内行内说明',exact:true}),help=page.getByText('标签右侧说明',{exact:true});
    await checkbox.scrollIntoViewIfNeeded();const labelControl=page.locator('label').filter({hasText:'包内行内说明'}),labelBox=await labelControl.boundingBox(),helpBox=await help.boundingBox();
    assert.ok(Math.abs(labelBox.y-helpBox.y)<=6);assert.ok(helpBox.x>labelBox.x+labelBox.width);assert.ok((await checkbox.getAttribute('aria-describedby')).includes(await help.getAttribute('id')));
    await checkbox.check();assert.equal(await checkbox.isChecked(),true);
    records.push({label:`browser-${label}-${theme}-inline-checkbox`,status:'passed'});
   }
   if(dialogActivationCapabilities){
    const entry=page.getByRole('button',{name:'包内激活 A',exact:true});await entry.focus();await entry.press('Enter');
    const a=page.getByRole('dialog',{name:'包内工具 A',exact:true}),input=a.getByRole('textbox',{name:'包内 A 草稿'});await input.fill('fixed package draft');
    await input.evaluate(node=>{window.__packageActivationNode=node;});
    const bEntry=page.getByRole('button',{name:'包内打开 B',exact:true});await bEntry.focus();await bEntry.press('Enter');
    const b=page.getByRole('dialog',{name:'包内工具 B',exact:true});await b.waitFor({state:'visible'});await entry.focus();await entry.press('Enter');
    assert.equal(await a.getAttribute('data-ui-dialog-front'),'true');assert.equal(await input.inputValue(),'fixed package draft');assert.equal(await input.evaluate(node=>node===window.__packageActivationNode),true);
    // This phase deliberately paused JS time above. Radix schedules unmount
    // autofocus with a zero-delay timer; advance it before asserting real focus.
    await page.keyboard.press('Escape');await a.waitFor({state:'detached'});await page.clock.runFor(1);assert.equal(await entry.evaluate(node=>node===document.activeElement),true);
    await b.getByRole('textbox',{name:'包内 B 草稿'}).focus();await page.keyboard.press('Escape');await b.waitFor({state:'detached'});await page.clock.runFor(1);
    records.push({label:`browser-${label}-${theme}-dialog-activation`,status:'passed'});
   }
   if(modelessDialogCapabilities){
    await page.getByRole('button',{name:'打开包内参数工具',exact:true}).click();
    const tool=page.getByRole('dialog',{name:'包内参数工具',exact:true,includeHidden:true});
    await tool.waitFor({state:'visible'});assert.equal(await tool.getAttribute('aria-modal'),'false');
    assert.notEqual(await page.locator('body').evaluate(node=>getComputedStyle(node).pointerEvents),'none');
    const previousRuns=Number(await page.getByLabel('包内工具求解次数').textContent());
    const outside=page.getByRole('button',{name:'包内工作区动作',exact:true});await outside.evaluate(node=>node.scrollIntoView({block:'start'}));await outside.click();
    assert.equal(await page.getByLabel('包内工具求解次数').textContent(),String(previousRuns+1));assert.equal(await tool.isVisible(),true);
    await page.keyboard.press('Escape');assert.equal(await tool.isVisible(),true);
    await tool.getByRole('textbox',{name:'包内工具线程'}).fill('12');
    const trigger=tool.getByRole('button',{name:'包内工具菜单',exact:true,includeHidden:true});await trigger.click();
    assert.equal(await trigger.getAttribute('aria-expanded'),'true');assert.equal(await trigger.getAttribute('data-ui-popup-trigger'),'');
    // The ghost trigger starts a real CSS color transition when it expands.
    // Observe its settled appearance, not the transparent first animation frame.
    await trigger.evaluate(async node=>{await Promise.all(node.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
    assert.equal(await trigger.getAttribute('aria-expanded'),'true');
    assert.notEqual(await trigger.evaluate(node=>getComputedStyle(node).backgroundColor),'rgba(0, 0, 0, 0)');
    await page.keyboard.press('Escape');await tool.getByRole('button',{name:'关闭弹窗',exact:true}).click();await tool.waitFor({state:'detached'});
    records.push({label:`browser-${label}-${theme}-modeless-dialog-and-expanded-trigger`,status:'passed'});
   }
   if(workbenchSizingCapabilities){
    await page.clock.resume();
    const log=page.getByRole('region',{name:'包内尺寸日志',exact:true});assert.equal(await log.evaluate(element=>element.getBoundingClientRect().height),410);
    if(logToneCapabilities){
     assert.equal(await log.locator('[data-level=progress] .ui-log-level').textContent(),'进度');
     const tones=await log.locator('.ui-log-entry').evaluateAll(rows=>rows.map(row=>{const style=getComputedStyle(row);return {surface:style.backgroundColor,border:style.borderLeftWidth};}));
     assert.equal(new Set(tones.map(tone=>tone.surface)).size,4);for(const tone of tones)assert.equal(tone.border,'3px');
     records.push({label:`browser-${label}-${theme}-log-row-tones`,status:'passed'});
    }
    const full=page.locator('[data-page-fill-host] .ui-page');assert.equal(await full.evaluate(element=>element.getBoundingClientRect().height),280);
    await page.getByRole('button',{name:'打开包内宽弹窗',exact:true}).click();const wide=page.getByRole('dialog',{name:'包内宽弹窗',exact:true});await wide.waitFor();await wide.evaluate(async element=>{await Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>{})));});assert.equal(Math.round((await wide.boundingBox()).width),800);await page.keyboard.press('Escape');await wide.waitFor({state:'detached'});await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now()+1000)));
   }
   if(panelFillCapabilities){
    const filled=page.locator('[data-panel-fill-consumer] .ui-panel');assert.equal(await filled.count(),2);
    const boxes=await filled.evaluateAll(nodes=>nodes.map(node=>{const panel=node.getBoundingClientRect(),footer=node.querySelector('footer').getBoundingClientRect();return {height:panel.height,bottom:panel.bottom,footerTop:footer.top,footerBottom:footer.bottom,fill:node.getAttribute('data-fill'),display:getComputedStyle(node).display};}));
    assert.ok(Math.abs(boxes[0].height-boxes[1].height)<=1);assert.ok(Math.abs(boxes[0].footerTop-boxes[1].footerTop)<=1);
    for(const box of boxes){assert.equal(box.fill,'true');assert.equal(box.display,'flex');assert.ok(Math.abs(box.bottom-box.footerBottom)<=1);}
   }
   const legacyNotice=page.locator('.ui-notice').filter({hasText:'包内旧提示'}),rejectedNotice=page.locator('.ui-notice').filter({hasText:'包内拒绝关闭提示'}),controlledNotice=page.locator('.ui-notice').filter({hasText:'包内可关闭提示'});
   assert.equal(await legacyNotice.getByRole('button').count(),0);assert.equal(await legacyNotice.getAttribute('role'),'status');
   const rejectDismiss=rejectedNotice.getByRole('button',{name:'关闭提示',exact:true}),acceptDismiss=controlledNotice.getByRole('button',{name:'关闭包内可关闭提示',exact:true});
   assert.equal(await rejectDismiss.getAttribute('type'),'button');assert.equal(await rejectDismiss.getAttribute('class'),'ui-button');
   await rejectDismiss.click();await focused(rejectDismiss);await page.keyboard.press('Space');assert.equal(await rejectedNotice.count(),1);assert.equal(await page.getByLabel('包内提示关闭请求',{exact:true}).innerText(),theme==='light'?'2':'4');
   // Notice has no timer: it survives longer than the default five-second Toast lifetime.
   await page.clock.runFor(6000);assert.equal(await legacyNotice.count(),1);assert.equal(await rejectedNotice.count(),1);assert.equal(await controlledNotice.count(),1);
   await acceptDismiss.focus();await page.keyboard.press('Enter');await controlledNotice.waitFor({state:'detached'});
   await page.getByRole('button',{name:'恢复包内提示',exact:true}).click();await controlledNotice.waitFor();assert.equal(await controlledNotice.getAttribute('data-tone'),'info');
   const send=page.getByRole('button',{name:'包内发送通知',exact:true});await send.click();await page.locator('.ui-toast').waitFor();assert.equal(await page.locator('.ui-toast').count(),1);await focused(send);
   // Radix inserts polite announcement text after two animation frames.
   await page.clock.runFor(50);assert.equal(await page.getByRole('status').filter({hasText:'包内短通知'}).getAttribute('aria-live'),'polite');
   await page.clock.runFor(350);await page.locator('.ui-toast').hover();await page.clock.runFor(2000);assert.equal(await page.locator('.ui-toast').count(),1);await page.mouse.move(1,1);await page.clock.runFor(601);await page.locator('.ui-toast').waitFor({state:'detached'});
   await send.click();await page.getByRole('button',{name:'包内接口关闭通知',exact:true}).click();await page.locator('.ui-toast').waitFor({state:'detached'});assert.equal(await page.locator('.ui-toast').count(),0);
   await page.getByRole('button',{name:'包内连续通知',exact:true}).click();assert.deepEqual(await page.locator('.ui-toast-message').allTextContents(),['包内连续通知 2','包内连续通知 3','包内连续通知 4']);
   await page.keyboard.press('F8');await page.keyboard.press('Tab');assert.equal(await page.locator('.ui-toast').evaluateAll(els=>els.some(el=>el.contains(document.activeElement))),true);await page.keyboard.press('Escape');await page.locator('.ui-toast').nth(2).waitFor({state:'detached'});assert.equal(await page.locator('.ui-toast').count(),2);
   while(await page.getByRole('button',{name:/^关闭通知：包内连续通知/}).count())await page.getByRole('button',{name:/^关闭通知：包内连续通知/}).first().click();await page.locator('.ui-toast').first().waitFor({state:'detached'});assert.equal(await page.locator('.ui-toast').count(),0);await page.clock.resume();
  }
  assert.deepEqual(errors,[]);await context.close();records.push({label:`browser-${label}`,version:expected,errors,checks:'exports/types/CSS/docs, physical tgz install, Collapsible/Accordion public components/Props/AccordionItem and CSS, controlled acceptance/rejection/disabled parent updates, close unmount and accepted value restore, native FormData/required/requestSubmit and submit button, NumberField draft discard before focus return, Combobox Portal/query/pointer cleanup, Accordion heading level/association/single and all closed/keyboard focus navigation/unknown value, Skeleton public component/Props/text-list-block CSS/decorative noninteractive semantics/reduced-motion animation none, Combobox public types/local filtering/query versus value/stable duplicate-label IDs/keyboard and pointer choice/disabled options/empty result/controlled rejection/explicit clear/external form and FormData/required requestSubmit and click/reset/missing selection/disabled projection/Portal and Dialog Escape nesting, Popover public type/CSS/Portal/ref/events/controlled rejection/checkbox/Select and numeric Escape/Dialog nesting/outside click and focus/lock cleanup, NumberField/Slider public types/null mapping/draft/decimal normalization/keyboard steps/controlled acceptance and rejection/external reset/Slider change versus completion/no duplicate or rejected commits, DataTable controlled sorting/public types/click/Enter/Space/ARIA/stable numeric copy order/reset/legacy compatibility, Pagination public types/controlled rejection/first-middle-last/partial last page/zero/single page/page size/consumer slicing and reset/shared Button and Select/keyboard/disabled/no automatic callbacks, Checkbox/RadioGroup form and keyboard, Tooltip/DropdownMenu/ContextMenu portals/actions/Dialog handoff, context keys and focus return, Notice public types/legacy/no timer/controlled dismissal rejection/acceptance/restore/shared button/click/Space/Enter, Spinner semantics/Button loading, determinate/unknown Progress, Toast dedup/bursts/close/pause/keyboard, standalone long Page, Dialog scrolling/lock, focus and themes'});console.log(`PASS browser-${label}: ${expected}`);
 };
 await install('a');await build('a');
 let previewLog='';preview=spawn(process.execPath,[path.join(consumer,'node_modules/vite/bin/vite.js'),'preview','--host','127.0.0.1','--port',String(previewPort),'--strictPort'],{cwd:consumer,windowsHide:true,stdio:'pipe'});
 preview.stdout.on('data',chunk=>previewLog+=chunk);preview.stderr.on('data',chunk=>previewLog+=chunk);
 let ready=false;for(let attempt=0;attempt<50;attempt++){if(preview.exitCode!==null)throw new Error(previewLog);try{if((await fetch(previewUrl+'/')).ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
 if(!ready)throw new Error('Consumer preview did not start: '+previewLog);
 browser=await chromium.launch({headless:true});await checks(versions[0],'a');
 if(!suppliedArchive){
 const update=path.join(root,'scripts/update-app.mjs'),protectedConsumer=['package.json','package-lock.json','ui-system.json'];
 const beforeDry=await Promise.all(protectedConsumer.map(file=>hash(path.join(consumer,file))));
 await run('dry-upgrade',process.execPath,[update,consumer,archives[1].archive]);assert.deepEqual(await Promise.all(protectedConsumer.map(file=>hash(path.join(consumer,file)))),beforeDry);
 await run('apply-upgrade',process.execPath,[update,consumer,archives[1].archive,'--apply']);assert.equal((await installed()).version,versions[0]);await install('b');await build('b');await checks(versions[1],'b');
 await run('apply-rollback',process.execPath,[update,consumer,archives[0].archive,'--apply']);assert.equal((await installed()).version,versions[1]);await install('rollback-a');await build('rollback-a');await checks(versions[0],'rollback-a');
 const state=await json(path.join(consumer,'ui-system.json'));assert.equal(state.history.length,2);
 for(const entry of state.history)for(const file of protectedConsumer)await fs.access(path.join(consumer,entry.backup,file));
 }
 const protectedAfter=await Promise.all(protectedFiles.map(async file=>[file,await hash(path.resolve(root,file))]));assert.deepEqual(protectedAfter,protectedBefore);
 if(!suppliedArchive){
  const templateResult=await checkTemplateConsumer({archive:archives[0].archive,npmCli,expectedLibraryBrand:'SuKit'});
  records.push({label:'full-template-consumer',status:templateResult.status,result:path.join(templateResult.base,'output/template-result.json'),version:templateResult.version});
 }
  await write(path.join(out,'package-result.json'),{status:'passed',mode:suppliedArchive?'supplied-archive':'synthetic-a-b',capabilityScope,round7Capabilities,round8Capabilities,round9Capabilities,consistencyCapabilities,compactLogCapabilities,logToolbarCapabilities,stablePathBusyCapabilities,panelFillCapabilities,workbenchSizingCapabilities,modelessDialogCapabilities,inlineCheckboxCapabilities,logToneCapabilities,inputModalityCapabilities,formFocusCapabilities,defaultDialogDragCapabilities,dialogActivationCapabilities,selectLongValueCapabilities,dialogDismissCapabilities,dialogContainerFocus,base,consumer,archives,records,protectedFiles,protectedReleaseScope:suppliedOnly?'supplied-archive':'all-release-files',protectedFilesUnchanged:true,note:suppliedArchive
  ?`Final supplied archive ${path.basename(suppliedArchive)} (${versions[0]}, SHA-256 ${archives[0].meta.sha256}) installed without source alias; ${round9Capabilities?'TaskList/LogView/TreeView/PathField/ResizablePanels and all prior public API fixtures':'fixed 0.3.0 Tabs/ConfirmDialog and all prior public API fixtures; PathField/ResizablePanels/TreeView/TaskList/LogView explicitly outside this archive scope'}${consistencyCapabilities?'; 0.4.1 shared consistency fixture compiled and checked in both themes':''}, runtime uiVersion, exact vendor dependency, lockfile resolved/integrity and SHA-256 checked. Full template and historical release rollback are separate checks.`
  :'Two isolated test versions of the current source through Round 9, shared consistency, TaskList/LogView/TreeView/PathField/ResizablePanels and all prior public API fixtures, and full template generation/install/browser check; no official release or historical rollback claim.'});
 console.log(`PASS ${suppliedArchive?'supplied tgz public API consumption':'real tgz install → upgrade → rollback'}; results: ${path.join(out,'package-result.json')}`);
}catch(error){await write(path.join(out,'package-result.json'),{status:'failed',error:error.stack,records});throw error;}
finally{await browser?.close();preview?.kill();}
