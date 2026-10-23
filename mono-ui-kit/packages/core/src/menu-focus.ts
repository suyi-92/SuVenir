// Menu items are transient. Remember the actual trigger before a Dialog opens.
const returnTargets=new WeakMap<HTMLElement,HTMLElement>();
export function registerMenuTrigger(content:HTMLElement|null,trigger:HTMLElement|null){
 if(content&&trigger)returnTargets.set(content,trigger);
}
export function captureReturnFocus(active:HTMLElement|null){
 const menu=active?.closest<HTMLElement>('[data-ui-menu-content]');
 const target=(menu?returnTargets.get(menu):null)??active;
 return {target,scope:target?.closest<HTMLElement>('[role="dialog"]')??null};
}
type ReturnFocus=ReturnType<typeof captureReturnFocus>;
function focus(target:HTMLElement|null|undefined){
 if(!target?.isConnected||target.matches(':disabled,[aria-disabled="true"]')||target.closest('[inert],[data-state="closed"][role="dialog"]')||!target.getClientRects().length)return false;
 target.focus({preventScroll:true});
 return target.ownerDocument.activeElement===target;
}
/** Return within the surviving modal, or to a usable page control after removal. */
export function restoreReturnFocus(saved:ReturnFocus,doc:Document){
 const dialogs=doc.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]');
 const scope=dialogs.item(dialogs.length-1);
 if((!scope||scope.contains(saved.target))&&focus(saved.target))return;
 const selector='button:not(:disabled),input:not(:disabled):not([type="hidden"]),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])';
 for(const candidate of (scope??doc.querySelector('main')??doc.body).querySelectorAll<HTMLElement>(selector))if(focus(candidate))return;
}
export function focusEnteredAnotherDialog(trigger:HTMLElement|null,doc:Document){
 const dialog=doc.activeElement?.closest('[role="dialog"][aria-modal="true"][data-state="open"]');
 return !!dialog&&dialog!==trigger?.closest('[role="dialog"][aria-modal="true"]');
}
