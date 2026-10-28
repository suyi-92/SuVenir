import React from 'react';

export type SpinnerProps={size?:'sm'|'md'|'lg'}&(
 {decorative:true;label?:never}|{decorative?:false;label:string}
);
/** A shared ring; only standalone loading announces its required description. */
export function Spinner({size='md',decorative=false,label}:SpinnerProps){
 return <span className="ui-loading" data-size={size} aria-hidden={decorative||undefined} role={decorative?undefined:'status'}>
  <span className="ui-spinner" aria-hidden="true"/>
  {!decorative&&<span className="ui-sr-only">{label}</span>}
 </span>;
}
