/**
 * An isolated rendering fixture, not the application entry point.
 * Every displayed control comes from actual project source. Radix isn't mocked:
 * an attempted Select/Dialog render throws, so this fixture cannot verify those layers.
 */
import React,{useState} from 'react';
import {AppShell,Page,PageHeader,Toolbar,SearchField,ActionButton,ThemeProvider,TooltipProvider,Button,IconButton,TextField,TextArea,Toggle,Badge,Stack,Inline,Panel,Text,TabBar} from '@mono-ui/core';
import {SettingsPage,ProjectList} from '../../apps/ui-lab/src/App.js';
import {initialRecords,filterRecords} from '../../apps/ui-lab/src/model.mjs';
const items=[{id:'projects',label:'所有项目',icon:'grid' as const,count:7},{id:'controls',label:'现有控件',icon:'layers' as const},{id:'settings',label:'设置',icon:'settings' as const}];
function Fixture(){
 const [view,setView]=useState(new URLSearchParams(location.search).get('screen')||'projects');
 const [query,setQuery]=useState(''),[status,setStatus]=useState('all'),[selected,setSelected]=useState<string|null>(null);
 const [prefs,setPrefs]=useState({workspace:'个人工作区',compact:false,showVersion:true});
 const [loading,setLoading]=useState(false),[enabled,setEnabled]=useState(true);
 const rows=filterRecords(initialRecords,query,status);
 return <AppShell workspace={prefs.workspace} items={items} activeId={view} onNavigate={setView} footerStart={<Text tone="muted" size="small">修改后共享组件 · React 源码实渲</Text>} footerEnd={<Text tone="muted" size="small">组合测试，非完整应用；不验证 Radix 浮层</Text>}>
 {view==='settings'?<SettingsPage value={prefs} onSave={setPrefs} notice="" failed={false}/>:view==='controls'?<Page><PageHeader title="现有控件" description="检查尺寸、文字层级和真实交互状态。"/><Stack gap={6}>
 <Panel title="按钮与状态"><Stack gap={5}><Inline gap={3} wrap><ActionButton action="create"/><Button>次要操作</Button><Button variant="ghost">轻量操作</Button><ActionButton action="delete"/><IconButton label="关闭预览" icon="close"/></Inline><Inline gap={3} wrap><Button data-testid="loading-width" loading={loading}>保存并继续</Button><Toggle label="切换加载" checked={loading} onCheckedChange={setLoading}/><Button disabled>不可用</Button><Badge tone="positive">进行中</Badge><Badge>草稿</Badge></Inline></Stack></Panel>
 <Panel title="表单控件"><div className="lab-field-states"><TextField label="名称" placeholder="输入项目名称" description="普通状态，点击查看焦点。"/><TextField label="错误名称" defaultValue="同名项目" description="名称应保持唯一。" error="这个名称已存在。"/><TextField label="禁用名称" defaultValue="暂不可编辑" disabled/><TextArea label="项目说明" placeholder="简要描述用途…"/><TextArea label="只读说明" readOnly value="共享组件在所有页面中保持一致。"/><Stack gap={3}><Text size="label">偏好设置</Text><Inline justify="between"><Text size="small">显示 UI 版本</Text><Toggle label="显示 UI 版本" checked={enabled} onCheckedChange={setEnabled}/></Inline><Inline justify="between"><Text size="small" tone="muted">禁用设置</Text><Toggle label="禁用设置" checked={false} disabled onCheckedChange={()=>{}}/></Inline></Stack></div></Panel>
 </Stack></Page>:<Page><PageHeader title="所有项目" actions={<ActionButton action="create"/>}/><TabBar label="项目状态" value={status} onValueChange={setStatus} items={[{value:'all',label:'全部项目',count:7},{value:'active',label:'进行中',count:4},{value:'draft',label:'草稿',count:2},{value:'archived',label:'已归档'}]}/><Toolbar trailing={<Text size="small" tone="muted">{rows.length} 个项目</Text>}><SearchField value={query} onValueChange={setQuery} shortcut="Ctrl K"/></Toolbar><Stack gap={4}><ProjectList records={rows} selectedKey={selected} onOpen={setSelected}/><Text size="small" tone="muted">保存在此设备 · 本地示例数据</Text></Stack></Page>}
 </AppShell>;
}
export function CurrentFixture(){return <ThemeProvider><TooltipProvider><Fixture/></TooltipProvider></ThemeProvider>;}
