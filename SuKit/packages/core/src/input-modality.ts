type InputState={users:number;pointer:boolean;dispose:()=>void};
const documents=new WeakMap<Document,InputState>();

/** Keep pointer-derived focus separate from a deliberate keyboard visit. */
export function retainInputModality(doc:Document){
 let state=documents.get(doc);
 if(!state){
  const root=doc.documentElement,previous=root.getAttribute('data-ui-input-modality');
  state={users:0,pointer:false,dispose:()=>{}};
  const current=state;
  const update=(pointer:boolean)=>{
   current.pointer=pointer;
   root.setAttribute('data-ui-input-modality',pointer?'pointer':'keyboard');
  };
  const pointer=(event:PointerEvent)=>{if(event.isTrusted)update(true);};
  const keyboard=(event:KeyboardEvent)=>{if(event.isTrusted)update(false);};
  doc.addEventListener('pointerdown',pointer,true);
  doc.addEventListener('keydown',keyboard,true);
  update(false);
  current.dispose=()=>{
   doc.removeEventListener('pointerdown',pointer,true);
   doc.removeEventListener('keydown',keyboard,true);
   if(previous===null)root.removeAttribute('data-ui-input-modality');
   else root.setAttribute('data-ui-input-modality',previous);
  };
  documents.set(doc,current);
 }
 state.users++;
 let retained=true;
 return()=>{
  if(!retained)return;
  retained=false;
  if(--state.users===0){state.dispose();documents.delete(doc);}
 };
}

export function isPointerInteraction(doc:Document){return documents.get(doc)?.pointer??false;}
