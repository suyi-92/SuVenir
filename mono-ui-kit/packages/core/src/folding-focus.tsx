import React from 'react';

interface FoldingFocusProps {
 openKey:string|null;
 children:(root:React.RefObject<HTMLDivElement|null>)=>React.ReactNode;
 /** Private adapters let other unmounting panels share this snapshot phase. */
 panelAttribute?:string;
 resolveReturnTarget?:(root:HTMLDivElement)=>HTMLElement|null;
 isInvalidTrigger?:(root:HTMLDivElement,active:Element)=>boolean;
}
interface ClosingFocus {document:Document;active:Element;trigger:HTMLElement|null;fallback:HTMLElement|null}

function ownsFocus(panel:HTMLElement,active:Element){
 if(panel.contains(active))return true;
 // Only the Combobox combination shipped by this package needs portal
 // ownership here. Follow its actual relation, never a document-wide portal.
 for(const input of panel.querySelectorAll('[role="combobox"][aria-controls]')){
  const list=panel.ownerDocument.getElementById(input.getAttribute('aria-controls')!);
  if(list?.matches('.ui-combobox-list[role="listbox"]')&&list.contains(active))return true;
 }
 return false;
}
function focus(target:HTMLElement|null){
 if(!target?.isConnected||target.matches(':disabled')||target.closest('[hidden],[inert]')||!target.getClientRects().length)return false;
 const visibility=target.ownerDocument.defaultView?.getComputedStyle(target).visibility;
 if(visibility==='hidden'||visibility==='collapse')return false;
 target.focus({preventScroll:true});
 return target.ownerDocument.activeElement===target;
}

/** Snapshot before removal; restore only after drafts and portals unmount.
 * A layout-effect cleanup can run after a descendant has already disappeared.
 * React's snapshot phase gives this small boundary the required ordering. */
export class FoldingFocusBoundary extends React.Component<FoldingFocusProps,Record<string,never>,ClosingFocus|null>{
 private root=React.createRef<HTMLDivElement>();
 state:Record<string,never>={};
 getSnapshotBeforeUpdate(previous:FoldingFocusProps):ClosingFocus|null{
  const root=this.root.current,doc=root?.ownerDocument,active=doc?.activeElement;
  if(!root||!doc||!active)return null;
  if(this.props.isInvalidTrigger?.(root,active))return {document:doc,active,trigger:null,fallback:root};
  if(previous.openKey===null||previous.openKey===this.props.openKey)return null;
  const attribute=this.props.panelAttribute??'data-ui-folding-panel';
  const panel=Array.from(root.querySelectorAll<HTMLElement>(`[${attribute}]`)).find(node=>node.getAttribute(attribute)===previous.openKey);
  if(!panel||!ownsFocus(panel,active))return null;
  const item=panel.closest<HTMLElement>('[data-ui-folding-item]');
  return {document:doc,active,trigger:item?.querySelector<HTMLElement>('[data-ui-folding-trigger]')??null,fallback:item??root};
 }
 componentDidUpdate(_previous:FoldingFocusProps,_state:Record<string,never>,snapshot:ClosingFocus|null){
  if(!snapshot)return;
  const {document:doc,active,trigger,fallback}=snapshot,current=doc.activeElement;
  // A new title, outside field or autofocus target may have legitimately won
  // focus during the same commit. Preserve that target.
  if(current&&current!==active&&current!==doc.body&&current!==doc.documentElement)return;
  const root=this.root.current;
  if(root&&this.props.resolveReturnTarget){if(!focus(this.props.resolveReturnTarget(root)))focus(root);return;}
  if(!focus(trigger)&&!focus(fallback))focus(root);
 }
 render(){return this.props.children(this.root);}
}
