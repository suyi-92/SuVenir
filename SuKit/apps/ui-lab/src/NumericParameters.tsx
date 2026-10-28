import React,{useState} from 'react';
import {Collapsible,Button,Checkbox,CodeBlock,Divider,Inline,NumberField,Panel,Slider,Stack,Text} from '@mono-ui/core';

// The Lab owns sample values; nothing here persists or executes a business task.
export function useNumericParameters(){
 const [value,setValue]=useState<number|null>(35),[decimal,setDecimal]=useState<number|null>(0.2);
 const [reject,setReject]=useState(false),[disabled,setDisabled]=useState(false),[readOnly,setReadOnly]=useState(false);
 const [completed,setCompleted]=useState<number|null>(null);
 return {value,setValue,decimal,setDecimal,reject,setReject,disabled,setDisabled,readOnly,setReadOnly,completed,setCompleted};
}

export function NumericParameters({state}:{state:ReturnType<typeof useNumericParameters>}){
 const {value,setValue,decimal,setDecimal,reject,setReject,disabled,setDisabled,readOnly,setReadOnly,completed,setCompleted}=state;
 const change=(next:number|null)=>{if(!reject)setValue(next);};
 return <div data-testid="numeric-parameters"><Panel title="数值参数设置 / NumberField + Slider" description="精确输入和拖动调整共用同一个已提交值。组件能力随本轮 0.3.0 交付，旧 0.2.0 归档不包含。"><Stack gap={5}>
  <div className="lab-field-states">
   <NumberField label="参数数值" value={value} onValueChange={change} min={-10} max={100} step={1} showStepper disabled={disabled} readOnly={readOnly} description="范围 −10 到 100，步长 1。编辑时保留草稿，失焦或 Enter 提交；可清空为未设置。"/>
   <Slider label="参数滑块" value={value??-10} onValueChange={change} onValueCommit={setCompleted} min={-10} max={100} step={1} unit="%" disabled={disabled||value===null} description={value===null?'未设置：滑块暂停，输入数值或点击外部重置后再调整。':'方向键微调，Home / End 到两端；一次操作完成后记录下方结果。'}/>
  </div>
  <Inline gap={4} wrap><Text>当前已提交值：<output aria-label="参数已提交值">{value===null?'未设置':value}</output></Text><Text size="small" tone="secondary">最近滑块完成值：<output aria-label="参数滑块完成值">{completed===null?'尚未完成操作':completed}</output></Text></Inline>
  <Inline gap={4} wrap><Checkbox label="调用方拒绝更新" checked={reject} onCheckedChange={next=>setReject(next===true)}/><Checkbox label="禁用数值组合" checked={disabled} onCheckedChange={next=>setDisabled(next===true)}/><Checkbox label="精确输入只读" checked={readOnly} onCheckedChange={next=>setReadOnly(next===true)}/></Inline>
  <Inline gap={3} wrap><Button onClick={()=>{setValue(35);setCompleted(null);}}>外部重置为 35</Button><Button onClick={()=>{setValue(null);setCompleted(null);}}>设为未设置</Button></Inline>
  <Divider/>
  <div className="lab-field-states">
   <NumberField label="小数参数" value={decimal} onValueChange={setDecimal} min={-1} max={1} step={0.1} showStepper size="sm" description="紧凑尺寸；步长 0.1，连续步进显示精确小数。"/>
   <Slider label="小数滑块" value={decimal??-1} onValueChange={setDecimal} min={-1} max={1} step={0.1} disabled={decimal===null} description="与左侧共用小数值；清空后不会自动提交为 −1。"/>
   <NumberField label="禁用数值" value={20} onValueChange={()=>{}} disabled showStepper description="禁用时无法编辑或步进。"/>
   <NumberField label="只读数值" value={42} onValueChange={()=>{}} readOnly showStepper description="可以聚焦和选择文字，不能修改。"/>
   <NumberField label="需要确认的数值参数与较长中文标签" value={null} onValueChange={()=>{}} required error="请确认后填写有效数值。" description="说明与错误同时保留；此处使用较长文案检查窄容器中的自然换行、字段关联和可访问名称。"/>
   <Slider label="禁用滑块" value={60} onValueChange={()=>{}} disabled unit="%" description="当前值与范围仍可读取。"/>
  </div>
  <div className="lab-code-example"><Collapsible keepMounted title={"查看数值组合调用方式"}><CodeBlock>{`const [value, setValue] = useState<number | null>(35);
<NumberField label="参数数值" value={value} onValueChange={setValue}
  min={-10} max={100} step={1} showStepper />
<Slider label="参数滑块" value={value ?? -10}
  disabled={value === null} min={-10} max={100} step={1}
  onValueChange={setValue} onValueCommit={runAfterInteraction} />
// null 映射与是否执行任务由调用方决定；组件挂载不会提交默认值。
// 父组件拒绝请求时保留原受控值；外部重置会取消正在编辑的草稿。`}</CodeBlock></Collapsible></div>
 </Stack></Panel></div>;
}
