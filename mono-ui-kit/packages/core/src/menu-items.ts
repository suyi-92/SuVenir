import {actionRegistry,type ActionKind} from './components.js';
import type {IconName} from './icons.js';

type MenuAction = {
 id:string;
 type?:'item';
 disabled?:boolean;
 onSelect:()=>void;
} & ({action:ActionKind;label?:string;icon?:never;danger?:never}|{action?:never;label:string;icon?:IconName;danger?:boolean});
/** Shared action description only; each menu owns its trigger and focus behavior. */
export type MenuItem = MenuAction | {id:string;type:'separator'};
export function resolveMenuAction(item:MenuAction){
 const spec=item.action?actionRegistry[item.action]:undefined;
 return {label:item.label??spec?.label,icon:spec?.icon??item.icon,danger:spec?spec.variant==='danger':item.danger};
}
