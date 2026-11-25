import {useLayoutEffect,useRef,useState} from 'react';
import type {DialogHandle} from '@sukit/primitives';
import type {ToolRequest} from './tool-workflow';

/** Request identities are consumed once. A modal rejection is never replayed. */
export function useToolPresentation(open:boolean,request:ToolRequest|undefined,blocked:boolean,apply:(request:ToolRequest)=>string|void,onPresented:(request:ToolRequest,error?:string)=>void,validate?:(request:ToolRequest)=>string|void){
 const [dialog,setDialog]=useState<DialogHandle|null>(null),last=useRef<number>(-1);
 const latest=useRef({apply,onPresented,blocked,validate});latest.current={apply,onPresented,blocked,validate};
 useLayoutEffect(()=>{
  if(!open||!request||last.current===request.serial)return;
  if(latest.current.blocked){last.current=request.serial;latest.current.onPresented(request,'请先完成当前模态确认或认证，再重新打开工具。');return;}
  if(!dialog)return;
  const invalid=latest.current.validate?.(request);if(invalid){last.current=request.serial;latest.current.onPresented(request,invalid);return;}
  if(!dialog.activate({returnFocus:request.returnFocus,fallbackFocus:request.fallbackFocus})){last.current=request.serial;latest.current.onPresented(request,'当前窗口无法接受激活，请完成模态操作后重新打开。');return;}
  last.current=request.serial;const error=latest.current.apply(request);latest.current.onPresented(request,error||undefined);
 },[open,request,dialog,blocked]);
 return setDialog;
}
