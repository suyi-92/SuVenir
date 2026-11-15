import {useState} from 'react';
import {Button,Dialog,SelectField,Stack} from '@mono-ui/core';

// Shared by source and physically installed archive checks. Labels and submitted
// values stay complete; the public component owns all truncation and wrapping.
export const longSelectOptions=[
 {value:'host/中文"原值',label:'生产主机中文名称'.repeat(38)},
 {value:'host/spaced',label:'Production server with a complete readable name '.repeat(9)},
 {value:'host/unbroken',label:'LongUnbrokenHostIdentity'.repeat(18)},
 {value:'host/path',label:'/home/完整路径/production/host/'.repeat(18)},
 {value:'host/whitespace',label:'  前后空白与换行完整标签\n'.repeat(24)+'  '},
 {value:'short',label:'短值'},
 {value:'locked',label:'禁用的完整候选'.repeat(32),disabled:true},
];
export function SelectLongValueSample(){
 const [value,setValue]=useState(longSelectOptions[0]!.value),[empty,setEmpty]=useState(false),[locked,setLocked]=useState(false),[open,setOpen]=useState(false);
 const options=empty?[{value:'',label:'全部主机'},...longSelectOptions]:longSelectOptions;
 return <section data-testid="select-long-value" style={{width:600,maxWidth:'100%'}}><Stack gap={4}>
  <div style={{display:'flex',gap:20,alignItems:'start'}}>
   <form data-testid="select-long-form" style={{width:280,minWidth:0}}><SelectField label="长值选择" name="original-choice" value={value} onValueChange={next=>{if(!locked)setValue(next);}} options={options} placeholder="请选择完整主机" description="原始标签和值保持完整。"/></form>
   <div style={{width:280,minWidth:0}}><SelectField label="相邻选择" value={value} onValueChange={setValue} options={options}/></div>
  </div>
  <div style={{width:280,maxWidth:'100%'}}><SelectField label="禁用长值选择" value={longSelectOptions[0]!.value} onValueChange={setValue} options={options} disabled/></div>
  <Button onClick={()=>setValue('')}>清空长值</Button>
  <Button onClick={()=>setEmpty(current=>!current)}>切换真实空值候选</Button>
  <Button onClick={()=>setLocked(current=>!current)}>切换受控拒绝</Button>
  <Button onClick={()=>setOpen(true)}>打开长值弹窗</Button>
  <output aria-label="完整受控值">{JSON.stringify(value)}</output>
 </Stack><Dialog open={open} onOpenChange={setOpen} title="长值弹窗"><div style={{width:280,maxWidth:'100%'}}><SelectField label="弹窗长值选择" value={value} onValueChange={setValue} options={options}/></div></Dialog></section>;
}
