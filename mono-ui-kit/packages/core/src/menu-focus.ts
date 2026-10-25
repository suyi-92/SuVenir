import {closedModalSelector,modalSelector,openModalSelector} from './modal-scope.js';

// Menu items are transient. Remember the actual trigger before a Dialog opens.
const returnTargets=new WeakMap<HTMLElement,HTMLElement>();
const popoverTriggers=new WeakMap<HTMLElement,HTMLElement>();
export function registerMenuTrigger(content:HTMLElement|null,trigger:HTMLElement|null){
 if(content&&trigger)returnTargets.set(content,trigger);
}
export function registerPopoverTrigger(content:HTMLElement|null,trigger:HTMLElement|null){
 if(content&&trigger)popoverTriggers.set(content,trigger);
}
function containingModal(target:HTMLElement|null):HTMLElement|null{
 const visited=new Set<HTMLElement>();
 while(target&&!visited.has(target)){
  visited.add(target);
  const modal=target.closest<HTMLElement>(modalSelector);if(modal)return modal;
  // A portalled Popover remains non-modal. Follow its actual live trigger only
  // to recover the owning modal, including another portalled Popover's trigger.
  const panel=target.closest<HTMLElement>('[data-ui-popover-content][data-state="open"]');
  const trigger=panel&&popoverTriggers.get(panel);
  target=trigger?.isConnected?trigger:null;
 }
 return null;
}
export function captureReturnFocus(active:HTMLElement|null){
 const menu=active?.closest<HTMLElement>('[data-ui-menu-content]');
 const target=(menu?returnTargets.get(menu):null)??active;
 return {target,scope:containingModal(target??null)};
}
type ReturnFocus=ReturnType<typeof captureReturnFocus>;
export function isUsableFocusTarget(target:HTMLElement|null|undefined):target is HTMLElement{
 if(!target?.isConnected||target===target.ownerDocument.body||target===target.ownerDocument.documentElement||target.matches(':disabled,[aria-disabled="true"]')||target.closest(`[hidden],[inert],${closedModalSelector},[data-ui-popover-content][data-state="closed"]`)||!target.getClientRects().length)return false;
 const visibility=target.ownerDocument.defaultView?.getComputedStyle(target).visibility;
 return visibility!=='hidden'&&visibility!=='collapse';
}
function focus(target:HTMLElement|null|undefined){
 if(!isUsableFocusTarget(target))return false;
 target.focus({preventScroll:true});
 return target.ownerDocument.activeElement===target;
}
/** Return within the surviving modal, or to a usable page control after removal. */
export function restoreReturnFocus(saved:ReturnFocus,doc:Document){
 const dialogs=doc.querySelectorAll<HTMLElement>(openModalSelector);
 const scope=dialogs.item(dialogs.length-1);
 if((!scope||containingModal(saved.target??null)===scope)&&focus(saved.target))return;
 const selector='button:not(:disabled),input:not(:disabled):not([type="hidden"]),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])';
 for(const candidate of (scope??doc.querySelector('main')??doc.body).querySelectorAll<HTMLElement>(selector))if(focus(candidate))return;
}
export function focusEnteredAnotherDialog(trigger:HTMLElement|null,doc:Document){
 const dialog=containingModal(doc.activeElement instanceof HTMLElement?doc.activeElement:null);
 return !!dialog&&dialog.matches(openModalSelector)&&dialog!==containingModal(trigger);
}
